import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export class ConflictError extends Error {
  readonly code = 'CONFLICT';
  constructor(public readonly file: string, public readonly expected: string, public readonly actual: string | null) {
    super(`${file} changed since it was read (expected version ${expected.slice(0, 12)}, found ${actual ? actual.slice(0, 12) : 'no file'}). Read it again and retry.`);
  }
}

export class NotFoundError extends Error {
  readonly code = 'NOT_FOUND';
}

export const hash = (content: string): string => createHash('sha256').update(content, 'utf8').digest('hex');

export async function readText(file: string): Promise<{ content: string; version: string } | null> {
  try {
    const content = await fs.readFile(file, 'utf8');
    return { content, version: hash(content) };
  } catch (e: any) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

/** Write via temp file + rename so a crash never leaves a half-written note. */
export async function atomicWrite(file: string, content: string): Promise<string> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${randomBytes(4).toString('hex')}`;
  await fs.writeFile(tmp, content, 'utf8');
  await fs.rename(tmp, file);
  return hash(content);
}

/** Serialises async work per key, so two writes to one file never interleave in this process. */
export class KeyedMutex {
  private tails = new Map<string, Promise<unknown>>();
  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    tail.then(() => { if (this.tails.get(key) === tail) this.tails.delete(key); });
    return next;
  }
}

export const expandHome = (p: string): string => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

export const slugify = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'untitled';

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const localDate = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
export const localTime = (d: Date) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
