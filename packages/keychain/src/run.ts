import { spawn } from 'node:child_process';

export const MASK = '••••';

/**
 * Forms a value commonly takes in output: as is, base64, base64url, URL-encoded, JSON-escaped.
 * This stops accidental leaks (a stack trace, a debug print, a config dump). It cannot stop a
 * command written to transform the value some other way; the approval prompt is what guards that.
 */
export function valueForms(value: string): string[] {
  const forms = new Set([
    value,
    Buffer.from(value).toString('base64'),
    Buffer.from(value).toString('base64').replace(/=+$/, ''),
    Buffer.from(value).toString('base64url'),
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
  ]);
  return [...forms].filter((f) => f.length > 0).sort((a, b) => b.length - a.length);
}

/** Replace every form of every value with ••••; returns how many were replaced. */
export function maskValues(text: string, values: string[]): { text: string; count: number } {
  let count = 0;
  const forms = [...new Set(values.flatMap(valueForms))].sort((a, b) => b.length - a.length);
  for (const f of forms) {
    const parts = text.split(f);
    count += parts.length - 1;
    text = parts.join(MASK);
  }
  return { text, count };
}

export interface RunOptions {
  command: string;
  cwd?: string;
  /** Extra environment (the credential values), added to this process's environment. */
  env: Record<string, string>;
  timeoutMs?: number;
  /** Characters of each stream returned (the end is kept). */
  maxOutput?: number;
}
export interface RunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  /** How many places a value was replaced with ••••. */
  masked: number;
  truncated: boolean;
}

const HARD_CAP = 8 * 1024 * 1024; // stop reading (and kill the command) past this much output

/** Run `command` in /bin/sh with the values in its environment; values are masked before returning. */
export function runMasked(opts: RunOptions): Promise<RunResult> {
  const values = Object.values(opts.env);
  const longest = Math.max(0, ...values.flatMap(valueForms).map((f) => f.length));
  const maxOutput = opts.maxOutput ?? 30_000;
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/sh', ['-c', opts.command], {
      cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const out = { stdout: '', stderr: '' };
    let capped = false;
    let timedOut = false;
    const take = (k: 'stdout' | 'stderr') => (c: Buffer) => {
      if (capped) return;
      out[k] += c.toString('utf8');
      if (out.stdout.length + out.stderr.length > HARD_CAP) { capped = true; child.kill('SIGKILL'); }
    };
    child.stdout.on('data', take('stdout'));
    child.stderr.on('data', take('stderr'));
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, opts.timeoutMs ?? 300_000);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      let masked = 0;
      let truncated = capped;
      const clean = (s: string) => {
        // A stream cut short may end in part of a value: drop that tail before masking.
        if (capped) s = s.slice(0, Math.max(0, s.length - longest));
        const m = maskValues(s, values);
        masked += m.count;
        if (m.text.length > maxOutput) { truncated = true; return `…(earlier output cut)\n${m.text.slice(-maxOutput)}`; }
        return m.text;
      };
      const stdout = clean(out.stdout);
      const stderr = clean(out.stderr);
      resolve({ exitCode: code, signal, timedOut, stdout, stderr, masked, truncated });
    });
  });
}
