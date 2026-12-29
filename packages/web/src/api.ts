import type {
  ProjectSummary, Project, ProjectHomeData, Link, Todo, Note, NoteSummary, SearchHit, TrashRecord, Status,
  BoardData, Task, JournalEntry, Credential, CredentialLogEntry, CredentialType,
} from './types';

/** The file changed since it was loaded. `current` is the version now on disk, for "keep mine". */
export class ConflictError extends Error {
  constructor(public readonly current: string | null) { super('Changed since you opened it'); }
}
export class ApiError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET') headers['x-devnotes'] = '1'; // the server refuses writes without it
  const res = await fetch(url, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  const data = await res.json().catch(() => undefined);
  if (res.status === 409) throw new ConflictError(data?.current ?? null);
  if (!res.ok) throw new ApiError(data?.error ?? res.statusText, res.status);
  return data as T;
}

const enc = encodeURIComponent;

/** The trash changed here (delete, restore, empty): the sidebar's count listens for this. */
export const TRASH_EVENT = 'devnotes:trash';
const trashChanged = <T>(r: T) => { window.dispatchEvent(new Event(TRASH_EVENT)); return r; };
const qs = (o: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
  return q ? `?${q}` : '';
};

export const api = {
  health: () => call<{ root: string; readOnly: string | null }>('GET', '/api/health'),
  settings: () => call<{ sessionSummaries: boolean; credentials: boolean }>('GET', '/api/settings'),
  setSummaries: (sessionSummaries: boolean) => call<{ sessionSummaries: boolean }>('PUT', '/api/settings', { sessionSummaries }),
  projects: () => call<ProjectSummary[]>('GET', '/api/projects'),
  createProject: (p: { name: string; path?: string; what?: string }) => call<Project>('POST', '/api/projects', p),
  projectHome: (slug: string) => call<ProjectHomeData>('GET', `/api/projects/${enc(slug)}`),
  setStatus: (slug: string, status: Status, expectedVersion?: string) =>
    call<Project>('PATCH', `/api/projects/${enc(slug)}`, { status, expectedVersion }),
  saveSection: (slug: string, heading: string, text: string, expectedVersion?: string, keepReplaced?: boolean) =>
    call<Project>('PUT', `/api/projects/${enc(slug)}/sections`, { heading, text, expectedVersion, keepReplaced }),

  addLink: (slug: string, l: { title: string; url: string; why?: string }) => call<Link>('POST', `/api/projects/${enc(slug)}/links`, l),
  updateLink: (id: string, l: { title?: string; url?: string; why?: string }) => call<Link>('PATCH', `/api/links/${enc(id)}`, l),
  addTodo: (slug: string, text: string) => call<Todo>('POST', `/api/projects/${enc(slug)}/todos`, { text }),
  updateTodo: (id: string, t: { text?: string; done?: boolean }) => call<Todo>('PATCH', `/api/todos/${enc(id)}`, t),

  notes: (project?: string) => call<NoteSummary[]>('GET', `/api/notes${project ? `?project=${enc(project)}` : ''}`),
  note: (id: string) => call<Note>('GET', `/api/notes/${enc(id)}`),
  createNote: (n: { project: string; title: string; body: string; tags?: string[] }) => call<Note>('POST', '/api/notes', n),
  saveNote: (id: string, n: { title?: string; body?: string; tags?: string[]; project?: string; expectedVersion?: string; keepReplaced?: boolean }) =>
    call<Note>('PUT', `/api/notes/${enc(id)}`, n),

  board: (project?: string) => call<BoardData>('GET', `/api/board${qs({ project })}`),
  addTask: (slug: string, t: { title: string; column?: string; due?: string }) => call<Task>('POST', `/api/projects/${enc(slug)}/tasks`, t),
  moveTask: (id: string, column: string, position?: number) => call<Task>('PATCH', `/api/tasks/${enc(id)}`, { column, position }),

  journal: (o: { from?: string; to?: string; project?: string }) => call<JournalEntry[]>('GET', `/api/journal${qs(o)}`),
  addEntry: (text: string, project?: string) =>
    call<{ entry: JournalEntry | null; todos: Todo[] }>('POST', '/api/journal', { text, ...(project ? { project } : {}) }),

  credentials: () => call<Credential[]>('GET', '/api/credentials'),
  addCredential: (c: {
    name: string; project: string; type?: CredentialType; env?: string; username?: string;
    rotateDays?: number; expires?: string; usedBy?: string; value?: string;
  }) => call<Credential>('POST', '/api/credentials', c),
  /** '' or null clears an optional field. */
  updateCredential: (id: string, patch: Record<string, string | number | null | undefined>, expectedVersion?: string) =>
    call<Credential>('PATCH', `/api/credentials/${enc(id)}`, { ...patch, expectedVersion }),
  setCredentialValue: (id: string, value: string) => call<Credential>('PUT', `/api/credentials/${enc(id)}/value`, { value }),
  /** Touch ID on the Mac, then the value. Keep it in memory only, briefly. */
  revealCredential: (id: string) => call<{ value: string }>('POST', `/api/credentials/${enc(id)}/reveal`),
  /** Touch ID, then the Mac copies it straight from the Keychain; the value never reaches this page. */
  copyCredential: (id: string) => call<{ clearsIn: number }>('POST', `/api/credentials/${enc(id)}/copy`),
  credentialLog: (id: string) => call<CredentialLogEntry[]>('GET', `/api/credentials/${enc(id)}/log`),
  trashCredential: (id: string) => call<TrashRecord>('DELETE', `/api/credentials/${enc(id)}`).then(trashChanged),

  trash: (id: string) => call<TrashRecord>('DELETE', `/api/items/${enc(id)}`).then(trashChanged),
  restore: (trashId: string) => call<TrashRecord>('POST', `/api/trash/${enc(trashId)}/restore`).then(trashChanged),
  trashList: () => call<TrashRecord[]>('GET', '/api/trash'),
  /** "Empty items older than 30 days". The server fixes the age; nothing else ever purges. */
  purgeTrash: () => call<{ removed: number }>('POST', '/api/trash/purge', { confirm: 'purge' }).then(trashChanged),
  search: (q: string) => call<SearchHit[]>('GET', `/api/search?q=${enc(q)}&limit=20`),
};
