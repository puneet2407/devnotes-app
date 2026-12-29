// Several writers on one folder. Two Devnotes instances share no in-process mutex, so they contend
// through the lock file exactly as two processes do (packages/mcp/test/processes.test.ts runs real ones).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Devnotes, NotFoundError } from '../src/index.js';
import { FolderLock } from '../src/lock.js';

let root: string;
let a: Devnotes;
let b: Devnotes;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'devnotes-lock-'));
  a = new Devnotes({ root });
  b = new Devnotes({ root });
  await a.init();
  await a.createProject({ name: 'P' });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const manifest = async () => JSON.parse(await readFile(path.join(root, '.trash/manifest.json'), 'utf8')) as unknown[];

describe('two writers on one folder', () => {
  it('loses no list items, journal entries or state', async () => {
    const work = (dn: Devnotes, who: string) => Promise.all(range(40).flatMap((i) => [
      dn.addTodo('p', `${who}${i}`),
      dn.addJournalEntry({ project: 'p', text: `${who}${i}` }),
      dn.updateState<Record<string, number>>('s', {}, (s) => ({ ...s, [`${who}${i}`]: i })),
    ]));
    await Promise.all([work(a, 'a'), work(b, 'b')]);
    expect(await a.listTodos('p')).toHaveLength(80);
    expect(await a.getJournal()).toHaveLength(80);
    expect(Object.keys(await a.readState('s', {}))).toHaveLength(80);
  });

  it('gives same-named notes and projects their own files', async () => {
    const notes = await Promise.all(range(10).map((i) => (i % 2 ? a : b).addNote({ project: 'p', title: 'Same', body: `${i}` })));
    expect(new Set(notes.map((n) => n.file)).size).toBe(10);
    const made = await Promise.all(range(6).map((i) => (i % 2 ? a : b).createProject({ name: 'Twin' })));
    expect(new Set(made.map((p) => p.slug)).size).toBe(6);
  });

  it('keeps every trashed item in the trash, once', async () => {
    const todos = await Promise.all(range(20).map((i) => a.addTodo('p', `t${i}`)));
    const notes = await Promise.all(range(6).map((i) => a.addNote({ project: 'p', title: `n${i}`, body: 'x' })));
    const ids = [...todos.map((t) => t.id), ...notes.map((n) => n.meta.id)];
    // Both try every item: one wins, the other is told it's gone.
    const res = await Promise.allSettled(ids.flatMap((id) => [a.trash(id), b.trash(id)]));
    const lost = res.filter((r) => r.status === 'rejected');
    expect(lost.every((r) => r.reason instanceof NotFoundError)).toBe(true);
    expect(res.length - lost.length).toBe(ids.length);
    expect(await a.listTrash()).toHaveLength(ids.length);
    expect(await a.listTodos('p')).toHaveLength(0);
    expect(await a.listNotes('p')).toHaveLength(0);
  });

  it('restores an item once when asked twice', async () => {
    const rec = await a.trash((await a.addTodo('p', 'once')).id);
    const res = await Promise.allSettled([a.restore(rec.trashId), b.restore(rec.trashId), a.restore(rec.trashId)]);
    expect(res.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await a.listTodos('p')).map((t) => t.text)).toEqual(['once']);
  });

  it('gives hand-typed journal entries one id, whoever reads them first', async () => {
    const e = await a.addJournalEntry({ project: 'p', text: 'typed' });
    const file = path.join(root, `journal/${e.date}.md`);
    await writeFile(file, (await readFile(file, 'utf8')).replace(/ ?id:\S+/, ''));
    const [x, y] = await Promise.all([a.getJournal(), b.getJournal()]);
    expect(x[0]!.id).toBe(y[0]!.id);
    expect(await readFile(file, 'utf8')).toContain(x[0]!.id);
  });
});

describe('trash record', () => {
  it('is taken back when the original could not be removed', async () => {
    const n = await a.addNote({ project: 'p', title: 'Stuck', body: 'x' });
    const dir = path.join(root, 'projects/p/notes');
    await chmod(dir, 0o500);
    try { await expect(a.trash(n.meta.id)).rejects.toThrow(/EACCES|EPERM/); } finally { await chmod(dir, 0o700); }
    expect(await manifest()).toEqual([]);
    expect((await a.getNote(n.meta.id)).body).toBe('x');
  });
});

describe('FolderLock', () => {
  it('waits without blocking, then gives up with a clear error and saves nothing', async () => {
    const file = path.join(root, '.devnotes/write.lock');
    let ticks = 0;
    const timer = setInterval(() => ticks++, 5);
    await new FolderLock(file).hold(async () => {
      let ran = false;
      await expect(new FolderLock(file, 150).hold(async () => { ran = true; })).rejects.toThrow(/nothing was saved/);
      expect(ran).toBe(false);
    });
    clearInterval(timer);
    expect(ticks).toBeGreaterThan(5);
    await new FolderLock(file, 150).hold(async () => undefined); // free again
  });

  it('can be held again by the holder, and is released when the work throws', async () => {
    const lock = new FolderLock(path.join(root, '.devnotes/write.lock'), 150);
    await expect(lock.hold(() => lock.hold(async () => { throw new Error('boom'); }))).rejects.toThrow('boom');
    await b.addTodo('p', 'after');
    expect(await a.listTodos('p')).toHaveLength(1);
  });

  it('is released when the process holding it is killed', async () => {
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', `
      const { DatabaseSync } = require('node:sqlite');
      globalThis.db = new DatabaseSync(process.argv[1]);
      globalThis.db.exec('BEGIN IMMEDIATE');
      console.log('held');
      setInterval(() => {}, 1000);`, path.join(root, '.devnotes/write.lock')], { stdio: ['ignore', 'pipe', 'inherit'] });
    await once(child.stdout, 'data');
    const add = a.addTodo('p', 'waited');
    const first = await Promise.race([add.then(() => 'added'), new Promise((r) => setTimeout(() => r('waiting'), 200))]);
    expect(first).toBe('waiting');
    child.kill('SIGKILL');
    await add;
    expect(await a.listTodos('p')).toHaveLength(1);
  });
});
