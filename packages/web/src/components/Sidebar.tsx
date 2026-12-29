import { useCallback, useEffect, useState } from 'react';
import { api, TRASH_EVENT } from '../api';
import { useFileEvents } from '../events';
import { projectColor } from '../format';
import { go, href, type Route } from '../router';
import type { ProjectSummary } from '../types';
import { Icon } from './Icon';

export function Sidebar({ projects, route, root, credentials, onSearch, onCreated }: {
  projects: ProjectSummary[]; route: Route; root: string; credentials: boolean; onSearch: () => void; onCreated: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [error, setError] = useState('');
  const [trashCount, setTrashCount] = useState(0);
  const current = route.name === 'project' ? route.slug : null;

  // The trash count follows deletes and restores made here, in an editor, or by Claude.
  const countTrash = useCallback(() => void api.trashList().then((t) => setTrashCount(t.length), () => undefined), []);
  useEffect(() => {
    countTrash();
    window.addEventListener(TRASH_EVENT, countTrash);
    return () => window.removeEventListener(TRASH_EVENT, countTrash);
  }, [countTrash]);
  useFileEvents(countTrash);

  const nav = (name: Route['name'], to: string, label: string, icon: Parameters<typeof Icon>[0]['name'], extra?: number) => (
    <a href={to} className={`nav-project${route.name === name ? ' active' : ''}`} aria-current={route.name === name ? 'page' : undefined}>
      <Icon name={icon} /><span className="nav-name">{label}</span>
      {!!extra && <span className="nav-count" aria-label={`${extra} in the trash`}>{extra}</span>}
    </a>
  );

  const create = async () => {
    try {
      const p = await api.createProject({ name: name.trim(), ...(path.trim() ? { path: path.trim() } : {}) });
      setAdding(false); setName(''); setPath(''); setError('');
      onCreated();
      go(href.project(p.slug));
    } catch (e) { setError((e as Error).message); }
  };

  return (
    <nav className="sidebar" aria-label="Main">
      <a className="brand" href="#/"><span className="logo">dn</span><span>Devnotes</span></a>
      <button type="button" className="search-box" onClick={onSearch}>
        <Icon name="search" /><span>Search everything</span><kbd>⌘K</kbd>
      </button>
      <div className="nav-group">
        {nav('board', href.board(), 'Board', 'board')}
        {nav('journal', href.journal(), 'Journal', 'journal')}
        {credentials && nav('credentials', href.credentials(), 'Credentials', 'key')}
        {nav('trash', href.trash(), 'Trash', 'trash', trashCount)}
      </div>
      <div className="nav-group">
        <div className="nav-label">Projects</div>
        {projects.map((p) => (
          <a key={p.slug} href={href.project(p.slug)} className={`nav-project${p.slug === current ? ' active' : ''}`}
            aria-current={p.slug === current ? 'page' : undefined}>
            <span className="project-dot" style={{ background: projectColor(p.slug) }} />
            <span className="nav-name">{p.name}</span>
            {p.status !== 'active' && <span className="muted small">{p.status}</span>}
          </a>
        ))}
        {adding ? (
          <form className="inline-form compact" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <label>Name<input value={name} onChange={(e) => setName(e.target.value)} required autoFocus /></label>
            <label>Folder <span className="muted">(optional)</span><input value={path} onChange={(e) => setPath(e.target.value)} placeholder="~/code/app" /></label>
            {error && <p className="error">{error}</p>}
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Create</button>
            </div>
          </form>
        ) : (
          <button type="button" className="nav-add" onClick={() => setAdding(true)}>+ New project</button>
        )}
      </div>
      <div className="sidebar-foot">
        <div className="small strong">Notes folder</div>
        <div className="mono small muted" title={root}>{root}</div>
        <div className="small muted">Plain markdown. Edit in any editor; this page follows along.</div>
      </div>
    </nav>
  );
}
