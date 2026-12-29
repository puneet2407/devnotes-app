import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, appendFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { Devnotes, SearchIndex, VERSION } from '@devnotes/core';
import { fakeKeychain } from '@devnotes/keychain';
import { createApp, splitEntry, WRITE_HEADER, type DashboardApp } from '../src/app.js';

let root: string;
let dn: Devnotes;
let index: SearchIndex;
let dash: DashboardApp;
let app: FastifyInstance;
let seq: number;
let clock: Date;
let kc: ReturnType<typeof fakeKeychain>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'devnotes-server-'));
  seq = 0;
  clock = new Date(2026, 11, 16, 21, 40);
  dn = new Devnotes({ root, now: () => clock, newId: () => `ID${String(++seq).padStart(4, '0')}` });
  await dn.init();
  index = new SearchIndex(dn, ':memory:');
  await index.rebuild();
  kc = fakeKeychain();
  dash = createApp({ dn, index, keychain: kc, clipboardSeconds: 0.05 });
  app = dash.app;
});
afterEach(async () => {
  await app.close();
  index.close();
  await rm(root, { recursive: true, force: true });
});

/** Same-origin request from the dashboard: local Host, and the write header on writes. */
async function req(method: InjectOptions['method'], url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await app.inject({
    method, url, headers: { host: '127.0.0.1:7337', ...(method !== 'GET' ? { [WRITE_HEADER]: '1' } : {}), ...headers },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: res.body ? res.json() : undefined };
}

const seed = async () => {
  const r = await req('POST', '/api/projects', { name: 'Trail Monitor', path: '~/trail-monitor', what: 'Polls listings.' });
  expect(r.status).toBe(201);
  return r.body;
};

describe('local-only guards', () => {
  it('refuses a foreign Host (DNS rebinding) and a foreign Origin', async () => {
    expect((await req('GET', '/api/projects', undefined, { host: 'evil.example:7337' })).status).toBe(403);
    expect((await req('GET', '/api/projects', undefined, { host: 'localhost:7337' })).status).toBe(200);
    expect((await req('GET', '/api/projects', undefined, { host: '[::1]:7337' })).status).toBe(200);
    expect((await req('POST', '/api/projects', { name: 'X' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await req('POST', '/api/projects', { name: 'X' }, { origin: 'http://localhost:5173' })).status).toBe(201);
  });

  it('refuses writes without the dashboard header (cross-site form posts)', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/projects', headers: { host: '127.0.0.1' }, payload: { name: 'X' } });
    expect(res.statusCode).toBe(403);
    expect(await dn.listProjects()).toEqual([]);
  });
});

describe('projects', () => {
  it('creates, lists and loads the project home in one request', async () => {
    const p = await seed();
    expect(p).toMatchObject({ slug: 'trail-monitor', status: 'active', path: '~/trail-monitor' });
    await dn.addLink(p.slug, { title: 'Portal', url: 'https://trails.example.com' });
    await dn.addTodo(p.slug, 'launchd job');
    await dn.addTask(p.slug, { title: 'Dedupe', column: 'This week' });
    await dn.addNote({ project: p.slug, title: 'Why polling', body: '## Reason\nIt is **free**.' });
    await dn.addJournalEntry({ project: p.slug, text: 'Polling works.' });

    expect((await req('GET', '/api/projects')).body.map((x: any) => x.slug)).toEqual(['trail-monitor']);
    const { body: home } = await req('GET', '/api/projects/trail-monitor');
    expect(home.project.sections['What it is']).toBe('Polls listings.');
    expect(home.links).toHaveLength(1);
    expect(home.todos).toHaveLength(1);
    expect(home.tasks[0]).toMatchObject({ title: 'Dedupe', column: 'This week' });
    expect(home.notes[0]).toMatchObject({ title: 'Why polling', snippet: 'Reason It is free.' });
    expect(home.notes[0].body).toBeUndefined();
    expect(home.journal[0].text).toBe('Polling works.');
  });

  it('edits a section and the status, with version checks', async () => {
    const p = await seed();
    const s = await req('PUT', `/api/projects/${p.slug}/sections`, { heading: 'Where you left off', text: 'Next: launchd.', expectedVersion: p.version });
    expect(s.status).toBe(200);
    expect(s.body.sections['Where you left off']).toBe('Next: launchd.');

    const stale = await req('PUT', `/api/projects/${p.slug}/sections`, { heading: 'What it is', text: 'Overwrite', expectedVersion: p.version });
    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({ code: 'CONFLICT', error: 'Changed since you opened it', current: s.body.version });

    const st = await req('PATCH', `/api/projects/${p.slug}`, { status: 'paused', expectedVersion: s.body.version });
    expect(st.body.status).toBe('paused');
    expect((await req('PATCH', `/api/projects/${p.slug}`, { status: 'archived' })).status).toBe(400);
  });

  it('answers 404 for unknown projects and 400 for bad input', async () => {
    expect(await req('GET', '/api/projects/nope')).toMatchObject({ status: 404, body: { error: 'No project "nope"' } });
    expect((await req('GET', '/api/projects/..%2Fetc')).status).toBe(404);
    expect((await req('POST', '/api/projects', { name: '' })).status).toBe(400);
    expect((await req('GET', '/api/notes?project=nope')).status).toBe(404);
  });
});

describe('links and todos', () => {
  it('adds, edits, ticks and trashes', async () => {
    const p = await seed();
    const l = await req('POST', `/api/projects/${p.slug}/links`, { title: 'Portal', url: 'https://trails.example.com', why: 'listings' });
    expect(l.status).toBe(201);
    expect((await req('PATCH', `/api/links/${l.body.id}`, { title: 'Trail status page', why: '' })).body)
      .toEqual({ id: l.body.id, project: p.slug, title: 'Trail status page', url: 'https://trails.example.com' });
    expect((await req('POST', `/api/projects/${p.slug}/links`, { title: 'x', url: 'nope' })).status).toBe(400);

    const t = await req('POST', `/api/projects/${p.slug}/todos`, { text: 'Write README' });
    expect((await req('PATCH', `/api/todos/${t.body.id}`, { done: true })).body).toMatchObject({ done: true, text: 'Write README' });
    expect((await req('PATCH', `/api/todos/${t.body.id}`, { text: 'Write a README' })).body).toMatchObject({ done: true, text: 'Write a README' });

    const trashed = await req('DELETE', `/api/items/${l.body.id}`);
    expect(trashed.body).toMatchObject({ kind: 'item', label: expect.stringContaining('Trail status page') });
    expect((await req('GET', `/api/projects/${p.slug}`)).body.links).toEqual([]);
    expect((await req('POST', `/api/trash/${trashed.body.trashId}/restore`)).status).toBe(200);
    expect((await req('GET', `/api/projects/${p.slug}`)).body.links.map((x: any) => x.title)).toEqual(['Trail status page']);
    expect((await req('POST', '/api/trash/NOPE/restore')).status).toBe(404);
    expect((await req('DELETE', '/api/items/NOPE')).status).toBe(404);
    expect((await req('PATCH', '/api/todos/NOPE', { done: true })).status).toBe(404);
  });
});

describe('notes', () => {
  it('creates as you, edits with a version, and moves between projects', async () => {
    const p = await seed();
    await req('POST', '/api/projects', { name: 'BookNook' });
    const n = await req('POST', '/api/notes', { project: p.slug, title: 'Webhooks', body: 'Retry.', tags: ['how-to'] });
    expect(n.status).toBe(201);
    expect(n.body).toMatchObject({ source: 'you', body: 'Retry.', file: 'projects/trail-monitor/notes/2026-12-16-webhooks.md' });

    const up = await req('PUT', `/api/notes/${n.body.id}`, { body: 'Retry 3 times.', project: 'booknook', expectedVersion: n.body.version });
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ project: 'booknook', body: 'Retry 3 times.', title: 'Webhooks', tags: ['how-to'] });
    expect((await req('GET', '/api/notes?project=booknook')).body.map((x: any) => x.id)).toEqual([n.body.id]);
    expect((await req('GET', `/api/projects/${p.slug}`)).body.notes).toEqual([]);
  });

  it('refuses a stale save after an edit made in another editor, and keeps that edit', async () => {
    const p = await seed();
    const n = (await req('POST', '/api/notes', { project: p.slug, title: 'Gotcha', body: 'Original.' })).body;
    await appendFile(path.join(root, n.file), '\nTyped in VS Code.\n');
    const r = await req('PUT', `/api/notes/${n.id}`, { body: 'Dashboard text', expectedVersion: n.version });
    expect(r.status).toBe(409);
    expect(r.body.current).toMatch(/^[0-9a-f]{64}$/);
    expect((await req('GET', `/api/notes/${n.id}`)).body.body).toContain('Typed in VS Code.');

    // "Keep mine": save again against the version the conflict reported.
    const keep = await req('PUT', `/api/notes/${n.id}`, { body: 'Dashboard text', expectedVersion: r.body.current });
    expect(keep.body.body).toBe('Dashboard text');
  });

  it('says which version it is, and refuses to change a folder from a newer Devnotes with a message for the page', async () => {
    expect((await req('GET', '/api/health')).body).toEqual({ ok: true, root: dn.root, version: VERSION, readOnly: null });
    const p = await dn.createProject({ name: 'Mine' });
    await dn.updateSettings({ credentials: true });
    const c = await dn.addCredential({ name: 'Key', project: p.slug });
    await writeFile(path.join(dn.root, 'devnotes.json'), '{"format": 2}');
    expect((await req('GET', '/api/health')).body.readOnly).toMatch(/newer Devnotes/);
    expect((await req('GET', `/api/projects/${p.slug}`)).status).toBe(200);
    const r = await req('POST', `/api/projects/${p.slug}/todos`, { text: 'x' });
    expect(r.status).toBe(423); // not 409: this is not the "changed since you opened it" banner
    expect(r.body.error).toMatch(/Update Devnotes/);
    // The Keychain is not touched for something that could not be recorded.
    expect((await req('PUT', `/api/credentials/${c.id}/value`, { value: 'x' })).status).toBe(423);
    await writeFile(path.join(dn.root, 'devnotes.json'), '{"format": 1}');
    expect((await req('GET', '/api/credentials')).body[0].hasValue).toBe(false);
  });

  it('keeps session summaries off until the page turns them on, and accepts nothing else as a setting', async () => {
    expect((await req('GET', '/api/settings')).body).toEqual({ sessionSummaries: false, credentials: false });
    expect((await req('PUT', '/api/settings', { sessionSummaries: true })).body).toEqual({ sessionSummaries: true, credentials: false });
    expect((await dn.getSettings()).sessionSummaries).toBe(true);
    expect((await req('PUT', '/api/settings', { sessionSummaries: 'yes' })).status).toBe(400);
    expect((await req('PUT', '/api/settings', { sessionSummaries: false, other: 1 })).status).toBe(400);
    expect((await req('PUT', '/api/settings', { sessionSummaries: false, credentials: true })).status).toBe(400);
  });

  it('tells the browser to load nothing from anywhere else', async () => {
    for (const url of ['/api/health', '/api/nope']) {
      const { headers } = await app.inject({ url, headers: { host: 'localhost' } });
      expect(headers['content-security-policy']).toContain("default-src 'self'");
      expect(headers['content-security-policy']).not.toMatch(/https?:|\*/);
      expect(headers['referrer-policy']).toBe('no-referrer');
    }
  });

  it('puts the overwritten version in the trash only when asked ("Keep mine")', async () => {
    const p = await dn.createProject({ name: 'Keep' });
    const n = await dn.addNote({ project: p.slug, title: 'T', body: 'theirs' });
    const url = `/api/notes/${n.meta.id}`;
    await req('PUT', url, { body: 'mine', keepReplaced: true });
    await req('PUT', url, { body: 'an ordinary save' });
    await req('PUT', `/api/projects/${p.slug}/sections`, { heading: 'How to run', text: 'theirs' });
    await req('PUT', `/api/projects/${p.slug}/sections`, { heading: 'How to run', text: 'mine', keepReplaced: true });
    const trash = (await req('GET', '/api/trash')).body;
    expect(trash.map((r: any) => [r.kind, r.label]).sort()).toEqual([['version', 'T: theirs'], ['version', 'theirs']]);
  });

  it('answers 404 for unknown notes', async () => {
    expect((await req('GET', '/api/notes/NOPE')).status).toBe(404);
    expect((await req('PUT', '/api/notes/NOPE', { body: 'x' })).status).toBe(404);
  });
});

describe('search', () => {
  it('finds what the dashboard just wrote, filtered by project', async () => {
    const p = await seed();
    await req('POST', '/api/projects', { name: 'BookNook' });
    await req('POST', '/api/notes', { project: p.slug, title: 'Selector broke', body: 'The listing page changed.' });
    await req('POST', '/api/projects/booknook/todos', { text: 'Fix listing export' });
    const all = (await req('GET', '/api/search?q=listing')).body;
    expect(all.map((h: any) => h.kind).sort()).toEqual(['note', 'project', 'todo']);
    expect(all[0].path).toBeUndefined();
    expect((await req('GET', '/api/search?q=listing&project=booknook')).body.map((h: any) => h.kind)).toEqual(['todo']);
    expect((await req('GET', '/api/search?q=')).body).toEqual([]);
  });
});

describe('live refresh', () => {
  it('streams change events to open pages', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const ctrl = new AbortController();
    const res = await fetch(`${address}/api/events`, { signal: ctrl.signal });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = dec.decode((await reader.read()).value);
    expect(text).toContain('retry:');
    dash.broadcast({ type: 'change', rel: 'projects/x/project.md' });
    while (!text.includes('data:')) text += dec.decode((await reader.read()).value);
    expect(text).toContain('data: {"type":"change","rel":"projects/x/project.md"}');
    ctrl.abort();
  });

  it('shuts down promptly while a page is still listening, and ends its stream', async () => {
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const res = await fetch(`${address}/api/events`);
    const reader = res.body!.getReader();
    await reader.read(); // the stream is open
    const closed = app.close().then(() => 'closed');
    const timeout = new Promise((r) => setTimeout(() => r('still waiting'), 2000));
    expect(await Promise.race([closed, timeout])).toBe('closed');
    let done = false;
    while (!done) done = (await reader.read()).done;
  });
});

describe('board', () => {
  it('lists columns (empty ones too), adds cards and moves them with a position', async () => {
    const p = await seed();
    let r = await req('GET', '/api/board');
    expect(r.body).toEqual({ columns: ['Backlog', 'This week', 'In progress', 'Done'], tasks: [] });

    const a = (await req('POST', `/api/projects/${p.slug}/tasks`, { title: 'Retry on 429' })).body;
    const b = (await req('POST', `/api/projects/${p.slug}/tasks`, { title: 'Selector fix', column: 'In progress', due: '2026-12-20' })).body;
    expect(a.column).toBe('Backlog');
    expect(b).toMatchObject({ column: 'In progress', due: '2026-12-20' });

    r = await req('PATCH', `/api/tasks/${a.id}`, { column: 'In progress', position: 0 });
    expect(r.body.column).toBe('In progress');
    r = await req('GET', `/api/board?project=${p.slug}`);
    expect(r.body.tasks.map((t: { title: string }) => t.title)).toEqual(['Retry on 429', 'Selector fix']);
    expect(r.body.columns).toEqual(['Backlog', 'This week', 'In progress', 'Done']);

    expect((await req('PATCH', `/api/tasks/${a.id}`, { column: '' })).status).toBe(400);
    expect((await req('PATCH', '/api/tasks/NOPE', { column: 'Done' })).status).toBe(404);
    expect((await req('POST', '/api/projects/nope/tasks', { title: 'x' })).status).toBe(404);
  });
});

describe('journal', () => {
  it('splits "- [ ]" lines into todos and journals the rest as you', () => {
    expect(splitEntry('Fixed the selector.\n- [ ] add retry\n  * [ ] log 429s\n- [x] done already')).toEqual({
      entry: 'Fixed the selector.\n- [x] done already', todos: ['add retry', 'log 429s'],
    });
  });

  it('saves today\'s entry, makes todos and reads a date range', async () => {
    const p = await seed();
    let r = await req('POST', '/api/journal', { text: 'Fixed the selector.\n- [ ] add retry', project: p.slug });
    expect(r.status).toBe(201);
    expect(r.body.entry).toMatchObject({ date: '2026-12-16', time: '21:40', project: p.slug, source: 'you', text: 'Fixed the selector.' });
    expect(r.body.todos.map((t: { text: string }) => t.text)).toEqual(['add retry']);
    expect((await dn.listTodos(p.slug)).map((t) => t.text)).toEqual(['add retry']);

    r = await req('POST', '/api/journal', { text: '- [ ] only a todo', project: p.slug });
    expect(r.body.entry).toBeNull();

    r = await req('GET', '/api/journal?from=2026-12-14&to=2026-12-20');
    expect(r.body).toHaveLength(1);
    expect((await req('GET', '/api/journal?from=2026-12-17')).body).toEqual([]);
    expect((await req('GET', '/api/journal?from=Dec')).status).toBe(400);
  });

  it('refuses empty text, todos without a project, and an unknown project without writing anything', async () => {
    expect((await req('POST', '/api/journal', { text: '   ' })).status).toBe(400);
    expect((await req('POST', '/api/journal', { text: 'hi\n- [ ] x' })).status).toBe(400);
    expect((await req('POST', '/api/journal', { text: 'hi\n- [ ] x', project: 'nope' })).status).toBe(404);
    expect(await dn.getJournal()).toEqual([]);
    const r = await req('POST', '/api/journal', { text: 'General thought' });
    expect(r.body.entry.project).toBe('general');
  });
});

describe('trash screen', () => {
  it('lists, restores, and purges only items older than 30 days, only when confirmed', async () => {
    const p = await seed();
    const old = (await req('POST', `/api/projects/${p.slug}/todos`, { text: 'old one' })).body;
    const fresh = (await req('POST', `/api/projects/${p.slug}/todos`, { text: 'fresh one' })).body;
    await req('DELETE', `/api/items/${old.id}`);
    clock = new Date(2027, 0, 20, 9, 0);
    const freshRec = (await req('DELETE', `/api/items/${fresh.id}`)).body;

    let r = await req('GET', '/api/trash');
    expect(r.body.map((t: { label: string }) => t.label)).toEqual(['fresh one', 'old one']);

    expect((await req('POST', '/api/trash/purge', {})).status).toBe(400);
    expect((await req('POST', '/api/trash/purge', { confirm: 'purge', days: 0 })).body).toEqual({ removed: 1 });
    r = await req('GET', '/api/trash');
    expect(r.body.map((t: { label: string }) => t.label)).toEqual(['fresh one']);

    expect((await req('POST', `/api/trash/${freshRec.trashId}/restore`)).status).toBe(200);
    expect((await dn.listTodos(p.slug)).map((t) => t.text)).toEqual(['fresh one']);
    expect((await req('GET', '/api/trash')).body).toEqual([]);
  });
});

describe('credentials, when nobody turned them on', () => {
  it('answers 404 to every credential request, however it is written, and stores nothing', async () => {
    const p = await seed();
    const c = await dn.addCredential({ name: 'Key', project: p.slug });
    for (const [method, url] of [
      ['GET', '/api/credentials'], ['GET', '/api/credentials?project=x'], ['GET', '/api/%63redentials'], ['POST', '/api/credentials'],
      ['PATCH', `/api/credentials/${c.id}`], ['PUT', `/api/credentials/${c.id}/value`], ['POST', `/api/credentials/${c.id}/reveal`],
      ['POST', `/api/credentials/${c.id}/copy`], ['GET', `/api/credentials/${c.id}/log`], ['DELETE', `/api/credentials/${c.id}`],
    ] as const) {
      const r = await req(method, url, method === 'GET' ? undefined : { name: 'X', project: p.slug, value: 'v' });
      expect(r.status, `${method} ${url}`).toBe(404);
      expect(r.body.error).toMatch(/turned off/);
    }
    expect(await dn.listCredentials()).toHaveLength(1);
    expect((await kc.has([c.id])).size).toBe(0);
    await writeFile(path.join(dn.root, '.devnotes/settings.json'), '{ "credentials": "yes" }'); // only true turns them on
    expect((await req('GET', '/api/credentials')).status).toBe(404);
  });
});

describe('credentials', () => {
  beforeEach(() => dn.updateSettings({ credentials: true }).then(() => undefined));
  const SECRET = 'fake-value_DO-NOT-LEAK_91c2';
  const bodies: string[] = [];
  const r2 = async (...a: Parameters<typeof req>) => { const r = await req(...a); bodies.push(JSON.stringify(r.body)); return r; };

  it('stores the value only in the Keychain, reveals and copies after approval, and logs each use', async () => {
    const p = await seed();
    let r = await r2('POST', '/api/credentials', { name: 'Stripe webhook secret', project: p.slug, type: 'token', env: 'STRIPE_WEBHOOK_SECRET', username: 'ops', value: SECRET });
    expect(r.status).toBe(201);
    const id = r.body.id;
    expect(r.body).toMatchObject({ hasValue: true, env: 'STRIPE_WEBHOOK_SECRET' });
    expect(r.body.value).toBeUndefined();
    expect(kc.values.get(id)).toBe(SECRET);
    expect((await r2('GET', '/api/credentials')).body).toEqual([expect.objectContaining({ id, hasValue: true })]);

    kc.setApprove(false);
    r = await req('POST', `/api/credentials/${id}/reveal`);
    expect(r).toMatchObject({ status: 403, body: { code: 'DENIED' } });
    kc.setApprove(true);
    const res = await app.inject({ method: 'POST', url: `/api/credentials/${id}/reveal`, headers: { host: '127.0.0.1', [WRITE_HEADER]: '1' } });
    expect(res.json()).toEqual({ value: SECRET });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(kc.prompts.at(-1)).toBe('show “Stripe webhook secret” in the Devnotes dashboard');

    r = await r2('POST', `/api/credentials/${id}/copy`);
    expect(r.body).toEqual({ clearsIn: 0.05 });
    expect(kc.clipboard().value).toBe(SECRET);
    await new Promise((ok) => setTimeout(ok, 120));
    expect(kc.clipboard().value).toBe('');

    expect((await r2('PUT', `/api/credentials/${id}/value`, { value: 'rotated-value' })).status).toBe(200);
    expect(kc.values.get(id)).toBe('rotated-value');

    const log = (await r2('GET', `/api/credentials/${id}/log`)).body.map((e: { action: string }) => e.action);
    expect(log).toEqual(['value set', 'copied', 'revealed', 'value set', 'created']);

    // Nothing but reveal ever returned it, and no file under the notes folder holds it.
    expect(bodies.join('\n')).not.toContain(SECRET);
    const { execFileSync } = await import('node:child_process');
    expect(() => execFileSync('grep', ['-r', '-l', SECRET, root])).toThrow(); // grep exits 1: no match
  });

  it('edits with a version check, and refuses a value smuggled into the details', async () => {
    const p = await seed();
    const c = (await req('POST', '/api/credentials', { name: 'DB', project: p.slug, env: 'DATABASE_URL' })).body;
    expect(c.hasValue).toBe(false);
    let r = await req('PATCH', `/api/credentials/${c.id}`, { username: 'app', expectedVersion: c.version });
    expect(r.body.username).toBe('app');
    r = await req('PATCH', `/api/credentials/${c.id}`, { name: 'Stale', expectedVersion: c.version });
    expect(r.status).toBe(409);
    r = await req('PATCH', `/api/credentials/${c.id}`, { username: null, env: '' });
    expect(r.body.username).toBeUndefined();
    expect(r.body.env).toBeUndefined();
    expect((await req('POST', '/api/credentials', { name: 'X', project: p.slug, env: 'lower-case' })).status).toBe(400);
    expect((await req('PATCH', `/api/credentials/${c.id}`, { value: SECRET })).body?.value).toBeUndefined();
    expect(JSON.stringify(await dn.listCredentials())).not.toContain(SECRET);
  });

  it('trashes and restores; emptying the trash deletes the Keychain value too', async () => {
    const p = await seed();
    const c = (await req('POST', '/api/credentials', { name: 'Old key', project: p.slug, value: SECRET })).body;
    const rec = (await req('DELETE', `/api/credentials/${c.id}`)).body;
    expect(rec).toMatchObject({ kind: 'credential', label: 'Old key' });
    expect((await req('GET', '/api/credentials')).body).toEqual([]);
    expect(kc.values.has(c.id)).toBe(true); // still restorable
    await req('POST', `/api/trash/${rec.trashId}/restore`);
    expect((await req('GET', '/api/credentials')).body[0]).toMatchObject({ id: c.id, hasValue: true });

    await req('DELETE', `/api/credentials/${c.id}`);
    clock = new Date(2027, 1, 1);
    expect((await req('POST', '/api/trash/purge', { confirm: 'purge' })).body).toEqual({ removed: 1 });
    expect(kc.values.has(c.id)).toBe(false);
  });
});
