// The launcher as Claude Code runs it, in copies of the plugin that can and can't work.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'devnotes launch-'));
  for (const f of ['launch.mjs', 'node-check.mjs']) await cp(path.join(plugin, f), path.join(dir, f));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const launch = (...args: string[]) => {
  const r = spawnSync(process.execPath, [path.join(dir, 'launch.mjs'), ...args], { encoding: 'utf8', input: '{}', env: { PATH: process.env.PATH, HOME: dir } });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
};
const build = async () => {
  await mkdir(path.join(dir, 'dist'));
  await writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  for (const f of ['hook', 'mcp']) await writeFile(path.join(dir, `dist/${f}.js`), `import 'node:sqlite'; console.log(JSON.stringify(['${f}', process.argv[1] === import.meta.filename, ...process.argv.slice(2)]));`);
};

it('starts the bundle as if it had been run directly, with nothing extra on stderr', async () => {
  await build();
  expect(launch('hook', 'session-start')).toEqual({ code: 0, out: '["hook",true,"session-start"]', err: '' });
  expect(launch('hook', 'summaries', 'on')).toEqual({ code: 0, out: '["hook",true,"summaries","on"]', err: '' });
  expect(launch('mcp')).toEqual({ code: 0, out: '["mcp",true]', err: '' });
});

it('says so when the plugin was installed without its built files, and never fails a hook', () => {
  const start = launch('hook', 'session-start');
  expect(start).toMatchObject({ code: 0, err: '' });
  expect(JSON.parse(start.out).systemMessage).toMatch(/Devnotes is off.*no built files.*release branch/);
  expect(launch('hook', 'session-end')).toEqual({ code: 0, out: '', err: '' });
  expect(launch('hook', 'summaries', 'on').out).toMatch(/no built files/);
  expect(launch('mcp')).toMatchObject({ code: 1, out: '', err: expect.stringMatching(/no built files/) });
});

it('says so when Node lacks what search needs', async () => {
  await build();
  await writeFile(path.join(dir, 'node-check.mjs'), "export const hasFts5 = async () => false; export const nodeProblem = (v, ok) => (ok ? null : 'old Node'); export const quietSqliteWarning = () => {};");
  expect(JSON.parse(launch('hook', 'session-start').out).systemMessage).toBe('Devnotes is off: old Node');
  expect(launch('mcp')).toEqual({ code: 1, out: '', err: 'old Node' });
});
