import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import { daysAgo } from '../dates';
import { useFileEvents } from '../events';
import { projectColor, shortDate } from '../format';
import { useToast } from '../toast';
import type { ProjectSummary, TrashRecord } from '../types';

const KEEP_DAYS = 30;

/** "Note", "Link", "Todo", "Card" or "Journal entry", from where the thing was deleted. */
export function trashKind(r: TrashRecord): string {
  if (r.kind === 'file') return 'Note';
  if (r.kind === 'journal') return 'Journal entry';
  if (r.kind === 'credential') return 'Credential';
  if (r.kind === 'version') return 'Earlier version';
  return { 'links.md': 'Link', 'todos.md': 'Todo', 'tasks.md': 'Card' }[r.from.split('/').pop()!] ?? 'Item';
}
/** Project slug, or the journal day. */
export function trashPlace(r: TrashRecord): { project?: string; day?: string } {
  if (r.kind === 'credential' && r.section) return { project: r.section };
  const p = /^projects\/([^/]+)\//.exec(r.from);
  if (p) return { project: p[1]! };
  const j = /^journal\/(\d{4}-\d{2}-\d{2})\.md$/.exec(r.from);
  return j ? { day: j[1]! } : {};
}
const age = (n: number) => (n <= 0 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);

export function Trash({ projects, credentials = false }: { projects: ProjectSummary[]; credentials?: boolean }) {
  const [items, setItems] = useState<TrashRecord[] | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState('');
  const toast = useToast();
  const names = new Map(projects.map((p) => [p.slug, p.name]));

  const load = useCallback(async () => {
    try { setItems(await api.trashList()); setError(''); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useFileEvents(() => void load()); // a delete or restore anywhere touches some .md file

  const old = (items ?? []).filter((r) => daysAgo(r.deletedAt) >= KEEP_DAYS);

  const restore = async (r: TrashRecord) => {
    try { await api.restore(r.trashId); toast({ text: `Restored “${r.label}”` }); } catch (e) { toast({ text: `Couldn't restore: ${(e as Error).message}` }); }
    void load();
  };
  const purge = async () => {
    try {
      const { removed } = await api.purgeTrash();
      toast({ text: `Deleted ${removed} item${removed === 1 ? '' : 's'} for good` });
    } catch (e) { toast({ text: (e as Error).message }); }
    setConfirming(false);
    void load();
  };

  return (
    <div className="page trash-page">
      <header className="page-head">
        <div>
          <h1>Trash</h1>
          <p className="muted">Deleted notes, links, todos, cards{credentials ? ', journal entries and credentials' : ' and journal entries'}. Restore puts them back where they were.
            Earlier versions are text that Claude or “Keep mine” replaced; Restore swaps them with the current text.
            {credentials && ' A credential\'s Keychain value is deleted only when it is emptied from here.'}</p>
        </div>
        {!confirming && (
          <button type="button" className="btn" disabled={!old.length} onClick={() => setConfirming(true)}>
            Empty items older than {KEEP_DAYS} days{old.length ? ` (${old.length})` : ''}
          </button>
        )}
      </header>

      {confirming && (
        <div className="confirm" role="alertdialog" aria-label="Empty the trash">
          <div>
            <strong>Delete {old.length} item{old.length === 1 ? '' : 's'} for good?</strong>
            <div className="small">Everything deleted more than {KEEP_DAYS} days ago is removed from disk. This can't be undone.</div>
          </div>
          <div className="conflict-actions">
            <button type="button" className="btn" onClick={() => setConfirming(false)} autoFocus>Cancel</button>
            <button type="button" className="btn btn-danger" onClick={() => void purge()}>Delete for good</button>
          </div>
        </div>
      )}

      {error && <p className="error">{error}</p>}
      {items && items.length === 0 && <p className="muted">The trash is empty.</p>}
      {items && items.length > 0 && (
        <ul className="trash-list card">
          {items.map((r) => {
            const where = trashPlace(r);
            const n = daysAgo(r.deletedAt);
            return (
              <li key={r.trashId}>
                <span className="trash-kind">{trashKind(r)}</span>
                <span className="trash-main">
                  <span className="trash-label">{r.label || '(empty)'}</span>
                  <span className="small muted">
                    {where.project && <><span className="project-dot" style={{ background: projectColor(where.project) }} /> {names.get(where.project) ?? where.project}{r.section && r.kind !== 'credential' ? ` · ${r.section}` : ''}</>}
                    {where.day && <>Journal · {shortDate(where.day)}</>}
                  </span>
                </span>
                <span className={`small ${n >= KEEP_DAYS ? 'warn-text' : 'muted'}`} title={r.deletedAt}>{r.kind === 'version' ? 'Replaced' : 'Deleted'} {age(n)}</span>
                <button type="button" className="btn" onClick={() => void restore(r)} aria-label={`Restore ${r.label}`}>Restore</button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
