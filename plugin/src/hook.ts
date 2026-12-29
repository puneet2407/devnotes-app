// Devnotes hooks for Claude Code. Bundled to dist/hook.js and run as:
//   node dist/hook.js session-start   (stdin: SessionStart input)
//   node dist/hook.js session-end     (stdin: SessionEnd input; returns at once)
//   node dist/hook.js summarize <json> (the detached worker session-end starts)
//   node dist/hook.js summaries [on|off] (the /devnotes:summaries command, typed by the user)
// Every path exits 0: a hook must never break or hold up a Claude Code session.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Devnotes } from '@devnotes/core';
import { contextForCwd } from './context.js';
import { createRedactor } from './redact.js';
import { CHILD_ENV, claudeRunner, summarizeSession, type RunClaude, type SessionInput } from './summarize.js';

export interface HookInput { session_id?: string; transcript_path?: string; cwd?: string; source?: string; reason?: string }

/** What a summary sends and where: the same facts as the dashboard's Journal page and the README. */
export const SUMMARY_FACTS = "a digest of the session (your messages, Claude's replies and the names of edited files) with the project's \"Where you left off\" and open todos goes to Claude Haiku on your Claude account, which counts towards your usage. Passwords and keys it recognizes are removed first, but it can miss some. The result is saved to your journal, \"Where you left off\" and the Backlog.";

/**
 * SessionStart: the project card as additional context, or nothing outside a project. The first
 * time, and only once, the user is also told that session summaries exist and are off.
 */
export async function sessionStart(dn: Devnotes, input: HookInput): Promise<string | null> {
  if (process.env[CHILD_ENV] || !input.cwd) return null;
  const context = await contextForCwd(dn, input.cwd);
  if (!context) return null;
  const readOnly = await dn.formatProblem();
  const settings = await dn.getSettings();
  const offer = !readOnly && settings.sessionSummaries === undefined && !settings.summariesOfferedAt;
  if (offer) await dn.updateSettings({ summariesOfferedAt: new Date().toISOString() });
  return JSON.stringify({
    ...(readOnly ? { systemMessage: `Devnotes: ${readOnly}` } : {}),
    ...(offer ? { systemMessage: `Devnotes can summarize each session here when it ends. This is off. If you turn it on, ${SUMMARY_FACTS} Turn it on with /devnotes:summaries on, or on the dashboard's Journal page.` } : {}),
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  });
}

/** `/devnotes:summaries [on|off]`: change or show the setting; returns the line to print. */
export async function summariesCommand(dn: Devnotes, arg = ''): Promise<string> {
  const want = arg.trim().toLowerCase();
  if (want && want !== 'on' && want !== 'off') return `Nothing changed: "${want}" is not on or off.`;
  if (want) await dn.updateSettings({ sessionSummaries: want === 'on' });
  const on = (await dn.getSettings()).sessionSummaries === true;
  if (!on) return 'Session summaries are off. Nothing is sent when a session ends.';
  return `Session summaries are on. When a session in a project folder ends, ${SUMMARY_FACTS}${process.env.DEVNOTES_SUMMARY === 'off' ? ' (DEVNOTES_SUMMARY=off is set, so they stay off here.)' : ''}`;
}

/** SessionEnd: start the summarizer in the background when the user turned it on and this folder is a project. Returns whether it started. */
export async function sessionEnd(
  dn: Devnotes, input: HookInput, start: (payload: SessionInput) => void,
): Promise<boolean> {
  if (process.env[CHILD_ENV] || process.env.DEVNOTES_SUMMARY === 'off') return false;
  if (!input.session_id || !input.transcript_path || !input.cwd) return false;
  if ((await dn.getSettings()).sessionSummaries !== true) return false;
  if (await dn.formatProblem()) return false; // nowhere to save it, so don't send it
  if (!(await dn.findProjectForPath(input.cwd))) return false;
  start({ session_id: input.session_id, transcript_path: input.transcript_path, cwd: input.cwd });
  return true;
}

/** The detached worker: summarize, write, log one line (no transcript text in the log). */
export async function runWorker(dn: Devnotes, payload: SessionInput, run: RunClaude): Promise<void> {
  const id = payload.session_id.slice(0, 8);
  try {
    const out = await summarizeSession(dn, payload, run);
    await dn.appendLog('hooks', out.status === 'done'
      ? `summary ${id} ${out.slug}: journal ok, left off ${out.applied.leftOff}, ${out.applied.tasks.length} new backlog card(s)`
      : `summary ${id} skipped: ${out.reason}`);
  } catch (e) {
    await dn.appendLog('hooks', `summary ${id} failed: ${createRedactor().clean((e as Error).message).slice(0, 300)}`).catch(() => undefined);
  }
}

function readStdin(timeoutMs = 3000): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    const t = setTimeout(() => resolve(data), timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => { data += d; });
    process.stdin.on('end', () => { clearTimeout(t); resolve(data); });
  });
}

const startDetached = (payload: SessionInput) => {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', fileURLToPath(import.meta.url), 'summarize', JSON.stringify(payload)], {
    detached: true, stdio: 'ignore', env: process.env,
  });
  child.unref();
};

async function main() {
  const mode = process.argv[2];
  if (process.env[CHILD_ENV]) return;
  const dn = new Devnotes();
  try {
    if (mode === 'summarize') {
      await runWorker(dn, JSON.parse(process.argv[3] ?? '{}') as SessionInput, claudeRunner());
      return;
    }
    if (mode === 'summaries') { console.log(await summariesCommand(dn, process.argv[3])); return; }
    const input = JSON.parse((await readStdin()) || '{}') as HookInput;
    if (mode === 'session-start') {
      const out = await sessionStart(dn, input);
      if (out) process.stdout.write(out);
    } else if (mode === 'session-end') {
      await sessionEnd(dn, input, startDetached);
    }
  } catch (e) {
    if (mode === 'summaries') console.log(`The setting could not be read or changed: ${(e as Error).message}`);
    await dn.appendLog('hooks', `${mode} failed: ${(e as Error).message.slice(0, 300)}`).catch(() => undefined);
  }
}

// Run only as the entry point (tests import the functions above).
const real = (p: string) => { try { return realpathSync(p); } catch { return p; } };
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) {
  main().finally(() => process.exit(0));
}
