import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { z, ZodError } from 'zod';
import { DeniedError, KeychainError, helperKeychain, type Keychain } from '@devnotes/keychain';
import {
  ConflictError, NotFoundError, VERSION, ProjectStatus, CredentialType, ENV_NAME, type Credential, type Settings,
  type Devnotes, type SearchIndex, type ChangeEvent, type Project, type Note,
} from '@devnotes/core';

export interface AppOptions {
  dn: Devnotes;
  index: SearchIndex;
  /** Built web app to serve at /. Skipped if missing (e.g. when Vite serves it in dev). */
  webRoot?: string;
  logger?: boolean;
  /** Where credential values live; the macOS Keychain helper unless a test passes a fake. */
  keychain?: Keychain;
  /** Seconds before a copied secret is cleared from the clipboard (if still there). */
  clipboardSeconds?: number;
}

export interface DashboardApp {
  app: FastifyInstance;
  /** Push a file change to every open dashboard (Server-Sent Events). */
  broadcast(e: ChangeEvent): void;
}

/** Header every write must carry. Browsers can't add it to a cross-site form post without CORS, which we never grant. */
export const WRITE_HEADER = 'x-devnotes';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const hostname = (host: string) => (host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0]!);

// ------------------------------------------------------------------ shapes

export const projectOut = (p: Project) => ({
  slug: p.slug, name: p.meta.name, status: p.meta.status, ...(p.meta.path ? { path: p.meta.path } : {}),
  tags: p.meta.tags, created: p.meta.created, updated: p.meta.updated, sections: p.sections, version: p.version,
});

const snippet = (body: string) => body.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`\[\]]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160);

export const noteSummary = (n: Note) => ({
  id: n.meta.id, project: n.meta.project, title: n.meta.title, tags: n.meta.tags, source: n.meta.source,
  created: n.meta.created, updated: n.meta.updated, snippet: snippet(n.body),
});
export const noteOut = (n: Note) => ({
  id: n.meta.id, project: n.meta.project, title: n.meta.title, tags: n.meta.tags, source: n.meta.source,
  created: n.meta.created, updated: n.meta.updated, body: n.body, version: n.version, file: n.file,
});

// ------------------------------------------------------------------ input schemas

const tags = z.array(z.string().trim().min(1)).optional();
const expectedVersion = z.string().optional();
/** "Keep mine": the version being overwritten goes to the trash. */
const keepReplaced = z.boolean().default(false);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');
const S = {
  newProject: z.object({ name: z.string().trim().min(1), path: z.string().trim().min(1).optional(), what: z.string().optional(), tags }),
  projectMeta: z.object({
    name: z.string().trim().min(1).optional(), status: ProjectStatus.optional(),
    path: z.string().trim().min(1).optional(), tags, expectedVersion,
  }),
  section: z.object({ heading: z.string().trim().min(1), text: z.string(), mode: z.enum(['replace', 'append']).optional(), expectedVersion, keepReplaced }),
  newLink: z.object({ title: z.string().trim().min(1), url: z.string().url(), why: z.string().optional() }),
  link: z.object({ title: z.string().trim().min(1).optional(), url: z.string().url().optional(), why: z.string().optional() }),
  newTodo: z.object({ text: z.string().trim().min(1) }),
  todo: z.object({ text: z.string().trim().min(1).optional(), done: z.boolean().optional() }),
  newNote: z.object({ project: z.string(), title: z.string().trim().min(1), body: z.string(), tags }),
  note: z.object({ title: z.string().trim().min(1).optional(), body: z.string().optional(), tags, project: z.string().optional(), expectedVersion, keepReplaced }),
  search: z.object({ q: z.string().default(''), project: z.string().optional(), limit: z.coerce.number().int().min(1).max(100).optional() }),
  slug: z.object({ slug: z.string() }),
  id: z.object({ id: z.string() }),
  projectQuery: z.object({ project: z.string().optional() }),
  newTask: z.object({ title: z.string().trim().min(1), column: z.string().trim().min(1).optional(), due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }),
  moveTask: z.object({ column: z.string().trim().min(1), position: z.number().int().min(0).optional() }),
  journalQuery: z.object({ from: day.optional(), to: day.optional(), project: z.string().optional() }),
  newEntry: z.object({ text: z.string(), project: z.string().optional() }),
  purge: z.object({ confirm: z.literal('purge') }),
  settings: z.object({ sessionSummaries: z.boolean() }).strict(),
  newCredential: z.object({
    name: z.string().trim().min(1), project: z.string(), type: CredentialType.optional(),
    env: z.string().regex(ENV_NAME, 'env names look like STRIPE_SECRET_KEY').optional(),
    username: z.string().optional(), rotateDays: z.number().int().positive().optional(),
    expires: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), usedBy: z.string().optional(),
    value: z.string().min(1).max(65536).optional(),
  }),
  credential: z.object({
    name: z.string().trim().min(1).optional(), project: z.string().optional(), type: CredentialType.optional(),
    // '' or null clears an optional field
    env: z.union([z.string().regex(ENV_NAME, 'env names look like STRIPE_SECRET_KEY'), z.literal(''), z.null()]).optional(),
    username: z.string().nullable().optional(), rotateDays: z.number().int().positive().nullable().optional(),
    expires: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.literal(''), z.null()]).optional(),
    usedBy: z.string().nullable().optional(), expectedVersion,
  }),
  value: z.object({ value: z.string().min(1).max(65536) }),
};

/** A credential as the dashboard sees it: metadata plus whether the Keychain holds a value. Never the value. */
export const credentialOut = (c: Credential, stored: Set<string>) => ({ ...c, hasValue: stored.has(c.id) });

/** Splits today's-entry text: "- [ ] x" lines become todos, the rest is the journal entry. */
export function splitEntry(text: string): { entry: string; todos: string[] } {
  const todos: string[] = [];
  const rest: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*[-*] \[ \]\s+(.+)$/.exec(line);
    if (m) todos.push(m[1]!.trim()); else rest.push(line);
  }
  return { entry: rest.join('\n').trim(), todos };
}

const PAGE_HEADERS = {
  'content-security-policy': [
    "default-src 'self'", "img-src 'self' data:", "style-src-attr 'unsafe-inline'", // markdown table alignment
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join('; '),
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

// ------------------------------------------------------------------ app

export function createApp({ dn, index, webRoot, logger = false, keychain = helperKeychain(), clipboardSeconds = 30 }: AppOptions): DashboardApp {
  const app = Fastify({ logger });
  const clients = new Set<FastifyReply>();
  let stale = false;

  // Only answer requests addressed to this machine: blocks DNS-rebinding pages from reading the API.
  app.addHook('onRequest', async (req, reply) => {
    if (!LOCAL_HOSTS.has(hostname(req.headers.host ?? ''))) return reply.code(403).send({ error: 'Forbidden host' });
    const origin = req.headers.origin;
    if (origin) {
      let ok = false;
      try { ok = LOCAL_HOSTS.has(hostname(new URL(origin).host)); } catch { /* not a URL */ }
      if (!ok) return reply.code(403).send({ error: 'Forbidden origin' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers[WRITE_HEADER] !== '1')
      return reply.code(403).send({ error: `Writes need the ${WRITE_HEADER} header` });
  });

  // Credentials are off unless settings.json says otherwise: as if the routes weren't there.
  app.addHook('preHandler', async (req, reply) => {
    if (req.routeOptions.url?.startsWith('/api/credentials') && (await dn.getSettings()).credentials !== true)
      return reply.code(404).send({ error: 'Credentials are turned off (see docs/CREDENTIALS.md)' });
  });

  // The page may load and talk to nothing but this server, whatever a note contains.
  app.addHook('onSend', async (_req, reply) => { reply.headers(PAGE_HEADERS); });

  // Anything written here makes the search index stale until the next search rebuilds it.
  app.addHook('onResponse', async (req) => { if (req.method !== 'GET' && req.method !== 'HEAD') stale = true; });

  app.setErrorHandler((e: unknown, _req, reply) => {
    if (e instanceof ConflictError) return reply.code(409).send({ error: 'Changed since you opened it', code: 'CONFLICT', current: e.actual });
    if (e instanceof NotFoundError) return reply.code(404).send({ error: e.message, code: 'NOT_FOUND' });
    if (e instanceof DeniedError) return reply.code(403).send({ error: 'Not approved', code: 'DENIED' });
    if (e instanceof KeychainError) return reply.code(e.code === 'unavailable' ? 503 : 500).send({ error: e.message, code: 'KEYCHAIN' });
    if (e instanceof ZodError) return reply.code(400).send({ error: e.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ') });
    const err = e as { statusCode?: number; message?: string };
    const code = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    return reply.code(code).send({ error: err.message ?? String(e) });
  });

  // ---------------------------------------------------------------- projects

  app.get('/api/health', async () => ({ ok: true, root: dn.root, version: VERSION, readOnly: await dn.formatProblem() }));

  const settingsOut = (s: Settings) => ({ sessionSummaries: s.sessionSummaries === true, credentials: s.credentials === true });
  app.get('/api/settings', async () => settingsOut(await dn.getSettings()));
  app.put('/api/settings', async (req) => settingsOut(await dn.updateSettings(S.settings.parse(req.body))));

  app.get('/api/projects', async () => dn.listProjects());

  app.post('/api/projects', async (req, reply) => {
    const p = await dn.createProject(S.newProject.parse(req.body));
    return reply.code(201).send(projectOut(p));
  });

  /** Everything the project home shows, in one request. */
  app.get('/api/projects/:slug', async (req) => {
    const { slug } = S.slug.parse(req.params);
    const project = await dn.getProject(slug);
    const [links, todos, tasks, notes, journal] = await Promise.all([
      dn.listLinks(slug), dn.listTodos(slug), dn.listTasks({ project: slug }), dn.listNotes(slug), dn.getJournal({ project: slug }),
    ]);
    return { project: projectOut(project), links, todos, tasks, notes: notes.map(noteSummary), journal: journal.slice(0, 5) };
  });

  app.patch('/api/projects/:slug', async (req) => {
    const { slug } = S.slug.parse(req.params);
    const { expectedVersion, ...patch } = S.projectMeta.parse(req.body);
    return projectOut(await dn.updateProjectMeta(slug, patch, expectedVersion));
  });

  app.put('/api/projects/:slug/sections', async (req) => {
    const { slug } = S.slug.parse(req.params);
    const { heading, text, mode, expectedVersion, keepReplaced } = S.section.parse(req.body);
    return projectOut(await dn.updateProjectSection(slug, heading, text, { keepReplaced, ...(mode ? { mode } : {}), ...(expectedVersion ? { expectedVersion } : {}) }));
  });

  // ---------------------------------------------------------------- links & todos

  app.post('/api/projects/:slug/links', async (req, reply) => {
    const { slug } = S.slug.parse(req.params);
    return reply.code(201).send(await dn.addLink(slug, S.newLink.parse(req.body)));
  });
  app.patch('/api/links/:id', async (req) => dn.updateLink(S.id.parse(req.params).id, S.link.parse(req.body)));

  app.post('/api/projects/:slug/todos', async (req, reply) => {
    const { slug } = S.slug.parse(req.params);
    return reply.code(201).send(await dn.addTodo(slug, S.newTodo.parse(req.body).text));
  });
  app.patch('/api/todos/:id', async (req) => dn.updateTodo(S.id.parse(req.params).id, S.todo.parse(req.body)));

  // ---------------------------------------------------------------- notes

  app.get('/api/notes', async (req) => {
    const { project } = S.projectQuery.parse(req.query);
    if (project) await dn.getProject(project);
    return (await dn.listNotes(project)).map(noteSummary);
  });

  app.post('/api/notes', async (req, reply) => {
    const n = await dn.addNote({ ...S.newNote.parse(req.body), source: 'you' });
    return reply.code(201).send(noteOut(n));
  });

  app.get('/api/notes/:id', async (req) => noteOut(await dn.getNote(S.id.parse(req.params).id)));

  /** Edit and/or move a note. The version check applies to the first write; a move then checks the version the edit produced. */
  app.put('/api/notes/:id', async (req) => {
    const { id } = S.id.parse(req.params);
    const { expectedVersion, keepReplaced, project, ...patch } = S.note.parse(req.body);
    let version = expectedVersion;
    let note: Note | undefined;
    if (patch.title !== undefined || patch.body !== undefined || patch.tags !== undefined) {
      note = await dn.updateNote(id, patch, version, { keepReplaced });
      version = note.version;
    }
    if (project) note = await dn.moveNote(id, project, version);
    return noteOut(note ?? (await dn.getNote(id)));
  });

  // ---------------------------------------------------------------- board

  app.get('/api/board', async (req) => {
    const { project } = S.projectQuery.parse(req.query);
    const [columns, tasks] = await Promise.all([dn.listColumns(project), dn.listTasks(project ? { project } : {})]);
    for (const t of tasks) if (!columns.some((c) => c.toLowerCase() === t.column.toLowerCase())) columns.push(t.column);
    return { columns, tasks };
  });

  app.post('/api/projects/:slug/tasks', async (req, reply) => {
    const t = await dn.addTask(S.slug.parse(req.params).slug, S.newTask.parse(req.body));
    return reply.code(201).send(t);
  });

  app.patch('/api/tasks/:id', async (req) => {
    const { column, position } = S.moveTask.parse(req.body);
    return dn.moveTask(S.id.parse(req.params).id, column, position);
  });

  // ---------------------------------------------------------------- journal

  app.get('/api/journal', async (req) => {
    const { from, to, project } = S.journalQuery.parse(req.query);
    return dn.getJournal({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(project ? { project } : {}) });
  });

  /** Today's entry box. Checks the project first so a bad slug writes nothing at all. */
  app.post('/api/journal', async (req, reply) => {
    const { text, project } = S.newEntry.parse(req.body);
    const { entry, todos } = splitEntry(text);
    if (!entry && !todos.length) return reply.code(400).send({ error: 'Write something first' });
    if (todos.length && !project) return reply.code(400).send({ error: 'Pick a project for the "- [ ]" todos' });
    if (project) await dn.getProject(project);
    const added = [];
    for (const t of todos) added.push(await dn.addTodo(project!, t));
    const saved = entry ? await dn.addJournalEntry({ text: entry, source: 'you', ...(project ? { project } : {}) }) : null;
    return reply.code(201).send({ entry: saved, todos: added });
  });

  // ---------------------------------------------------------------- trash & search

  /** "Delete" from the dashboard: moves a note, link or todo to the trash. */
  app.delete('/api/items/:id', async (req) => dn.trash(S.id.parse(req.params).id));
  /** Undo for the delete above, and the Trash screen's Restore. */
  app.post('/api/trash/:trashId/restore', async (req) => dn.restore(z.object({ trashId: z.string() }).parse(req.params).trashId));
  app.get('/api/trash', async () => dn.listTrash());
  /**
   * "Empty items older than 30 days": the only caller of purgeTrash anywhere. The age is fixed,
   * and the body must say {"confirm":"purge"} so nothing can empty the trash by accident.
   */
  app.post('/api/trash/purge', async (req) => {
    S.purge.parse(req.body ?? {});
    // A purged credential takes its Keychain value with it; if that fails it stays in the trash.
    const removed = await dn.purgeTrash(30, async (r) => {
      if (r.kind === 'credential') await keychain.delete((JSON.parse(r.raw!) as { id: string }).id);
    });
    return { removed };
  });

  // ---------------------------------------------------------------- credentials
  // Values pass through here only on the way into the Keychain (add, replace) and out to the
  // page on Reveal, after Touch ID. Copy goes Keychain -> clipboard without touching this process.

  const clipboardTimers = new Map<ReturnType<typeof setTimeout>, number>(); // timer -> clipboard changeCount
  const noStore = (reply: FastifyReply) => reply.header('cache-control', 'no-store');

  app.get('/api/credentials', async (req) => {
    const { project } = S.projectQuery.parse(req.query);
    const list = await dn.listCredentials(project);
    const stored = await keychain.has(list.map((c) => c.id)).catch(() => new Set<string>());
    return list.map((c) => credentialOut(c, stored));
  });

  app.post('/api/credentials', async (req, reply) => {
    const { value, ...meta } = S.newCredential.parse(req.body);
    const c = await dn.addCredential(meta);
    await dn.noteCredentialAccess([c.id], { action: 'created', by: 'you' });
    if (value) {
      try { await keychain.set(c.id, value, c.name); } catch (e) {
        return reply.code(500).send({ error: `Saved the details, but not the value: ${(e as Error).message}`, code: 'KEYCHAIN', id: c.id });
      }
      await dn.noteCredentialAccess([c.id], { action: 'value set', by: 'you' });
    }
    return reply.code(201).send(credentialOut(await dn.getCredential(c.id), new Set(value ? [c.id] : [])));
  });

  app.patch('/api/credentials/:id', async (req) => {
    const { id } = S.id.parse(req.params);
    const { expectedVersion: v, ...patch } = S.credential.parse(req.body);
    const c = await dn.updateCredential(id, patch as Parameters<Devnotes['updateCredential']>[1], v);
    await dn.noteCredentialAccess([id], { action: 'edited', by: 'you' });
    return credentialOut(c, await keychain.has([id]).catch(() => new Set<string>()));
  });

  app.put('/api/credentials/:id/value', async (req) => {
    const { id } = S.id.parse(req.params);
    const { value } = S.value.parse(req.body);
    const c = await dn.getCredential(id);
    await dn.assertWritable(); // before the Keychain: what happens there has to be recorded after
    await keychain.set(id, value, c.name);
    await dn.noteCredentialAccess([id], { action: 'value set', by: 'you' });
    return credentialOut(await dn.getCredential(id), new Set([id]));
  });

  app.post('/api/credentials/:id/reveal', async (req, reply) => {
    const { id } = S.id.parse(req.params);
    const c = await dn.getCredential(id);
    await dn.assertWritable();
    const value = (await keychain.read([id], `show “${c.name}” in the Devnotes dashboard`)).get(id)!;
    await dn.noteCredentialAccess([id], { action: 'revealed', by: 'you' });
    return noStore(reply).send({ value });
  });

  app.post('/api/credentials/:id/copy', async (req) => {
    const { id } = S.id.parse(req.params);
    const c = await dn.getCredential(id);
    await dn.assertWritable();
    const { changeCount } = await keychain.copy(id, `copy “${c.name}” to the clipboard`);
    await dn.noteCredentialAccess([id], { action: 'copied', by: 'you' });
    const t = setTimeout(() => { clipboardTimers.delete(t); void keychain.clearClipboard(changeCount).catch(() => undefined); }, clipboardSeconds * 1000);
    clipboardTimers.set(t, changeCount);
    return { clearsIn: clipboardSeconds };
  });

  app.get('/api/credentials/:id/log', async (req) => dn.credentialLog(S.id.parse(req.params).id));

  /** Moves the credential's details to the trash; the Keychain value is removed only when the trash is emptied. */
  app.delete('/api/credentials/:id', async (req) => {
    const { id } = S.id.parse(req.params);
    const rec = await dn.trashCredential(id);
    await dn.noteCredentialAccess([id], { action: 'trashed', by: 'you' });
    return rec;
  });

  app.get('/api/search', async (req) => {
    const { q, project, limit } = S.search.parse(req.query);
    if (stale) { stale = false; await index.rebuild(); }
    return index.search(q, { ...(project ? { project } : {}), ...(limit ? { limit } : {}) }).map(({ path: _p, ...hit }) => hit);
  });

  // ---------------------------------------------------------------- live refresh

  app.get('/api/events', (req, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    reply.raw.write('retry: 2000\n\n');
    clients.add(reply);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => { clearInterval(ping); clients.delete(reply); });
  });

  // Before the server closes: it waits for open connections, and an open page's stream never ends
  // on its own, so ending them later (onClose) would leave shutdown waiting forever.
  app.addHook('preClose', async () => {
    for (const c of clients) c.raw.end();
    clients.clear();
  });

  app.addHook('onClose', async () => {
    // Closing early: clear any secret still waiting on the clipboard now rather than leave it there.
    for (const [t, changeCount] of clipboardTimers) {
      clearTimeout(t);
      await keychain.clearClipboard(changeCount).catch(() => undefined);
    }
    clipboardTimers.clear();
  });

  if (webRoot && existsSync(webRoot)) app.register(fastifyStatic, { root: webRoot });

  const broadcast = (e: ChangeEvent) => {
    const msg = `data: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.raw.write(msg);
  };

  return { app, broadcast };
}
