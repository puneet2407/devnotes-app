// The launchd agent that keeps the dashboard up: ~/Library/LaunchAgents/dev.devnotes.plist.
// All launchctl calls go through an injected `run`, so tests never touch launchd.
import { mkdir, readFile, writeFile, rm, cp, rename } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';

export interface RunResult { code: number; stdout: string; stderr: string }
export type Run = (cmd: string, args: string[]) => Promise<RunResult>;

export const run: Run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { encoding: 'utf8' }, (err, stdout, stderr) => {
    const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
    resolve({ code, stdout: stdout ?? '', stderr: stderr || (err && !stdout ? err.message : '') });
  });
});

export interface Service {
  label: string;
  plistPath: string;
  logPath: string;
  /** Absolute path of the node binary (checked for FTS5 at init). */
  node: string;
  /** Absolute path of devnotes.js. */
  script: string;
  env: Record<string, string>;
  /** launchd domain, gui/<uid>. */
  domain: string;
}

export interface ServiceParams { home: string; uid: number; node: string; script: string; env: NodeJS.ProcessEnv; vars: Record<string, string> }

const labelFor = (env: NodeJS.ProcessEnv) => env.DEVNOTES_SERVICE_LABEL || 'dev.devnotes';
const plistPathFor = (home: string, env: NodeJS.ProcessEnv) =>
  path.join(env.DEVNOTES_LAUNCH_AGENTS || path.join(home, 'Library', 'LaunchAgents'), `${labelFor(env)}.plist`);

/** The port the installed service was given at `init`, so later commands needn't be told again. */
export function installedPort(home: string, env: NodeJS.ProcessEnv): string | undefined {
  try { return /<key>DEVNOTES_PORT<\/key>\s*<string>(\d+)<\/string>/.exec(readFileSync(plistPathFor(home, env), 'utf8'))?.[1]; } catch { return undefined; }
}

/** Where things go. DEVNOTES_SERVICE_LABEL / _LAUNCH_AGENTS / _LOG_DIR exist to test a second copy. */
export function serviceFor({ home, uid, node, script, env, vars }: ServiceParams): Service {
  const label = labelFor(env);
  const logs = env.DEVNOTES_LOG_DIR || path.join(home, 'Library', 'Logs', 'devnotes');
  return {
    label, node, script, env: vars, domain: `gui/${uid}`,
    plistPath: plistPathFor(home, env),
    logPath: path.join(logs, label === 'dev.devnotes' ? 'dashboard.log' : `${label}.log`),
  };
}

/** Where `init` puts the app: ~/Library/Application Support/devnotes/app (DEVNOTES_APP_DIR to test). */
export function appDirFor(home: string, env: NodeJS.ProcessEnv): string {
  return env.DEVNOTES_APP_DIR || path.join(home, 'Library', 'Application Support', 'devnotes', 'app');
}
export const appScript = (appDir: string) => path.join(appDir, 'devnotes.js');

/**
 * Copy the bundle (devnotes.js, web/, the signed Keychain helper) into appDir and return the
 * script path there. Staged next to it and swapped in, so a failed copy leaves the old one.
 * Running from appDir already: nothing to do.
 */
export async function installApp(fromDir: string, appDir: string): Promise<string> {
  const from = path.resolve(fromDir);
  const to = path.resolve(appDir);
  if (from === to) return appScript(to);
  if (!existsSync(path.join(from, 'devnotes.js'))) throw new Error(`No devnotes.js in ${from}; build the CLI first`);
  const staging = `${to}.new`;
  await rm(staging, { recursive: true, force: true });
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, staging, { recursive: true });
  await rm(to, { recursive: true, force: true });
  await rename(staging, to);
  return appScript(to);
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const str = (s: string) => `<string>${xml(s)}</string>`;

export function plist(s: Service): string {
  const env = Object.entries(s.env).map(([k, v]) => `\n      <key>${xml(k)}</key>${str(v)}`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`devnotes init\`; \`devnotes uninstall\` removes it. -->
<plist version="1.0">
  <dict>
    <key>Label</key>${str(s.label)}
    <key>ProgramArguments</key>
    <array>
      ${str(s.node)}
      ${str('--disable-warning=ExperimentalWarning')}
      ${str(s.script)}
      ${str('serve')}
    </array>
    <key>EnvironmentVariables</key>
    <dict>${env}
    </dict>
    <key>RunAtLoad</key><true/>
    <!-- Restart after a crash; a clean exit (e.g. another copy is already running) stays down. -->
    <key>KeepAlive</key>
    <dict><key>SuccessfulExit</key><false/></dict>
    <key>ThrottleInterval</key><integer>10</integer>
    <key>ProcessType</key>${str('Background')}
    <key>StandardOutPath</key>${str(s.logPath)}
    <key>StandardErrorPath</key>${str(s.logPath)}
  </dict>
</plist>
`;
}

const target = (s: Service) => `${s.domain}/${s.label}`;

/** Write the plist and (re)load it. Safe to run again: the old copy is unloaded first. */
export async function install(s: Service, exec: Run = run): Promise<void> {
  await mkdir(path.dirname(s.plistPath), { recursive: true });
  await mkdir(path.dirname(s.logPath), { recursive: true });
  await writeFile(s.plistPath, plist(s));
  await exec('launchctl', ['bootout', target(s)]); // not loaded yet is fine
  await whenUnloaded(s, exec);
  const r = await exec('launchctl', ['bootstrap', s.domain, s.plistPath]);
  if (r.code !== 0) throw new Error(`launchctl bootstrap failed: ${(r.stderr || r.stdout).trim()}`);
}

/** bootout returns before the old process has exited; bootstrap fails (error 5) until it has. */
async function whenUnloaded(s: Service, exec: Run, tries = 100): Promise<void> {
  for (let i = 0; i < tries; i++) {
    if ((await exec('launchctl', ['print', target(s)])).code !== 0) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`launchd is still stopping ${s.label}; try \`devnotes restart\` in a moment`);
}

export async function uninstall(s: Service, exec: Run = run): Promise<boolean> {
  const had = existsSync(s.plistPath);
  await exec('launchctl', ['bootout', target(s)]);
  await rm(s.plistPath, { force: true });
  return had;
}

export async function restart(s: Service, exec: Run = run): Promise<void> {
  const r = await exec('launchctl', ['kickstart', '-k', target(s)]);
  if (r.code === 0) return;
  if (!existsSync(s.plistPath)) throw new Error('The service is not installed; run `devnotes init`.');
  const b = await exec('launchctl', ['bootstrap', s.domain, s.plistPath]);
  if (b.code !== 0) throw new Error(`launchctl bootstrap failed: ${(b.stderr || b.stdout).trim()}`);
}

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

export interface InstalledApp { node: string; version?: string; problem?: string }

/**
 * What the installed service runs, asked by running it: the Node in the plist with the app copy's
 * `--version`, which checks that Node first. Null when no service is installed.
 */
export async function installedApp(s: Service, exec: Run = run): Promise<InstalledApp | null> {
  let text: string;
  try { text = await readFile(s.plistPath, 'utf8'); } catch { return null; }
  const args = [...(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(text)?.[1] ?? '').matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]!));
  const node = args[0];
  const script = args.at(-2); // node, a flag, devnotes.js, serve
  if (!node || !script) return { node: s.node, problem: `${s.plistPath} is not as devnotes wrote it.` };
  const r = await exec(node, [script, '--version']);
  if (r.code === 0) return { node, version: r.stdout.trim() };
  if (/ENOENT/.test(r.stderr)) return { node, problem: `The Node it was installed with, ${node}, is gone.` };
  const lines = r.stderr.split('\n').filter((l) => l.trim());
  return { node, problem: (lines.find((l) => /Devnotes needs|Error/.test(l)) ?? lines[0] ?? 'It does not start.').trim() };
}

export interface ServiceStatus { installed: boolean; loaded: boolean; running: boolean; pid?: number; lastExit?: string }

export async function status(s: Service, exec: Run = run): Promise<ServiceStatus> {
  const installed = existsSync(s.plistPath);
  const r = await exec('launchctl', ['print', target(s)]);
  if (r.code !== 0) return { installed, loaded: false, running: false };
  const pid = /^\s*pid = (\d+)/m.exec(r.stdout)?.[1];
  const lastExit = /^\s*last exit code = (.+)$/m.exec(r.stdout)?.[1]?.trim();
  const running = /^\s*state = running/m.test(r.stdout);
  return { installed, loaded: true, running, ...(pid ? { pid: Number(pid) } : {}), ...(lastExit ? { lastExit } : {}) };
}
