// `devnotes` commands. Everything outside this process (launchctl, `open`, HTTP) comes in
// through Deps, so tests run every command without touching launchd or a browser.
import { Devnotes, VERSION } from '@devnotes/core';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { startDashboard } from '@devnotes/server/dashboard';
import { runStdio } from '@devnotes/mcp/stdio';
import { hasFts5, nodeProblem } from './checks.js';
import * as svc from './service.js';

/** What a running dashboard says about itself. No version: from before 0.4.0. */
export interface Health { root: string; version?: string }

export interface Deps {
  env: NodeJS.ProcessEnv;
  cwd: string;
  home: string;
  uid: number;
  /** The node running this, and this script: what the launchd agent and MCP configs will run. */
  node: string;
  nodeVersion: string;
  script: string;
  webRoot: string;
  run: svc.Run;
  /** GET <url>/api/health; null if nothing answers. */
  health(url: string): Promise<Health | null>;
  /** Does anything accept connections on 127.0.0.1:port? */
  taken(port: number): Promise<boolean>;
  out(line: string): void;
  err(line: string): void;
  sleep(ms: number): Promise<void>;
}

const HELP = `devnotes ${VERSION}: your local dev notebook

Usage: devnotes <command>

  init [--no-service]  Create the notes folder, copy the app to Application Support, keep the
                       dashboard running (launchd), then show how to connect Claude
  open [project]       Open the dashboard (the project for this folder, if there is one)
  status               Notes folder, dashboard, background service, Node
  restart              Restart the dashboard service
  uninstall            Remove the background service (your notes stay where they are)
  serve                Run the dashboard in this terminal (what the service runs)
  mcp                  Run the MCP server on stdio (for Claude Desktop or \`claude mcp add\`)

Notes live in ~/devnotes (set DEVNOTES_HOME to change); the dashboard is on
http://127.0.0.1:7337. For another port, \`DEVNOTES_PORT=7400 devnotes init\`; it is remembered.`;

/**
 * The built web app: `web/` next to the bundle (packages/cli/dist, an npm install, or the
 * Application Support copy), else the web package's build when run from source.
 */
export function webRootFor(script: string): string {
  const dir = path.dirname(script);
  const next = path.join(dir, 'web');
  return existsSync(path.join(next, 'index.html')) ? next : path.resolve(dir, '../../web/dist');
}

const COMMANDS = ['init', 'open', 'status', 'restart', 'uninstall', 'serve', 'mcp', 'help'];
/** Everything the commands take besides their name. */
const TAKES: Record<string, { flags?: string[]; args?: number }> = { init: { flags: ['--no-service'] }, open: { args: 1 }, help: { args: 1 } };

/** Exit code, or null for the commands that keep running (serve, mcp). */
export async function main(argv: string[], d: Deps): Promise<number | null> {
  const [cmd = 'help', ...rest] = argv;
  const flags = new Set(rest.filter((a) => a.startsWith('-')));
  const args = rest.filter((a) => !a.startsWith('-'));
  // Settled before anything runs: `uninstall --help` must not uninstall, nor a mistyped option be ignored.
  if (flags.has('--help') || flags.has('-h')) { d.out(HELP); return 0; }
  const takes = TAKES[cmd] ?? {};
  const extra = [...flags].find((f) => !takes.flags?.includes(f)) ?? args[takes.args ?? 0];
  if (extra !== undefined && COMMANDS.includes(cmd)) {
    d.err(`devnotes ${cmd} doesn't take "${extra}". Nothing was done; see \`devnotes help\`.`);
    return 2;
  }
  const port = validPort(d.env.DEVNOTES_PORT) ?? validPort(svc.installedPort(d.home, d.env)) ?? 7337;
  const url = `http://127.0.0.1:${port}`;
  const dn = () => new Devnotes({ root: d.env.DEVNOTES_HOME || path.join(d.home, 'devnotes') });
  const service = (root: string, script = svc.appScript(svc.appDirFor(d.home, d.env))) => svc.serviceFor({
    home: d.home, uid: d.uid, node: d.node, script, env: d.env,
    vars: { DEVNOTES_HOME: root, DEVNOTES_PORT: String(port) },
  });

  try {
    switch (cmd) {
      case 'init': return await init(d, dn(), service, port, url, !flags.has('--no-service'));
      case 'open': return await open(d, dn(), url, args[0]);
      case 'status': return await showStatus(d, dn(), service, port, url);
      case 'restart': {
        const s = service(dn().root);
        const app = await svc.installedApp(s, d.run);
        if (app?.problem) { d.err(`Not restarted, because it could not start again. ${app.problem} Run \`devnotes init\`.`); return 1; }
        await svc.restart(s, d.run);
        const up = await waitForHealth(d, url);
        d.out(up ? `Restarted: ${url}` : `Restarted, but ${url} is not answering yet; see ${s.logPath}`);
        return up ? 0 : 1;
      }
      case 'uninstall': {
        const s = service(dn().root);
        const had = await svc.uninstall(s, d.run);
        d.out(had ? `Removed the ${s.label} service. Your notes are untouched (${dn().root}).` : 'The service was not installed.');
        return 0;
      }
      case 'serve': return await serve(d, dn(), port, url);
      case 'mcp': await runStdio(); return null;
      case 'help': case '--help': case '-h': d.out(HELP); return 0;
      case 'version': case '--version': case '-v': d.out(VERSION); return 0;
      default: d.err(`Unknown command: ${cmd}\n\n${HELP}`); return 2;
    }
  } catch (e) {
    d.err(`devnotes: ${(e as Error).message}`);
    return 1;
  }
}

function validPort(s: string | undefined): number | undefined {
  const n = Number(s);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : undefined;
}

/** Another program on our port, and the command that moves Devnotes; null if the port is free or our service (`ours`) has it. */
async function portProblem(d: Deps, port: number, ours?: number): Promise<string | null> {
  if (!(await d.taken(port))) return null;
  // Finds nothing for a program of another user (or if lsof fails): then it is "another program".
  const r = await d.run('/usr/sbin/lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']);
  const pid = /^p(\d+)$/m.exec(r.stdout)?.[1];
  if (pid && Number(pid) === ours) return null;
  const name = /^c(.+)$/m.exec(r.stdout)?.[1];
  return `Port ${port} is already used by ${pid && name ? `${name} (pid ${pid})` : 'another program'}. ${await movePort(d, port)}`;
}

async function movePort(d: Deps, port: number): Promise<string> {
  let free = port === 65535 ? 7337 : port + 1;
  for (let i = 0; i < 20 && free < 65535 && (await d.taken(free)); i++) free++;
  return `Stop that, or put Devnotes on another port (it is remembered):\n  DEVNOTES_PORT=${free} devnotes init`;
}

async function waitForHealth(d: Deps, url: string, tries = 20): Promise<Health | null> {
  for (let i = 0; i < tries; i++) {
    const h = await d.health(url);
    if (h) return h;
    await d.sleep(250);
  }
  return null;
}

async function init(d: Deps, dn: Devnotes, service: (root: string, script?: string) => svc.Service, port: number, url: string, withService: boolean): Promise<number> {
  const problem = nodeProblem(d.nodeVersion, await hasFts5(), d.node);
  if (problem) { d.err(problem); return 1; }

  // An older devnotes must not replace the app that wrote these notes.
  const readOnly = await dn.formatProblem();
  if (readOnly) { d.err(`${readOnly} Nothing was changed.`); return 1; }
  if (withService) {
    const running = await d.health(url);
    const taken = running
      ? running.root !== dn.root && `Another dashboard is already on ${url}, serving ${running.root}. ${await movePort(d, port)}`
      : await portProblem(d, port, (await svc.status(service(dn.root), d.run)).pid);
    if (taken) { d.err(`${taken}\nNothing was changed.`); return 1; }
  }
  await dn.init();
  d.out(`Notes folder: ${dn.root}`);

  // Run from a copy in Application Support, not from wherever this script is (a repo under
  // ~/Downloads or ~/Documents needs a privacy prompt from launchd; the npx cache can be cleared).
  const appDir = svc.appDirFor(d.home, d.env);
  const script = await svc.installApp(path.dirname(d.script), appDir);
  d.out(`App: ${appDir}`);

  if (withService) {
    const s = service(dn.root, script);
    await svc.install(s, d.run);
    d.out(`Service: ${s.plistPath}`);
    const up = await waitForHealth(d, url);
    if (!up) { d.err(`The service is installed but ${url} is not answering; see ${s.logPath}`); return 1; }
    if (!(await svc.status(s, d.run)).running) {
      d.out(`Dashboard: ${url} is answering, but from a copy you started yourself, not the service.`);
      d.out('Stop that one, then run `devnotes restart` so the service takes over.');
    } else {
      d.out(`Dashboard: ${url} (starts at login)`);
    }
  } else {
    d.out('No background service; run `devnotes serve` when you want the dashboard.');
  }

  d.out('');
  d.out(claudeSetup(d, dn.root, script));
  d.out('\nAfter updating devnotes, run `devnotes init` again to refresh that copy.');
  return 0;
}

function claudeSetup(d: Deps, root: string, script: string): string {
  const custom = d.env.DEVNOTES_HOME ? root : null;
  const args = ['--disable-warning=ExperimentalWarning', script, 'mcp'];
  const q = (s: string) => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
  const add = ['claude mcp add devnotes -s user', ...(custom ? [`-e DEVNOTES_HOME=${q(custom)}`] : []), '--', q(d.node), ...args.map(q)].join(' ');
  const desktop = JSON.stringify({ mcpServers: { devnotes: { command: d.node, args, ...(custom ? { env: { DEVNOTES_HOME: custom } } : {}) } } }, null, 2);
  return [
    'Connect Claude:',
    '  Claude Code: install the devnotes plugin (project card, journal, /note and the tools; see the README),',
    '  or for the tools alone:',
    `    ${add}`,
    '  Claude Desktop: add this to ~/Library/Application Support/Claude/claude_desktop_config.json',
    ...desktop.split('\n').map((l) => `    ${l}`),
  ].join('\n');
}

async function open(d: Deps, dn: Devnotes, url: string, slug?: string): Promise<number> {
  let hash = '';
  if (slug) {
    if (!(await dn.listProjects()).some((p) => p.slug === slug)) { d.err(`No project "${slug}" in ${dn.root}.`); return 1; }
    hash = `#/p/${encodeURIComponent(slug)}`;
  } else {
    const p = await dn.findProjectForPath(d.cwd);
    if (p) hash = `#/p/${encodeURIComponent(p.slug)}`;
  }
  if (!(await d.health(url))) {
    d.err(`The dashboard is not running on ${url}. Run \`devnotes init\` to keep it running, or \`devnotes serve\`.`);
    return 1;
  }
  const r = await d.run('open', [url + '/' + hash]);
  if (r.code !== 0) { d.err(`Could not open ${url}: ${r.stderr.trim()}`); return 1; }
  d.out(`Opened ${url}/${hash}`);
  return 0;
}

async function showStatus(d: Deps, dn: Devnotes, service: (root: string) => svc.Service, port: number, url: string): Promise<number> {
  const s = service(dn.root);
  const [h, st, app, readOnly] = await Promise.all([d.health(url), svc.status(s, d.run), svc.installedApp(s, d.run), dn.formatProblem()]);
  const svcLine = !st.installed && !st.loaded ? 'not installed (run `devnotes init`)'
    : !st.loaded ? `installed but not loaded (${s.plistPath}); run \`devnotes restart\``
    : st.running ? `running${st.pid ? `, pid ${st.pid}` : ''}`
    : `loaded, not running${st.lastExit ? ` (last exit: ${st.lastExit})` : ''}; see ${s.logPath}`;
  // The app copy is what `init` last put there. If that is current but the dashboard isn't, it only needs a restart.
  const old = h && app?.version === VERSION && h.version !== VERSION ? ` (still ${h.version ?? 'an older version'}; run \`devnotes restart\`)` : '';
  const appLine = app?.version ? `${app.version}${app.version === VERSION ? '' : `, but this command is ${VERSION}; run \`devnotes init\``}` : '';
  // The service keeps the Node that ran `init`, which may not be the one running this.
  const node = app ? { path: app.node, problem: app.problem && `${app.problem} Run \`devnotes init\`.` }
    : { path: d.node, problem: nodeProblem(d.nodeVersion, await hasFts5(), d.node) };
  d.out(`Notes      ${dn.root}${readOnly ? `  read-only: ${readOnly}` : ''}`);
  d.out(`Dashboard  ${url}  ${h ? (h.root === dn.root ? `running${old}` : `running, but serving ${h.root}`) : 'not answering'}`);
  d.out(`Service    ${s.label}: ${svcLine}`);
  d.out(`Node       ${node.problem ?? `${node.path} (ok)`}`);
  d.out(`App        ${path.dirname(s.script)}${appLine && `  ${appLine}`}`);
  d.out(`Log        ${s.logPath}`);
  const problem = h ? null : await portProblem(d, port, st.pid);
  if (problem) d.out(`\n${problem}`);
  return h && h.root === dn.root ? 0 : 1;
}

async function serve(d: Deps, dn: Devnotes, port: number, url: string): Promise<number | null> {
  const problem = nodeProblem(d.nodeVersion, await hasFts5(), d.node);
  if (problem) { d.err(problem); return 1; }
  const taken = async () => {
    const h = await d.health(url);
    // Exit 0 so launchd does not keep retrying while another copy holds the port.
    d.err(h ? `A dashboard is already running on ${url} (notes in ${h.root}).` : (await portProblem(d, port)) ?? `Port ${port} is already used by another program.`);
    return h ? 0 : 1;
  };
  if (await d.taken(port)) return taken(); // listening can succeed all the same: see cli.ts
  try {
    const dash = await startDashboard({ dn, port, webRoot: d.webRoot });
    d.out(`Devnotes dashboard: ${dash.url}  (notes in ${dash.root})`);
    if (!existsSync(path.join(d.webRoot, 'index.html'))) {
      d.err(`Warning: no web app in ${d.webRoot}, so only the API is served. Rebuild (pnpm build), then \`devnotes init\`.`);
    }
    const stop = () => dash.close().finally(() => process.exit(0));
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    return null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    return taken();
  }
}
