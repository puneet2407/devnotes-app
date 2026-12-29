import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { useWarnBeforeClosing } from './drafts';
import { useFileEvents } from './events';
import { go, href, useRoute } from './router';
import type { ProjectSummary } from './types';
import { Board } from './components/Board';
import { Credentials } from './components/Credentials';
import { Journal } from './components/Journal';
import { NoteEditor } from './components/NoteEditor';
import { ProjectHome } from './components/ProjectHome';
import { SearchPalette } from './components/SearchPalette';
import { Sidebar } from './components/Sidebar';
import { Trash } from './components/Trash';

export function App() {
  const route = useRoute();
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [root, setRoot] = useState('');
  const [readOnly, setReadOnly] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<boolean>(); // off unless settings.json turns them on
  const [searching, setSearching] = useState(false);

  const loadProjects = useCallback(() => void api.projects().then(setProjects), []);
  useEffect(() => { loadProjects(); void api.health().then((h) => { setRoot(h.root); setReadOnly(h.readOnly); }); void api.settings().then((s) => setCredentials(s.credentials === true)); }, [loadProjects]);
  useFileEvents((e) => { if (/^projects\/[^/]+\/project\.md$/.test(e.rel)) loadProjects(); });

  useWarnBeforeClosing();

  // ⌘K / Ctrl+K opens search from anywhere.
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearching(true); } };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, []);

  // "#/" opens the most recently updated project.
  useEffect(() => {
    if (route.name === 'home' && projects?.[0]) go(href.project(projects[0].slug), true);
  }, [route, projects]);

  let main;
  if (!projects) main = <div className="page"><p className="muted">Loading…</p></div>;
  else if (route.name === 'project') main = <ProjectHome key={route.slug} slug={route.slug} />;
  else if (route.name === 'note') main = <NoteEditor key={route.id} id={route.id} projects={projects} />;
  else if (route.name === 'board') main = <Board projects={projects} project={route.project} />;
  else if (route.name === 'journal') main = <Journal projects={projects} date={route.date} project={route.project} />;
  else if (route.name === 'trash') main = <Trash projects={projects} credentials={!!credentials} />;
  else if (route.name === 'credentials' && credentials) main = <Credentials projects={projects} id={route.id} project={route.project} />;
  else if (route.name === 'credentials') main = <div className="page"><p className="muted">{credentials === undefined ? 'Loading…' : 'Credentials are turned off. docs/CREDENTIALS.md says how to turn them on.'}</p></div>;
  else if (route.name === 'newNote') main = <NoteEditor key="new" {...(route.project ? { newProject: route.project } : {})} projects={projects} />;
  else main = (
    <div className="page empty-state">
      <h1>Welcome to Devnotes</h1>
      <p>Make your first project card with <strong>+ New project</strong> in the sidebar.</p>
    </div>
  );

  return (
    <div className="shell">
      <Sidebar projects={projects ?? []} route={route} root={root} credentials={!!credentials} onSearch={() => setSearching(true)} onCreated={loadProjects} />
      <main className="main">
        {readOnly && <div className="conflict read-only" role="alert"><div><strong>Read-only.</strong> {readOnly}</div></div>}
        {main}
      </main>
      {searching && <SearchPalette onClose={() => setSearching(false)} />}
    </div>
  );
}
