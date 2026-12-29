import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { ConflictError, type Devnotes } from '@devnotes/core';
import { createRedactor, type Redactor } from './redact.js';
import { digestTranscript, type Digest } from './transcript.js';

export const Summary = z.object({
  summary: z.string().trim().min(1).max(800),
  leftOff: z.string().trim().min(1).max(1200),
  todos: z.array(z.string().trim().min(1).max(160)).max(5).default([]),
});
export type Summary = z.infer<typeof Summary>;

/** Runs a prompt through Claude and returns its text reply. */
export type RunClaude = (prompt: string) => Promise<string>;

/** Set on the summarizing `claude -p` so that session's own hooks do nothing (no loops). */
export const CHILD_ENV = 'DEVNOTES_HOOK_CHILD';

export function buildPrompt(p: { name: string; leftOff: string; open: string[]; digest: Digest }): string {
  return `You keep a developer's project notebook up to date after a Claude Code session.

Project: ${p.name}
Current "Where you left off": ${p.leftOff || '(empty)'}
Already on the board or todo list:
${p.open.length ? p.open.map((t) => `- ${t}`).join('\n') : '(nothing)'}
Files edited this session: ${p.digest.files.length ? p.digest.files.join(', ') : '(none)'}

Session digest (the user's prompts and Claude's replies; tool output left out):
<<<
${p.digest.text}
>>>

Reply with one JSON object and nothing else:
{"summary": "2-4 short lines on what was actually done this session, concrete (what changed, what was decided)",
 "leftOff": "1-3 sentences: where things stand now and the next step, written so future me can pick it up",
 "todos": ["follow-ups the session named but did not do, short and imperative, at most 5, none already listed above; [] if none"]}

If nothing worth recording happened (only questions answered, nothing changed or decided), reply {"skip": true} instead.
If the current "Where you left off" is still accurate, return it unchanged, word for word.
•••• is where a secret was removed: don't guess it or mention that it was hidden.
Use only facts from the digest. Never copy secrets, passwords, tokens or keys, even if they appear.`;
}

/** Pull the Summary out of `claude -p --output-format json` output (or a bare reply). Null when Claude says to skip. */
export function parseSummary(stdout: string): Summary | null {
  let text = stdout.trim();
  try {
    const wrapper = JSON.parse(text);
    if (wrapper && typeof wrapper === 'object' && 'result' in wrapper) {
      if (wrapper.is_error) throw new Error(`claude reported an error: ${String(wrapper.result).slice(0, 200)}`);
      text = String(wrapper.result);
    }
  } catch (e) { if (e instanceof Error && e.message.startsWith('claude reported')) throw e; }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('No JSON object in the reply');
  let value;
  try { value = JSON.parse(text.slice(start, end + 1)); }
  catch { throw new Error('The reply is not valid JSON'); } // the parser's own message quotes the reply, and this one is logged
  if (value && value.skip === true) return null;
  return Summary.parse(value);
}

/** `claude -p` with Haiku, no tools, no MCP servers, nothing saved, run from a temp folder. */
export function claudeRunner(bin = process.env.DEVNOTES_CLAUDE_BIN ?? 'claude', timeoutMs = 120_000): RunClaude {
  return (prompt) => new Promise((resolve, reject) => {
    const child = spawn(bin, [
      '-p', '--model', process.env.DEVNOTES_SUMMARY_MODEL ?? 'haiku', '--output-format', 'json',
      '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--disable-slash-commands',
    ], { cwd: tmpdir(), env: { ...process.env, [CHILD_ENV]: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error(`claude -p timed out after ${timeoutMs / 1000}s`)); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(`claude -p exited ${code}: ${err.trim().slice(0, 200)}`));
    });
    child.stdin.end(prompt);
  });
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

export interface Applied { journal: boolean; leftOff: 'updated' | 'unchanged' | 'skipped: card changed'; tasks: string[] }

/**
 * Journal entry (source: session), "Where you left off" (only if the card is still at
 * `cardVersion`, so a hand edit made meanwhile wins), and new follow-ups on the Backlog.
 */
export async function applySummary(dn: Devnotes, slug: string, reply: Summary, cardVersion: string, redactor: Redactor = createRedactor()): Promise<Applied> {
  const { clean } = redactor;
  const s = { summary: clean(reply.summary), leftOff: clean(reply.leftOff), todos: reply.todos.map(clean) };
  await dn.addJournalEntry({ project: slug, source: 'session', text: s.summary });

  let leftOff: Applied['leftOff'] = 'updated';
  const current = (await dn.getProject(slug)).sections['Where you left off'] ?? '';
  // Claude was shown the cleaned text: getting that back means "unchanged", and must not replace the user's own.
  if (clean(current).trim() === s.leftOff.trim()) leftOff = 'unchanged';
  else {
    try { await dn.updateProjectSection(slug, 'Where you left off', s.leftOff, { expectedVersion: cardVersion, keepReplaced: true }); }
    catch (e) { if (e instanceof ConflictError) leftOff = 'skipped: card changed'; else throw e; }
  }

  const known = new Set([
    ...(await dn.listTasks({ project: slug })).map((t) => norm(clean(t.title))),
    ...(await dn.listTodos(slug)).map((t) => norm(clean(t.text))),
  ]);
  const tasks: string[] = [];
  for (const title of s.todos) {
    if (known.has(norm(title))) continue;
    known.add(norm(title));
    await dn.addTask(slug, { title, column: 'Backlog' });
    tasks.push(title);
  }
  return { journal: true, leftOff, tasks };
}

export interface SessionInput { session_id: string; transcript_path: string; cwd: string }
export type Outcome = { status: 'skipped'; reason: string } | { status: 'done'; slug: string; applied: Applied };

/** Offsets already summarized, per session id, so a resumed session is only summarized from where we stopped. */
const STATE = 'summaries';
type Offsets = Record<string, { lines: number; at: string }>;

/** The whole SessionEnd job. Throws on failure; the hook entry point catches and logs. */
export async function summarizeSession(dn: Devnotes, input: SessionInput, run: RunClaude): Promise<Outcome> {
  const found = await dn.findProjectForPath(input.cwd);
  if (!found) return { status: 'skipped', reason: 'no project for this folder' };

  const offsets = await dn.readState<Offsets>(STATE, {});
  const from = offsets[input.session_id]?.lines ?? 0;
  const card = await dn.getProject(found.slug);
  const redactor = createRedactor();
  const { clean } = redactor;
  redactor.learn(Object.values(card.sections).join('\n'));
  const digest = await digestTranscript(input.transcript_path, { fromLine: from, cwd: input.cwd, redactor });
  const remember = () => dn.updateState<Offsets>(STATE, {}, (s) => ({ ...s, [input.session_id]: { lines: digest.lines, at: new Date().toISOString() } }));

  // Not worth a model call: nothing asked, or a short chat that changed no files.
  if (digest.prompts === 0 || (digest.files.length === 0 && (digest.prompts < 2 || digest.text.length < 200))) {
    await remember();
    return { status: 'skipped', reason: 'nothing worth summarizing' };
  }

  const open = [
    ...(await dn.listTasks({ project: found.slug })).filter((t) => t.column.toLowerCase() !== 'done').map((t) => t.title),
    ...(await dn.listTodos(found.slug, { includeDone: false })).map((t) => t.text),
  ].map(clean);
  const leftOff = clean(card.sections['Where you left off'] ?? '');
  const summary = parseSummary(await run(buildPrompt({ name: clean(card.meta.name), leftOff, open, digest })));
  if (!summary) {
    await remember();
    return { status: 'skipped', reason: 'Claude found nothing worth recording' };
  }
  const applied = await applySummary(dn, found.slug, summary, card.version, redactor);
  await remember();
  return { status: 'done', slug: found.slug, applied };
}
