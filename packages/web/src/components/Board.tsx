import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { api } from '../api';
import { dropPosition, moveLocally, sameColumn } from '../board';
import { useFileEvents } from '../events';
import { projectColor, shortDate } from '../format';
import { href } from '../router';
import { useToast } from '../toast';
import type { BoardData, ProjectSummary, Task } from '../types';
import { Icon } from './Icon';
import { ProjectChips } from './ProjectChips';

interface Target { column: string; beforeId: string | null }

export function Board({ projects, project }: { projects: ProjectSummary[]; project?: string | undefined }) {
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState<Task | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const added = useRef<string | null>(null); // a new card to scroll to once it is on the board
  const toast = useToast();
  const names = new Map(projects.map((p) => [p.slug, p.name]));

  const load = useCallback(async () => {
    try { setData(await api.board(project)); setError(''); } catch (e) { setError((e as Error).message); }
  }, [project]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const card = added.current && document.getElementById(`task-${added.current}`);
    if (card) { added.current = null; card.scrollIntoView({ block: 'nearest' }); }
  }, [data]);
  useFileEvents((e) => { if (/^projects\/[^/]+\/(tasks|project)\.md$/.test(e.rel)) void load(); });

  if (error && !data) return <div className="page"><p className="error">{error}</p></div>;
  if (!data) return <div className="page"><p className="muted">Loading…</p></div>;

  const move = async (task: Task, column: string, beforeId: string | null) => {
    const colCards = data.tasks.filter((t) => sameColumn(t.column, column));
    if (sameColumn(task.column, column) && (beforeId === task.id || (!beforeId && colCards.at(-1)?.id === task.id))) return;
    const position = dropPosition(colCards, task, beforeId);
    setData({ ...data, tasks: moveLocally(data.tasks, task, column, beforeId) });
    try { await api.moveTask(task.id, column, position); } catch (e) { toast({ text: `Couldn't move the card: ${(e as Error).message}` }); }
    void load();
  };
  const remove = async (t: Task) => {
    try {
      const rec = await api.trash(t.id);
      void load();
      toast({ text: 'Card moved to the trash', action: { label: 'Undo', run: () => void api.restore(rec.trashId).then(load) } });
    } catch (e) { toast({ text: (e as Error).message }); void load(); }
  };

  const onCardOver = (e: DragEvent, column: string, cards: Task[], i: number) => {
    if (!dragging) return;
    e.preventDefault(); e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const lower = e.clientY > r.top + r.height / 2;
    setTarget({ column, beforeId: lower ? (cards[i + 1]?.id ?? null) : cards[i]!.id });
  };
  const endDrag = () => { setDragging(null); setTarget(null); };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    if (dragging && target) void move(dragging, target.column, target.beforeId);
    endDrag();
  };
  const marker = <li className="drop-marker" aria-hidden="true" />;

  return (
    <div className="page board-page">
      {error && <p className="error" role="alert">Couldn't refresh the board: {error}</p>}
      <header className="page-head">
        <div>
          <h1>Board</h1>
          <p className="muted">{project ? names.get(project) ?? project : 'All projects'} · tasks Claude adds from sessions land in Backlog</p>
        </div>
        <button type="button" className="btn btn-primary" disabled={!projects.length} onClick={() => setAdding(data.columns[0] ?? 'Backlog')}>New task</button>
      </header>
      <ProjectChips projects={projects} current={project} link={href.board} />
      {!projects.length && <p className="muted">Make a project first; each project keeps its cards in its own tasks.md.</p>}

      <div className="columns">
        {data.columns.map((column) => {
          const cards = data.tasks.filter((t) => sameColumn(t.column, column));
          const here = target && sameColumn(target.column, column);
          return (
            <section key={column} className={`column${here ? ' over' : ''}`} aria-label={column}
              onDragOver={(e) => { if (!dragging) return; e.preventDefault(); if (!here) setTarget({ column, beforeId: null }); }}
              onDrop={drop}>
              <div className="column-head"><h2>{column}</h2><span className="muted small">{cards.length}</span></div>
              <ul className="cards">
                {cards.map((t, i) => [
                  here && target.beforeId === t.id ? <li key="marker" className="drop-marker" aria-hidden="true" /> : null,
                  <li key={t.id} id={`task-${t.id}`} className={`task-card${dragging?.id === t.id ? ' dragging' : ''}`} draggable
                    onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.id); setDragging(t); }}
                    onDragEnd={endDrag} onDragOver={(e) => onCardOver(e, column, cards, i)}>
                    <div className="task-title">{t.title}</div>
                    <div className="task-meta">
                      <a href={href.project(t.project)} className="task-project">
                        <span className="project-dot" style={{ background: projectColor(t.project) }} />{names.get(t.project) ?? t.project}
                      </a>
                      {t.due && <span className="muted">Due {shortDate(t.due)}</span>}
                    </div>
                    <div className="task-tools">
                      <label className="move-to">
                        <span className="visually-hidden">Move “{t.title}” to</span>
                        <select value="" onChange={(e) => { if (e.target.value) void move(t, e.target.value, null); }}>
                          <option value="">Move to…</option>
                          {data.columns.filter((c) => !sameColumn(c, column)).map((c) => <option key={c} value={c}>{c}</option>)}
                        </select>
                      </label>
                      <button type="button" className="icon-btn" aria-label={`Delete card ${t.title}`} onClick={() => void remove(t)}><Icon name="trash" /></button>
                    </div>
                  </li>,
                ])}
                {here && target.beforeId === null && marker}
              </ul>
              {adding !== null && sameColumn(adding, column) ? (
                <AddCard column={column} projects={projects} project={project}
                  onDone={(task) => { setAdding(null); if (task) { added.current = task.id; void load(); } }} />
              ) : (
                <button type="button" className="add-task" disabled={!projects.length} onClick={() => setAdding(column)}>+ Add card</button>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function AddCard({ column, projects, project, onDone }: {
  column: string; projects: ProjectSummary[]; project?: string | undefined; onDone: (added?: Task) => void;
}) {
  const choices = projects.filter((p) => p.status !== 'done' || p.slug === project);
  const [title, setTitle] = useState('');
  const [slug, setSlug] = useState(project ?? choices[0]?.slug ?? '');
  const [due, setDue] = useState('');
  const [error, setError] = useState('');
  const add = async () => {
    if (!title.trim() || !slug) return;
    try { onDone(await api.addTask(slug, { title: title.trim(), column, ...(due ? { due } : {}) })); } catch (e) { setError((e as Error).message); }
  };
  return (
    <form className="add-task-form" onSubmit={(e) => { e.preventDefault(); void add(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') onDone(); }}>
      <input aria-label="Card title" placeholder="What needs doing?" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
      <div className="add-task-row">
        {!project && (
          <select aria-label="Project" value={slug} onChange={(e) => setSlug(e.target.value)}>
            {choices.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
          </select>
        )}
        <input type="date" aria-label="Due date (optional)" value={due} onChange={(e) => setDue(e.target.value)} />
      </div>
      {error && <p className="error">{error}</p>}
      <div className="row-actions">
        <button type="button" className="btn" onClick={() => onDone()}>Cancel</button>
        <button type="submit" className="btn btn-primary" disabled={!title.trim() || !slug}>Add</button>
      </div>
    </form>
  );
}
