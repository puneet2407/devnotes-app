import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createRedactor, type Redactor } from './redact.js';

export interface Digest {
  /** User prompts seen in the new part of the transcript. */
  prompts: number;
  /** "User: …" / "Claude: …" lines, oldest first, trimmed to fit. */
  text: string;
  /** Files Claude edited or wrote, relative to `cwd` when inside it. */
  files: string[];
  /** Total lines in the transcript, to resume from next time. */
  lines: number;
}

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const clip = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max - 1).trimEnd()}…`);

const TAG = /<\/?[a-z][\w-]*>/g;
/** Drop harness wrappers (system reminders, slash-command plumbing) and keep what the person typed. */
function cleanUserText(s: string): string {
  return s
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
    .replace(/<local-command-(stdout|stderr)>[\s\S]*?<\/local-command-\1>/g, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/g, '')
    .replace(/<command-name>([\s\S]*?)<\/command-name>/g, '$1 ')
    .replace(TAG, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every string in a message, tool input and output included; pictures left out. */
function* strings(v: unknown): Generator<string> {
  if (typeof v === 'string') yield v;
  else if (v && typeof v === 'object' && (v as { type?: string }).type !== 'image') for (const x of Object.values(v)) yield* strings(x);
}

type Block = { type?: string; text?: string; name?: string; input?: { file_path?: string; notebook_path?: string } };

/**
 * A compact, text-only digest of a Claude Code transcript (JSONL), starting at line `fromLine`.
 * Tool results, thinking and subagent (sidechain) turns are left out; edited files are listed instead.
 * Secrets are hidden first, while the text is whole: also ones only marked as such in another turn or in
 * tool output (a .env file Claude read, then quoted).
 * When it's too long, the first prompt (the goal) and the most recent turns are kept.
 */
export async function digestTranscript(file: string, opts: { fromLine?: number; cwd?: string; max?: number; redactor?: Redactor } = {}): Promise<Digest> {
  const { fromLine = 0, cwd, max = 24_000, redactor = createRedactor() } = opts;
  const all = (await readFile(file, 'utf8')).split('\n').filter((l) => l.trim());
  const entries: string[] = [];
  const files = new Set<string>();
  let prompts = 0;

  const parsed = all.map((l): any => { try { return JSON.parse(l); } catch { return null; } });
  for (const o of parsed) {
    for (const s of strings(o?.message?.content)) {
      redactor.learn(s);
      if (s.includes('<')) redactor.learn(s.replace(TAG, '')); // <b>x</b> reads as a placeholder until the tags go
    }
  }

  for (const o of parsed.slice(fromLine)) {
    if (!o?.message || o.isSidechain) continue;
    const content: string | Block[] = o.message.content;
    if (o.type === 'user') {
      const raw = typeof content === 'string' ? content
        : Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n') : '';
      const text = redactor.clean(cleanUserText(redactor.clean(raw)));
      if (text) { prompts++; entries.push(`User: ${clip(text, 600)}`); }
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (b.type === 'text' && b.text?.trim()) entries.push(`Claude: ${clip(redactor.clean(b.text).trim().replace(/\s+/g, ' '), 800)}`);
        if (b.type === 'tool_use' && b.name && EDIT_TOOLS.has(b.name)) {
          const f = b.input?.file_path ?? b.input?.notebook_path;
          if (f) files.add(cwd && f.startsWith(cwd + path.sep) ? path.relative(cwd, f) : f);
        }
      }
    }
  }

  // Keep the opening prompt plus as many of the latest turns as fit.
  let text = entries.join('\n');
  if (text.length > max && entries.length > 1) {
    const first = entries[0]!;
    const tail: string[] = [];
    let size = first.length + 8;
    for (let i = entries.length - 1; i > 0; i--) {
      if (size + entries[i]!.length + 1 > max) break;
      tail.unshift(entries[i]!);
      size += entries[i]!.length + 1;
    }
    text = [first, '[…]', ...tail].join('\n');
  }
  return { prompts, text: clip(text, max), files: [...files].map((f) => redactor.clean(f)), lines: all.length };
}
