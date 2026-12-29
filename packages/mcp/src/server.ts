import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  ConflictError, VERSION, ProjectStatus,
  type Devnotes, type SearchIndex, type Project, type Note, type SearchDoc,
} from '@devnotes/core';
import { helperKeychain, type Keychain } from '@devnotes/keychain';
import { registerCredentialTools } from './credentials.js';

export interface ServerDeps {
  dn: Devnotes;
  index: SearchIndex;
  /** Offer the credential tools. Off unless the user turned credentials on (docs/CREDENTIALS.md). */
  credentials?: boolean;
  /** Where credential values live; the macOS Keychain helper unless a test passes a fake. */
  keychain?: Keychain;
}

// ------------------------------------------------------------------ result shaping

/** Card without the internal file path. */
const projectOut = (p: Project) => ({
  slug: p.slug, name: p.meta.name, status: p.meta.status,
  ...(p.meta.path ? { path: p.meta.path } : {}),
  tags: p.meta.tags, created: p.meta.created, updated: p.meta.updated,
  sections: p.sections, version: p.version,
});

const noteSummary = (n: Note) => ({
  id: n.meta.id, project: n.meta.project, title: n.meta.title, tags: n.meta.tags,
  source: n.meta.source, created: n.meta.created, updated: n.meta.updated,
});
const noteOut = (n: Note) => ({ ...noteSummary(n), body: n.body, version: n.version });

/** The card as markdown, for the project resource. */
export function projectMarkdown(p: Project): string {
  const facts = [`status: ${p.meta.status}`, p.meta.path && `path: ${p.meta.path}`, p.meta.tags.length && `tags: ${p.meta.tags.join(', ')}`]
    .filter(Boolean).join(' · ');
  const sections = Object.entries(p.sections).map(([h, t]) => (t ? `## ${h}\n${t}` : `## ${h}`));
  return [`# ${p.meta.name}`, facts, ...sections].join('\n\n') + '\n';
}

const ok = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value ?? null) }] });

function fail(e: unknown): CallToolResult {
  const text =
    e instanceof ConflictError ? 'It changed since it was read, fetch it again and retry with the new version.'
    : e instanceof Error ? e.message
    : String(e);
  return { isError: true, content: [{ type: 'text', text }] };
}

// ------------------------------------------------------------------ input pieces

const project = z.string().describe('Project slug, e.g. "trail-monitor" (see list_projects)');
const optProject = project.optional();
const id = z.string().describe('Item id (ULID)');
const tags = z.array(z.string()).optional();
const expectedVersion = z.string().optional()
  .describe('The version you read. If the file changed since, the write is refused instead of overwriting.');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const kinds = ['project', 'note', 'link', 'todo', 'task', 'journal'] as const satisfies readonly SearchDoc['kind'][];

const READ = { readOnlyHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false } as const;

// ------------------------------------------------------------------ server

export function createServer({ dn, index, credentials = false, keychain = helperKeychain() }: ServerDeps): McpServer {
  const server = new McpServer({ name: 'devnotes', version: VERSION });

  // Writes made here mark the index stale so the next search sees them without waiting for the watcher.
  let stale = false;

  const read = <A>(fn: (args: A) => Promise<unknown>) => async (args: A) => {
    try { return ok(await fn(args)); } catch (e) { return fail(e); }
  };
  const write = <A>(fn: (args: A) => Promise<unknown>) => async (args: A) => {
    try { return ok(await fn(args)); } catch (e) { return fail(e); } finally { stale = true; }
  };

  // ---------------------------------------------------------------- projects

  server.registerTool('list_projects', {
    description: "List the user's projects with status and where they left off. Start here to find a project slug.",
    annotations: READ,
  }, read(async () => dn.listProjects()));

  server.registerTool('get_project', {
    description: 'Get a project card: what it is, where it lives, how to run it, accounts, decisions, where they left off. Returns a version for update_project.',
    inputSchema: { project },
    annotations: READ,
  }, read(async ({ project }) => projectOut(await dn.getProject(project))));

  server.registerTool('create_project', {
    description: 'Create a project card. Use when the user starts tracking a new project. `path` is its folder, so sessions there find it.',
    inputSchema: {
      name: z.string().min(1),
      path: z.string().optional().describe('Project folder, e.g. ~/code/app'),
      what: z.string().optional().describe('One or two lines: what it is'),
      tags,
    },
    annotations: WRITE,
  }, write(async (a) => projectOut(await dn.createProject(a))));

  server.registerTool('update_project', {
    description: 'Replace or append to one section of a project card (e.g. "How to run", "Decisions and gotchas", "Where you left off"), creating it if missing; and/or set the status (paused, done). Replaced text is kept in the trash. Projects are never deleted: mark them done.',
    inputSchema: {
      project,
      section: z.string().min(1).optional().describe('Section heading, e.g. "Where you left off". Needs text.'),
      text: z.string().optional(),
      mode: z.enum(['replace', 'append']).optional().describe('Default replace'),
      status: ProjectStatus.optional(),
      expectedVersion,
    },
    annotations: WRITE,
  }, write(async ({ project, section, text, mode, status, expectedVersion }) => {
    if ((section === undefined) !== (text === undefined)) throw new Error('Pass section and text together.');
    if (section === undefined && !status) throw new Error('Nothing to update: pass section and text, or status.');
    // The first write checks the caller's version; the second checks the version the first produced.
    let version = expectedVersion;
    let p: Project | undefined;
    if (status) { p = await dn.updateProjectMeta(project, { status }, version); version = p.version; }
    if (section !== undefined)
      p = await dn.updateProjectSection(project, section, text!, { keepReplaced: true, ...(mode ? { mode } : {}), ...(version ? { expectedVersion: version } : {}) });
    return projectOut(p!);
  }));

  server.registerTool('find_project_for_path', {
    description: 'Find the project whose folder contains a working directory. Use at the start of a session to know which project you are in. Returns null if none.',
    inputSchema: { cwd: z.string().describe('Absolute path or ~/…') },
    annotations: READ,
  }, read(async ({ cwd }) => dn.findProjectForPath(cwd)));

  // ---------------------------------------------------------------- search

  server.registerTool('search', {
    description: "Full-text search across cards, notes, links, todos, tasks and journal. Use when the user asks \"how did I…\", \"where was…\", or to recall anything before answering.",
    inputSchema: {
      query: z.string().min(1),
      project: optProject,
      types: z.array(z.enum(kinds)).optional(),
      limit: z.number().int().min(1).max(100).optional(),
    },
    annotations: READ,
  }, read(async ({ query, project, types, limit }) => {
    if (stale) { stale = false; await index.rebuild(); }
    return index.search(query, { ...(project ? { project } : {}), ...(types ? { kinds: types } : {}), ...(limit ? { limit } : {}) })
      .map(({ path: _path, ...hit }) => hit);
  }));

  // ---------------------------------------------------------------- notes

  server.registerTool('add_note', {
    description: 'Save a note to a project. Use when the user says remember/save/note this, or to record a decision, gotcha or how-to.',
    inputSchema: {
      project,
      title: z.string().min(1),
      body: z.string().describe('Markdown'),
      tags: tags.describe('e.g. decision, gotcha, how-to'),
    },
    annotations: WRITE,
  }, write(async (a) => noteOut(await dn.addNote({ ...a, source: 'claude' }))));

  server.registerTool('get_note', {
    description: 'Read one note in full. Returns a version for update_note.',
    inputSchema: { id },
    annotations: READ,
  }, read(async ({ id }) => noteOut(await dn.getNote(id))));

  server.registerTool('update_note', {
    description: "Change a note's title, body or tags. Only the fields you pass change; the version replaced is kept in the trash.",
    inputSchema: { id, title: z.string().min(1).optional(), body: z.string().optional(), tags, expectedVersion },
    annotations: WRITE,
  }, write(async ({ id, expectedVersion, ...patch }) => noteOut(await dn.updateNote(id, patch, expectedVersion, { keepReplaced: true }))));

  server.registerTool('list_notes', {
    description: 'List note titles, tags and dates (no bodies), newest first. Use get_note to read one.',
    inputSchema: { project: optProject },
    annotations: READ,
  }, read(async ({ project }) => {
    if (project) await dn.getProject(project);
    return (await dn.listNotes(project)).map(noteSummary);
  }));

  // ---------------------------------------------------------------- links

  server.registerTool('save_link', {
    description: 'Save a link to a project (docs, dashboards, repos, tickets). Use when the user shares a URL worth keeping.',
    inputSchema: {
      project, title: z.string().min(1), url: z.string().url(),
      why: z.string().optional().describe('Why it matters, a few words'),
    },
    annotations: WRITE,
  }, write(async ({ project, ...link }) => dn.addLink(project, link)));

  server.registerTool('list_links', {
    description: "List saved links, for one project or all.",
    inputSchema: { project: optProject },
    annotations: READ,
  }, read(async ({ project }) => dn.listLinks(project)));

  // ---------------------------------------------------------------- todos

  server.registerTool('add_todo', {
    description: 'Add a todo to a project checklist. Use when the user says "todo", "remind me to", or a follow-up comes up.',
    inputSchema: { project, text: z.string().min(1) },
    annotations: WRITE,
  }, write(async ({ project, text }) => dn.addTodo(project, text)));

  server.registerTool('complete_todo', {
    description: 'Tick a todo off (or untick it with done: false).',
    inputSchema: { id, done: z.boolean().optional().describe('Default true') },
    annotations: WRITE,
  }, write(async ({ id, done }) => dn.setTodoDone(id, done ?? true)));

  server.registerTool('list_todos', {
    description: 'List todos, for one project or all. Open ones only unless includeDone is true.',
    inputSchema: { project: optProject, includeDone: z.boolean().optional() },
    annotations: READ,
  }, read(async ({ project, includeDone }) => dn.listTodos(project, { includeDone: includeDone ?? false })));

  // ---------------------------------------------------------------- tasks (kanban)

  server.registerTool('add_task', {
    description: 'Add a card to a project board. Columns default to Backlog, This week, In progress, Done.',
    inputSchema: {
      project, title: z.string().min(1),
      column: z.string().optional().describe('Default Backlog'),
      due: date.optional(),
    },
    annotations: WRITE,
  }, write(async ({ project, ...task }) => dn.addTask(project, task)));

  server.registerTool('move_task', {
    description: 'Move a board card to another column, e.g. to "In progress" or "Done".',
    inputSchema: {
      id, column: z.string().min(1),
      position: z.number().int().min(0).optional().describe('Index among that column\'s cards; default end'),
    },
    annotations: WRITE,
  }, write(async ({ id, column, position }) => dn.moveTask(id, column, position)));

  server.registerTool('list_tasks', {
    description: 'List board cards with their column, for one project or all.',
    inputSchema: { project: optProject, column: z.string().optional() },
    annotations: READ,
  }, read(async ({ project, column }) => dn.listTasks({ ...(project ? { project } : {}), ...(column ? { column } : {}) })));

  // ---------------------------------------------------------------- journal

  server.registerTool('add_journal_entry', {
    description: "Add a timestamped entry to today's journal. Use source \"session\" for a summary of this session's work, \"you\" for words the user dictates.",
    inputSchema: {
      text: z.string().min(1),
      project: optProject.describe('Project slug; omit for a general entry'),
      source: z.enum(['you', 'session']),
    },
    annotations: WRITE,
  }, write(async (a) => dn.addJournalEntry(a)));

  server.registerTool('get_journal', {
    description: 'Read journal entries, newest first. Use for "what did I do yesterday / last week".',
    inputSchema: { from: date.optional(), to: date.optional(), project: optProject },
    annotations: READ,
  }, read(async ({ from, to, project }) => dn.getJournal({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(project ? { project } : {}) })));

  // ---------------------------------------------------------------- trash

  server.registerTool('delete', {
    description: 'Move a note, link, todo, task or journal entry to the trash. Recoverable with restore; nothing is deleted for good.',
    inputSchema: { id },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
  }, write(async ({ id }) => dn.trash(id)));

  server.registerTool('restore', {
    description: 'Put something back from the trash. Get the trashId from list_trash.',
    inputSchema: { trashId: z.string() },
    annotations: WRITE,
  }, write(async ({ trashId }) => dn.restore(trashId)));

  server.registerTool('list_trash', {
    description: 'List what is in the trash, newest first.',
    annotations: READ,
  }, read(async () => (await dn.listTrash()).map(({ raw: _raw, ...r }) => r)));

  // ---------------------------------------------------------------- credentials (names only; values stay in the Keychain)

  if (credentials) registerCredentialTools(server, { dn, keychain }, { read, write });

  // ---------------------------------------------------------------- resources

  server.registerResource('project', new ResourceTemplate('devnotes://project/{slug}', {
    list: async () => ({
      resources: (await dn.listProjects()).map((p) => ({
        uri: `devnotes://project/${p.slug}`, name: p.name, mimeType: 'text/markdown',
      })),
    }),
  }), {
    title: 'Project card',
    description: 'A project card as markdown',
    mimeType: 'text/markdown',
  }, async (uri, { slug }) => {
    const p = await dn.getProject(String(slug));
    return { contents: [{ uri: uri.href, mimeType: 'text/markdown', text: projectMarkdown(p) }] };
  });

  return server;
}
