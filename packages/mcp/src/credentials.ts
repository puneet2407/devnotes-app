import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { CredentialType, ENV_NAME, type Credential, type Devnotes } from '@devnotes/core';
import { DeniedError, maskValues, runMasked, type Keychain, type RunResult } from '@devnotes/keychain';

// Claude's side of the vault. Rule: no tool result, error or log line ever holds a value.
// Claude sees names and env variable names; values go from the Keychain into one command's
// environment, and come back out of its output as ••••.

const MAX_COMMAND = 500;

export interface RunRequest { command: string; envNames: string[]; cwd?: string | undefined; project?: string | undefined; timeoutSeconds?: number | undefined }
export interface RunOutcome extends RunResult { ran: string; with: string[] }

const expandHome = (p: string) => (p === '~' ? homedir() : p.startsWith('~/') ? path.join(homedir(), p.slice(2)) : p);
const tilde = (p: string) => (p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p);

/** Pick the credential behind each env name (one per name; `project` settles a clash). */
async function resolve(dn: Devnotes, keychain: Keychain, envNames: string[], project?: string): Promise<Credential[]> {
  const all = await dn.listCredentials();
  const picked: Credential[] = [];
  for (const name of envNames) {
    const hits = all.filter((c) => c.env === name && (!project || c.project === project));
    if (!hits.length) throw new Error(`No credential has the env variable ${name}${project ? ` in ${project}` : ''}. See list_credentials.`);
    if (hits.length > 1) throw new Error(`${name} is set in more than one project (${hits.map((h) => h.project).join(', ')}). Pass project.`);
    picked.push(hits[0]!);
  }
  const stored = await keychain.has(picked.map((c) => c.id));
  const empty = picked.filter((c) => !stored.has(c.id));
  if (empty.length) throw new Error(`No value stored yet for ${empty.map((c) => c.env).join(', ')}. The user adds it in the Devnotes dashboard, under Credentials.`);
  return picked;
}

/**
 * Ask for Touch ID with the exact command, run it with the values in its environment, mask the
 * output, log the run. Commands are one line of at most 500 characters so the prompt shows all of it.
 */
export async function runWithCredentials(dn: Devnotes, keychain: Keychain, req: RunRequest): Promise<RunOutcome> {
  const command = req.command.trim();
  if (!command) throw new Error('Give a command to run.');
  if (command.length > MAX_COMMAND) throw new Error(`Commands are limited to ${MAX_COMMAND} characters so the approval prompt can show all of it. Put longer steps in a script and run that.`);
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(command)) throw new Error('Use a single-line command (no newlines or control characters), so the approval prompt shows exactly what runs.');
  const envNames = [...new Set(req.envNames)];
  if (!envNames.length) throw new Error('Name at least one env variable (see list_credentials).');
  const cwd = req.cwd ? path.resolve(expandHome(req.cwd)) : undefined;
  if (cwd && !(existsSync(cwd) && statSync(cwd).isDirectory())) throw new Error(`No folder ${req.cwd}`);

  await dn.assertWritable(); // every run is logged, so don't ask for, or do, one that couldn't be
  const creds = await resolve(dn, keychain, envNames, req.project);
  const ids = creds.map((c) => c.id);
  const reason = `let Claude run “${command}”${cwd ? ` in ${tilde(cwd)}` : ''} with ${envNames.join(', ')}`;
  let values: Map<string, string>;
  try {
    values = await keychain.read(ids, reason);
  } catch (e) {
    if (e instanceof DeniedError) {
      await dn.noteCredentialAccess(ids, { action: 'denied', by: 'claude', detail: command });
      throw new Error('The user did not approve this run. Ask them before trying again.');
    }
    throw e;
  }
  const env: Record<string, string> = {};
  for (const c of creds) env[c.env!] = values.get(c.id)!;
  values.clear();

  const timeoutMs = Math.min(Math.max(req.timeoutSeconds ?? 300, 1), 1800) * 1000;
  const result = await runMasked({ command, env, timeoutMs, ...(cwd ? { cwd } : {}) });
  const shown = maskValues(command, Object.values(env)).text;
  await dn.noteCredentialAccess(ids, { action: 'ran', by: 'claude', detail: `${shown} → ${result.timedOut ? 'timed out' : `exit ${result.exitCode ?? result.signal}`}` });
  return { ...result, ran: shown, with: envNames };
}

export function registerCredentialTools(server: McpServer, deps: { dn: Devnotes; keychain: Keychain }, wrap: {
  read: <A>(fn: (a: A) => Promise<unknown>) => (a: A) => Promise<any>;
  write: <A>(fn: (a: A) => Promise<unknown>) => (a: A) => Promise<any>;
}) {
  const { dn, keychain } = deps;

  server.registerTool('list_credentials', {
    description: 'List the credentials the user keeps for a project: names and env variable names only (values are never available to you). Use the env names with run_with_credentials.',
    inputSchema: { project: z.string().optional().describe('Project slug') },
    annotations: { readOnlyHint: true },
  }, wrap.read(async ({ project }: { project?: string | undefined }) => {
    const list = await dn.listCredentials(project);
    const stored = await keychain.has(list.map((c) => c.id)).catch(() => new Set<string>());
    return list.map((c) => ({ id: c.id, name: c.name, project: c.project, type: c.type, ...(c.env ? { env: c.env } : {}), hasValue: stored.has(c.id) }));
  }));

  server.registerTool('add_credential_placeholder', {
    description: 'Record that a project needs a credential (name and env variable), without its value. The user adds the value themselves in the Devnotes dashboard. Never ask the user to paste a secret into the chat.',
    inputSchema: {
      project: z.string().describe('Project slug'),
      name: z.string().describe('e.g. "Stripe secret key"'),
      env: z.string().regex(ENV_NAME).describe('Env variable the value goes in, e.g. STRIPE_SECRET_KEY'),
      type: CredentialType.optional(),
      usedBy: z.string().optional().describe('What uses it, e.g. "npm run sync"'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  }, wrap.write(async (a: { project: string; name: string; env: string; type?: z.infer<typeof CredentialType> | undefined; usedBy?: string | undefined }) => {
    const c = await dn.addCredential({ name: a.name, project: a.project, env: a.env, ...(a.type ? { type: a.type } : {}), ...(a.usedBy ? { usedBy: a.usedBy } : {}) });
    await dn.noteCredentialAccess([c.id], { action: 'created', by: 'claude' });
    return { id: c.id, name: c.name, project: c.project, env: c.env, hasValue: false, next: 'Ask the user to add the value in the Devnotes dashboard (Credentials). Do not ask for it in chat.' };
  }));

  server.registerTool('run_with_credentials', {
    description:
      'Run a shell command with credential values in its environment, by env variable name. The user approves each run with Touch ID, seeing the exact command. ' +
      'Every value is replaced with •••• in the output you get back. One line, at most 500 characters; for more, run a script. ' +
      'Never try to print, encode or send a value anywhere: the user sees the command before approving it.',
    inputSchema: {
      command: z.string().describe('Shell command (run with /bin/sh -c), e.g. "npm run sync"'),
      env_names: z.array(z.string().regex(ENV_NAME)).min(1).describe('Env variables to fill from the vault, e.g. ["STRIPE_SECRET_KEY"]'),
      cwd: z.string().optional().describe('Folder to run in (absolute, or starting with ~)'),
      project: z.string().optional().describe('Project slug, if the same env name exists in several projects'),
      timeout_seconds: z.number().int().min(1).max(1800).optional().describe('Default 300'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  }, wrap.write(async (a: { command: string; env_names: string[]; cwd?: string | undefined; project?: string | undefined; timeout_seconds?: number | undefined }) =>
    runWithCredentials(dn, keychain, { command: a.command, envNames: a.env_names, cwd: a.cwd, project: a.project, timeoutSeconds: a.timeout_seconds })));
}
