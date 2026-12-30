import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile, mkdir, writeFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Devnotes, VERSION } from '@devnotes/core';
import { fakeKeychain } from '@devnotes/keychain';
import { startDashboard } from '@devnotes/server/dashboard';
import { main, webRootFor, type Deps } from '../src/main.js';
import { nodeProblem } from '../src/checks.js';
import * as svc from '../src/service.js';

let home: string;
let calls: string[][];
let out: string[];
let err: string[];
let healthRoot: string | null;
let printOutput: { code: number; stdout: string };

let bootedOut = false;
// Like launchd: after bootout the job is gone until the next bootstrap.
const fakeRun: svc.Run = async (cmd, args) => {
  calls.push([cmd, ...args]);
  if (cmd === 'launchctl' && args[0] === 'bootout') bootedOut = true;
  if (cmd === 'launchctl' && args[0] === 'bootstrap') bootedOut = false;
  if (cmd === 'launchctl' && args[0] === 'print') return bootedOut ? { code: 113, stdout: '', stderr: '' } : { ...printOutput, stderr: '' };
  return { code: 0, stdout: '', stderr: '' };
};

function deps(env: NodeJS.ProcessEnv = {}, over: Partial<Deps> = {}): Deps {
  return {
    env, cwd: home, home, uid: 501,
    node: '/opt/node/bin/node', nodeVersion: process.version, script: path.join(home, 'repo/dist/devnotes.js'), webRoot: '/nowhere',
    run: fakeRun,
    health: async () => (healthRoot ? { root: healthRoot } : null),
    taken: async () => false,
    out: (l) => out.push(l), err: (l) => err.push(l),
    sleep: async () => undefined,
    ...over,
  };
}

beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'devnotes-cli-'));
  calls = []; out = []; err = []; bootedOut = false;
  healthRoot = null;
  printOutput = { code: 113, stdout: '' };
  // A built bundle, as `pnpm build` leaves it in packages/cli/dist.
  const dist = path.join(home, 'repo/dist');
  await mkdir(path.join(dist, 'web'), { recursive: true });
  await writeFile(path.join(dist, 'devnotes.js'), '// bundle\n', { mode: 0o755 });
  await writeFile(path.join(dist, 'web/index.html'), '<title>Devnotes</title>');
  await writeFile(path.join(dist, 'devnotes-keychain'), 'helper', { mode: 0o755 });
});
const appDir = () => path.join(home, 'Library/Application Support/devnotes/app');
const running = { code: 0, stdout: '\tstate = running\n\tpid = 77\n' };
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

describe('checks', () => {
  it('goes by whether Node has FTS5, and says which Node it looked at', () => {
    expect(nodeProblem('v22.20.0', true, '/n')).toBeNull();
    expect(nodeProblem('v22.15.1', false, '/opt/node/bin/node')).toMatch(/22\.16 or newer.*FTS5.*\/opt\/node\/bin\/node is v22\.15\.1/);
  });
});

describe('launchd service', () => {
  const service = (env: NodeJS.ProcessEnv = {}) => svc.serviceFor({
    home, uid: 501, node: '/Users/a&b/node', script: '/x/<dist>/devnotes.js', env, vars: { DEVNOTES_HOME: '/n', DEVNOTES_PORT: '7337' },
  });

  it('writes a plist that runs `serve` with the notes folder and port, escaped', () => {
    const s = service();
    expect(s.plistPath).toBe(path.join(home, 'Library/LaunchAgents/dev.devnotes.plist'));
    expect(s.logPath).toBe(path.join(home, 'Library/Logs/devnotes/dashboard.log'));
    const x = svc.plist(s);
    expect(x).toContain('<string>/Users/a&amp;b/node</string>');
    expect(x).toContain('<string>/x/&lt;dist&gt;/devnotes.js</string>');
    expect(x).toContain('<string>serve</string>');
    expect(x).toContain('<key>DEVNOTES_HOME</key><string>/n</string>');
    expect(x).toContain('<key>SuccessfulExit</key><false/>');
    expect(x).not.toMatch(/&(?!amp;|lt;|gt;|quot;)/);
  });

  it('installs (unload, then bootstrap), restarts and uninstalls through launchctl', async () => {
    const s = service({ DEVNOTES_SERVICE_LABEL: 'dev.devnotes.t' });
    await svc.install(s, fakeRun);
    expect(await readFile(s.plistPath, 'utf8')).toContain('<string>dev.devnotes.t</string>');
    expect(existsSync(path.dirname(s.logPath))).toBe(true);
    expect(calls).toEqual([
      ['launchctl', 'bootout', 'gui/501/dev.devnotes.t'],
      ['launchctl', 'print', 'gui/501/dev.devnotes.t'],
      ['launchctl', 'bootstrap', 'gui/501', s.plistPath],
    ]);
    calls = [];
    await svc.restart(s, fakeRun);
    expect(calls).toEqual([['launchctl', 'kickstart', '-k', 'gui/501/dev.devnotes.t']]);
    expect(await svc.uninstall(s, fakeRun)).toBe(true);
    expect(existsSync(s.plistPath)).toBe(false);
    expect(await svc.uninstall(s, fakeRun)).toBe(false);
  });

  it('waits for launchd to finish stopping the old copy before loading the new one', async () => {
    const s = service();
    let prints = 0;
    const slow: svc.Run = async (cmd, args) => {
      calls.push([cmd, ...args]);
      if (args[0] === 'print') return { code: ++prints < 3 ? 0 : 113, stdout: '', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    await svc.install(s, slow);
    expect(calls.map((c) => c[1])).toEqual(['bootout', 'print', 'print', 'print', 'bootstrap']);
  });

  it('reads launchctl print', async () => {
    const s = service();
    expect(await svc.status(s, fakeRun)).toEqual({ installed: false, loaded: false, running: false });
    printOutput = { code: 0, stdout: 'gui/501/dev.devnotes = {\n\tstate = running\n\tpid = 4242\n\tlast exit code = (never exited)\n}' };
    expect(await svc.status(s, fakeRun)).toMatchObject({ loaded: true, running: true, pid: 4242 });
    printOutput = { code: 0, stdout: '\tstate = not running\n\tlast exit code = 1\n' };
    expect(await svc.status(s, fakeRun)).toMatchObject({ loaded: true, running: false, lastExit: '1' });
  });
});

describe('devnotes commands', () => {
  it('prints help, and exit 2 for an unknown command', async () => {
    expect(await main([], deps())).toBe(0);
    expect(out.join('\n')).toMatch(/devnotes <command>/);
    expect(await main(['frobnicate'], deps())).toBe(2);
    expect(err.join('\n')).toMatch(/Unknown command: frobnicate/);
  });

  it.each(['init', 'open', 'status', 'restart', 'uninstall', 'serve', 'mcp', 'help'])('%s --help only prints help', async (cmd) => {
    const plist = path.join(home, 'Library/LaunchAgents/dev.devnotes.plist');
    await mkdir(path.dirname(plist), { recursive: true });
    await writeFile(plist, 'x');
    for (const flag of ['--help', '-h']) {
      out = [];
      expect(await main([cmd, flag], deps())).toBe(0);
      expect(out.join('\n')).toMatch(/Usage: devnotes <command>/);
    }
    expect(calls).toEqual([]);
    expect(existsSync(plist)).toBe(true);
    expect(existsSync(path.join(home, 'devnotes'))).toBe(false);
  });

  it('does nothing when an option or argument is not known', async () => {
    for (const argv of [['uninstall', '--dry-run'], ['uninstall', 'trails'], ['init', '--no-servce'], ['restart', '-n'], ['open', 'a', 'b']]) {
      err = [];
      expect(await main(argv, deps()), argv.join(' ')).toBe(2);
      expect(err.join('\n')).toMatch(/Nothing was done/);
    }
    expect(calls).toEqual([]);
    expect(existsSync(path.join(home, 'Library'))).toBe(false);
  });

  it('init --no-service creates the notes folder, copies the app and prints the Claude setup', async () => {
    const notes = path.join(home, 'my notes');
    expect(await main(['init', '--no-service'], deps({ DEVNOTES_HOME: notes }))).toBe(0);
    expect(existsSync(path.join(notes, 'projects'))).toBe(true);
    expect(await readFile(path.join(appDir(), 'web/index.html'), 'utf8')).toContain('Devnotes');
    expect((await stat(path.join(appDir(), 'devnotes-keychain'))).mode & 0o111).toBeTruthy();
    const text = out.join('\n');
    expect(text).toContain(`Notes folder: ${notes}`);
    expect(text).toContain(`claude mcp add devnotes -s user -e DEVNOTES_HOME='${notes}' -- /opt/node/bin/node --disable-warning=ExperimentalWarning '${appDir()}/devnotes.js' mcp`);
    expect(text).toContain('"DEVNOTES_HOME"');
    expect(calls).toEqual([]);
  });

  it('init installs the agent and waits for the dashboard', async () => {
    const notes = path.join(home, 'devnotes');
    let pings = 0;
    printOutput = running;
    const d = deps({}, { health: async () => (++pings > 2 ? { root: notes } : null) });
    expect(await main(['init'], d)).toBe(0);
    const plist = await readFile(path.join(home, 'Library/LaunchAgents/dev.devnotes.plist'), 'utf8');
    expect(plist).toContain(`<key>DEVNOTES_HOME</key><string>${notes}</string>`);
    expect(plist).toContain(`<string>${appDir()}/devnotes.js</string>`);
    expect(calls.map((c) => c[1])).toEqual(['print', 'bootout', 'print', 'bootstrap', 'print']);
    expect(out.join('\n')).toContain('Dashboard: http://127.0.0.1:7337 (starts at login)');
    expect(out.join('\n')).not.toContain('-e DEVNOTES_HOME'); // default folder: nothing to pass
  });

  it('init says so when a dashboard started by hand holds the port, and refreshes the copy', async () => {
    healthRoot = path.join(home, 'devnotes');
    await mkdir(appDir(), { recursive: true });
    await writeFile(path.join(appDir(), 'stale.js'), 'old');
    expect(await main(['init'], deps())).toBe(0);
    expect(out.join('\n')).toMatch(/from a copy you started yourself.*\n.*devnotes restart/);
    expect(existsSync(path.join(appDir(), 'stale.js'))).toBe(false);
    expect(existsSync(path.join(appDir(), 'devnotes.js'))).toBe(true);
    // Run again from the copy itself: it is left as it is.
    out = [];
    expect(await main(['init', '--no-service'], deps({}, { script: path.join(appDir(), 'devnotes.js') }))).toBe(0);
    expect(existsSync(path.join(appDir(), 'devnotes.js'))).toBe(true);
  });

  it('init refuses when another dashboard already holds the port', async () => {
    healthRoot = '/somewhere/else';
    expect(await main(['init'], deps())).toBe(1);
    expect(err.join('\n')).toMatch(/already on http:\/\/127\.0\.0\.1:7337, serving \/somewhere\/else[\s\S]*DEVNOTES_PORT=7338 devnotes init/);
    expect(existsSync(path.join(home, 'Library'))).toBe(false);
  });

  describe('when another program has the port', () => {
    const lsof = (pid: number, name: string): svc.Run => async (cmd, args) =>
      cmd.endsWith('lsof') ? { code: 0, stdout: `p${pid}\nc${name}\nf12\n`, stderr: '' } : fakeRun(cmd, args);
    const taken = async (p: number) => p === 7337 || p === 7338;

    it('init changes nothing, names it and gives a command with a free port', async () => {
      expect(await main(['init'], deps({}, { taken, run: lsof(4242, 'vite') }))).toBe(1);
      expect(err.join('\n')).toMatch(/Port 7337 is already used by vite \(pid 4242\)[\s\S]*DEVNOTES_PORT=7339 devnotes init\nNothing was changed/);
      expect(existsSync(path.join(home, 'Library'))).toBe(false);
      expect(existsSync(path.join(home, 'devnotes'))).toBe(false);
      err = []; // not ours to see: still refuses
      expect(await main(['init'], deps({}, { taken }))).toBe(1);
      expect(err.join('\n')).toMatch(/used by another program/);
    });

    it('but init still repairs our own dashboard when that is what has the port and hangs', async () => {
      printOutput = running; // pid 77
      let pings = 0;
      const health = async () => (++pings > 2 ? { root: path.join(home, 'devnotes') } : null);
      expect(await main(['init'], deps({}, { taken, health, run: lsof(77, 'node') }))).toBe(0);
    });

    it('serve does not start next to it, and stays down only for another dashboard', async () => {
      expect(await main(['serve'], deps({}, { taken, run: lsof(4242, 'vite') }))).toBe(1); // launchd tries again later
      expect(err.join('\n')).toMatch(/used by vite \(pid 4242\)[\s\S]*DEVNOTES_PORT=7339 devnotes init/);
      healthRoot = '/somewhere/else';
      expect(await main(['serve'], deps({}, { taken }))).toBe(0);
      expect(err.join('\n')).toMatch(/already running on http:\/\/127\.0\.0\.1:7337/);
    });

    it('status says so too, but not when the dashboard answers or is only slow', async () => {
      expect(await main(['status'], deps({}, { taken, run: lsof(4242, 'vite') }))).toBe(1);
      expect(out.join('\n')).toMatch(/not answering[\s\S]*used by vite \(pid 4242\)/);
      out = []; printOutput = running;
      await main(['status'], deps({}, { taken, run: lsof(77, 'node') }));
      healthRoot = path.join(home, 'devnotes');
      await main(['status'], deps({}, { taken, run: lsof(4242, 'vite') }));
      expect(out.join('\n')).not.toMatch(/already used/);
    });
  });

  it('remembers the port given to init, until another is given or the service is removed', async () => {
    const at: string[] = [];
    const d = (env: NodeJS.ProcessEnv = {}) => deps(env, { health: async (url) => { at.push(url); return { root: path.join(home, 'devnotes') }; } });
    const last = async (cmd: string, env?: NodeJS.ProcessEnv) => { at.length = 0; await main([cmd], d(env)); return new Set(at.map((u) => new URL(u).port)); };
    expect(await last('init', { DEVNOTES_PORT: '7400' })).toEqual(new Set(['7400']));
    for (const cmd of ['status', 'open', 'restart', 'init', 'status']) expect(await last(cmd), cmd).toEqual(new Set(['7400']));
    expect(calls).toContainEqual(['open', 'http://127.0.0.1:7400/']);
    expect(await last('status', { DEVNOTES_PORT: '7500' })).toEqual(new Set(['7500'])); // said for this one command
    expect(await last('init', { DEVNOTES_PORT: '7337' })).toEqual(new Set(['7337']));
    expect(await last('init', { DEVNOTES_PORT: '7400' })).toEqual(new Set(['7400']));
    await main(['uninstall'], d());
    expect(await last('status')).toEqual(new Set(['7337']));
  });

  it('open goes to the project for this folder, or says the dashboard is down', async () => {
    const notes = path.join(home, 'devnotes');
    const dn = new Devnotes({ root: notes });
    await dn.init();
    const repo = path.join(home, 'code', 'booknook');
    await mkdir(path.join(repo, 'src'), { recursive: true });
    await dn.createProject({ name: 'BookNook', path: repo });

    expect(await main(['open'], deps({}, { cwd: path.join(repo, 'src') }))).toBe(1);
    expect(err.join('\n')).toMatch(/not running/);
    expect(calls).toEqual([]);

    healthRoot = notes;
    expect(await main(['open'], deps({}, { cwd: path.join(repo, 'src') }))).toBe(0);
    expect(calls).toEqual([['open', 'http://127.0.0.1:7337/#/p/booknook']]);
    calls = [];
    expect(await main(['open'], deps({ DEVNOTES_PORT: '7400' }))).toBe(0);
    expect(calls).toEqual([['open', 'http://127.0.0.1:7400/']]);
    expect(await main(['open', 'nope'], deps())).toBe(1);
    expect(err.join('\n')).toMatch(/No project "nope"/);
  });

  it('init does not replace the app that wrote newer notes', async () => {
    const notes = path.join(home, 'devnotes');
    await mkdir(notes);
    await writeFile(path.join(notes, 'devnotes.json'), '{"format": 2}');
    expect(await main(['init'], deps())).toBe(1);
    expect(err.join('\n')).toMatch(/newer Devnotes.*Nothing was changed/);
    expect(existsSync(appDir())).toBe(false);
    expect(calls).toEqual([]);
    healthRoot = notes;
    await main(['status'], deps());
    expect(out.join('\n')).toMatch(/Notes .*read-only: .*newer Devnotes/);
  });

  describe('with the service installed by another Node', () => {
    const service = () => svc.serviceFor({ home, uid: 501, node: '/old&gone/node', script: path.join(appDir(), 'devnotes.js'), env: {}, vars: {} });
    let answer: svc.RunResult;
    const run: svc.Run = async (cmd, args) => {
      if (cmd !== '/old&gone/node') return fakeRun(cmd, args);
      expect(args).toEqual([path.join(appDir(), 'devnotes.js'), '--version']);
      return answer;
    };
    beforeEach(async () => {
      await svc.install(service(), fakeRun);
      calls = []; bootedOut = false; printOutput = running; healthRoot = path.join(home, 'devnotes');
    });

    it('status asks that Node, not the one running the command', async () => {
      answer = { code: 0, stdout: `${VERSION}\n`, stderr: '' };
      await main(['status'], deps({}, { run, health: async () => ({ root: path.join(home, 'devnotes'), version: VERSION }) }));
      expect(out.join('\n')).toContain('Node       /old&gone/node (ok)');
      expect(out.join('\n')).toMatch(new RegExp(`App .*app {2}${VERSION}$`, 'm'));
      expect(out.join('\n')).not.toMatch(/still|but this command/);
    });

    it('status says when that Node is gone or no good, and restart then leaves the running dashboard alone', async () => {
      for (const [stderr, said] of [['spawn /old&gone/node ENOENT', /The Node it was installed with, \/old&gone\/node, is gone\..*devnotes init/], ['Devnotes needs Node 22.16 or newer', /needs Node 22\.16 or newer.*devnotes init/]] as const) {
        answer = { code: 1, stdout: '', stderr };
        out = []; err = []; calls = [];
        await main(['status'], deps({}, { run }));
        expect(out.join('\n')).toMatch(said);
        expect(await main(['restart'], deps({}, { run }))).toBe(1);
        expect(err.join('\n')).toMatch(said);
        expect(calls.filter((c) => c[1] === 'kickstart')).toEqual([]);
      }
    });

    it('status points out an app copy or a running dashboard on another version', async () => {
      answer = { code: 0, stdout: '0.3.0\n', stderr: '' };
      await main(['status'], deps({}, { run, health: async () => ({ root: path.join(home, 'devnotes'), version: '0.3.0' }) }));
      expect(out.join('\n')).toMatch(new RegExp(`App .*0\\.3\\.0, but this command is ${VERSION}; run .devnotes init`));
      expect(out.join('\n')).not.toMatch(/devnotes restart/); // init does that too
      out = []; answer = { code: 0, stdout: VERSION, stderr: '' };
      await main(['status'], deps({}, { run }));
      expect(out.join('\n')).toMatch(/running \(still an older version; run `devnotes restart`\)/);
    });
  });

  it('status says what is running', async () => {
    healthRoot = path.join(home, 'devnotes');
    printOutput = running;
    expect(await main(['status'], deps())).toBe(0);
    expect(out.join('\n')).toContain(`App        ${appDir()}`);
    expect(out.join('\n')).toMatch(/Dashboard {2}http:\/\/127\.0\.0\.1:7337 {2}running/);
    expect(out.join('\n')).toMatch(/dev\.devnotes: running, pid 77/);
    out = [];
    healthRoot = null;
    expect(await main(['status'], deps())).toBe(1);
    expect(out.join('\n')).toMatch(/not answering/);
  });
});

describe('webRootFor', () => {
  it('finds web/ next to the bundle wherever it is, else the web package build', () => {
    // The Application Support copy is app/devnotes.js, not dist/devnotes.js.
    const copy = path.join(home, 'Library/Application Support/devnotes/app');
    expect(webRootFor(path.join(home, 'repo/dist/devnotes.js'))).toBe(path.join(home, 'repo/dist/web'));
    expect(webRootFor(path.join(copy, 'devnotes.js'))).toBe(path.resolve(copy, '../../web/dist'));
    expect(webRootFor('/x/packages/cli/src/cli.ts')).toBe('/x/packages/web/dist');
  });

  it('serves the page from the Application Support copy after init', async () => {
    await main(['init', '--no-service'], deps());
    expect(webRootFor(path.join(appDir(), 'devnotes.js'))).toBe(path.join(appDir(), 'web'));
  });
});

describe('startDashboard', () => {
  it('serves the API on a free port and closes cleanly', async () => {
    const dn = new Devnotes({ root: path.join(home, 'devnotes') });
    const dash = await startDashboard({ dn, port: 0, keychain: fakeKeychain() });
    try {
      const r = await fetch(`${dash.url}/api/health`);
      expect(await r.json()).toEqual({ ok: true, root: dn.root, version: VERSION, readOnly: null });
    } finally {
      await dash.close();
    }
    await expect(fetch(`${dash.url}/api/health`)).rejects.toThrow();
  });
});
