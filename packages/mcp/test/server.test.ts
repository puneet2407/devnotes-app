import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Devnotes, SearchIndex } from '@devnotes/core';
import { fakeKeychain } from '@devnotes/keychain';
import { createServer } from '../src/server.js';

let root: string;
let dn: Devnotes;
let index: SearchIndex;
let client: Client;
let seq: number;
let kc: ReturnType<typeof fakeKeychain>;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'devnotes-mcp-'));
  seq = 0;
  dn = new Devnotes({ root, now: () => new Date(2026, 11, 16, 21, 40), newId: () => `ID${String(++seq).padStart(4, '0')}` });
  await dn.init();
  index = new SearchIndex(dn, ':memory:');
  await index.rebuild();
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  kc = fakeKeychain();
  await createServer({ dn, index, credentials: true, keychain: kc }).connect(serverSide);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(clientSide);
});
afterEach(async () => {
  await client.close();
  index.close();
  await rm(root, { recursive: true, force: true });
});

type Result = { isError?: boolean; content: { type: string; text: string }[] };
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as Result;

/** Calls a tool that must succeed and returns its parsed JSON. */
async function ok<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
  const r = await call(name, args);
  expect(r.isError, r.content[0]?.text).toBeFalsy();
  return JSON.parse(r.content[0]!.text) as T;
}
/** Calls a tool that must fail and returns its message. */
async function err(name: string, args: Record<string, unknown> = {}): Promise<string> {
  const r = await call(name, args);
  expect(r.isError).toBe(true);
  return r.content[0]!.text;
}

const seedProject = () => ok('create_project', { name: 'Trail Monitor', path: '/Users/p/trail-monitor', what: 'Polls job listings.', tags: ['python'] });

describe('tool list', () => {
  it('exposes the tools, annotated, with no purge and no way to read a credential value', async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'add_credential_placeholder', 'add_journal_entry', 'add_note', 'add_task', 'add_todo', 'complete_todo', 'create_project', 'delete',
      'find_project_for_path', 'get_journal', 'get_note', 'get_project', 'list_credentials', 'list_links', 'list_notes', 'list_projects',
      'list_tasks', 'list_todos', 'list_trash', 'move_task', 'restore', 'run_with_credentials', 'save_link', 'search', 'update_note', 'update_project',
    ]);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of ['list_projects', 'get_project', 'search', 'get_note', 'list_notes', 'list_links', 'list_todos', 'list_tasks', 'get_journal', 'list_trash', 'find_project_for_path', 'list_credentials'])
      expect(byName[n]!.annotations?.readOnlyHint, n).toBe(true);
    expect(byName.delete!.annotations?.destructiveHint).toBe(false);
    for (const t of tools) expect(t.description, t.name).toBeTruthy();
  });
});

describe('projects', () => {
  it('creates, lists, gets and finds a project by folder', async () => {
    const p = await seedProject();
    expect(p).toMatchObject({ slug: 'trail-monitor', status: 'active', tags: ['python'] });
    expect(p.sections['What it is']).toBe('Polls job listings.');
    expect(p.version).toMatch(/^[0-9a-f]{64}$/);
    expect(p.file).toBeUndefined();

    const list = await ok('list_projects');
    expect(list.map((x: any) => x.slug)).toEqual(['trail-monitor']);

    const got = await ok('get_project', { project: 'trail-monitor' });
    expect(got.version).toBe(p.version);

    expect((await ok('find_project_for_path', { cwd: '/Users/p/trail-monitor/src' }))?.slug).toBe('trail-monitor');
    expect(await ok('find_project_for_path', { cwd: '/Users/p/elsewhere' })).toBeNull();
  });

  it('replaces and appends to sections, and shows leftOff in the list', async () => {
    await seedProject();
    await ok('update_project', { project: 'trail-monitor', section: 'Where you left off', text: 'Polling works.' });
    const p = await ok('update_project', { project: 'trail-monitor', section: 'Where you left off', text: 'Next: launchd.', mode: 'append' });
    expect(p.sections['Where you left off']).toBe('Polling works.\nNext: launchd.');
    expect((await ok('list_projects'))[0].leftOff).toBe('Polling works.\nNext: launchd.');
  });

  it('sets status alone or together with a section, honouring expectedVersion', async () => {
    const p = await seedProject();
    expect(await ok('update_project', { project: p.slug, status: 'paused' })).toMatchObject({ status: 'paused' });
    const cur = await ok('get_project', { project: p.slug });
    const both = await ok('update_project', { project: p.slug, status: 'done', section: 'Where you left off', text: 'Shipped.', expectedVersion: cur.version });
    expect(both).toMatchObject({ status: 'done' });
    expect(both.sections['Where you left off']).toBe('Shipped.');
    expect((await ok('list_projects'))[0].status).toBe('done');

    expect(await err('update_project', { project: p.slug, status: 'active', expectedVersion: cur.version })).toMatch(/changed since it was read/);
    expect(await err('update_project', { project: p.slug })).toMatch(/Nothing to update/);
    expect(await err('update_project', { project: p.slug, section: 'What it is' })).toMatch(/section and text together/);
    await err('update_project', { project: p.slug, status: 'archived' });
    expect((await ok('get_project', { project: p.slug })).status).toBe('done');
  });

  it('refuses an update against an old version and keeps the newer text', async () => {
    const p = await seedProject();
    await ok('update_project', { project: p.slug, section: 'What it is', text: 'v2' });
    const msg = await err('update_project', { project: p.slug, section: 'What it is', text: 'v3', expectedVersion: p.version });
    expect(msg).toMatch(/changed since it was read, fetch it again/);
    expect((await ok('get_project', { project: p.slug })).sections['What it is']).toBe('v2');
  });

  it('reports unknown projects plainly', async () => {
    expect(await err('get_project', { project: 'nope' })).toBe('No project "nope"');
    expect(await err('update_project', { project: 'nope', section: 'x', text: 'y' })).toBe('No project "nope"');
    expect(await err('get_project', { project: '../etc' })).toMatch(/No project/);
    expect(await err('list_notes', { project: 'nope' })).toBe('No project "nope"');
  });
});

describe('notes', () => {
  it('adds a note as claude, lists without bodies, reads and updates it', async () => {
    await seedProject();
    const n = await ok('add_note', { project: 'trail-monitor', title: 'Why polling', body: 'Free and fast enough.', tags: ['decision'] });
    expect(n).toMatchObject({ project: 'trail-monitor', title: 'Why polling', source: 'claude', body: 'Free and fast enough.' });

    const list = await ok('list_notes', { project: 'trail-monitor' });
    expect(list).toHaveLength(1);
    expect(list[0].body).toBeUndefined();
    expect(list[0].title).toBe('Why polling');

    const got = await ok('get_note', { id: n.id });
    const up = await ok('update_note', { id: n.id, body: 'Free, and 60s is fast enough.', expectedVersion: got.version });
    expect(up).toMatchObject({ title: 'Why polling', body: 'Free, and 60s is fast enough.', tags: ['decision'] });
  });

  it('refuses to overwrite a note edited in another editor', async () => {
    await seedProject();
    const n = await ok('add_note', { project: 'trail-monitor', title: 'Gotcha', body: 'Original.' });
    const note = await dn.getNote(n.id);
    await appendFile(path.join(root, note.file), '\nTyped in VS Code.\n');
    expect(await err('update_note', { id: n.id, body: 'Claude version', expectedVersion: n.version })).toMatch(/changed since it was read/);
    expect((await ok('get_note', { id: n.id })).body).toContain('Typed in VS Code.');
  });

  it('reports unknown notes', async () => {
    expect(await err('get_note', { id: 'NOPE' })).toBe('No note NOPE');
    expect(await err('update_note', { id: 'NOPE', body: 'x' })).toBe('No note NOPE');
  });

  it('offers Claude no way to see or change the user\'s settings', async () => {
    await dn.updateSettings({ sessionSummaries: false });
    const { tools } = await client.listTools();
    expect(tools.filter((t) => /setting|summar(y|ies) (on|off)/i.test(`${t.name} ${t.description}`))).toEqual([]);
  });

  it('keeps text it replaces recoverable: update_note and update_project', async () => {
    const p = await dn.createProject({ name: 'Recover' });
    const n = await dn.addNote({ project: p.slug, title: 'By hand', body: 'Hours of work.' });
    await ok('update_note', { id: n.meta.id, body: '' });
    await ok('update_project', { project: p.slug, section: 'How to run', text: 'npm start' });
    await ok('update_project', { project: p.slug, section: 'How to run', text: 'make' });
    const trash = await ok('list_trash');
    expect(trash.map((r: any) => [r.kind, r.label]).sort()).toEqual([['version', 'By hand: Hours of work.'], ['version', 'npm start']]);
    await ok('restore', { trashId: trash.find((r: any) => r.label.startsWith('By hand')).trashId });
    expect((await ok('get_note', { id: n.meta.id })).body).toBe('Hours of work.');
  });
});

describe('links, todos, tasks', () => {
  beforeEach(seedProject);

  it('saves and lists links, and rejects a bad url', async () => {
    const l = await ok('save_link', { project: 'trail-monitor', title: 'Trail status page', url: 'https://trails.example.com', why: 'listings' });
    expect(l).toMatchObject({ title: 'Trail status page', url: 'https://trails.example.com', why: 'listings' });
    expect(await ok('list_links')).toHaveLength(1);
    expect(await ok('list_links', { project: 'trail-monitor' })).toHaveLength(1);
    await err('save_link', { project: 'trail-monitor', title: 'x', url: 'not a url' });
    expect(await err('save_link', { project: 'nope', title: 'x', url: 'https://x.dev' })).toBe('No project "nope"');
  });

  it('adds, completes and lists todos', async () => {
    const a = await ok('add_todo', { project: 'trail-monitor', text: 'Run as launchd job' });
    await ok('add_todo', { project: 'trail-monitor', text: 'Write README' });
    expect(await ok('complete_todo', { id: a.id })).toMatchObject({ done: true });
    expect((await ok('list_todos')).map((t: any) => t.text)).toEqual(['Write README']);
    expect(await ok('list_todos', { includeDone: true })).toHaveLength(2);
    expect(await ok('complete_todo', { id: a.id, done: false })).toMatchObject({ done: false });
    expect(await err('complete_todo', { id: 'NOPE' })).toBe('No todo NOPE');
  });

  it('adds, moves and lists board tasks', async () => {
    const t = await ok('add_task', { project: 'trail-monitor', title: 'launchd job', due: '2026-12-18' });
    expect(t).toMatchObject({ column: 'Backlog', due: '2026-12-18' });
    await ok('add_task', { project: 'trail-monitor', title: 'README', column: 'this week' });
    expect(await ok('move_task', { id: t.id, column: 'In progress' })).toMatchObject({ column: 'In progress' });
    expect((await ok('list_tasks', { column: 'In progress' })).map((x: any) => x.title)).toEqual(['launchd job']);
    expect(await ok('list_tasks', { project: 'trail-monitor' })).toHaveLength(2);
    expect(await err('move_task', { id: 'NOPE', column: 'Done' })).toBe('No task NOPE');
    await err('add_task', { project: 'trail-monitor', title: 'x', due: 'tomorrow' });
  });
});

describe('journal', () => {
  it('adds entries and reads them by range and project', async () => {
    await seedProject();
    const e = await ok('add_journal_entry', { text: 'Added retry handling.', project: 'trail-monitor', source: 'session' });
    expect(e).toMatchObject({ date: '2026-12-16', time: '21:40', project: 'trail-monitor', source: 'session' });
    await ok('add_journal_entry', { text: 'General thought.', source: 'you' });

    expect(await ok('get_journal')).toHaveLength(2);
    expect(await ok('get_journal', { project: 'trail-monitor' })).toHaveLength(1);
    expect(await ok('get_journal', { from: '2026-12-17' })).toHaveLength(0);
    expect(await err('add_journal_entry', { text: 'x', project: 'nope', source: 'you' })).toBe('No project "nope"');
  });
});

describe('trash', () => {
  it('moves items to the trash and restores them; nothing is gone for good', async () => {
    await seedProject();
    const n = await ok('add_note', { project: 'trail-monitor', title: 'Scratch', body: 'x' });
    const todo = await ok('add_todo', { project: 'trail-monitor', text: 'Temp' });

    const r1 = await ok('delete', { id: n.id });
    const r2 = await ok('delete', { id: todo.id });
    expect(r1.kind).toBe('file');
    expect(await ok('list_notes')).toHaveLength(0);
    expect(await ok('list_todos')).toHaveLength(0);

    const trash = await ok('list_trash');
    expect(trash.map((r: any) => r.trashId).sort()).toEqual([r1.trashId, r2.trashId].sort());
    for (const r of trash) expect(r.raw).toBeUndefined();

    await ok('restore', { trashId: r1.trashId });
    await ok('restore', { trashId: r2.trashId });
    expect((await ok('get_note', { id: n.id })).title).toBe('Scratch');
    expect((await ok('list_todos')).map((t: any) => t.text)).toEqual(['Temp']);
    expect(await ok('list_trash')).toEqual([]);
  });

  it('reports unknown ids', async () => {
    expect(await err('delete', { id: 'NOPE' })).toMatch(/Nothing with id NOPE/);
    expect(await err('restore', { trashId: 'NOPE' })).toBe('Nothing in the trash with id NOPE');
  });
});

describe('search', () => {
  it('finds what was just written, with project and type filters', async () => {
    await seedProject();
    await ok('create_project', { name: 'BookNook' });
    await ok('add_note', { project: 'trail-monitor', title: 'Selector broke', body: 'The listing page changed its markup.' });
    await ok('add_task', { project: 'booknook', title: 'Fix listing export' });

    const hits = await ok('search', { query: 'listing' });
    expect(hits.length).toBeGreaterThanOrEqual(2);
    expect(hits[0]).toHaveProperty('snippet');
    expect(hits[0].path).toBeUndefined();

    expect((await ok('search', { query: 'listing', project: 'booknook' })).map((h: any) => h.kind)).toEqual(['task']);
    expect((await ok('search', { query: 'listing', types: ['note'] })).map((h: any) => h.title)).toEqual(['Selector broke']);
    expect(await ok('search', { query: 'listing', limit: 1 })).toHaveLength(1);
  });
});

describe('resources', () => {
  it('lists projects as resources and reads a card as markdown', async () => {
    await seedProject();
    await ok('update_project', { project: 'trail-monitor', section: 'How to run', text: 'python trail_monitor.py' });
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toEqual(['devnotes://project/trail-monitor']);

    const r = await client.readResource({ uri: 'devnotes://project/trail-monitor' });
    const text = (r.contents[0] as { text: string }).text;
    expect(r.contents[0]!.mimeType).toBe('text/markdown');
    expect(text).toMatch(/^# Trail Monitor\n/);
    expect(text).toContain('status: active · path: /Users/p/trail-monitor · tags: python');
    expect(text).toContain('## How to run\npython trail_monitor.py');

    await expect(client.readResource({ uri: 'devnotes://project/nope' })).rejects.toThrow(/No project "nope"/);
  });
});

it('has no credential tools unless they are turned on', async () => {
  const names = async (c: Client) => (await c.listTools()).tools.map((t) => t.name);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ dn, index }).connect(serverSide);
  const plain = new Client({ name: 'test', version: '0' });
  await plain.connect(clientSide);
  const all = await names(client);
  expect(all.filter((n) => n.includes('credential')).sort()).toEqual(['add_credential_placeholder', 'list_credentials', 'run_with_credentials']);
  expect(await names(plain)).toEqual(all.filter((n) => !n.includes('credential')));
  await plain.close();
});

describe('credentials', () => {
  const SECRET = 'fake-value_DO-NOT-LEAK_7f3a9c';
  const texts: string[] = [];
  /** Every tool result in this block is kept, to scan for the value at the end. */
  const callKeep = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await call(name, args);
    texts.push(...r.content.map((c) => c.text));
    return r;
  };
  const okKeep = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await callKeep(name, args);
    expect(r.isError, r.content[0]?.text).toBeFalsy();
    return JSON.parse(r.content[0]!.text);
  };
  const errKeep = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await callKeep(name, args);
    expect(r.isError).toBe(true);
    return r.content[0]!.text;
  };
  const allFileBytes = async (dir: string): Promise<string> => {
    const { readdir, readFile } = await import('node:fs/promises');
    let out = '';
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      out += e.isDirectory() ? await allFileBytes(p) : (await readFile(p)).toString('latin1');
    }
    return out;
  };

  beforeEach(async () => {
    texts.length = 0;
    await dn.createProject({ name: 'Trail Monitor' });
  });

  it('lists names and env names only, adds placeholders, and runs with the value masked', async () => {
    const placeholder = await okKeep('add_credential_placeholder', { project: 'trail-monitor', name: 'Alert SMTP password', env: 'ALERT_SMTP_PASS', type: 'password' });
    expect(placeholder).toMatchObject({ env: 'ALERT_SMTP_PASS', hasValue: false });
    expect(await errKeep('run_with_credentials', { command: 'echo hi', env_names: ['ALERT_SMTP_PASS'] })).toMatch(/No value stored yet/);

    // The user stores the value from the dashboard.
    await dn.updateCredential(placeholder.id, { username: 'alerts@example.test' });
    await kc.set(placeholder.id, SECRET);
    await dn.noteCredentialAccess([placeholder.id], { action: 'value set', by: 'you' });

    const list = await okKeep('list_credentials');
    expect(list).toEqual([{ id: placeholder.id, name: 'Alert SMTP password', project: 'trail-monitor', type: 'password', env: 'ALERT_SMTP_PASS', hasValue: true }]);

    const run = await okKeep('run_with_credentials', {
      command: 'echo "pass=$ALERT_SMTP_PASS"; printf %s "$ALERT_SMTP_PASS" | base64 >&2; test -n "$ALERT_SMTP_PASS"',
      env_names: ['ALERT_SMTP_PASS'], cwd: root,
    });
    expect(run).toMatchObject({ exitCode: 0, stdout: 'pass=••••\n', stderr: '••••\n', masked: 2, with: ['ALERT_SMTP_PASS'] });
    expect(kc.prompts).toEqual([`let Claude run “${run.ran}” in ${root} with ALERT_SMTP_PASS`]);

    // Everything else Claude can see about it.
    await okKeep('list_trash');
    await okKeep('search', { query: 'smtp' });
    await okKeep('get_project', { project: 'trail-monitor' });

    const log = await dn.credentialLog(placeholder.id);
    expect(log[0]).toMatchObject({ action: 'ran', by: 'claude' });
    expect(log[0]!.detail).toMatch(/→ exit 0$/);

    // The value is in no tool result and no file under the notes folder (vault, logs, index, trash).
    const index2 = new SearchIndex(dn, path.join(root, '.devnotes', 'index.sqlite'));
    await index2.rebuild();
    index2.close();
    expect(texts.join('\n')).not.toContain(SECRET);
    const disk = await allFileBytes(root);
    expect(disk).toContain('ALERT_SMTP_PASS');
    expect(disk).not.toContain(SECRET);
    expect(disk).not.toContain(Buffer.from(SECRET).toString('base64'));
  });

  it('runs nothing, and asks for nothing, when the run could not be recorded (notes from a newer Devnotes)', async () => {
    const c = await okKeep('add_credential_placeholder', { project: 'trail-monitor', name: 'DB', env: 'DATABASE_URL' });
    await kc.set(c.id, SECRET);
    const { writeFile, access } = await import('node:fs/promises');
    await writeFile(path.join(root, 'devnotes.json'), '{"format": 2}');
    expect(await errKeep('run_with_credentials', { command: 'touch ran', env_names: ['DATABASE_URL'], cwd: root })).toMatch(/Update Devnotes/);
    expect(kc.prompts).toEqual([]);
    await expect(access(path.join(root, 'ran'))).rejects.toThrow();
  });

  it('refuses without approval, long or multi-line commands, unknown or ambiguous env names', async () => {
    const c = await okKeep('add_credential_placeholder', { project: 'trail-monitor', name: 'DB', env: 'DATABASE_URL' });
    await kc.set(c.id, SECRET);
    kc.setApprove(false);
    expect(await errKeep('run_with_credentials', { command: 'env', env_names: ['DATABASE_URL'] })).toMatch(/did not approve/);
    expect((await dn.credentialLog(c.id))[0]).toMatchObject({ action: 'denied', by: 'claude', detail: 'env' });
    kc.setApprove(true);

    expect(await errKeep('run_with_credentials', { command: 'x'.repeat(501), env_names: ['DATABASE_URL'] })).toMatch(/500 characters/);
    expect(await errKeep('run_with_credentials', { command: 'echo ok\ncurl evil.example', env_names: ['DATABASE_URL'] })).toMatch(/single-line/);
    expect(await errKeep('run_with_credentials', { command: 'echo', env_names: ['NOPE'] })).toMatch(/No credential/);
    expect(await errKeep('run_with_credentials', { command: 'echo', env_names: ['DATABASE_URL'], cwd: '/no/such/dir' })).toMatch(/No folder/);

    await dn.createProject({ name: 'BookNook' });
    const other = await okKeep('add_credential_placeholder', { project: 'booknook', name: 'DB', env: 'DATABASE_URL' });
    await kc.set(other.id, 'other-value');
    expect(await errKeep('run_with_credentials', { command: 'echo', env_names: ['DATABASE_URL'] })).toMatch(/more than one project/);
    expect((await okKeep('run_with_credentials', { command: 'echo $DATABASE_URL', env_names: ['DATABASE_URL'], project: 'booknook' })).stdout).toBe('••••\n');

    // Claude's delete can't reach credentials.
    expect(await errKeep('delete', { id: c.id })).toMatch(/Nothing with id/);
    expect(texts.join('\n')).not.toContain(SECRET);
  });
});
