import { useState } from 'react';
import { api } from '../api';
import { useToast } from '../toast';
import type { Todo } from '../types';
import { Icon } from './Icon';

export function TodosCard({ slug, todos, reload }: { slug: string; todos: Todo[]; reload: () => void }) {
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const toast = useToast();
  const open = todos.filter((t) => !t.done).length;

  /** What was typed stays in its box. */
  const failed = (e: unknown) => toast({ text: `Not saved: ${(e as Error).message}` });

  const add = async () => {
    if (!text.trim()) return;
    try { await api.addTodo(slug, text.trim()); setText(''); reload(); } catch (e) { failed(e); }
  };
  const saveEdit = async () => {
    if (!editing) return;
    try {
      if (editing.text.trim()) await api.updateTodo(editing.id, { text: editing.text.trim() });
      setEditing(null); reload();
    } catch (e) { failed(e); }
  };
  const remove = async (t: Todo) => {
    const rec = await api.trash(t.id);
    reload();
    toast({ text: 'Todo moved to the trash', action: { label: 'Undo', run: () => void api.restore(rec.trashId).then(reload) } });
  };

  return (
    <section className="card" aria-labelledby="todos-h">
      <div className="card-head">
        <h2 id="todos-h">Todos</h2>
        <span className="muted small">{open} open</span>
      </div>
      <ul className="todos">
        {todos.map((t) => (
          <li key={t.id} className={t.done ? 'done' : ''}>
            <input type="checkbox" checked={t.done} aria-label={`Done: ${t.text}`}
              onChange={() => void api.updateTodo(t.id, { done: !t.done }).then(reload)} />
            {editing?.id === t.id ? (
              <input className="todo-edit" aria-label="Todo text" value={editing.text} autoFocus
                onChange={(e) => setEditing({ id: t.id, text: e.target.value })}
                onBlur={() => void saveEdit()}
                onKeyDown={(e) => { if (e.key === 'Enter') void saveEdit(); if (e.key === 'Escape') setEditing(null); }} />
            ) : (
              <span className="todo-text" onDoubleClick={() => setEditing({ id: t.id, text: t.text })}>{t.text}</span>
            )}
            <span className="row-tools">
              <button type="button" className="icon-btn" aria-label={`Edit todo ${t.text}`} onClick={() => setEditing({ id: t.id, text: t.text })}><Icon name="edit" /></button>
              <button type="button" className="icon-btn" aria-label={`Delete todo ${t.text}`} onClick={() => void remove(t)}><Icon name="trash" /></button>
            </span>
          </li>
        ))}
      </ul>
      <form className="add-row" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <input aria-label="New todo" placeholder="Add a todo…" value={text} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="icon-btn" aria-label="Add todo" disabled={!text.trim()}><Icon name="plus" /></button>
      </form>
    </section>
  );
}
