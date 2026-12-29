import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, writeFile, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Devnotes, SearchIndex, ConflictError, NotFoundError, watchNotes } from '../src/index.js';

let root: string;
let dn: Devnotes;
let clock: Date;
let seq: number;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'devnotes-'));
  clock = new Date(2026, 11, 16, 21, 40); // Dec 16 2026, 21:40 local
  seq = 0;
  dn = new Devnotes({ root, now: () => clock, newId: () => `ID${String(++seq).padStart(4, '0')}` });
  await dn.init();
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const read = (rel: string) => readFile(path.join(root, rel), 'utf8');

describe('projects', () => {
  it('creates a card with the default sections and lists it', async () => {
    const p = await dn.createProject({ name: 'Trail Monitor', path: '~/trail-monitor', what: 'Polls trail listings.' });
    expect(p.slug).toBe('trail-monitor');
    expect(p.sections['What it is']).toBe('Polls trail listings.');
    expect(Object.keys(p.sections)).toContain('Where you left off');
    const list = await dn.listProjects();
    expect(list.map((x) => x.name)).toEqual(['Trail Monitor']);
  });

  it('gives duplicate names their own slug', async () => {
    await dn.createProject({ name: 'BookNook' });
    expect((await dn.createProject({ name: 'BookNook' })).slug).toBe('booknook-2');
  });

  it('updates one section and keeps code blocks with ## lines intact', async () => {
    await dn.createProject({ name: 'Trails' });
    const run = '```bash\n## not a heading\npython trail_monitor.py\n```';
    await dn.updateProjectSection('trails', 'How to run', run);
    await dn.updateProjectSection('trails', 'Where you left off', 'Polling works.');
    const p = await dn.getProject('trails');
    expect(p.sections['How to run']).toBe(run);
    expect(p.sections['Where you left off']).toBe('Polling works.');
    expect(p.sections['not a heading']).toBeUndefined();
  });

  it('refuses a write made against an old version', async () => {
    const p = await dn.createProject({ name: 'Trails' });
    await dn.updateProjectSection('trails', 'What it is', 'v2');
    await expect(dn.updateProjectSection('trails', 'What it is', 'v3', { expectedVersion: p.version })).rejects.toBeInstanceOf(ConflictError);
    expect((await dn.getProject('trails')).sections['What it is']).toBe('v2');
  });

  it('notices an edit made in another editor', async () => {
    const p = await dn.createProject({ name: 'Trails' });
    await appendFile(path.join(root, p.file), '\nTyped in VS Code\n');
    await expect(dn.writeFile(p.file, 'overwrite', p.version)).rejects.toBeInstanceOf(ConflictError);
  });

  it('finds the project for a working folder, deepest match first', async () => {
    await dn.createProject({ name: 'Mono', path: '/code/mono' });
    await dn.createProject({ name: 'Web', path: '/code/mono/apps/web' });
    expect((await dn.findProjectForPath('/code/mono/apps/web/src'))?.slug).toBe('web');
    expect((await dn.findProjectForPath('/code/mono/packages'))?.slug).toBe('mono');
    expect(await dn.findProjectForPath('/elsewhere')).toBeNull();
  });

  it('rejects slugs that try to leave the folder', async () => {
    await expect(dn.getProject('../etc')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('notes', () => {
  it('adds, reads and updates a note', async () => {
    await dn.createProject({ name: 'Trails' });
    const n = await dn.addNote({ project: 'trails', title: 'Why polling', body: 'Free and fast enough.', tags: ['decision'], source: 'claude' });
    expect(n.file).toBe('projects/trails/notes/2026-12-16-why-polling.md');
    const again = await dn.getNote(n.meta.id);
    expect(again.body).toBe('Free and fast enough.');
    expect(again.meta.created).toBe(clock.toISOString());
    const upd = await dn.updateNote(n.meta.id, { body: 'Free, and 60s is fine.' }, again.version);
    expect(upd.body).toBe('Free, and 60s is fine.');
    await expect(dn.updateNote(n.meta.id, { body: 'stale' }, again.version)).rejects.toBeInstanceOf(ConflictError);
  });

  it('moves a note to another project, refusing a stale version', async () => {
    await dn.createProject({ name: 'Trails' });
    await dn.createProject({ name: 'BookNook' });
    const n = await dn.addNote({ project: 'trails', title: 'Webhooks', body: 'Retry 3 times.' });
    await expect(dn.moveNote(n.meta.id, 'booknook', 'stale')).rejects.toBeInstanceOf(ConflictError);
    const moved = await dn.moveNote(n.meta.id, 'booknook', n.version);
    expect(moved.file).toBe('projects/booknook/notes/2026-12-16-webhooks.md');
    expect(moved.meta).toMatchObject({ id: n.meta.id, project: 'booknook', title: 'Webhooks' });
    expect(moved.body).toBe('Retry 3 times.');
    expect(await dn.listNotes('trails')).toEqual([]);
    await expect(dn.moveNote(n.meta.id, 'nope')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('needs an existing project', async () => {
    await expect(dn.addNote({ project: 'nope', title: 't', body: 'b' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('front matter is YAML only', () => {
  const ran: string[] = [];
  const js = (from: string) => `---js\n{ a: globalThis.__ran.push(${JSON.stringify(from)}) }\n---\n`;
  beforeEach(async () => {
    ran.length = 0;
    (globalThis as any).__ran = ran;
    await dn.createProject({ name: 'P' });
  });
  afterEach(() => { delete (globalThis as any).__ran; });

  it('keeps a note body that opens with a --- block as plain text, and never runs it', async () => {
    for (const body of [`${js('add')}hello`, '---\ntitle: mine\n---\nhello', '---\nafter a rule']) {
      const n = await dn.addNote({ project: 'p', title: 'T', body });
      expect(n.body).toBe(body);
      expect(n.meta.title).toBe('T');
      expect((await dn.updateNote(n.meta.id, { body: `${body}!` })).body).toBe(`${body}!`);
      expect((await dn.updateNote(n.meta.id, { title: 'T2' })).body).toBe(`${body}!`);
    }
    expect(ran).toEqual([]);
  });

  it('skips files whose front matter names another language, without running or changing them', async () => {
    const ok = await dn.addNote({ project: 'p', title: 'Fine', body: 'findme' });
    const card = `${js('card')}## How to run\nx\n`;
    await writeFile(path.join(root, 'projects/p/project.md'), card);
    for (const [i, open] of ['---js', '--- js', '---JavaScript', '---\tjs', '---\rjs', '\uFEFF---js', '---coffee'].entries())
      await writeFile(path.join(root, `projects/p/notes/bad-${i}.md`), js(open).replace('---js', open) + 'body');
    await writeFile(path.join(root, 'projects/p/notes/crlf.md'), js('crlf').replaceAll('\n', '\r\n'));

    expect((await dn.listNotes('p')).map((n) => n.meta.id)).toEqual([ok.meta.id]);
    await expect(dn.getProject('p')).rejects.toThrow(/must be YAML/);
    await expect(dn.updateProjectSection('p', 'How to run', 'y')).rejects.toThrow(/must be YAML/);
    expect(await read('projects/p/project.md')).toBe(card);
    expect((await dn.searchDocsForFile(ok.file)).map((d) => d.id)).toEqual([ok.meta.id]);
    expect(await dn.searchDocsForFile('projects/p/notes/bad-0.md')).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('still reads hand-typed variants of a YAML fence', async () => {
    const n = await dn.addNote({ project: 'p', title: 'Mine', body: 'text' });
    const src = await read(n.file);
    for (const open of ['---yaml', '--- ', '\uFEFF---']) {
      await writeFile(path.join(root, n.file), src.replace('---', open));
      expect((await dn.getNote(n.meta.id)).body).toBe('text');
    }
  });
});

describe('links, todos and tasks', () => {
  beforeEach(async () => { await dn.createProject({ name: 'Trails' }); });

  it('stores links as readable markdown', async () => {
    await dn.addLink('trails', { title: 'Park trail status', url: 'https://trails.example.com', why: 'listings source' });
    expect(await read('projects/trails/links.md')).toBe(
      '# Links\n\n- [Park trail status](https://trails.example.com) — listings source <!-- id:ID0002 -->\n',
    );
    expect((await dn.listLinks('trails'))[0]).toMatchObject({ title: 'Park trail status', why: 'listings source' });
  });

  it('adopts lines typed by hand and keeps your prose', async () => {
    await dn.addTodo('trails', 'First');
    await appendFile(path.join(root, 'projects/trails/todos.md'), 'A note I wrote to myself\n- [ ] Typed in an editor\n');
    const todos = await dn.listTodos('trails');
    expect(todos.map((t) => t.text)).toEqual(['First', 'Typed in an editor']);
    const file = await read('projects/trails/todos.md');
    expect(file).toContain('A note I wrote to myself');
    expect(file).toMatch(/- \[ \] Typed in an editor <!-- id:ID\d+ -->/);
    // Ids are now stable across reads.
    expect((await dn.listTodos('trails'))[1]!.id).toBe(todos[1]!.id);
  });

  it('ticks todos', async () => {
    const t = await dn.addTodo('trails', 'Write README');
    await dn.setTodoDone(t.id);
    expect(await read('projects/trails/todos.md')).toContain('- [x] Write README');
    expect(await dn.listTodos('trails', { includeDone: false })).toEqual([]);
  });

  it('edits a link and a todo in place, keeping hand-typed lines and prose around them', async () => {
    const l = await dn.addLink('trails', { title: 'Portal', url: 'https://trails.example.com', why: 'listings' });
    await appendFile(path.join(root, 'projects/trails/links.md'), 'Some prose I wrote.\n- [Typed](https://typed.dev)\n');
    const edited = await dn.updateLink(l.id, { title: 'Trail status page', why: '' });
    expect(edited).toEqual({ id: l.id, project: 'trails', title: 'Trail status page', url: 'https://trails.example.com' });
    const links = await read('projects/trails/links.md');
    expect(links).toContain(`- [Trail status page](https://trails.example.com) <!-- id:${l.id} -->`);
    expect(links).toContain('Some prose I wrote.');
    expect(links).toMatch(/- \[Typed\]\(https:\/\/typed\.dev\) <!-- id:ID\d+ -->/);

    const t = await dn.addTodo('trails', 'Write README');
    await appendFile(path.join(root, 'projects/trails/todos.md'), '- [ ] Typed by hand\n');
    expect(await dn.updateTodo(t.id, { text: 'Write a README for future me' })).toMatchObject({ text: 'Write a README for future me', done: false });
    expect(await dn.updateTodo(t.id, { done: true })).toMatchObject({ text: 'Write a README for future me', done: true });
    const todos = await read('projects/trails/todos.md');
    expect(todos).toContain(`- [x] Write a README for future me <!-- id:${t.id} -->`);
    expect(todos).toMatch(/- \[ \] Typed by hand <!-- id:ID\d+ -->/);

    await expect(dn.updateLink(t.id, { title: 'x' })).rejects.toBeInstanceOf(NotFoundError);
    await expect(dn.updateTodo('NOPE', { done: true })).rejects.toBeInstanceOf(NotFoundError);
  });

  it('lists board columns from the headings, including empty and hand-added ones', async () => {
    expect(await dn.listColumns('trails')).toEqual(['Backlog', 'This week', 'In progress', 'Done']);
    await dn.addTask('trails', { title: 'x' });
    await appendFile(path.join(root, 'projects/trails/tasks.md'), '\n## Blocked\n');
    await dn.createProject({ name: 'Other' });
    await dn.addTask('other', { title: 'y', column: 'Review' });
    expect(await dn.listColumns('trails')).toEqual(['Backlog', 'This week', 'In progress', 'Done', 'Blocked']);
    expect(await dn.listColumns()).toEqual(['Backlog', 'This week', 'In progress', 'Done', 'Review', 'Blocked']);
  });

  it('runs a kanban board with columns as headings', async () => {
    const a = await dn.addTask('trails', { title: 'launchd job' });
    const b = await dn.addTask('trails', { title: 'Dedupe alerts', column: 'this week', due: '2026-12-18' });
    expect(a.column).toBe('Backlog');
    expect(b.column).toBe('This week');
    await dn.moveTask(a.id, 'In progress');
    await dn.moveTask(b.id, 'In progress', 0);
    const inProgress = await dn.listTasks({ column: 'In progress' });
    expect(inProgress.map((t) => t.title)).toEqual(['Dedupe alerts', 'launchd job']);
    expect(inProgress[0]!.due).toBe('2026-12-18');
    expect(await read('projects/trails/tasks.md')).toContain('## In progress\n- Dedupe alerts <!-- id:');
  });
});

describe('journal', () => {
  it('keeps one file per day, entries in time order', async () => {
    await dn.createProject({ name: 'BookNook' });
    await dn.addJournalEntry({ text: 'Webhook retries done.', project: 'booknook', source: 'session' });
    clock = new Date(2026, 11, 16, 9, 5);
    await dn.addJournalEntry({ text: 'Morning plan.' });
    expect(await read('journal/2026-12-16.md')).toBe(
      '# 2026-12-16\n\n## 09:05 · general · you <!-- id:ID0003 -->\nMorning plan.\n\n## 21:40 · booknook · session <!-- id:ID0002 -->\nWebhook retries done.\n',
    );
    const entries = await dn.getJournal({ from: '2026-12-16', to: '2026-12-16', project: 'booknook' });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ date: '2026-12-16', time: '21:40', source: 'session' });
  });
});

describe('trash', () => {
  beforeEach(async () => { await dn.createProject({ name: 'Trails' }); });

  it('moves a note to the trash and restores it', async () => {
    const n = await dn.addNote({ project: 'trails', title: 'Gotcha', body: 'Selector broke.' });
    const rec = await dn.trash(n.meta.id);
    expect(await dn.listNotes('trails')).toEqual([]);
    expect((await dn.listTrash())[0]!.label).toBe('Gotcha');
    await dn.restore(rec.trashId);
    expect((await dn.getNote(n.meta.id)).body).toBe('Selector broke.');
    expect(await dn.listTrash()).toEqual([]);
  });

  it('trashes and restores a task into its column', async () => {
    const t = await dn.addTask('trails', { title: 'Card', column: 'This week' });
    const rec = await dn.trash(t.id);
    expect(await dn.listTasks()).toEqual([]);
    await dn.restore(rec.trashId);
    expect((await dn.listTasks())[0]).toMatchObject({ id: t.id, column: 'This week' });
  });

  it('trashes and restores a journal entry', async () => {
    const e = await dn.addJournalEntry({ text: 'Oops', project: 'trails' });
    const rec = await dn.trash(e.id);
    expect(await dn.getJournal()).toEqual([]);
    await dn.restore(rec.trashId);
    expect((await dn.getJournal())[0]!.text).toBe('Oops');
  });

  it('purges only what is older than 30 days', async () => {
    const a = await dn.addTodo('trails', 'old');
    await dn.trash(a.id);
    clock = new Date(2027, 0, 20);
    const b = await dn.addTodo('trails', 'new');
    await dn.trash(b.id);
    expect(await dn.purgeTrash(30)).toBe(1);
    expect((await dn.listTrash()).map((r) => r.label)).toEqual(['new']);
  });

  it('says so when nothing matches', async () => {
    await expect(dn.trash('missing')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('tool state and logs', () => {
  it('keeps JSON state and an append-only log in .devnotes/', async () => {
    expect(await dn.readState('summaries', {})).toEqual({});
    await dn.updateState<Record<string, number>>('summaries', {}, (s) => ({ ...s, a: 3 }));
    expect(await dn.updateState<Record<string, number>>('summaries', {}, (s) => ({ ...s, b: 5 }))).toEqual({ a: 3, b: 5 });
    expect(await dn.readState('summaries', {})).toEqual({ a: 3, b: 5 });
    await dn.appendLog('hooks', 'one');
    await dn.appendLog('hooks', 'two\nlines');
    const t = clock.toISOString();
    expect(await read('.devnotes/hooks.log')).toBe(`${t} one\n${t} two lines\n`);
    await expect(dn.readState('../escape', {})).rejects.toThrow(/Bad state name/);
    expect(await dn.allFiles()).toEqual([]);
  });
});

describe('search index', () => {
  it('finds notes, links, tasks and journal entries, and follows edits', async () => {
    await dn.createProject({ name: 'Trail Monitor', what: 'Polls listings every 60 seconds.' });
    await dn.addNote({ project: 'trail-monitor', title: 'Selector broke', body: 'Read the selector from config.json.' });
    await dn.addLink('trail-monitor', { title: 'Trail status page', url: 'https://trails.example.com' });
    await dn.addTask('trail-monitor', { title: 'Configure launchd plist' });
    await dn.addJournalEntry({ text: 'The plist path was wrong.', project: 'trail-monitor', source: 'session' });

    const idx = new SearchIndex(dn, ':memory:');
    expect(await idx.rebuild()).toBe(5);
    expect(idx.search('selec')[0]).toMatchObject({ kind: 'note', title: 'Selector broke' });
    expect(idx.search('plist').map((h) => h.kind).sort()).toEqual(['journal', 'task']);
    expect(idx.search('status', { kinds: ['link'] })).toHaveLength(1);
    expect(idx.search('a "b* OR c')).toBeInstanceOf(Array); // operators are just text

    const t = await dn.addTodo('trail-monitor', 'Rotate the app password');
    await idx.reindexFile('projects/trail-monitor/todos.md');
    expect(idx.search('rotate')[0]!.id).toBe(t.id);
    idx.close();
  });
});

describe('watcher', () => {
  it('reports markdown edits and ignores temp files and the trash', async () => {
    await dn.createProject({ name: 'Trails' });
    const seen: string[] = [];
    const stop = watchNotes(dn, (e) => seen.push(`${e.type}:${e.rel}`));
    await new Promise((r) => setTimeout(r, 300));
    await writeFile(path.join(root, 'projects/trails/todos.md'), '- [ ] by hand\n');
    await writeFile(path.join(root, '.trash/x.md'), 'ignored');
    await new Promise((r) => setTimeout(r, 800));
    await stop();
    expect(seen).toContain('add:projects/trails/todos.md');
    expect(seen.some((s) => s.includes('.trash'))).toBe(false);
  });
});

describe('credentials (metadata only)', () => {
  beforeEach(async () => { await dn.createProject({ name: 'Trails' }); });

  it('adds, edits with a version check, and refuses a value field or a clash of env names', async () => {
    const c = await dn.addCredential({ name: 'Stripe secret key', project: 'trails', type: 'api-key', env: 'STRIPE_SECRET_KEY', rotateDays: 90 });
    expect(c).toMatchObject({ name: 'Stripe secret key', project: 'trails', type: 'api-key', env: 'STRIPE_SECRET_KEY' });
    expect(c.valueSetAt).toBeUndefined();

    // A value can't sneak into .vault.json.
    await expect(dn.addCredential({ name: 'x', project: 'trails', value: 'hunter2' } as never)).rejects.toThrow();
    await expect(dn.updateCredential(c.id, { value: 'hunter2' } as never)).rejects.toThrow();
    await expect(dn.addCredential({ name: 'Dup', project: 'trails', env: 'STRIPE_SECRET_KEY' })).rejects.toThrow(/already used/);
    await expect(dn.addCredential({ name: 'Bad env', project: 'trails', env: 'stripe-key' })).rejects.toThrow();
    await expect(dn.addCredential({ name: 'No project', project: 'nope' })).rejects.toThrow(/No project/);

    const edited = await dn.updateCredential(c.id, { username: 'ops@example.test', rotateDays: undefined }, c.version);
    expect(edited.username).toBe('ops@example.test');
    expect(edited.rotateDays).toBe(90);
    await expect(dn.updateCredential(c.id, { name: 'Stale' }, c.version)).rejects.toBeInstanceOf(ConflictError);
    expect((await dn.updateCredential(c.id, { username: '' })).username).toBeUndefined();

    const raw = await readFile(path.join(root, '.vault.json'), 'utf8');
    expect(JSON.parse(raw).credentials).toHaveLength(1);
    expect(raw).not.toContain('hunter2');
  });

  it('records use without breaking an open edit, and keeps an access log per credential', async () => {
    const c = await dn.addCredential({ name: 'SMTP', project: 'trails', env: 'SMTP_PASS' });
    await dn.noteCredentialAccess([c.id], { action: 'value set', by: 'you' });
    await dn.noteCredentialAccess([c.id], { action: 'ran', by: 'claude', detail: 'python monitor.py' });
    const now = await dn.getCredential(c.id);
    expect(now.valueSetAt).toBeTruthy();
    expect(now.lastUsed).toBeTruthy();
    expect((await dn.updateCredential(c.id, { name: 'SMTP pass' }, now.version)).name).toBe('SMTP pass');
    const log = await dn.credentialLog(c.id);
    expect(log.map((e) => [e.action, e.by, e.detail])).toEqual([['ran', 'claude', 'python monitor.py'], ['value set', 'you', undefined]]);
  });

  it('trashes and restores a credential; purging hands it to the caller (to delete the Keychain value)', async () => {
    const c = await dn.addCredential({ name: 'DB', project: 'trails', env: 'DATABASE_URL' });
    await expect(dn.trash(c.id)).rejects.toBeInstanceOf(NotFoundError); // the generic (MCP) delete can't reach credentials
    const rec = await dn.trashCredential(c.id);
    expect(rec).toMatchObject({ kind: 'credential', label: 'DB', section: 'trails' });
    expect(await dn.listCredentials()).toEqual([]);
    await dn.restore(rec.trashId);
    expect((await dn.listCredentials()).map((x) => x.name)).toEqual(['DB']);

    await dn.trashCredential(c.id);
    const seen: string[] = [];
    let fail = true;
    const onPurge = async (r: { kind: string; raw?: string }) => {
      if (fail) throw new Error('keychain busy');
      seen.push(JSON.parse(r.raw!).id);
    };
    expect(await dn.purgeTrash(-1, onPurge)).toBe(0); // the hook failed: the record stays
    expect(await dn.listTrash()).toHaveLength(1);
    fail = false;
    expect(await dn.purgeTrash(-1, onPurge)).toBe(1);
    expect(seen).toEqual([c.id]);
  });
});

describe('hand-typed front matter', () => {
  const swap = async (rel: string, f: (s: string) => string) => writeFile(path.join(root, rel), f(await read(rel)));

  it('keeps unknown fields, comments, order and date styles through every kind of save', async () => {
    await dn.createProject({ name: 'P', path: '~/p', tags: ['a'] });
    await dn.createProject({ name: 'Q' });
    const extra = '# my own fields\naliases:\n  - foo   # short name\n  - bar\ndue: 2026-01-02\nnested: { x: 1 }\n';
    const n = await dn.addNote({ project: 'p', title: 'T', body: 'text', tags: ['one', 'two'] });
    for (const rel of [n.file, 'projects/p/project.md']) await swap(rel, (s) => s.replace('---\n', `---\n${extra}`));
    await swap('projects/p/project.md', (s) => s.replace('status: active', 'status: active  # active | paused | done'));

    await dn.updateNote(n.meta.id, { body: 'new text', title: 'T: 2', tags: ['three'] });
    const moved = await dn.moveNote(n.meta.id, 'q');
    expect(moved).toMatchObject({ body: 'new text', meta: { title: 'T: 2', tags: ['three'], project: 'q' } });
    const note = await read(moved.file);
    expect(note.startsWith(`---\n${extra}`)).toBe(true);
    expect(note).not.toMatch(/- one|- two/);

    await dn.updateProjectSection('p', 'How to run', 'npm start');
    expect(await read('projects/p/project.md')).toContain('status: active  # active | paused | done');
    const p = await dn.updateProjectMeta('p', { status: 'paused', tags: [] });
    expect(p.meta).toMatchObject({ status: 'paused', tags: [], path: '~/p' });
    expect((await read('projects/p/project.md')).startsWith(`---\n${extra}`)).toBe(true);
    expect((await dn.updateProjectMeta('p', { path: undefined } as any)).meta.path).toBeUndefined();
  });

  it('falls back to rewriting YAML it cannot edit by line, still without losing a field', async () => {
    await dn.createProject({ name: 'P' });
    const n = await dn.addNote({ project: 'p', title: 'T', body: 'text' });
    const m = n.meta;
    await writeFile(path.join(root, n.file), `---\r\n{ id: ${m.id}, type: note, project: p, title: T, created: '${m.created}', updated: '${m.updated}', mine: yes please }\r\n---\r\ntext\r\n`);
    await dn.updateNote(m.id, { title: 'T2' });
    expect(await read(n.file)).toContain('mine: yes please');
    expect((await dn.getNote(m.id)).meta.title).toBe('T2');
    const crlf = (await read(n.file)).replace(/\n/g, '\r\n');
    await writeFile(path.join(root, n.file), crlf);
    expect(await dn.updateNote(m.id, { title: 'T3', body: 'more' })).toMatchObject({ body: 'more', meta: { title: 'T3' } });
    expect(await read(n.file)).toContain('mine: yes please');
  });

  it('changes the copy of a twice-typed section that is shown, not the other one', async () => {
    await dn.createProject({ name: 'P' });
    await appendFile(path.join(root, 'projects/p/project.md'), '\n## Ports\nfirst\n\n## Ports\nsecond\n');
    expect((await dn.getProject('p')).sections['Ports']).toBe('second');
    expect((await dn.updateProjectSection('p', 'Ports', 'third')).sections['Ports']).toBe('third');
    expect(await read('projects/p/project.md')).toContain('## Ports\nfirst\n');
  });
});

describe('replaced text (keepReplaced)', () => {
  beforeEach(async () => { await dn.createProject({ name: 'P' }); });

  it('goes to the trash, and restoring swaps the two versions', async () => {
    const n = await dn.addNote({ project: 'p', title: 'Plan', body: 'by hand', tags: ['mine'] });
    await dn.updateNote(n.meta.id, { title: 'Wiped', body: '', tags: [] }, undefined, { keepReplaced: true });
    const [rec] = await dn.listTrash();
    expect(rec).toMatchObject({ kind: 'version', label: 'Plan: by hand', from: n.file });
    await dn.addNote({ project: 'p', title: 'Other', body: 'x' });
    await dn.restore(rec!.trashId);
    expect(await dn.getNote(n.meta.id)).toMatchObject({ body: 'by hand', meta: { title: 'Plan', tags: ['mine'] } });
    expect((await dn.listTrash()).map((r) => r.label)).toEqual(['Wiped']);

    await dn.updateProjectSection('p', 'How to run', 'npm start');
    await dn.updateProjectSection('p', 'how to run', 'make', { keepReplaced: true });
    const sec = (await dn.listTrash()).find((r) => r.section)!;
    expect(sec).toMatchObject({ kind: 'version', section: 'How to run', label: 'npm start' });
    await dn.restore(sec.trashId);
    expect((await dn.getProject('p')).sections['How to run']).toBe('npm start');
    expect((await dn.listTrash()).find((r) => r.section)!.raw).toBe('make');
  });

  it('is not recorded when nothing is dropped or the save is refused', async () => {
    const n = await dn.addNote({ project: 'p', title: 'T', body: 'one' });
    await dn.updateNote(n.meta.id, { body: 'one\ntwo' }, undefined, { keepReplaced: true });
    await dn.updateProjectSection('p', 'How to run', 'x', { keepReplaced: true });
    await dn.updateProjectSection('p', 'How to run', 'y', { keepReplaced: true, mode: 'append' });
    await expect(dn.updateNote(n.meta.id, { body: '' }, 'stale', { keepReplaced: true })).rejects.toThrow(ConflictError);
    expect(await dn.listTrash()).toEqual([]);
  });
});
