import { useRef, useState, type ReactNode } from 'react';
import { api, ConflictError } from '../api';
import { readDraft, useDraft } from '../drafts';
import { renderMarkdown } from '../markdown';
import { href } from '../router';
import { useToast } from '../toast';
import type { Project } from '../types';
import { ConflictBanner } from './ConflictBanner';
import { DraftNotice } from './DraftNotice';
import { Icon } from './Icon';

/** Unsaved section text, with the text and card version it was started from. */
interface Draft { draft: string; from: string; version: string }

interface Props {
  slug: string;
  heading: string;           // the "## " heading in project.md
  text: string;
  version: string;           // project.md version the text came from
  title?: string;            // shown instead of the heading
  variant?: 'card' | 'dark' | 'lead';
  placeholder?: string;
  renderView?: (text: string) => ReactNode;
  onSaved: (p: Project) => void;
  onReload: () => void;
}

/** One card section: rendered markdown, edited in place, saved with the version it was opened at. */
export function EditableSection({ slug, heading, text, version, title, variant = 'card', placeholder, renderView, onSaved, onReload }: Props) {
  const key = `section:${slug}:${heading}`;
  const [kept] = useState(() => readDraft<Draft>(key));
  const [restored, setRestored] = useState(Boolean(kept));
  const [editing, setEditing] = useState(Boolean(kept));
  const [draft, setDraft] = useState(kept?.draft ?? '');
  const [from, setFrom] = useState(kept?.from ?? '');  // the text editing started from
  // Fixed when editing starts, so live reloads can't hide a conflict. A restored draft moves on to
  // this version of the card if its own section is still what it started from.
  const [base, setBase] = useState(kept && kept.from !== text ? kept.version : version);
  const [conflict, setConflict] = useState<{ current: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toast = useToast();
  const label = title ?? heading;
  const dirty = editing && draft !== from;
  const live = useRef(draft);
  live.current = draft;
  useDraft(key, dirty ? { draft, from, version: base } satisfies Draft : null, label, href.project(slug));

  const open = (d: Draft) => { setDraft(d.draft); setFrom(d.from); setBase(d.version); setConflict(null); setError(''); setEditing(true); };
  const start = () => open({ draft: text, from: text, version });
  const stop = () => { setEditing(false); setRestored(false); setConflict(null); setError(''); };
  /** Close without saving; what was typed can be brought back for a moment. */
  const discard = () => {
    if (dirty) toast({ text: `Your changes to ${label} were discarded`, action: { label: 'Undo', run: () => open({ draft, from, version: base }) } });
    stop();
  };

  async function save(expected: string | undefined, keepReplaced?: true) {
    setBusy(true); setError('');
    try {
      const p = await api.saveSection(slug, heading, draft, expected, keepReplaced);
      onSaved(p);
      // Typed on while it was saving: stay open, now editing the version just saved.
      if (live.current !== draft) { setFrom(draft); setBase(p.version); setConflict(null); setRestored(false); } else stop();
    } catch (e) {
      if (e instanceof ConflictError) setConflict({ current: e.current });
      else setError((e as Error).message);
    } finally { setBusy(false); }
  }

  const Heading = variant === 'lead' ? null : <h2>{label}</h2>;

  return (
    <section className={`section section-${variant}`} aria-label={label}>
      {(Heading || !editing) && (
        <div className="section-head">
          {Heading}
          {!editing && (
            <button type="button" className="icon-btn" aria-label={`Edit ${label}`} onClick={start}><Icon name="edit" /></button>
          )}
        </div>
      )}
      {editing ? (
        <form className="section-form" onSubmit={(e) => { e.preventDefault(); void save(base); }}>
          {conflict && (
            <ConflictBanner what="This section" busy={busy}
              onReload={() => { discard(); onReload(); }}
              onKeepMine={() => void save(conflict.current ?? undefined, true)} />
          )}
          {restored && dirty && !conflict && <DraftNotice onDiscard={discard} />}
          <textarea aria-label={`${label} (markdown)`} value={draft} autoFocus rows={Math.max(3, draft.split('\n').length + 1)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save(base); } if (e.key === 'Escape' && !dirty) stop(); }} />
          {error && <p className="error">{error}</p>}
          <div className="row-actions">
            <button type="button" className="btn" onClick={discard}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>Save</button>
          </div>
        </form>
      ) : text ? (
        renderView ? renderView(text) : <div className="md" dangerouslySetInnerHTML={{ __html: renderMarkdown(text) }} />
      ) : (
        <button type="button" className="empty-hint" onClick={start}>{placeholder ?? 'Nothing here yet. Add it.'}</button>
      )}
    </section>
  );
}
