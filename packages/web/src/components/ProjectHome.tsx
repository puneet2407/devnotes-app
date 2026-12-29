import { useCallback, useEffect, useState } from 'react';
import { api, ConflictError } from '../api';
import { draftKeys } from '../drafts';
import { useFileEvents } from '../events';
import { shortDate } from '../format';
import { href } from '../router';
import { useToast } from '../toast';
import type { Project, ProjectHomeData, Status } from '../types';
import { EditableSection } from './EditableSection';
import { LinksCard } from './LinksCard';
import { QuickStartView } from './QuickStart';
import { TodosCard } from './TodosCard';

const LEAD = 'What it is';
const LEFT_OFF = 'Where you left off';
const RUN = 'How to run';
const STATUS_LABEL: Record<Status, string> = { active: 'Active', paused: 'Paused', done: 'Done' };

export function ProjectHome({ slug }: { slug: string }) {
  const [data, setData] = useState<ProjectHomeData | null>(null);
  const [error, setError] = useState('');
  const [newSection, setNewSection] = useState<string | null>(null);
  const toast = useToast();

  const load = useCallback(async () => {
    try { setData(await api.projectHome(slug)); setError(''); } catch (e) { setError((e as Error).message); }
  }, [slug]);
  useEffect(() => { setData(null); void load(); }, [load]);

  // Anything in this project's folder or the journal changed (here, in an editor, or by Claude): reload.
  useFileEvents((e) => { if (e.rel.startsWith(`projects/${slug}/`) || e.rel.startsWith('journal/')) void load(); });

  // A failed refresh must not take the page, and whatever is being typed in it, away.
  if (error && !data) return <div className="page"><p className="error">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">Loading…</p></div>;

  const { project: p, links, todos, tasks, notes, journal } = data;
  const onSaved = (proj: Project) => setData((d) => (d ? { ...d, project: proj } : d));
  const section = (heading: string, extra: Partial<Parameters<typeof EditableSection>[0]> = {}) => (
    <EditableSection key={heading} slug={slug} heading={heading} text={p.sections[heading] ?? ''} version={p.version}
      onSaved={onSaved} onReload={() => void load()} {...extra} />
  );
  // Plus any section with unsaved text here that has meanwhile gone from the file.
  const otherSections = [...new Set([...Object.keys(p.sections), ...draftKeys(`section:${slug}:`)])].filter((h) => ![LEAD, LEFT_OFF, RUN].includes(h));

  /** A small card write failed: on a conflict reload and ask to retry (nothing typed is lost here). */
  const failed = async (e: unknown, what: string) => {
    if (e instanceof ConflictError) { await load(); toast({ text: `The card changed since you opened it. Reloaded; ${what} again.` }); }
    else toast({ text: (e as Error).message });
  };
  const setStatus = async (status: Status) => {
    try { onSaved(await api.setStatus(slug, status, p.version)); } catch (e) { await failed(e, 'set the status'); }
  };

  const columns = [...new Set(tasks.map((t) => t.column))];
  const inProgress = tasks.filter((t) => t.column.toLowerCase() === 'in progress');

  return (
    <div className="page">
      {error && <p className="error" role="alert">Couldn't refresh this page: {error}</p>}
      <header className="project-header">
        <div className="crumbs"><a href="#/">Projects</a> / <span>{p.name}</span></div>
        <div className="title-row">
          <h1>{p.name}</h1>
          <label className={`status-pill status-${p.status}`}>
            <span className="visually-hidden">Status</span>
            <select value={p.status} onChange={(e) => void setStatus(e.target.value as Status)}>
              {(Object.keys(STATUS_LABEL) as Status[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
          </label>
          <div className="title-actions">
            <a className="btn btn-primary" href={href.newNote(slug)}>New note</a>
          </div>
        </div>
        {section(LEAD, { variant: 'lead', placeholder: 'What is this project? Add a line or two.' })}
        <div className="facts">
          {p.path && <span className="mono">{p.path}</span>}
          {p.tags.length > 0 && <span>{p.tags.join(' · ')}</span>}
          <span>Updated {shortDate(p.updated)}</span>
        </div>
      </header>

      {section(LEFT_OFF, { variant: 'dark', placeholder: 'Nothing yet. Write where you stopped, so future you can pick it up.' })}

      <div className="grid">
        {section(RUN, { title: 'Quick start', renderView: (t) => <QuickStartView text={t} />, placeholder: 'How do you run it? Add the commands.' })}
        <LinksCard slug={slug} links={links} reload={() => void load()} />
        <TodosCard slug={slug} todos={todos} reload={() => void load()} />
      </div>

      <div className="grid">
        {otherSections.map((h) => section(h))}
        {newSection === null ? (
          <button type="button" className="add-card" onClick={() => setNewSection('')}>+ Add a section</button>
        ) : (
          <form className="card inline-form" onSubmit={async (e) => {
            e.preventDefault();
            if (!newSection.trim()) return;
            try { onSaved(await api.saveSection(slug, newSection.trim(), '', p.version)); setNewSection(null); } catch (err) { await failed(err, 'add the section'); }
          }}>
            <label>Section heading<input value={newSection} autoFocus onChange={(e) => setNewSection(e.target.value)} /></label>
            <div className="row-actions">
              <button type="button" className="btn" onClick={() => setNewSection(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary">Add</button>
            </div>
          </form>
        )}
      </div>

      <div className="grid">
        <section className="card" aria-labelledby="board-h">
          <div className="card-head"><h2 id="board-h">Board</h2><a className="link-btn" href={href.board(slug)}>Open board</a></div>
          {tasks.length === 0 ? <p className="muted">No cards on the board.</p> : (
            <>
              <div className="board-counts">
                {columns.map((c) => (
                  <div key={c} className={`count count-${c.toLowerCase().replace(/\s+/g, '-')}`}>
                    <span>{c}</span><strong>{tasks.filter((t) => t.column === c).length}</strong>
                  </div>
                ))}
              </div>
              {inProgress.map((t) => (
                <div key={t.id} className="task-chip"><span className="small accent">In progress</span><span>{t.title}</span></div>
              ))}
            </>
          )}
        </section>
        <section className="card" aria-labelledby="journal-h">
          <div className="card-head"><h2 id="journal-h">Journal</h2><a className="link-btn" href={href.journal({ project: slug })}>Open journal</a></div>
          {journal.length === 0 ? <p className="muted">No journal entries for this project.</p> : (
            <ul className="journal">
              {journal.map((j) => (
                <li key={j.id}>
                  <span className="small muted strong">{shortDate(j.date)} · {j.time} · {j.source}</span>
                  <span>{j.text}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section className="card notes-card" aria-labelledby="notes-h">
        <div className="card-head">
          <h2 id="notes-h">Notes</h2>
          <a className="link-btn" href={href.newNote(slug)}>+ New note</a>
        </div>
        {notes.length === 0 ? <p className="muted">No notes yet.</p> : (
          <ul className="notes">
            {notes.map((n) => (
              <li key={n.id}>
                <a href={href.note(n.id)}>
                  <span className="note-main">
                    <span className="note-title">{n.title}</span>
                    <span className="note-snippet">{n.snippet}</span>
                  </span>
                  {n.tags[0] && <span className="tag">{n.tags[0]}</span>}
                  {n.source === 'claude' && <span className="tag tag-claude">Claude</span>}
                  <span className="note-date">{shortDate(n.updated)}</span>
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
