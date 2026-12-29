import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Where credential values live. Implementations never log, persist or echo a value, and every
 * error message is written without one.
 */
export interface Keychain {
  /** Store or replace a value. */
  set(id: string, value: string, label?: string): Promise<void>;
  /** Which of these ids have a value (no prompt). */
  has(ids: string[]): Promise<Set<string>>;
  delete(id: string): Promise<void>;
  /** Touch ID (or the login password) with `reason`, then the values. Throws DeniedError if refused. */
  read(ids: string[], reason: string): Promise<Map<string, string>>;
  /** Touch ID, then put the value on the clipboard without it passing through this process. */
  copy(id: string, reason: string): Promise<{ changeCount: number }>;
  /** Empty the clipboard, unless something else was copied since `changeCount`. */
  clearClipboard(changeCount: number): Promise<boolean>;
}

export class KeychainError extends Error {
  constructor(message: string, public readonly code: string) { super(message); }
}
/** The person said no (or cancelled) at the Touch ID prompt. */
export class DeniedError extends KeychainError {
  constructor(message = 'Not approved') { super(message, 'denied'); }
}

/** First of: $DEVNOTES_KEYCHAIN_HELPER, next to this module (plugin bundle), ../bin (the package). */
export function defaultHelperPath(): string | null {
  const candidates = [
    process.env.DEVNOTES_KEYCHAIN_HELPER,
    fileURLToPath(new URL('./devnotes-keychain', import.meta.url)),
    fileURLToPath(new URL('../bin/devnotes-keychain', import.meta.url)),
  ];
  return candidates.find((p): p is string => !!p && existsSync(p)) ?? null;
}

interface Reply { ok: boolean; code?: string; error?: string; ids?: string[]; values?: Record<string, string>; changeCount?: number; cleared?: boolean }

/** The real Keychain, through the Swift helper. Requests go over stdin, never as arguments. */
export function helperKeychain(bin: string | null = defaultHelperPath()): Keychain {
  const call = (req: Record<string, unknown>) => new Promise<Reply>((resolve, reject) => {
    if (!bin) return reject(new KeychainError('The Keychain helper is not built (macOS only: pnpm build)', 'unavailable'));
    const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'ignore'] });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (c: Buffer) => chunks.push(c));
    child.on('error', (e) => reject(new KeychainError(`Keychain helper failed to start: ${e.message}`, 'unavailable')));
    child.on('close', () => {
      let r: Reply;
      try { r = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Reply; } catch { return reject(new KeychainError('Keychain helper gave no answer', 'helper')); }
      if (r.ok) return resolve(r);
      const msg = r.error ?? 'Keychain helper failed';
      reject(r.code === 'denied' ? new DeniedError(msg) : new KeychainError(msg, r.code ?? 'helper'));
    });
    child.stdin.end(JSON.stringify(req));
  });
  return {
    async set(id, value, label) { await call({ op: 'set', id, value, ...(label ? { label } : {}) }); },
    async has(ids) { return ids.length ? new Set((await call({ op: 'has', ids })).ids ?? []) : new Set(); },
    async delete(id) { await call({ op: 'delete', id }); },
    async read(ids, reason) { return new Map(Object.entries((await call({ op: 'read', ids, reason })).values ?? {})); },
    async copy(id, reason) { return { changeCount: (await call({ op: 'copy', id, reason })).changeCount ?? -1 }; },
    async clearClipboard(changeCount) { return (await call({ op: 'clear', changeCount })).cleared ?? false; },
  };
}

/** In-memory keychain for tests: records every prompt; `approve` decides how it is answered. */
export function fakeKeychain(opts: { approve?: boolean | ((reason: string) => boolean) } = {}) {
  const values = new Map<string, string>();
  const prompts: string[] = [];
  let clipboard: { value: string; changeCount: number } = { value: '', changeCount: 0 };
  const ask = (reason: string) => {
    prompts.push(reason);
    const ok = typeof opts.approve === 'function' ? opts.approve(reason) : opts.approve ?? true;
    if (!ok) throw new DeniedError('Canceled by user.');
  };
  const kc: Keychain & { values: Map<string, string>; prompts: string[]; clipboard: () => typeof clipboard; setApprove(a: boolean): void } = {
    values, prompts,
    clipboard: () => clipboard,
    setApprove(a) { opts.approve = a; },
    async set(id, value) { values.set(id, value); },
    async has(ids) { return new Set(ids.filter((i) => values.has(i))); },
    async delete(id) { values.delete(id); },
    async read(ids, reason) {
      ask(reason);
      const out = new Map<string, string>();
      for (const id of ids) {
        const v = values.get(id);
        if (v === undefined) throw new KeychainError(`No value stored for ${id}`, 'missing');
        out.set(id, v);
      }
      return out;
    },
    async copy(id, reason) {
      const v = (await kc.read([id], reason)).get(id)!;
      clipboard = { value: v, changeCount: clipboard.changeCount + 1 };
      return { changeCount: clipboard.changeCount };
    },
    async clearClipboard(n) {
      if (clipboard.changeCount !== n) return false;
      clipboard = { value: '', changeCount: n + 1 };
      return true;
    },
  };
  return kc;
}
