import { useState } from 'react';
import { api } from '../api';
import { useToast } from '../toast';
import type { Link } from '../types';
import { Icon } from './Icon';

const bareUrl = (u: string) => u.replace(/^https?:\/\//, '').replace(/\/$/, '');

function LinkForm({ initial, onSave, onCancel }: {
  initial?: Link; onSave: (l: { title: string; url: string; why: string }) => Promise<void>; onCancel: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [url, setUrl] = useState(initial?.url ?? '');
  const [why, setWhy] = useState(initial?.why ?? '');
  const [error, setError] = useState('');
  return (
    <form className="inline-form" onSubmit={async (e) => {
      e.preventDefault();
      try { await onSave({ title: title.trim(), url: url.trim(), why: why.trim() }); } catch (err) { setError((err as Error).message); }
    }}>
      <label>Title<input value={title} onChange={(e) => setTitle(e.target.value)} required autoFocus /></label>
      <label>URL<input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://" /></label>
      <label>Why it matters <span className="muted">(optional)</span><input value={why} onChange={(e) => setWhy(e.target.value)} /></label>
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn btn-primary">Save</button>
      </div>
    </form>
  );
}

export function LinksCard({ slug, links, reload }: { slug: string; links: Link[]; reload: () => void }) {
  const [editing, setEditing] = useState<string | null>(null); // link id, or "new"
  const toast = useToast();

  const remove = async (l: Link) => {
    const rec = await api.trash(l.id);
    reload();
    toast({ text: `Moved "${l.title}" to the trash`, action: { label: 'Undo', run: () => void api.restore(rec.trashId).then(reload) } });
  };

  return (
    <section className="card" aria-labelledby="links-h">
      <div className="card-head">
        <h2 id="links-h">Links</h2>
        {editing !== 'new' && <button type="button" className="link-btn" onClick={() => setEditing('new')}>+ Add</button>}
      </div>
      {editing === 'new' && (
        <LinkForm onCancel={() => setEditing(null)} onSave={async (l) => {
          await api.addLink(slug, { title: l.title, url: l.url, ...(l.why ? { why: l.why } : {}) });
          setEditing(null); reload();
        }} />
      )}
      {links.length === 0 && editing !== 'new' && <p className="muted">No links yet.</p>}
      <ul className="links">
        {links.map((l) => editing === l.id ? (
          <li key={l.id}>
            <LinkForm initial={l} onCancel={() => setEditing(null)} onSave={async (v) => {
              await api.updateLink(l.id, v); setEditing(null); reload();
            }} />
          </li>
        ) : (
          <li key={l.id} className="link-row">
            <a href={l.url} target="_blank" rel="noopener noreferrer">
              <span className="link-title">{l.title}</span>
              <span className="link-url">{bareUrl(l.url)}</span>
              {l.why && <span className="link-why">{l.why}</span>}
            </a>
            <span className="row-tools">
              <button type="button" className="icon-btn" aria-label={`Edit link ${l.title}`} onClick={() => setEditing(l.id)}><Icon name="edit" /></button>
              <button type="button" className="icon-btn" aria-label={`Delete link ${l.title}`} onClick={() => void remove(l)}><Icon name="trash" /></button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
