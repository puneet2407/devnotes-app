import { promises as fs } from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { ulid } from 'ulid';
import {
  ConflictError, NotFoundError, KeyedMutex, atomicWrite, readText, expandHome, slugify, localDate, localTime, hash,
} from './fsutil.js';
import { FolderLock } from './lock.js';
import {
  splitSections, joinSections, parseList, serializeList, listItems, findItem, sectionByHeading,
  parseLinkContent, linkContent, parseTodoContent, todoContent, parseJournal, serializeJournal, entryBlock,
  type ListDoc, type RawItem,
} from './markdown.js';
import {
  ProjectMeta, NoteMeta, CredentialMeta, DEFAULT_SECTIONS, DEFAULT_COLUMNS,
  type Credential, type CredentialInput, type CredentialPatch, type CredentialLogEntry,
  type Project, type ProjectSummary, type Note, type Link, type Todo, type Task, type JournalEntry,
  type TrashRecord, type SearchDoc, type Settings,
} from './types.js';

export interface DevnotesOptions {
  /** Defaults to $DEVNOTES_HOME, then ~/devnotes. */
  root?: string;
  /** Injectable clock and id source, for tests. */
  now?: () => Date;
  newId?: () => string;
}

type ListKind = 'links' | 'todos' | 'tasks';
const LIST_TITLES: Record<ListKind, string> = { links: 'Links', todos: 'Todos', tasks: 'Tasks' };
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
const MANIFEST = '.trash/manifest.json';
const VAULT = '.vault.json';
const CRED_LOG = 'credentials';

/**
 * The version of the files in the notes folder that this Devnotes writes, kept in `devnotes.json`. Raise it
 * when an older Devnotes would misread, reject or drop something new; docs/FORMATS.md has the rule.
 */
export const FORMAT = 1;
const FORMAT_FILE = 'devnotes.json';

/** The folder is in a format this Devnotes doesn't know: it can be read, as far as that works, but not written. */
export class FormatError extends Error {
  readonly code = 'FORMAT';
  readonly statusCode = 423;
}

/**
 * Front-matter parse without gray-matter's shared cache, with YAML dates turned back into ISO strings.
 * YAML only: gray-matter picks its parser from the text after the opening `---`, and `---js` is `eval`.
 */
function parseMatter(content: string): { data: Record<string, unknown>; body: string } {
  const lang = /^\uFEFF?---(?!-)([^\n]*)/.exec(content)?.[1]?.trim();
  if (lang && !/^ya?ml$/i.test(lang)) throw new Error('Front matter must be YAML, opened by a line with only ---');
  const m = matter(content, { language: 'yaml' } as any);
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m.data)) data[k] = v instanceof Date ? v.toISOString() : v;
  return { data, body: m.content };
}
/** The body goes in as an object: given a string, gray-matter would parse (and drop) a `---` block at its start. */
const stringifyMatter = (body: string, data: Record<string, unknown>) => {
  const clean = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
  return matter.stringify({ content: body.endsWith('\n') ? body : body + '\n' }, clean);
};

/**
 * The same file with front matter `next` (undefined removes a key) and a new body. Only the lines of
 * keys that changed are rewritten, so fields, comments and date styles typed by hand stay as they were.
 */
function editMatter(content: string, next: Record<string, unknown>, body: string): string {
  const before = parseMatter(content).data;
  const block = /^\uFEFF?---[^\n]*\n([\s\S]*?\n)---[ \t]*\r?(?:\n|$)/.exec(content)?.[1];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (block) {
    const lines = block.split('\n').slice(0, -1);
    for (const k of new Set([...Object.keys(before), ...Object.keys(next)])) {
      if (same(before[k], next[k])) continue;
      const yaml = next[k] === undefined ? [] : stringifyMatter('', { [k]: next[k] }).split('\n---')[0]!.split('\n').slice(1);
      const at = lines.findIndex((l) => l.startsWith(`${k}:`));
      let end = at + 1;
      while (at >= 0 && end < lines.length && /^(\s+\S|- |-$)/.test(lines[end]!)) end++; // the rest of a multi-line value
      if (at < 0) lines.push(...yaml); else lines.splice(at, end - at, ...yaml);
    }
    const out = `---\n${lines.join('\n')}\n---\n${body.endsWith('\n') ? body : body + '\n'}`;
    // YAML has more shapes than the lines above know: use the edit only if it reads back as intended.
    try {
      const got = parseMatter(out);
      const keys = new Set([...Object.keys(got.data), ...Object.keys(next)]);
      if (got.body.trimEnd() === body.trimEnd() && [...keys].every((k) => same(got.data[k], next[k]))) return out;
    } catch { /* not valid YAML any more */ }
  }
  return stringifyMatter(body, next);
}

/** First words of a text, to tell versions apart in the trash. */
const glimpse = (text: string) => text.replace(/\s+/g, ' ').trim().slice(0, 80);
/** Would replacing `old` with `next` drop any of the old text? */
const losesText = (old: string, next: string) => !next.includes(old.trim());

export class Devnotes {
  readonly root: string;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly mutex = new KeyedMutex();
  private readonly lock: FolderLock;

  constructor(opts: DevnotesOptions = {}) {
    this.root = path.resolve(expandHome(opts.root ?? process.env.DEVNOTES_HOME ?? '~/devnotes'));
    this.lock = new FolderLock(this.abs('.devnotes/write.lock'));
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? (() => ulid());
  }

  /** Create what is missing. Changes nothing in a folder this Devnotes can't write to (see `formatProblem`). */
  async init(): Promise<void> {
    if (await this.formatProblem()) return;
    for (const d of ['projects', 'journal', '.trash', '.devnotes']) await fs.mkdir(this.abs(d), { recursive: true });
    if (await readText(this.abs(FORMAT_FILE))) return;
    await this.locked(FORMAT_FILE, async () => {
      if (!(await readText(this.abs(FORMAT_FILE)))) await atomicWrite(this.abs(FORMAT_FILE), JSON.stringify({ format: FORMAT }) + '\n');
    });
  }

  /** Why this Devnotes must not write to the folder, or null. No `devnotes.json` means format 1: it came later. */
  async formatProblem(): Promise<string | null> {
    const r = await readText(this.abs(FORMAT_FILE));
    if (!r) return null;
    let format: unknown;
    try { format = JSON.parse(r.content).format; } catch { /* not ours any more */ }
    if (typeof format !== 'number' || !Number.isInteger(format) || format < 1)
      return `${this.abs(FORMAT_FILE)} is damaged, so Devnotes can't tell which version wrote these notes and only reads them. If you never used a newer Devnotes on this folder, delete that file.`;
    if (format > FORMAT)
      return `These notes were last written by a newer Devnotes (format ${format}; this one knows ${FORMAT}), so this one only reads them. Update Devnotes to make changes.`;
    return null;
  }

  /** Throws when the folder is read-only. Writes check by themselves; call it before doing something a write must follow. */
  async assertWritable(): Promise<void> {
    const problem = await this.formatProblem();
    if (problem) throw new FormatError(problem);
  }

  // ---------------------------------------------------------------- paths & raw files

  abs(rel: string): string {
    const p = path.resolve(this.root, rel);
    if (p !== this.root && !p.startsWith(this.root + path.sep)) throw new Error(`Path escapes the notes folder: ${rel}`);
    return p;
  }
  rel(abs: string): string { return path.relative(this.root, abs).split(path.sep).join('/'); }

  private iso() { return this.now().toISOString(); }

  private checkSlug(slug: string) {
    if (!SLUG.test(slug)) throw new NotFoundError(`No project "${slug}"`);
  }

  /** Read any markdown file, for the dashboard's raw editor. */
  async readFile(rel: string): Promise<{ content: string; version: string }> {
    const r = await readText(this.abs(rel));
    if (!r) throw new NotFoundError(`No file ${rel}`);
    return r;
  }

  /** Save a whole file from the dashboard or another editor. Pass the version you loaded. */
  async writeFile(rel: string, content: string, expectedVersion: string | null): Promise<{ version: string }> {
    if (!rel.endsWith('.md') || rel.startsWith('.trash/') || rel.startsWith('.devnotes/')) throw new Error(`Can't write ${rel}`);
    return this.mutate(rel, () => content, expectedVersion);
  }

  /** Every write runs in here: one at a time per key in this process, and one process at a time per folder. */
  private exclusive<T>(key: string, fn: () => Promise<T>): Promise<T> {
    // Checked every time: a newer Devnotes may have converted the folder while this process was running.
    return this.locked(key, async () => { await this.assertWritable(); return fn(); });
  }
  private locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(key, () => this.lock.hold(fn));
  }

  /**
   * Read-modify-write one file under the lock. Fails with ConflictError when the file
   * isn't at `expectedVersion` (null = must not exist), or when it changes on disk while we work.
   */
  private mutate(
    rel: string,
    fn: (cur: { content: string; version: string } | null) => string | null | Promise<string | null>,
    expectedVersion?: string | null,
  ): Promise<{ version: string }> {
    return this.exclusive(rel, async () => {
      const file = this.abs(rel);
      const cur = await readText(file);
      if (expectedVersion !== undefined && (cur?.version ?? null) !== expectedVersion)
        throw new ConflictError(rel, expectedVersion ?? '(new file)', cur?.version ?? null);
      const next = await fn(cur);
      if (next === null) return { version: cur?.version ?? '' };
      const again = await readText(file);
      if ((again?.version ?? null) !== (cur?.version ?? null)) throw new ConflictError(rel, cur?.version ?? '(new file)', again?.version ?? null);
      return { version: await atomicWrite(file, next) };
    });
  }

  // ---------------------------------------------------------------- projects

  private projectFile(slug: string) { return `projects/${slug}/project.md`; }

  async listProjects(): Promise<ProjectSummary[]> {
    let dirs: string[] = [];
    try { dirs = await fs.readdir(this.abs('projects')); } catch { return []; }
    const out: ProjectSummary[] = [];
    for (const slug of dirs.filter((d) => SLUG.test(d))) {
      try {
        const p = await this.getProject(slug);
        out.push({
          slug, name: p.meta.name, status: p.meta.status, updated: p.meta.updated,
          ...(p.meta.path ? { path: p.meta.path } : {}),
          ...(p.sections['Where you left off'] ? { leftOff: p.sections['Where you left off'] } : {}),
        });
      } catch { /* a folder without a valid project.md is skipped */ }
    }
    return out.sort((a, b) => b.updated.localeCompare(a.updated));
  }

  async getProject(slug: string): Promise<Project> {
    this.checkSlug(slug);
    const file = this.projectFile(slug);
    const r = await readText(this.abs(file));
    if (!r) throw new NotFoundError(`No project "${slug}"`);
    const { data, body } = parseMatter(r.content);
    const meta = ProjectMeta.parse(data);
    const sections: Record<string, string> = {};
    for (const s of splitSections(body)) if (s.heading) sections[s.heading] = s.text;
    return { slug, meta, sections, file, version: r.version };
  }

  async createProject(input: { name: string; path?: string; tags?: string[]; status?: ProjectMeta['status']; what?: string }): Promise<Project> {
    const base = slugify(input.name);
    const t = this.iso();
    const meta = ProjectMeta.parse({
      id: this.newId(), type: 'project', name: input.name, status: input.status ?? 'active',
      path: input.path, tags: input.tags ?? [], created: t, updated: t,
    });
    const sections = DEFAULT_SECTIONS.map((h) => ({ heading: h, text: h === 'What it is' ? input.what ?? '' : '' }));
    return this.exclusive('projects', async () => {
      let slug = base;
      for (let i = 2; await readText(this.abs(this.projectFile(slug))); i++) slug = `${base}-${i}`;
      await this.mutate(this.projectFile(slug), () => stringifyMatter(joinSections(sections), meta), null);
      return this.getProject(slug);
    });
  }

  /**
   * Replace (or append to) one `## ` section. Creates the section if it's missing.
   * `keepReplaced`: put the text this drops in the trash (always set for writes by Claude).
   */
  async updateProjectSection(
    slug: string, heading: string, text: string,
    opts: { mode?: 'replace' | 'append'; expectedVersion?: string; keepReplaced?: boolean } = {},
  ): Promise<Project> {
    this.checkSlug(slug);
    const file = this.projectFile(slug);
    const trashId = this.newId();
    await this.trashing(trashId, () => this.mutate(file, async (cur) => {
      if (!cur) throw new NotFoundError(`No project "${slug}"`);
      const { data, body } = parseMatter(cur.content);
      const sections = splitSections(body);
      const want = heading.trim();
      // With a heading typed twice, getProject shows the last one, so that is the one to change.
      const lastFirst = [...sections].reverse();
      let s = lastFirst.find((x) => x.heading === want) ?? lastFirst.find((x) => x.heading.toLowerCase() === want.toLowerCase());
      if (!s) { s = { heading: want, text: '' }; sections.push(s); }
      const old = s.text;
      s.text = opts.mode === 'append' && old ? `${old}\n${text.trim()}` : text.trim();
      if (opts.keepReplaced && losesText(old, s.text))
        await this.addToManifest({ trashId, kind: 'version', label: glimpse(old), from: file, section: s.heading, raw: old, deletedAt: this.iso() });
      return editMatter(cur.content, { ...data, updated: this.iso() }, joinSections(sections));
    }, opts.expectedVersion));
    return this.getProject(slug);
  }

  async updateProjectMeta(
    slug: string, patch: Partial<Pick<ProjectMeta, 'name' | 'status' | 'path' | 'tags'>>, expectedVersion?: string,
  ): Promise<Project> {
    this.checkSlug(slug);
    await this.mutate(this.projectFile(slug), (cur) => {
      if (!cur) throw new NotFoundError(`No project "${slug}"`);
      const { data, body } = parseMatter(cur.content);
      const meta = ProjectMeta.parse({ ...data, ...patch, updated: this.iso() });
      return editMatter(cur.content, { ...data, ...patch, ...meta }, body);
    }, expectedVersion);
    return this.getProject(slug);
  }

  /** The project whose `path` contains `cwd` (deepest match wins). Used by session hooks. */
  async findProjectForPath(cwd: string): Promise<ProjectSummary | null> {
    const target = path.resolve(expandHome(cwd));
    let best: ProjectSummary | null = null;
    let bestLen = -1;
    for (const p of await this.listProjects()) {
      if (!p.path) continue;
      const root = path.resolve(expandHome(p.path));
      if ((target === root || target.startsWith(root + path.sep)) && root.length > bestLen) { best = p; bestLen = root.length; }
    }
    return best;
  }

  // ---------------------------------------------------------------- notes

  async listNotes(project?: string): Promise<Note[]> {
    const slugs = project ? [project] : (await this.listProjects()).map((p) => p.slug);
    const out: Note[] = [];
    for (const slug of slugs) {
      this.checkSlug(slug);
      let files: string[] = [];
      try { files = await fs.readdir(this.abs(`projects/${slug}/notes`)); } catch { continue; }
      for (const f of files.filter((x) => x.endsWith('.md'))) {
        const note = await this.readNote(`projects/${slug}/notes/${f}`).catch(() => null);
        if (note) out.push(note);
      }
    }
    return out.sort((a, b) => b.meta.updated.localeCompare(a.meta.updated));
  }

  private async readNote(rel: string): Promise<Note | null> {
    const r = await readText(this.abs(rel));
    if (!r) return null;
    const { data, body } = parseMatter(r.content);
    return { meta: NoteMeta.parse(data), body: body.trim(), file: rel, version: r.version };
  }

  async getNote(id: string): Promise<Note> {
    const n = (await this.listNotes()).find((x) => x.meta.id === id);
    if (!n) throw new NotFoundError(`No note ${id}`);
    return n;
  }

  async addNote(input: { project: string; title: string; body: string; tags?: string[]; source?: 'you' | 'claude' }): Promise<Note> {
    await this.getProject(input.project);
    const t = this.iso();
    const meta = NoteMeta.parse({
      id: this.newId(), type: 'note', project: input.project, title: input.title,
      tags: input.tags ?? [], source: input.source ?? 'you', created: t, updated: t,
    });
    const base = `projects/${input.project}/notes/${localDate(this.now())}-${slugify(input.title)}`;
    return this.exclusive(`projects/${input.project}/notes`, async () => {
      let rel = `${base}.md`;
      for (let i = 2; await readText(this.abs(rel)); i++) rel = `${base}-${i}.md`;
      await this.mutate(rel, () => stringifyMatter(input.body.trim(), meta), null);
      return (await this.readNote(rel))!;
    });
  }

  /** `keepReplaced`: if this drops any text, title or tag, put the old version in the trash (always set for writes by Claude). */
  async updateNote(
    id: string, patch: { title?: string; body?: string; tags?: string[] }, expectedVersion?: string, opts: { keepReplaced?: boolean } = {},
  ): Promise<Note> {
    const note = await this.getNote(id);
    const trashId = this.newId();
    await this.trashing(trashId, () => this.mutate(note.file, async (cur) => {
      if (!cur) throw new NotFoundError(`No note ${id}`);
      const { data, body } = parseMatter(cur.content);
      const meta = NoteMeta.parse({ ...data, ...(patch.title ? { title: patch.title } : {}), ...(patch.tags ? { tags: patch.tags } : {}), updated: this.iso() });
      const next = (patch.body ?? body).trim();
      const old = NoteMeta.parse(data);
      if (opts.keepReplaced && (losesText(body, next) || old.title !== meta.title || old.tags.some((t) => !meta.tags.includes(t))))
        await this.addToManifest({ trashId, kind: 'version', label: [old.title, glimpse(body)].filter(Boolean).join(': '), from: note.file, raw: cur.content, deletedAt: this.iso() });
      return editMatter(cur.content, { ...data, ...meta }, next);
    }, expectedVersion));
    return (await this.readNote(note.file))!;
  }

  /** Move a note to another project's notes folder. Its file name and id stay the same. */
  async moveNote(id: string, project: string, expectedVersion?: string): Promise<Note> {
    await this.getProject(project);
    const note = await this.getNote(id);
    if (note.meta.project === project) {
      if (expectedVersion !== undefined && note.version !== expectedVersion) throw new ConflictError(note.file, expectedVersion, note.version);
      return note;
    }
    const base = `projects/${project}/notes/${path.posix.basename(note.file, '.md')}`;
    return this.exclusive(note.file, async () => {
      let rel = `${base}.md`;
      for (let i = 2; await readText(this.abs(rel)); i++) rel = `${base}-${i}.md`;
      const cur = await readText(this.abs(note.file));
      if (!cur) throw new NotFoundError(`No note ${id}`);
      if (expectedVersion !== undefined && cur.version !== expectedVersion) throw new ConflictError(note.file, expectedVersion, cur.version);
      const { data, body } = parseMatter(cur.content);
      const meta = NoteMeta.parse({ ...data, project, updated: this.iso() });
      await this.mutate(rel, () => editMatter(cur.content, { ...data, ...meta }, body.trim()), null);
      // Edited in another editor while we copied: keep the original, drop the copy.
      const again = await readText(this.abs(note.file));
      if (again?.version !== cur.version) {
        await fs.rm(this.abs(rel), { force: true });
        throw new ConflictError(note.file, cur.version, again?.version ?? null);
      }
      await fs.rm(this.abs(note.file));
      return (await this.readNote(rel))!;
    });
  }

  // ---------------------------------------------------------------- list files (links, todos, tasks)

  private listFile(slug: string, kind: ListKind) { return `projects/${slug}/${kind}.md`; }

  /** Parses a list file; lines added by hand without ids get ids, and the file is saved once with them. */
  private async readList(slug: string, kind: ListKind): Promise<{ doc: ListDoc; version: string | null }> {
    const rel = this.listFile(slug, kind);
    const r = await readText(this.abs(rel));
    if (!r) return { doc: this.emptyList(kind), version: null };
    const doc = parseList(r.content, this.newId);
    if (doc.missingIds) {
      try { return { doc, version: (await this.mutate(rel, () => serializeList(doc), r.version)).version }; }
      catch (e) { if (!(e instanceof ConflictError)) throw e; return this.readList(slug, kind); }
    }
    return { doc, version: r.version };
  }

  private emptyList(kind: ListKind): ListDoc {
    const doc: ListDoc = { title: LIST_TITLES[kind], sections: [{ heading: null, lines: [] }], missingIds: 0 };
    if (kind === 'tasks') for (const c of DEFAULT_COLUMNS) doc.sections.push({ heading: c, lines: [] });
    return doc;
  }

  private mutateList(slug: string, kind: ListKind, fn: (doc: ListDoc) => void | Promise<void>, expectedVersion?: string) {
    this.checkSlug(slug);
    return this.mutate(this.listFile(slug, kind), async (cur) => {
      const doc = cur ? parseList(cur.content, this.newId) : this.emptyList(kind);
      await fn(doc);
      return serializeList(doc);
    }, expectedVersion);
  }

  private async projectSlugs(project?: string) {
    if (project) { await this.getProject(project); return [project]; }
    return (await this.listProjects()).map((p) => p.slug);
  }

  /** Locate a list item by id across every project. */
  private async locateItem(id: string): Promise<{ slug: string; kind: ListKind } | null> {
    for (const slug of await this.projectSlugs())
      for (const kind of ['links', 'todos', 'tasks'] as ListKind[]) {
        const { doc } = await this.readList(slug, kind);
        if (findItem(doc, id)) return { slug, kind };
      }
    return null;
  }

  // links
  async listLinks(project?: string): Promise<Link[]> {
    const out: Link[] = [];
    for (const slug of await this.projectSlugs(project)) {
      const { doc } = await this.readList(slug, 'links');
      for (const { item } of listItems(doc)) out.push({ id: item.id, project: slug, ...parseLinkContent(item.content) });
    }
    return out;
  }

  async addLink(project: string, link: { title: string; url: string; why?: string }): Promise<Link> {
    await this.getProject(project);
    const item: RawItem = { id: this.newId(), content: linkContent(link), attrs: {} };
    await this.mutateList(project, 'links', (doc) => { doc.sections[0]!.lines.push({ kind: 'item', item }); });
    return { id: item.id, project, ...parseLinkContent(item.content) };
  }

  /** Change a link's title, url or note. Pass `why: ''` to remove the note. */
  async updateLink(id: string, patch: { title?: string; url?: string; why?: string }): Promise<Link> {
    const loc = await this.locateItem(id);
    if (!loc || loc.kind !== 'links') throw new NotFoundError(`No link ${id}`);
    let result!: Link;
    await this.mutateList(loc.slug, 'links', (doc) => {
      const hit = findItem(doc, id);
      if (!hit) throw new NotFoundError(`No link ${id}`);
      const cur = parseLinkContent(hit.item.content);
      const why = patch.why !== undefined ? patch.why.trim() : cur.why;
      const next = { title: (patch.title ?? cur.title).trim(), url: (patch.url ?? cur.url).trim(), ...(why ? { why } : {}) };
      hit.item.content = linkContent(next);
      result = { id, project: loc.slug, ...parseLinkContent(hit.item.content) };
    });
    return result;
  }

  // todos
  async listTodos(project?: string, opts: { includeDone?: boolean } = {}): Promise<Todo[]> {
    const out: Todo[] = [];
    for (const slug of await this.projectSlugs(project)) {
      const { doc } = await this.readList(slug, 'todos');
      for (const { item } of listItems(doc)) {
        const t = parseTodoContent(item.content);
        if (opts.includeDone !== false || !t.done) out.push({ id: item.id, project: slug, ...t });
      }
    }
    return out;
  }

  async addTodo(project: string, text: string): Promise<Todo> {
    await this.getProject(project);
    const item: RawItem = { id: this.newId(), content: todoContent({ text, done: false }), attrs: {} };
    await this.mutateList(project, 'todos', (doc) => { doc.sections[0]!.lines.push({ kind: 'item', item }); });
    return { id: item.id, project, text, done: false };
  }

  async setTodoDone(id: string, done = true): Promise<Todo> {
    return this.updateTodo(id, { done });
  }

  /** Change a todo's text and/or tick it. */
  async updateTodo(id: string, patch: { text?: string; done?: boolean }): Promise<Todo> {
    const loc = await this.locateItem(id);
    if (!loc || loc.kind !== 'todos') throw new NotFoundError(`No todo ${id}`);
    let result!: Todo;
    await this.mutateList(loc.slug, 'todos', (doc) => {
      const hit = findItem(doc, id);
      if (!hit) throw new NotFoundError(`No todo ${id}`);
      const cur = parseTodoContent(hit.item.content);
      const next = { text: (patch.text ?? cur.text).trim(), done: patch.done ?? cur.done };
      hit.item.content = todoContent(next);
      result = { id, project: loc.slug, ...next };
    });
    return result;
  }

  // tasks (kanban)
  async listTasks(opts: { project?: string; column?: string } = {}): Promise<Task[]> {
    const out: Task[] = [];
    for (const slug of await this.projectSlugs(opts.project)) {
      const { doc } = await this.readList(slug, 'tasks');
      for (const { section, item } of listItems(doc)) {
        const column = section.heading ?? DEFAULT_COLUMNS[0];
        if (opts.column && column.toLowerCase() !== opts.column.toLowerCase()) continue;
        out.push({ id: item.id, project: slug, title: item.content, column, ...(item.attrs.due ? { due: item.attrs.due } : {}) });
      }
    }
    return out;
  }

  /**
   * Board columns: the "## " headings of tasks.md, in file order, merged across projects
   * (first seen wins). Empty columns count; with no tasks.md yet, the default four.
   */
  async listColumns(project?: string): Promise<string[]> {
    const seen = new Map<string, string>();
    for (const slug of await this.projectSlugs(project)) {
      const { doc } = await this.readList(slug, 'tasks');
      for (const sec of doc.sections) if (sec.heading && !seen.has(sec.heading.toLowerCase())) seen.set(sec.heading.toLowerCase(), sec.heading);
    }
    return seen.size ? [...seen.values()] : [...DEFAULT_COLUMNS];
  }

  async addTask(project: string, input: { title: string; column?: string; due?: string }): Promise<Task> {
    await this.getProject(project);
    const column = input.column ?? DEFAULT_COLUMNS[0];
    const item: RawItem = { id: this.newId(), content: input.title.trim(), attrs: input.due ? { due: input.due } : {} };
    let col = column;
    await this.mutateList(project, 'tasks', (doc) => {
      const s = sectionByHeading(doc, column)!;
      col = s.heading!;
      s.lines.push({ kind: 'item', item });
    });
    return { id: item.id, project, title: item.content, column: col, ...(input.due ? { due: input.due } : {}) };
  }

  /** Move a card to another column; `position` is its index among that column's cards (default: end). */
  async moveTask(id: string, column: string, position?: number): Promise<Task> {
    const loc = await this.locateItem(id);
    if (!loc || loc.kind !== 'tasks') throw new NotFoundError(`No task ${id}`);
    let result!: Task;
    await this.mutateList(loc.slug, 'tasks', (doc) => {
      const hit = findItem(doc, id);
      if (!hit) throw new NotFoundError(`No task ${id}`);
      hit.section.lines.splice(hit.index, 1);
      const target = sectionByHeading(doc, column)!;
      const itemIdx = target.lines.map((l, i) => (l.kind === 'item' ? i : -1)).filter((i) => i >= 0);
      const at = position === undefined || position >= itemIdx.length ? target.lines.length : itemIdx[Math.max(0, position)]!;
      target.lines.splice(at, 0, { kind: 'item', item: hit.item });
      result = { id, project: loc.slug, title: hit.item.content, column: target.heading!, ...(hit.item.attrs.due ? { due: hit.item.attrs.due } : {}) };
    });
    return result;
  }

  // ---------------------------------------------------------------- journal

  private journalFile(date: string) { return `journal/${date}.md`; }

  async addJournalEntry(input: { text: string; project?: string; source?: 'you' | 'session'; at?: Date }): Promise<JournalEntry> {
    if (input.project) await this.getProject(input.project);
    const at = input.at ?? this.now();
    const date = localDate(at);
    const e = { id: this.newId(), time: localTime(at), project: input.project ?? 'general', source: input.source ?? 'you', text: input.text.trim() };
    await this.mutate(this.journalFile(date), (cur) => {
      const doc = cur ? parseJournal(cur.content, this.newId) : { title: date, preamble: '', entries: [], missingIds: 0 };
      doc.entries.push(e);
      doc.entries.sort((a, b) => a.time.localeCompare(b.time));
      return serializeJournal(doc);
    });
    return { ...e, date };
  }

  /** Entries from `from` to `to` (YYYY-MM-DD, inclusive), newest first. */
  async getJournal(opts: { from?: string; to?: string; project?: string } = {}): Promise<JournalEntry[]> {
    let files: string[] = [];
    try { files = await fs.readdir(this.abs('journal')); } catch { return []; }
    const out: JournalEntry[] = [];
    for (const f of files) {
      const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(f);
      if (!m) continue;
      const date = m[1]!;
      if ((opts.from && date < opts.from) || (opts.to && date > opts.to)) continue;
      for (const e of await this.readJournal(`journal/${f}`)) if (!opts.project || e.project === opts.project) out.push({ ...e, date });
    }
    return out.sort((a, b) => `${b.date} ${b.time}`.localeCompare(`${a.date} ${a.time}`));
  }

  /** One day's entries; entries typed by hand without ids get ids, and the file is saved once with them. */
  private async readJournal(rel: string): Promise<Omit<JournalEntry, 'date'>[]> {
    const r = await readText(this.abs(rel));
    if (!r) return [];
    const doc = parseJournal(r.content, this.newId);
    if (doc.missingIds) {
      try { await this.mutate(rel, () => serializeJournal(doc), r.version); }
      catch (e) { if (e instanceof ConflictError) return this.readJournal(rel); /* else: still readable */ }
    }
    return doc.entries;
  }

  // ---------------------------------------------------------------- trash

  private async readManifest(): Promise<TrashRecord[]> {
    const r = await readText(this.abs(MANIFEST));
    return r ? (JSON.parse(r.content) as TrashRecord[]) : [];
  }
  private addToManifest(rec: TrashRecord) {
    return this.mutate(MANIFEST, (cur) => JSON.stringify([...(cur ? JSON.parse(cur.content) : []), rec], null, 2) + '\n');
  }
  private dropFromManifest(trashId: string) {
    return this.mutate(MANIFEST, (cur) => {
      const all: TrashRecord[] = cur ? JSON.parse(cur.content) : [];
      const keep = all.filter((r) => r.trashId !== trashId);
      return keep.length === all.length ? null : JSON.stringify(keep, null, 2) + '\n';
    });
  }
  /**
   * `fn` saves the trash record first and only then removes the original, so a crash in between can
   * leave something in both places but never in neither. If the removal fails, the record goes again.
   */
  private async trashing<T>(trashId: string, fn: () => Promise<T>): Promise<T> {
    try { return await fn(); }
    catch (e) { await this.dropFromManifest(trashId).catch(() => undefined); throw e; }
  }

  async listTrash(): Promise<TrashRecord[]> {
    return (await this.readManifest()).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt));
  }

  /** Moves a note, list item or journal entry to the trash. Nothing is deleted for good here. */
  async trash(id: string): Promise<TrashRecord> {
    const trashId = this.newId();
    const deletedAt = this.iso();

    const note = (await this.listNotes()).find((n) => n.meta.id === id);
    if (note) {
      return this.trashing(trashId, () => this.exclusive(note.file, async () => {
        const cur = await this.readNote(note.file);
        if (cur?.meta.id !== id) throw new NotFoundError(`No note ${id}`); // moved or trashed meanwhile
        const rec: TrashRecord = { trashId, kind: 'file', label: cur.meta.title, from: note.file, deletedAt };
        await this.addToManifest(rec);
        await fs.rename(this.abs(note.file), this.abs(`.trash/${trashId}.md`));
        return rec;
      }));
    }

    const loc = await this.locateItem(id);
    if (loc) {
      return this.trashing(trashId, async () => {
        let rec!: TrashRecord;
        await this.mutateList(loc.slug, loc.kind, async (doc) => {
          const hit = findItem(doc, id);
          if (!hit) throw new NotFoundError(`Nothing with id ${id}`); // moved or trashed meanwhile
          hit.section.lines.splice(hit.index, 1);
          rec = {
            trashId, kind: 'item', label: hit.item.content.replace(/^\[[ xX]\]\s*/, ''), from: this.listFile(loc.slug, loc.kind),
            ...(hit.section.heading ? { section: hit.section.heading } : {}),
            raw: `- ${hit.item.content} <!-- id:${hit.item.id}${Object.entries(hit.item.attrs).map(([k, v]) => ` ${k}:${v}`).join('')} -->`,
            deletedAt,
          };
          await this.addToManifest(rec);
        });
        return rec;
      });
    }

    for (const e of await this.getJournal()) {
      if (e.id !== id) continue;
      const rel = this.journalFile(e.date);
      return this.trashing(trashId, async () => {
        let rec!: TrashRecord;
        await this.mutate(rel, async (cur) => {
          const doc = parseJournal(cur?.content ?? '', this.newId);
          const i = doc.entries.findIndex((x) => x.id === id);
          if (i < 0) throw new NotFoundError(`Nothing with id ${id}`); // trashed meanwhile
          const [removed] = doc.entries.splice(i, 1);
          rec = { trashId, kind: 'journal', label: removed!.text.slice(0, 80), from: rel, raw: entryBlock(removed!), deletedAt };
          await this.addToManifest(rec);
          return serializeJournal(doc);
        });
        return rec;
      });
    }

    throw new NotFoundError(`Nothing with id ${id} (projects can be marked "done" instead of deleted)`);
  }

  async restore(trashId: string): Promise<TrashRecord> {
    // Held throughout, so two restores of one item can't both put it back.
    return this.exclusive(`restore:${trashId}`, () => this.restoreLocked(trashId));
  }
  private async restoreLocked(trashId: string): Promise<TrashRecord> {
    const rec = (await this.readManifest()).find((r) => r.trashId === trashId);
    if (!rec) throw new NotFoundError(`Nothing in the trash with id ${trashId}`);

    if (rec.kind === 'file') {
      await this.exclusive(rec.from, async () => {
        if (await readText(this.abs(rec.from))) throw new ConflictError(rec.from, '(new file)', 'a file is already there');
        await fs.mkdir(path.dirname(this.abs(rec.from)), { recursive: true });
        await fs.rename(this.abs(`.trash/${trashId}.md`), this.abs(rec.from));
      });
    } else if (rec.kind === 'version') {
      // Swap: what is there now goes to the trash in its place.
      if (rec.section !== undefined) {
        await this.updateProjectSection(rec.from.split('/')[1]!, rec.section, rec.raw!, { keepReplaced: true });
      } else {
        const { data, body } = parseMatter(rec.raw!);
        const old = NoteMeta.parse(data);
        await this.updateNote(old.id, { title: old.title, body: body.trim(), tags: old.tags }, undefined, { keepReplaced: true });
      }
    } else if (rec.kind === 'item') {
      const [, slug, kindFile] = /^projects\/([^/]+)\/(\w+)\.md$/.exec(rec.from) ?? [];
      const kind = kindFile as ListKind;
      await this.mutateList(slug!, kind, (doc) => {
        const parsed = parseList(rec.raw!, this.newId);
        const item = [...listItems(parsed)][0]!.item;
        const s = rec.section ? sectionByHeading(doc, rec.section)! : doc.sections[0]!;
        s.lines.push({ kind: 'item', item });
      });
    } else if (rec.kind === 'credential') {
      const meta = CredentialMeta.parse(JSON.parse(rec.raw!));
      await this.mutateVault((list) => {
        if (list.some((c) => c.id === meta.id)) throw new ConflictError(VAULT, '(restore)', 'that credential is already there');
        list.push(meta);
      });
    } else {
      const date = /journal\/(\d{4}-\d{2}-\d{2})\.md$/.exec(rec.from)![1]!;
      await this.mutate(rec.from, (cur) => {
        const doc = cur ? parseJournal(cur.content, this.newId) : { title: date, preamble: '', entries: [], missingIds: 0 };
        doc.entries.push(...parseJournal(rec.raw!, this.newId).entries);
        doc.entries.sort((a, b) => a.time.localeCompare(b.time));
        return serializeJournal(doc);
      });
    }
    await this.dropFromManifest(trashId);
    return rec;
  }

  /** Permanently removes trash older than `days`. Dashboard only: the MCP server never calls this. */
  async purgeTrash(days = 30, onPurge?: (rec: TrashRecord) => Promise<void>): Promise<number> {
    const cutoff = this.now().getTime() - days * 86_400_000;
    let removed = 0;
    await this.mutate(MANIFEST, async (cur) => {
      const all: TrashRecord[] = cur ? JSON.parse(cur.content) : [];
      const keep: TrashRecord[] = [];
      for (const r of all) {
        if (new Date(r.deletedAt).getTime() < cutoff) {
          // e.g. deleting a credential's Keychain value; if that fails, keep the record to try again.
          if (onPurge) { try { await onPurge(r); } catch { keep.push(r); continue; } }
          if (r.kind === 'file') await fs.rm(this.abs(`.trash/${r.trashId}.md`), { force: true });
          removed++;
        } else keep.push(r);
      }
      return JSON.stringify(keep, null, 2) + '\n';
    });
    return removed;
  }

  // ---------------------------------------------------------------- credentials (metadata only)
  // Values live only in the Keychain (@devnotes/keychain). Nothing here accepts or returns one.

  private async readVault(): Promise<{ list: CredentialMeta[]; version: string | null }> {
    const r = await readText(this.abs(VAULT));
    if (!r) return { list: [], version: null };
    const data = JSON.parse(r.content) as { credentials?: unknown[] };
    return { list: (data.credentials ?? []).map((c) => CredentialMeta.parse(c)), version: r.version };
  }
  private mutateVault(fn: (list: CredentialMeta[]) => void | Promise<void>) {
    return this.mutate(VAULT, async (cur) => {
      const list = cur ? ((JSON.parse(cur.content).credentials ?? []) as unknown[]).map((c) => CredentialMeta.parse(c)) : [];
      await fn(list);
      return JSON.stringify({ version: 1, credentials: list.map((c) => CredentialMeta.parse(c)) }, null, 2) + '\n';
    });
  }
  /** A credential's version: its own fields, except lastUsed, so a run elsewhere doesn't conflict with an edit. */
  private credOut(c: CredentialMeta): Credential {
    const { lastUsed: _l, ...rest } = c;
    return { ...c, version: hash(JSON.stringify(rest)) };
  }
  private checkEnvFree(list: CredentialMeta[], c: CredentialMeta) {
    if (c.env && list.some((o) => o.id !== c.id && o.project === c.project && o.env === c.env))
      throw Object.assign(new Error(`${c.env} is already used by another credential in ${c.project}`), { statusCode: 400 });
  }

  async listCredentials(project?: string): Promise<Credential[]> {
    const { list } = await this.readVault();
    return list.filter((c) => !project || c.project === project).map((c) => this.credOut(c))
      .sort((a, b) => a.project.localeCompare(b.project) || a.name.localeCompare(b.name));
  }

  async getCredential(id: string): Promise<Credential> {
    const c = (await this.readVault()).list.find((x) => x.id === id);
    if (!c) throw new NotFoundError(`No credential ${id}`);
    return this.credOut(c);
  }

  async addCredential(input: CredentialInput): Promise<Credential> {
    await this.getProject(input.project);
    const t = this.iso();
    const meta = CredentialMeta.parse({ ...input, id: this.newId(), created: t, updated: t });
    await this.mutateVault((list) => { this.checkEnvFree(list, meta); list.push(meta); });
    return this.credOut(meta);
  }

  async updateCredential(id: string, patch: CredentialPatch, expectedVersion?: string): Promise<Credential> {
    if (patch.project) await this.getProject(patch.project);
    let out!: Credential;
    await this.mutateVault((list) => {
      const i = list.findIndex((c) => c.id === id);
      if (i < 0) throw new NotFoundError(`No credential ${id}`);
      const cur = list[i]!;
      if (expectedVersion && this.credOut(cur).version !== expectedVersion) throw new ConflictError(VAULT, expectedVersion, this.credOut(cur).version);
      // undefined keeps a field; '' or null clears an optional one.
      const next: Record<string, unknown> = { ...cur };
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (v === '' || v === null) delete next[k]; else next[k] = v;
      }
      const meta = CredentialMeta.parse({ ...next, updated: this.iso() });
      this.checkEnvFree(list, meta);
      list[i] = meta;
      out = this.credOut(meta);
    });
    return out;
  }

  /** Record that a value was stored in, or used from, the Keychain; appends to the access log. */
  async noteCredentialAccess(ids: string[], entry: { action: 'value set' | 'revealed' | 'copied' | 'ran' | 'denied' | 'created' | 'edited' | 'trashed' | 'restored'; by: 'you' | 'claude'; detail?: string }) {
    const t = this.iso();
    if (['value set', 'revealed', 'copied', 'ran'].includes(entry.action)) {
      await this.mutateVault((list) => {
        for (const c of list) if (ids.includes(c.id)) {
          if (entry.action === 'value set') c.valueSetAt = t; else c.lastUsed = t;
        }
      });
    }
    for (const id of ids) await this.appendLog(CRED_LOG, JSON.stringify({ id, action: entry.action, by: entry.by, ...(entry.detail ? { detail: entry.detail } : {}) }));
  }

  /** Access log for one credential, newest first. */
  async credentialLog(id: string, limit = 50): Promise<CredentialLogEntry[]> {
    let text = '';
    try { text = await fs.readFile(this.abs(`.devnotes/${CRED_LOG}.log`), 'utf8'); } catch { return []; }
    const out: CredentialLogEntry[] = [];
    for (const line of text.split('\n').reverse()) {
      const sp = line.indexOf(' ');
      if (sp < 0) continue;
      try {
        const e = JSON.parse(line.slice(sp + 1)) as Omit<CredentialLogEntry, 'at'>;
        if (e.id === id) out.push({ at: line.slice(0, sp), ...e });
      } catch { /* not ours */ }
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Moves a credential's metadata to the trash. Its Keychain value stays until the trash is emptied. */
  async trashCredential(id: string): Promise<TrashRecord> {
    const trashId = this.newId();
    return this.trashing(trashId, async () => {
      let rec!: TrashRecord;
      await this.mutateVault(async (list) => {
        const i = list.findIndex((c) => c.id === id);
        if (i < 0) throw new NotFoundError(`No credential ${id}`);
        const [c] = list.splice(i, 1);
        rec = { trashId, kind: 'credential', label: c!.name, from: VAULT, section: c!.project, raw: JSON.stringify(c), deletedAt: this.iso() };
        await this.addToManifest(rec);
      });
      return rec;
    });
  }

  // ---------------------------------------------------------------- tool state & logs (.devnotes/, never indexed)

  private stateFile(name: string) {
    if (!SLUG.test(name)) throw new Error(`Bad state name: ${name}`);
    return `.devnotes/${name}.json`;
  }

  /** Small JSON state kept by tools such as the Claude Code hooks. */
  async readState<T>(name: string, fallback: T): Promise<T> {
    const r = await readText(this.abs(this.stateFile(name)));
    if (!r) return fallback;
    try { return JSON.parse(r.content) as T; } catch { return fallback; }
  }

  /** Read-modify-write a state file under the lock. */
  async updateState<T>(name: string, fallback: T, fn: (cur: T) => T): Promise<T> {
    let next!: T;
    await this.mutate(this.stateFile(name), (cur) => {
      let value = fallback;
      if (cur) try { value = JSON.parse(cur.content) as T; } catch { /* start over */ }
      next = fn(value);
      return JSON.stringify(next, null, 2) + '\n';
    });
    return next;
  }

  async getSettings(): Promise<Settings> { return this.readState<Settings>('settings', {}); }
  async updateSettings(patch: Settings): Promise<Settings> { return this.updateState<Settings>('settings', {}, (s) => ({ ...s, ...patch })); }

  /** Append one line to `.devnotes/<name>.log`; keeps the newest half once it passes 512 KB. */
  async appendLog(name: string, line: string): Promise<void> {
    const rel = this.stateFile(name).replace(/\.json$/, '.log');
    await this.locked(rel, async () => { // also in a read-only folder: a log line has no format
      const file = this.abs(rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `${this.iso()} ${line.replace(/\n/g, ' ')}\n`, 'utf8');
      const { size } = await fs.stat(file);
      if (size > 512 * 1024) {
        const text = await fs.readFile(file, 'utf8');
        await atomicWrite(file, text.slice(text.indexOf('\n', text.length / 2) + 1));
      }
    });
  }

  // ---------------------------------------------------------------- search documents

  /** Everything searchable that lives in one file (for incremental re-indexing). */
  async searchDocsForFile(rel: string): Promise<SearchDoc[]> {
    let m: RegExpExecArray | null;
    if ((m = /^projects\/([^/]+)\/project\.md$/.exec(rel))) {
      const p = await this.getProject(m[1]!).catch(() => null);
      return p ? [{ id: p.meta.id, kind: 'project', project: p.slug, title: p.meta.name, body: Object.entries(p.sections).map(([h, t]) => `${h}\n${t}`).join('\n\n'), path: rel }] : [];
    }
    if ((m = /^projects\/([^/]+)\/notes\/[^/]+\.md$/.exec(rel))) {
      const n = await this.readNote(rel).catch(() => null);
      return n ? [{ id: n.meta.id, kind: 'note', project: n.meta.project, title: n.meta.title, body: `${n.meta.tags.join(' ')}\n${n.body}`, path: rel }] : [];
    }
    if ((m = /^projects\/([^/]+)\/(links|todos|tasks)\.md$/.exec(rel))) {
      const slug = m[1]!; const kind = m[2] as ListKind;
      if (!(await readText(this.abs(rel)))) return [];
      const { doc } = await this.readList(slug, kind);
      return [...listItems(doc)].map(({ item, section }) => {
        if (kind === 'links') { const l = parseLinkContent(item.content); return { id: item.id, kind: 'link' as const, project: slug, title: l.title, body: `${l.url} ${l.why ?? ''}`, path: rel }; }
        if (kind === 'todos') { const t = parseTodoContent(item.content); return { id: item.id, kind: 'todo' as const, project: slug, title: t.text, body: t.done ? 'done' : 'open', path: rel }; }
        return { id: item.id, kind: 'task' as const, project: slug, title: item.content, body: section.heading ?? '', path: rel };
      });
    }
    if ((m = /^journal\/(\d{4}-\d{2}-\d{2})\.md$/.exec(rel))) {
      const r = await readText(this.abs(rel));
      if (!r) return [];
      return parseJournal(r.content, this.newId).entries.map((e) => ({ id: e.id, kind: 'journal' as const, project: e.project, title: `${m![1]} ${e.time}`, body: e.text, path: rel }));
    }
    return [];
  }

  /** Every markdown file Devnotes understands, relative to the root. */
  async allFiles(): Promise<string[]> {
    const out: string[] = [];
    const walk = async (rel: string) => {
      let ents: import('node:fs').Dirent[] = [];
      try { ents = await fs.readdir(this.abs(rel), { withFileTypes: true }); } catch { return; }
      for (const e of ents) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) await walk(r);
        else if (e.name.endsWith('.md')) out.push(r);
      }
    };
    await walk('projects');
    await walk('journal');
    return out;
  }
}
