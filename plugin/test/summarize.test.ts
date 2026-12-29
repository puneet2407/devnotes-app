import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { appendFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { Devnotes } from '@devnotes/core';
import { applySummary, buildPrompt, parseSummary, summarizeSession } from '../src/summarize.js';
import { runWorker } from '../src/hook.js';
import { t, tempNotebook, writeTranscript } from './helpers.js';

let dn: Devnotes;
let root: string;
let cleanup: () => Promise<void>;
beforeEach(async () => {
  ({ dn, root, cleanup } = await tempNotebook());
  await dn.createProject({ name: 'Trails', path: '/code/trails' });
  await dn.updateProjectSection('trails', 'Where you left off', 'Polling works.');
});
afterEach(() => cleanup());

const reply = (s: object) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '```json\n' + JSON.stringify(s) + '\n```' });
const good = { summary: 'Added launchd plist.\nFixed the selector.', leftOff: 'Monitor runs under launchd. Next: dedupe alerts.', todos: ['Dedupe alerts', 'write a readme for future me'] };

const session = (lines: object[]) => writeTranscript(root, lines).then((transcript_path) => ({ session_id: 'sess-1', transcript_path, cwd: '/code/trails' }));
const work = [
  t.user('Make the monitor run in the background with launchd'),
  t.claude(t.text('Writing a launchd plist and loading it. '.repeat(10)), t.edit('/code/trails/dev.trails.plist')),
  t.user('It works, thanks. Next time dedupe alerts.'),
  t.claude(t.text('Great. Dedupe is a good next step.')),
];

describe('parseSummary', () => {
  it('reads the claude -p JSON wrapper, code fences and stray prose', () => {
    expect(parseSummary(reply(good))).toEqual(good);
    expect(parseSummary(`Sure! ${JSON.stringify({ summary: 'a', leftOff: 'b' })} done`)).toEqual({ summary: 'a', leftOff: 'b', todos: [] });
  });
  it('rejects errors, missing JSON and bad shapes', () => {
    expect(() => parseSummary(JSON.stringify({ type: 'result', is_error: true, result: 'rate limited' }))).toThrow(/claude reported an error/);
    expect(() => parseSummary('no json here')).toThrow(/No JSON/);
    expect(parseSummary(JSON.stringify({ type: 'result', is_error: false, result: '{"skip": true}' }))).toBeNull();
    expect(() => parseSummary(JSON.stringify({ summary: '', leftOff: 'x' }))).toThrow();
    expect(() => parseSummary(JSON.stringify({ ...good, todos: Array(6).fill('x') }))).toThrow();
  });
});

describe('buildPrompt', () => {
  it('includes the card, what is already listed, edited files and the digest', () => {
    const p = buildPrompt({ name: 'Trails', leftOff: 'Polling works.', open: ['Dedupe alerts'], digest: { prompts: 1, text: 'User: hi', files: ['a.ts'], lines: 1 } });
    expect(p).toContain('Project: Trails');
    expect(p).toContain('Current "Where you left off": Polling works.');
    expect(p).toContain('- Dedupe alerts');
    expect(p).toContain('Files edited this session: a.ts');
    expect(p).toContain('<<<\nUser: hi\n>>>');
    expect(p).toMatch(/Never copy secrets/);
  });
});

describe('applySummary', () => {
  it('writes a session journal entry, refreshes "Where you left off" and adds only new follow-ups to the Backlog', async () => {
    await dn.addTodo('trails', 'Write a README for future me');
    const card = await dn.getProject('trails');
    const out = await applySummary(dn, 'trails', { ...good, todos: [...good.todos, 'Dedupe  alerts!'] }, card.version);
    expect(out).toEqual({ journal: true, leftOff: 'updated', tasks: ['Dedupe alerts'] });
    expect((await dn.getJournal({ project: 'trails' }))[0]).toMatchObject({ source: 'session', text: good.summary });
    expect((await dn.getProject('trails')).sections['Where you left off']).toBe(good.leftOff);
    expect((await dn.listTasks({ project: 'trails', column: 'Backlog' })).map((x) => x.title)).toEqual(['Dedupe alerts']);
  });

  it('keeps the "Where you left off" it replaces in the trash', async () => {
    await applySummary(dn, 'trails', good, (await dn.getProject('trails')).version);
    const [rec] = await dn.listTrash();
    expect(rec).toMatchObject({ kind: 'version', section: 'Where you left off', raw: 'Polling works.' });
  });

  it('does not rewrite "Where you left off" when Claude returns it unchanged', async () => {
    const card = await dn.getProject('trails');
    expect((await applySummary(dn, 'trails', { ...good, leftOff: 'Polling works.' }, card.version)).leftOff).toBe('unchanged');
    expect((await dn.getProject('trails')).version).toBe(card.version);
  });

  it('leaves "Where you left off" alone if the card was edited by hand meanwhile', async () => {
    const card = await dn.getProject('trails');
    await appendFile(path.join(root, card.file), '\nTyped in VS Code.\n');
    const out = await applySummary(dn, 'trails', good, card.version);
    expect(out.leftOff).toBe('skipped: card changed');
    expect((await dn.getProject('trails')).sections['Where you left off']).toContain('Typed in VS Code.');
    expect(await dn.getJournal({ project: 'trails' })).toHaveLength(1);
  });
});

describe('summarizeSession', () => {
  it('summarizes once, then only what was added after a resume', async () => {
    const run = vi.fn(async (_prompt: string) => reply(good));
    const input = await session(work);
    expect(await summarizeSession(dn, input, run)).toMatchObject({ status: 'done', slug: 'trails' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toContain('Make the monitor run in the background');

    // Same session ended again with nothing new: no second call, no duplicate journal entry.
    expect(await summarizeSession(dn, input, run)).toEqual({ status: 'skipped', reason: 'nothing worth summarizing' });
    expect(run).toHaveBeenCalledTimes(1);

    // Resumed and continued: only the new part goes to Claude.
    await appendFile(input.transcript_path, [t.user('Now add dedupe of alerts please'), t.claude(t.text('Added a seen-set keyed by trail id. '.repeat(8)), t.edit('/code/trails/seen.py'))].map((l) => JSON.stringify(l)).join('\n') + '\n');
    await summarizeSession(dn, input, run);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1]![0]).toContain('Now add dedupe');
    expect(run.mock.calls[1]![0]).not.toContain('Make the monitor run in the background');
    expect(await dn.getJournal({ project: 'trails' })).toHaveLength(2);
  });

  it('skips folders outside a project and sessions with nothing in them, without calling Claude', async () => {
    const run = vi.fn(async (_prompt: string) => reply(good));
    const input = await session(work);
    expect(await summarizeSession(dn, { ...input, cwd: '/elsewhere' }, run)).toEqual({ status: 'skipped', reason: 'no project for this folder' });
    const empty = await writeTranscript(root, [t.user('hi'), t.claude(t.text('Hello!'))], 'empty.jsonl');
    expect(await summarizeSession(dn, { ...input, session_id: 's2', transcript_path: empty }, run)).toMatchObject({ status: 'skipped' });
    // One question, a long answer, no edits: still just a chat.
    const qa = await writeTranscript(root, [t.user('Where did I leave off?'), t.claude(t.text('You left off with polling working. '.repeat(20)))], 'qa.jsonl');
    expect(await summarizeSession(dn, { ...input, session_id: 's3', transcript_path: qa }, run)).toMatchObject({ status: 'skipped' });
    expect(run).not.toHaveBeenCalled();
  });

  it('writes nothing when Claude says the session had nothing worth recording', async () => {
    const input = await session(work);
    const before = await dn.getProject('trails');
    expect(await summarizeSession(dn, input, async () => '{"skip": true}')).toEqual({ status: 'skipped', reason: 'Claude found nothing worth recording' });
    expect(await dn.getJournal()).toEqual([]);
    expect((await dn.getProject('trails')).version).toBe(before.version);
  });
});

describe('secrets', () => {
  const key = 'gh' + 'p_' + 'aB3xK9mQ7tR2vW5yZ8cD4fG6hJ1kL0nP3sT8';
  const secrets = [key, key.slice(0, 20), 'tr0ub4dor', 'env-pass-77', 'card-pw-55', 'todo-pw-66', 'early-pw-88'];
  const leaks = (text: string) => secrets.filter((s) => text.includes(s));
  const lines = [
    t.user('Old part. password: early-pw-88'),
    t.user(`${'Set up the deploy script please. '.repeat(17)}Token: ${key}`), // the 600 character limit cuts through the key
    t.claude(t.text('Reading the config.'), t.bash('cat .env')),
    t.toolResult('DB_PASS=env-pass-77\nPORT=5432'),
    t.user('the db password is <b>tr0ub4dor</b>, use it'),
    t.claude(t.text('Logged in with tr0ub4dor, env-pass-77 and early-pw-88; all worked.'), t.edit('/code/trails/deploy-tr0ub4dor.sh')),
  ];

  it('never reach Claude: not from the session, the card, the todos or file names', async () => {
    await dn.updateProjectSection('trails', 'Where you left off', 'Staging password: card-pw-55. Polling works.');
    await dn.addTodo('trails', 'Rotate password: todo-pw-66');
    const run = vi.fn(async (_prompt: string) => reply(good));
    const input = await session(lines);
    await dn.updateState<object>('summaries', {}, () => ({ 'sess-1': { lines: 1, at: '' } })); // resumed: the first line was summarized before
    await summarizeSession(dn, input, run);
    const prompt = run.mock.calls[0]![0];
    expect(leaks(prompt)).toEqual([]);
    expect(prompt).toContain('Claude: Logged in with ••••, •••• and ••••; all worked.');
    expect(prompt).toContain('Staging password: ••••. Polling works.');
    expect(prompt).toContain('- Rotate password: ••••');
    expect(prompt).toContain('deploy-••••.sh');
  });

  it('are not saved or logged even if the reply contains them', async () => {
    const input = await session(lines);
    await summarizeSession(dn, input, async () => reply({ summary: `Used ${key} and env-pass-77.`, leftOff: 'Logged in with tr0ub4dor.', todos: ['Rotate tr0ub4dor'] }));
    expect((await dn.getJournal({ project: 'trails' }))[0]!.text).toBe('Used •••• and ••••.');
    expect((await dn.getProject('trails')).sections['Where you left off']).toBe('Logged in with ••••.');
    expect((await dn.listTasks({ project: 'trails' })).map((x) => x.title)).toEqual(['Rotate ••••']);
    await runWorker(dn, { ...input, session_id: 'bad-json' }, async () => `{"summary": ${key}}`);
    await runWorker(dn, { ...input, session_id: 'bad-exit' }, async () => { throw new Error(`claude -p exited 1: token ${key}`); });
    const log = await readFile(path.join(root, '.devnotes/hooks.log'), 'utf8');
    expect(log).toContain('summary bad-json failed: The reply is not valid JSON');
    expect(leaks(log)).toEqual([]);
  });

  it('that you wrote on the card stay there when Claude leaves the text as it was, and no known todo comes back', async () => {
    const mine = 'Staging password: card-pw-55. Polling works.';
    await dn.updateProjectSection('trails', 'Where you left off', mine);
    await dn.addTodo('trails', 'Rotate password: todo-pw-66');
    const out = await summarizeSession(dn, await session(lines), async () => reply({ ...good, leftOff: 'Staging password: ••••. Polling works.', todos: ['Rotate password: ••••'] }));
    expect(out).toMatchObject({ applied: { leftOff: 'unchanged', tasks: [] } });
    expect((await dn.getProject('trails')).sections['Where you left off']).toBe(mine);
  });
});

describe('runWorker', () => {
  it('never throws, and logs one line without transcript text', async () => {
    const input = await session(work);
    await runWorker(dn, input, async () => { throw new Error('claude -p exited 1: not logged in'); });
    await runWorker(dn, { ...input, session_id: 'sess-2' }, async () => 'garbage');
    await runWorker(dn, { ...input, session_id: 'sess-3' }, async () => reply(good));
    const log = await readFile(path.join(root, '.devnotes/hooks.log'), 'utf8');
    const lines = log.trim().split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(/summary sess-1 failed: claude -p exited 1: not logged in$/);
    expect(lines[1]).toMatch(/summary sess-2 failed: No JSON object in the reply$/);
    expect(lines[2]).toMatch(/summary sess-3 trails: journal ok, left off updated, 2 new backlog card\(s\)$/);
    expect(log).not.toMatch(/launchd plist|background/);
  });
});
