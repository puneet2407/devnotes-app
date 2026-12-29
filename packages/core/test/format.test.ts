// What a Devnotes does with a notes folder written by a newer one: read it, never change it.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Devnotes, FORMAT, FormatError } from '../src/index.js';

let root: string;
let dn: Devnotes;
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'devnotes-format-')); dn = new Devnotes({ root }); });
afterEach(() => rm(root, { recursive: true, force: true }));

const formatFile = () => path.join(root, 'devnotes.json');
/** Every file and its bytes, except the lock and logs, which say nothing about the notes. */
async function snapshot() {
  const out: Record<string, string> = {};
  for (const e of await readdir(root, { recursive: true, withFileTypes: true })) {
    const f = path.join(e.parentPath, e.name);
    if (e.isFile() && !/write\.lock|\.log$/.test(f)) out[path.relative(root, f)] = await readFile(f, 'utf8');
  }
  return out;
}

describe('folder format', () => {
  it('is written once, by whoever comes first', async () => {
    await Promise.all([dn.init(), new Devnotes({ root }).init(), new Devnotes({ root }).init()]);
    expect(JSON.parse(await readFile(formatFile(), 'utf8'))).toEqual({ format: FORMAT });
    await writeFile(formatFile(), '{ "format": 1, "mine": true }');
    await dn.init();
    expect(await readFile(formatFile(), 'utf8')).toBe('{ "format": 1, "mine": true }');
  });

  it('counts a folder from before devnotes.json as format 1, and adds the file', async () => {
    await dn.init();
    await rm(formatFile());
    const p = await dn.createProject({ name: 'Old' });
    expect(await dn.formatProblem()).toBeNull();
    await dn.init();
    expect(JSON.parse(await readFile(formatFile(), 'utf8'))).toEqual({ format: 1 });
    expect((await dn.getProject(p.slug)).version).toBe(p.version);
  });

  it.each([['newer', `{"format": ${FORMAT + 1}}`, /newer Devnotes \(format 2; this one knows 1\).*Update Devnotes/], ['damaged', '{"format": ', /devnotes\.json is damaged/], ['of another shape', '[]', /damaged/]])(
    'refuses every kind of write to a %s folder, and changes nothing', async (_name, content, message) => {
      await dn.init();
      const { slug } = await dn.createProject({ name: 'Trails' });
      const note = await dn.addNote({ project: slug, title: 'Why', body: 'Because.' });
      const todo = await dn.addTodo(slug, 'one');
      const link = await dn.addLink(slug, { title: 't', url: 'https://x.test' });
      const task = await dn.addTask(slug, { title: 'card' });
      const cred = await dn.addCredential({ name: 'Key', project: slug });
      const gone = await dn.trash((await dn.addTodo(slug, 'two')).id);
      await writeFile(formatFile(), content); // as if another process had converted it while this one was running
      const before = await snapshot();

      const writes: Record<string, () => Promise<unknown>> = {
        createProject: () => dn.createProject({ name: 'New' }),
        updateProjectSection: () => dn.updateProjectSection(slug, 'How to run', 'x'),
        updateProjectMeta: () => dn.updateProjectMeta(slug, { status: 'done' }),
        addNote: () => dn.addNote({ project: slug, title: 'n', body: 'b' }),
        updateNote: () => dn.updateNote(note.meta.id, { body: 'x' }),
        addLink: () => dn.addLink(slug, { title: 'a', url: 'https://y.test' }),
        updateLink: () => dn.updateLink(link.id, { title: 'b' }),
        addTodo: () => dn.addTodo(slug, 'x'),
        setTodoDone: () => dn.setTodoDone(todo.id),
        addTask: () => dn.addTask(slug, { title: 'x' }),
        moveTask: () => dn.moveTask(task.id, 'Done'),
        addJournalEntry: () => dn.addJournalEntry({ text: 'x' }),
        writeFile: () => dn.writeFile('journal/2026-01-01.md', 'x', null),
        trashNote: () => dn.trash(note.meta.id),
        trashItem: () => dn.trash(todo.id),
        restore: () => dn.restore(gone.trashId),
        purge: () => dn.purgeTrash(-1),
        addCredential: () => dn.addCredential({ name: 'x', project: slug }),
        updateCredential: () => dn.updateCredential(cred.id, { name: 'y' }),
        trashCredential: () => dn.trashCredential(cred.id),
        noteCredentialAccess: () => dn.noteCredentialAccess([cred.id], { action: 'ran', by: 'claude' }),
        updateSettings: () => dn.updateSettings({ sessionSummaries: true }),
      };
      for (const [name, write] of Object.entries(writes)) {
        const e = await write().then(() => null, (x) => x);
        expect(e, name).toBeInstanceOf(FormatError);
        expect(e.message, name).toMatch(message);
      }
      await dn.init();
      expect(await snapshot()).toEqual(before);

      // Reading goes on, and so do logs.
      expect((await dn.getNote(note.meta.id)).body).toContain('Because.');
      expect(await dn.listTodos(slug)).toHaveLength(1);
      await dn.appendLog('hooks', 'still here');
      expect(await readFile(path.join(root, '.devnotes/hooks.log'), 'utf8')).toContain('still here');

      await writeFile(formatFile(), '{"format": 1}');
      await dn.addTodo(slug, 'works again');
    });

  it('leaves a newer folder that lacks something as it is', async () => {
    await writeFile(formatFile(), '{"format": 2}');
    await dn.init();
    expect(await readdir(root)).toEqual(['devnotes.json']);
  });
});
