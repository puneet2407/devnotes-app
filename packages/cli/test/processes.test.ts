// The real `devnotes mcp`, bundled as it ships, several at once on one folder: what happens when
// several Claude Code sessions are open.
import { it, expect, beforeEach, afterEach } from 'vitest';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Devnotes } from '@devnotes/core';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'devnotes-procs-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

/** A minimal MCP client over stdio; every call rejects if the server exits. */
async function startServer(script: string, root: string) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script, 'mcp'], {
    env: { PATH: process.env.PATH, HOME: dir, DEVNOTES_HOME: root }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  const waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>();
  createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.resolve(m.result); waiting.delete(m.id); });
  const exited = once(child, 'exit').then(() => { for (const w of waiting.values()) w.reject(new Error(`server exited: ${stderr}`)); });
  let id = 0;
  const send = (method: string, params: unknown) => new Promise<any>((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  child.stdin.on('error', () => undefined); // the exit handler reports it
  await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  return {
    call: (name: string, args: object) => send('tools/call', { name, arguments: args }),
    close: async () => { child.stdin.end(); await exited; return stderr; },
  };
}

it('servers start together and keep every write they report as saved', { timeout: 60_000 }, async () => {
  const script = path.join(dir, 'devnotes.mjs');
  await build({
    entryPoints: [fileURLToPath(new URL('../src/cli.ts', import.meta.url))], outfile: script, logLevel: 'error',
    bundle: true, platform: 'node', format: 'esm', target: 'node22',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  });
  const root = path.join(dir, 'notes');
  const dn = new Devnotes({ root });
  await dn.init();
  await dn.createProject({ name: 'P' });

  const servers = await Promise.all(Array.from({ length: 6 }, () => startServer(script, root)));
  const N = 15;
  const added = await Promise.all(servers.map(async (s, k) => {
    let ok = 0;
    for (let i = 0; i < N; i++) if (!(await s.call('add_todo', { project: 'p', text: `needle ${k}-${i}` })).isError) ok++;
    return ok;
  }));
  expect(added).toEqual(servers.map(() => N));
  expect(await dn.listTodos('p')).toHaveLength(servers.length * N);

  const hits = await Promise.all(servers.map((s) => s.call('search', { query: 'needle' })));
  expect(hits.map((h) => h.isError ?? false)).toEqual(servers.map(() => false));
  const logs = await Promise.all(servers.map((s) => s.close()));
  expect(logs.join('')).not.toMatch(/locked|failed/);
  expect((await readdir(path.join(root, '.devnotes'))).filter((f) => f.endsWith('.sqlite'))).toEqual([]);
});
