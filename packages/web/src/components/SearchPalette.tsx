import { useEffect, useState } from 'react';
import { api } from '../api';
import { go, href } from '../router';
import type { SearchHit } from '../types';

/** "«match»" markers from the index become <mark>; everything else stays plain text. */
function Snippet({ text }: { text: string }) {
  return <>{text.split(/(«[^»]*»)/).map((part, i) => (part.startsWith('«') ? <mark key={i}>{part.slice(1, -1)}</mark> : part))}</>;
}

const open = (h: SearchHit) => go(h.kind === 'note' ? href.note(h.id) : href.project(h.project));

export function SearchPalette({ onClose }: { onClose: () => void }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [sel, setSel] = useState(0);

  useEffect(() => {
    if (!q.trim()) { setHits([]); return; }
    let cancelled = false;
    const t = setTimeout(() => {
      void api.search(q).then((h) => { if (!cancelled) { setHits(h); setSel(0); } });
    }, 120);
    return () => { cancelled = true; clearTimeout(t); };
  }, [q]);

  const choose = (h: SearchHit | undefined) => { if (h) { open(h); onClose(); } };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search" onMouseDown={(e) => e.stopPropagation()}>
        <input autoFocus aria-label="Search notes, links, todos, tasks and journal" placeholder="Search notes, links, todos, tasks, journal…"
          value={q} onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') onClose();
            else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(s + 1, hits.length - 1)); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(s - 1, 0)); }
            else if (e.key === 'Enter') choose(hits[sel]);
          }} />
        {q.trim() && (
          <ul className="hits" role="listbox" aria-label="Results">
            {hits.length === 0 && <li className="muted">No matches.</li>}
            {hits.map((h, i) => (
              <li key={`${h.kind}-${h.id}`} role="option" aria-selected={i === sel} className={i === sel ? 'sel' : ''}
                onMouseEnter={() => setSel(i)} onClick={() => choose(h)}>
                <span className="kind">{h.kind}</span>
                <span className="hit-main">
                  <span className="hit-title">{h.title}</span>
                  <span className="hit-snippet"><Snippet text={h.snippet} /></span>
                </span>
                <span className="muted small">{h.project}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
