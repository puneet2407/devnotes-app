import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, ConflictError } from '../api';
import { readDraft, useDraft, writeDraft } from '../drafts';
import { useFileEvents } from '../events';
import { shortDate, tagList } from '../format';
import { renderMarkdown } from '../markdown';
import { go, href } from '../router';
import { useToast } from '../toast';
import type { Note, ProjectSummary } from '../types';
import { ConflictBanner } from './ConflictBanner';
import { DraftNotice } from './DraftNotice';

interface Fields { title: string; project: string; tags: string; body: string }
/** Unsaved fields and the version they were started from (null: a new note). */
interface Draft { fields: Fields; version: string | null }
const fieldsOf = (n: Note): Fields => ({ title: n.title, project: n.project, tags: n.tags.join(', '), body: n.body });
const same = (a: Fields, b: Fields) =>
  a.title.trim() === b.title.trim() && a.project === b.project && tagList(a.tags).join(',') === tagList(b.tags).join(',') && a.body.trim() === b.body.trim();

const NEW = 'note:new';
const draftKey = (id?: string) => (id ? `note:${id}` : NEW);

/**
 * Edit an existing note (`id`) or write a new one (`newProject`).
 * Saves carry the version the note was loaded at. If the file changes underneath (VS Code, Claude),
 * a banner offers "Reload theirs" or "Keep mine"; what you typed is never dropped silently.
 * Unsaved text is also kept as a draft, and comes back when the note is opened again.
 */
export function NoteEditor({ id, newProject, projects }: { id?: string; newProject?: string; projects: ProjectSummary[] }) {
  const [base, setBase] = useState<Note | null>(null);       // last version loaded or saved
  const blank: Fields = { title: '', project: newProject ?? '', tags: '', body: '' };
  const [saved] = useState(() => (id ? null : readDraft<Draft>(NEW)));
  const [fields, setFields] = useState<Fields>(saved?.fields ?? blank);
  const [restored, setRestored] = useState(Boolean(saved));
  const [conflict, setConflict] = useState<{ current: string | null } | null>(null);
  const [state, setState] = useState<'loading' | 'idle' | 'saving' | 'saved'>(id ? 'loading' : 'idle');
  const [error, setError] = useState('');
  const toast = useToast();

  const dirty = base ? !same(fields, fieldsOf(base)) : Boolean(fields.title.trim() || fields.body.trim());
  // The latest values, for the file-event handler.
  const live = useRef({ base, dirty });
  live.current = { base, dirty };

  const loaded = !id || base !== null;
  useDraft(draftKey(base?.id ?? id), !loaded ? undefined : dirty ? { fields, version: base?.version ?? null } satisfies Draft : null,
    fields.title.trim() ? `“${fields.title.trim()}”` : 'Your note', base ? href.note(base.id) : href.newNote(fields.project || undefined));

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const n = await api.note(id);
      const draft = readDraft<Draft>(draftKey(id));
      setError(''); setState('idle');
      if (draft && !same(draft.fields, fieldsOf(n))) {
        // Keep the version the draft was started from, so saving over a newer one still asks.
        setBase({ ...n, version: draft.version ?? n.version }); setFields(draft.fields); setRestored(true);
        setConflict(draft.version && draft.version !== n.version ? { current: n.version } : null);
      } else { setBase(n); setFields(fieldsOf(n)); setConflict(null); setRestored(false); }
    } catch (e) { setError((e as Error).message); setState('idle'); }
  }, [id]);
  useEffect(() => { void load(); }, [load]);

  // New note: default to the first project once the list is in.
  useEffect(() => {
    if (!id && !fields.project && projects[0]) setFields((f) => ({ ...f, project: projects[0]!.slug }));
  }, [id, projects, fields.project]);

  useFileEvents(async (e) => {
    const b = live.current.base;
    if (!b || e.rel !== b.file) return;
    let disk: Note;
    try { disk = await api.note(b.id); } catch (err) {
      if (err instanceof ApiError && err.status === 404) setError('This note was moved to the trash or deleted outside the dashboard. Your text is still here; copy it if you need it.');
      return;
    }
    if (disk.version === live.current.base?.version) return;   // our own save echoing back
    if (live.current.dirty) setConflict({ current: disk.version });
    else { setBase(disk); setFields(fieldsOf(disk)); }
  });

  /** Back to what is on disk, with a way to undo it. */
  async function discard() {
    const mine = fields;
    try {
      if (id) { const n = await api.note(id); setBase(n); setFields(fieldsOf(n)); } else setFields(blank);
    } catch (e) { setError((e as Error).message); return; }
    setConflict(null); setRestored(false); setError(''); setState('idle');
    toast({ text: 'Your unsaved changes were discarded', action: { label: 'Undo', run: () => setFields(mine) } });
  }

  /** True once everything typed is on disk. */
  async function save(expected?: string): Promise<boolean> {
    if (!fields.title.trim() || !fields.project) { setError('A note needs a title and a project.'); return false; }
    setState('saving'); setError('');
    const tags = tagList(fields.tags);
    try {
      if (!base) {
        const n = await api.createNote({ project: fields.project, title: fields.title.trim(), body: fields.body, tags });
        writeDraft(NEW, null); // anything typed meanwhile is now a draft of the saved note
        setBase(n);
        go(href.note(n.id), true);
      } else {
        const n = await api.saveNote(base.id, {
          title: fields.title.trim(), body: fields.body, tags,
          ...(fields.project !== base.project ? { project: fields.project } : {}),
          expectedVersion: expected ?? base.version, ...(expected ? { keepReplaced: true } : {}),
        });
        setBase(n); // keep the fields as typed: anything typed during the save stays "unsaved"
      }
      setConflict(null); setRestored(false); setState('saved');
      return true;
    } catch (e) {
      setState('idle');
      if (e instanceof ConflictError) setConflict({ current: e.current });
      else setError((e as Error).message);
      return false;
    }
  }

  async function keepMine() {
    let current = conflict?.current ?? null;
    try { if (!current && base) current = (await api.note(base.id)).version; } catch (e) { setError((e as Error).message); return; }
    await save(current ?? undefined);
  }

  async function remove() {
    if (!base) return;
    // Save first, so what goes to the trash (and what Undo brings back) has everything you typed.
    if (dirty && !(await save())) return;
    try {
      const rec = await api.trash(base.id);
      toast({ text: `Moved "${fields.title.trim()}" to the trash`, action: { label: 'Undo', run: () => void api.restore(rec.trashId) } });
      go(href.project(fields.project));
    } catch (e) { setError((e as Error).message); }
  }

  const set = (k: keyof Fields) => (e: { target: { value: string } }) => { setFields((f) => ({ ...f, [k]: e.target.value })); setState('idle'); };

  if (state === 'loading') return <div className="page"><p className="muted">Loading…</p></div>;
  if (id && !base) {
    const draft = readDraft<Draft>(draftKey(id));
    return (
      <div className="page">
        <p className="error">{error || 'Note not found.'}</p>
        {draft && (
          <div className="lost-draft">
            <label>Your unsaved text for this note<textarea readOnly rows={12} value={draft.fields.body} /></label>
            <button type="button" className="btn" onClick={() => { writeDraft(draftKey(id), null); go(href.project(draft.fields.project)); }}>Discard it</button>
          </div>
        )}
      </div>
    );
  }

  const backTo = base?.project ?? fields.project;
  const status = state === 'saving' ? 'Saving…' : dirty ? 'Unsaved changes' : state === 'saved' ? 'Saved' : base ? `Updated ${shortDate(base.updated)}` : 'New note';

  return (
    <div className="page editor" onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save(); } }}>
      <div className="crumbs">
        {backTo ? <a href={href.project(backTo)}>{projects.find((p) => p.slug === backTo)?.name ?? backTo}</a> : 'Notes'} / <span>{base ? base.title : 'New note'}</span>
      </div>

      {conflict && <ConflictBanner what="This note" busy={state === 'saving'} onReload={() => void discard()} onKeepMine={() => void keepMine()} />}

      {restored && dirty && !conflict && <DraftNotice onDiscard={() => void discard()} />}

      <div className="editor-head">
        <input className="title-input" aria-label="Title" placeholder="Title" value={fields.title} onChange={set('title')} autoFocus={!id} />
        <div className="editor-actions">
          <span className="muted small" aria-live="polite">{status}</span>
          {base && <button type="button" className="btn" onClick={() => void remove()}>Delete</button>}
          <button type="button" className="btn btn-primary" disabled={state === 'saving' || (!dirty && !!base)} onClick={() => void save()}>Save</button>
        </div>
      </div>

      <div className="editor-meta">
        <label>Project
          <select value={fields.project} onChange={set('project')}>
            {!fields.project && <option value="">Choose…</option>}
            {projects.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
          </select>
        </label>
        <label>Tags<input value={fields.tags} onChange={set('tags')} placeholder="decision, gotcha, how-to" /></label>
        {base?.source === 'claude' && <span className="tag tag-claude">Written by Claude</span>}
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="editor-panes">
        <textarea aria-label="Note (markdown)" value={fields.body} onChange={set('body')} placeholder="Write in markdown…" />
        <div className="md preview" aria-label="Preview" dangerouslySetInnerHTML={{ __html: renderMarkdown(fields.body) }} />
      </div>
    </div>
  );
}
