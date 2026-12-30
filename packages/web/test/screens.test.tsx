import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { Board } from '../src/components/Board';
import { Journal } from '../src/components/Journal';
import { Trash, trashKind } from '../src/components/Trash';
import { ToastProvider } from '../src/toast';
import type { ProjectSummary, Task, TrashRecord } from '../src/types';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const projects: ProjectSummary[] = [
  { slug: 'trails', name: 'Trails', status: 'active', updated: '' },
  { slug: 'books', name: 'Books', status: 'active', updated: '' },
];
const wrap = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>);

describe('Board', () => {
  const tasks: Task[] = [
    { id: 'T1', project: 'trails', title: 'Retry on 429', column: 'Backlog' },
    { id: 'T2', project: 'trails', title: 'Selector fix', column: 'In progress', due: '2026-12-20' },
    { id: 'T3', project: 'trails', title: 'Log 429s', column: 'In progress' },
  ];
  const board = () => mockFetch((c) => {
    if (c.method === 'GET') return { body: { columns: ['Backlog', 'This week', 'In progress', 'Done'], tasks } };
    if (c.method === 'PATCH') return { body: { ...tasks[0], column: c.body.column } };
    if (c.method === 'POST') return { status: 201, body: { id: 'T9', project: c.url.split('/')[3], title: c.body.title, column: c.body.column } };
  });

  it('shows every column, empty ones too, with counts', async () => {
    board();
    wrap(<Board projects={projects} />);
    const col = await screen.findByRole('region', { name: 'This week' });
    expect(col.textContent).toContain('0');
    expect(screen.getByRole('region', { name: 'In progress' }).textContent).toContain('Due Dec 20');
  });

  it('drops a card before another card and sends that position', async () => {
    const calls = board();
    wrap(<Board projects={projects} />);
    const card = (await screen.findByText('Retry on 429')).closest('li')!;
    const target = screen.getByText('Log 429s').closest('li')!;
    fireEvent.dragStart(card, { dataTransfer: { setData: () => undefined, effectAllowed: '' } });
    fireEvent.dragOver(target, { clientY: 0 });
    fireEvent.drop(target);
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')).toBeTruthy());
    const patch = calls.find((c) => c.method === 'PATCH')!;
    expect(patch.url).toBe('/api/tasks/T1');
    expect(patch.body).toEqual({ column: 'In progress', position: 1 });
    expect(patch.headers['x-devnotes']).toBe('1');
  });

  it('moves with the keyboard-friendly "Move to" menu, to the end of the column', async () => {
    const calls = board();
    wrap(<Board projects={projects} />);
    fireEvent.change(await screen.findByLabelText('Move “Retry on 429” to'), { target: { value: 'Done' } });
    await waitFor(() => expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ column: 'Done' }));
  });

  it('adds a card to a column for the chosen project, and scrolls to it', async () => {
    const calls = board();
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function () { shown.push(this.id); }; // jsdom has none
    const added: Task = { id: 'T9', project: 'books', title: 'Ship it', column: 'This week' };
    wrap(<Board projects={projects} />);
    const col = await screen.findByRole('region', { name: 'This week' });
    fireEvent.click(within(col).getByRole('button', { name: '+ Add card' }));
    fireEvent.change(within(col).getByLabelText('Card title'), { target: { value: 'Ship it' } });
    fireEvent.change(within(col).getByLabelText('Project'), { target: { value: 'books' } });
    tasks.push(added);
    fireEvent.click(within(col).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeTruthy());
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.url).toBe('/api/projects/books/tasks');
    expect(post.body).toEqual({ title: 'Ship it', column: 'This week' });
    await waitFor(() => expect(shown).toEqual(['task-T9']));
  });
});

describe('Journal', () => {
  it('shows the week by day with source badges and dots on the calendar', async () => {
    const calls = mockFetch((c) => {
      if (c.method === 'GET') return { body: [
        { id: 'J2', date: '2026-12-16', time: '22:05', project: 'trails', source: 'you', text: 'Wrote it down.' },
        { id: 'J1', date: '2026-12-16', time: '21:40', project: 'trails', source: 'session', text: 'Fixed the **selector**.' },
      ] };
    });
    wrap(<Journal projects={projects} date="2026-12-17" />);
    const day = await screen.findByRole('region', { name: 'Wednesday · Dec 16' });
    expect(day.textContent).toContain('Session summary');
    expect(day.textContent).toContain('You');
    expect(day.querySelector('strong')?.textContent).toBe('selector');
    expect(calls.map((c) => c.url)).toContain('/api/journal?from=2026-11-30&to=2027-01-03');
    expect(screen.getByRole('button', { name: 'Wed, Dec 16, has entries' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Tue, Dec 15' })).toBeTruthy();
  });

  it('saves today\'s entry and asks for a project before "- [ ]" todos can be saved', async () => {
    const calls = mockFetch((c) => {
      if (c.method === 'GET') return { body: [] };
      if (c.method === 'POST') return { status: 201, body: { entry: null, todos: [{ id: 'X', project: 'trails', text: 'add retry', done: false }] } };
    });
    wrap(<Journal projects={projects} date="2026-12-17" />);
    const box = await screen.findByLabelText('Entry');
    fireEvent.change(box, { target: { value: 'Fixed it.\n- [ ] add retry' } });
    const save = screen.getByRole('button', { name: 'Save entry' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.getByText('Pick a project for the todos')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'trails' } });
    fireEvent.click(save);
    expect((await screen.findByRole('status')).textContent).toContain('1 todo added to Trails');
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ text: 'Fixed it.\n- [ ] add retry', project: 'trails' });
    expect((box as HTMLTextAreaElement).value).toBe('');
  });
});

describe('Trash', () => {
  const now = Date.now();
  const rec = (id: string, daysAgo: number, from: string, kind: TrashRecord['kind'] = 'item'): TrashRecord =>
    ({ trashId: id, kind, label: id, from, deletedAt: new Date(now - daysAgo * 86_400_000).toISOString() });
  const items = [rec('fresh', 2, 'projects/trails/todos.md'), rec('old', 40, 'projects/trails/notes/x.md', 'file')];

  it('names kinds from where they were deleted', () => {
    expect(trashKind(rec('a', 0, 'projects/trails/tasks.md'))).toBe('Card');
    expect(trashKind(rec('a', 0, 'projects/trails/links.md'))).toBe('Link');
    expect(trashKind(rec('a', 0, 'journal/2026-12-16.md', 'journal'))).toBe('Journal entry');
  });

  it('restores an item', async () => {
    const calls = mockFetch((c) => (c.method === 'GET' ? { body: items } : { body: items[0] }));
    wrap(<Trash projects={projects} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Restore fresh' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'POST' && c.url === '/api/trash/fresh/restore')).toBe(true));
  });

  it('empties only after a second, explicit click, sending the confirmation', async () => {
    const calls = mockFetch((c) => (c.method === 'GET' ? { body: items } : { body: { removed: 1 } }));
    wrap(<Trash projects={projects} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Empty items older than 30 days (1)' }));
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    expect(screen.getByRole('alertdialog').textContent).toContain('Delete 1 item for good?');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(calls.some((c) => c.method === 'POST')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Empty items older than 30 days (1)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ confirm: 'purge' }));
    expect(calls.find((c) => c.method === 'POST')!.url).toBe('/api/trash/purge');
  });

  it('cannot empty when nothing is older than 30 days', async () => {
    mockFetch(() => ({ body: [items[0]] }));
    wrap(<Trash projects={projects} />);
    expect(((await screen.findByRole('button', { name: 'Empty items older than 30 days' })) as HTMLButtonElement).disabled).toBe(true);
  });
});
