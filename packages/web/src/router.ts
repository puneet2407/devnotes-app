import { useEffect, useState } from 'react';

export type Route =
  | { name: 'home' }
  | { name: 'project'; slug: string }
  | { name: 'note'; id: string }
  | { name: 'newNote'; project?: string }
  | { name: 'board'; project?: string }
  | { name: 'journal'; date?: string; project?: string }
  | { name: 'trash' }
  | { name: 'credentials'; id?: string; project?: string };

/**
 * Hash routes: #/, #/p/<slug>, #/note/<id>, #/new?project=<slug>,
 * #/board?project=<slug>, #/journal?date=YYYY-MM-DD&project=<slug>, #/trash, #/credentials?id=&project=.
 */
export function parseHash(hash: string): Route {
  const [p = '', query = ''] = hash.replace(/^#/, '').split('?');
  const parts = p.split('/').filter(Boolean).map(decodeURIComponent);
  const q = new URLSearchParams(query);
  const project = q.get('project');
  const withProject = project ? { project } : {};
  if (parts[0] === 'p' && parts[1]) return { name: 'project', slug: parts[1] };
  if (parts[0] === 'note' && parts[1]) return { name: 'note', id: parts[1] };
  if (parts[0] === 'new') return { name: 'newNote', ...withProject };
  if (parts[0] === 'board') return { name: 'board', ...withProject };
  if (parts[0] === 'journal') {
    const date = q.get('date');
    return { name: 'journal', ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date } : {}), ...withProject };
  }
  if (parts[0] === 'trash') return { name: 'trash' };
  if (parts[0] === 'credentials') { const id = q.get('id'); return { name: 'credentials', ...(id ? { id } : {}), ...withProject }; }
  return { name: 'home' };
}

const query = (o: Record<string, string | undefined>) => {
  const q = new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => !!e[1])).toString();
  return q ? `?${q}` : '';
};

export const href = {
  project: (slug: string) => `#/p/${encodeURIComponent(slug)}`,
  note: (id: string) => `#/note/${encodeURIComponent(id)}`,
  newNote: (project?: string) => `#/new${query({ project })}`,
  board: (project?: string) => `#/board${query({ project })}`,
  journal: (o: { date?: string; project?: string } = {}) => `#/journal${query(o)}`,
  trash: () => '#/trash',
  credentials: (o: { id?: string; project?: string } = {}) => `#/credentials${query(o)}`,
};

export function go(to: string, replace = false) {
  if (replace) location.replace(to);
  else location.hash = to;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}
