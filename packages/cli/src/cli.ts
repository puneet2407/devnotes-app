// devnotes: init, open, status, restart, uninstall, serve, mcp. See main.ts. Started by launch.mjs.
import { connect } from 'node:net';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { main, webRootFor, type Health } from './main.js';
import { run } from './service.js';

async function health(url: string): Promise<Health | null> {
  try {
    const r = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(1000) });
    if (!r.ok) return null;
    const body = (await r.json()) as { ok?: boolean; root?: string; version?: string };
    return body.ok && typeof body.root === 'string' ? { root: body.root, ...(body.version ? { version: body.version } : {}) } : null;
  } catch {
    return null;
  }
}

// Asked by connecting, not by trying to listen: macOS lets us listen on 127.0.0.1 next to a program that
// listens on every address, and the two would then get each other's visitors.
const taken = (port: number) => new Promise<boolean>((resolve) => {
  const s = connect({ host: '127.0.0.1', port, timeout: 1000 });
  const done = (yes: boolean) => { s.destroy(); resolve(yes); };
  s.once('connect', () => done(true)).once('error', () => done(false)).once('timeout', () => done(true));
});

const code = await main(process.argv.slice(2), {
  env: process.env,
  cwd: process.cwd(),
  home: homedir(),
  uid: process.getuid?.() ?? 501,
  node: process.execPath,
  nodeVersion: process.version,
  script: fileURLToPath(import.meta.url),
  webRoot: webRootFor(fileURLToPath(import.meta.url)),
  run,
  health,
  taken,
  out: (l) => console.log(l),
  err: (l) => console.error(l),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
});
if (code !== null) process.exitCode = code;
