// Text typed in the dashboard survives leaving the view, failed loads, Esc, Cancel and Delete.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { EditableSection } from '../src/components/EditableSection';
import { Journal } from '../src/components/Journal';
import { NoteEditor } from '../src/components/NoteEditor';
import { ProjectHome } from '../src/components/ProjectHome';
import { draftKeys, useWarnBeforeClosing } from '../src/drafts';
import { emitFileEvent } from '../src/events';
import { ToastProvider } from '../src/toast';
import type { Note, Project } from '../src/types';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); location.hash = ''; });

const projects = [{ slug: 'trails', name: 'Trails', status: 'active' as const, updated: '' }];
const wrap = (ui: React.ReactNode) => <ToastProvider>{ui}</ToastProvider>;
const box = (label: string) => screen.getByLabelText(label) as HTMLTextAreaElement;
const type = (label: string, value: string) => fireEvent.change(box(label), { target: { value } });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const BODY = 'Note (markdown)';

describe('note drafts', () => {
  const note = (version: string, body: string): Note => ({
    id: 'N1', project: 'trails', title: 'Gotcha', tags: [], source: 'you', created: '', updated: '2026-12-16T21:40:00Z',
    body, version, file: 'projects/trails/notes/n.md',
  });
  const editor = wrap(<NoteEditor id="N1" projects={projects} />);
  const elsewhere = wrap(<p>Board</p>);

  it('come back after leaving the note, say so, and can be discarded with Undo', async () => {
    mockFetch(() => ({ body: note('v1', 'Original.') }));
    const { rerender } = render(editor);
    await waitFor(() => expect(box(BODY).value).toBe('Original.'));
    expect(draftKeys()).toEqual([]);
    type(BODY, 'Typed.');
    rerender(elsewhere);
    expect(screen.getByText(/“Gotcha” has unsaved changes/)).toBeTruthy();
    rerender(editor);
    await waitFor(() => expect(box(BODY).value).toBe('Typed.'));
    expect(screen.getByText(/Restored your unsaved changes/)).toBeTruthy();

    click('Discard them');
    await waitFor(() => expect(box(BODY).value).toBe('Original.'));
    expect(draftKeys()).toEqual([]);
    click('Undo');
    expect(box(BODY).value).toBe('Typed.');
  });

  it('still conflict when the note changed while they were away; Keep mine keeps the other version too', async () => {
    let disk = note('v1', 'Original.');
    const calls = mockFetch((c) => {
      if (c.method === 'GET') return { body: disk };
      disk = note('v3', c.body.body); return { body: disk };
    });
    const { rerender } = render(editor);
    await waitFor(() => expect(box(BODY).value).toBe('Original.'));
    type(BODY, 'Mine.');
    rerender(elsewhere);
    disk = note('v2', 'Theirs.');
    rerender(editor);
    await screen.findByText(/This note changed since you opened it/);
    expect(box(BODY).value).toBe('Mine.');
    click('Keep mine');
    await waitFor(() => expect(draftKeys()).toEqual([]));
    expect(calls.at(-1)!.body).toMatchObject({ body: 'Mine.', expectedVersion: 'v2', keepReplaced: true });
  });

  it('are saved before Delete, and Delete stops if that fails', async () => {
    let ok = false;
    const calls = mockFetch((c) => {
      if (c.method === 'GET') return { body: note('v1', 'Original.') };
      if (c.method === 'PUT') return ok ? { body: note('v2', c.body.body) } : { status: 500, body: { error: 'disk full' } };
      if (c.method === 'DELETE') return { body: { trashId: 'X' } };
    });
    render(editor);
    await waitFor(() => expect(box(BODY).value).toBe('Original.'));
    type(BODY, 'Typed.');
    click('Delete');
    await screen.findByText('disk full');
    expect(box(BODY).value).toBe('Typed.');
    ok = true;
    click('Delete');
    await screen.findByText(/Moved "Gotcha" to the trash/);
    expect(calls.map((c) => c.method)).toEqual(['GET', 'PUT', 'PUT', 'DELETE']);
    expect(draftKeys()).toEqual([]);
  });

  it('are shown when the note itself is gone', async () => {
    let gone = false;
    mockFetch(() => (gone ? { status: 404, body: { error: 'No note N1' } } : { body: note('v1', 'Original.') }));
    const { rerender } = render(editor);
    await waitFor(() => expect(box(BODY).value).toBe('Original.'));
    type(BODY, 'Typed.');
    rerender(elsewhere); gone = true; rerender(editor);
    await waitFor(() => expect(box('Your unsaved text for this note').value).toBe('Typed.'));
    click('Discard it');
    expect(draftKeys()).toEqual([]);
  });

  it('cover a new note, and what is typed while it is first saved', async () => {
    let finish!: () => void;
    const held = new Promise<void>((r) => { finish = r; });
    mockFetch(() => ({ status: 201, body: note('v1', 'First.') }));
    const real = fetch;
    vi.stubGlobal('fetch', async (...a: Parameters<typeof fetch>) => { await held; return real(...a); });
    const fresh = wrap(<NoteEditor key="new" newProject="trails" projects={projects} />);
    const { rerender } = render(fresh);
    type('Title', 'Gotcha'); type(BODY, 'First.');
    rerender(elsewhere); rerender(fresh);
    expect([box('Title').value, box(BODY).value]).toEqual(['Gotcha', 'First.']);
    click('Save');
    type(BODY, 'First. And more.');
    await act(async () => { finish(); await held; });
    await waitFor(() => expect(draftKeys()).toEqual(['note:N1']));
    rerender(wrap(<NoteEditor key="N1" id="N1" projects={projects} />));
    await waitFor(() => expect(box(BODY).value).toBe('First. And more.'));
  });
});

describe('card section drafts', () => {
  const props = { slug: 'trails', heading: 'Accounts', onSaved: vi.fn(), onReload: vi.fn() };
  const SECTION = 'Accounts (markdown)';
  const section = (text: string, version: string) => wrap(<EditableSection {...props} text={text} version={version} />);

  it('survive Esc, leaving, and Cancel (with Undo)', () => {
    const { rerender } = render(section('Old.', 'v1'));
    click('Edit Accounts');
    fireEvent.keyDown(box(SECTION), { key: 'Escape' }); // nothing typed: closes
    expect(screen.queryByLabelText(SECTION)).toBeNull();
    click('Edit Accounts');
    type(SECTION, 'New.');
    fireEvent.keyDown(box(SECTION), { key: 'Escape' });
    expect(box(SECTION).value).toBe('New.');
    rerender(wrap(<p>Board</p>));
    rerender(section('Old.', 'v1'));
    expect(box(SECTION).value).toBe('New.');
    click('Cancel');
    expect(draftKeys()).toEqual([]);
    click('Undo');
    expect(box(SECTION).value).toBe('New.');
  });

  it('save against the current card if their section is unchanged, else against the version they started from', async () => {
    const calls = mockFetch(() => ({ status: 409, body: { current: 'v9' } }));
    for (const [now, expected] of [['Old.', 'v2'], ['Changed.', 'v1']] as const) {
      sessionStorage.clear();
      const { rerender, unmount } = render(section('Old.', 'v1'));
      click('Edit Accounts'); type(SECTION, 'New.');
      rerender(wrap(<p>Board</p>));
      rerender(section(now, 'v2'));
      click('Save');
      await screen.findByRole('alert');
      expect(calls.at(-1)!.body.expectedVersion).toBe(expected);
      unmount();
    }
  });

  it('keep what is typed while a save is under way', async () => {
    mockFetch(() => ({ body: { version: 'v2' } as Project }));
    render(section('Old.', 'v1'));
    click('Edit Accounts'); type(SECTION, 'New.');
    click('Save');
    type(SECTION, 'New. More.');
    await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
    expect(box(SECTION).value).toBe('New. More.');
    expect(draftKeys()).toEqual(['section:trails:Accounts']);
  });

  it('stay on screen when a background refresh fails, and show even if the section was removed', async () => {
    let state: 'ok' | 'down' | 'removed' = 'ok';
    const project = (sections: Record<string, string>) => ({ slug: 'trails', name: 'Trails', status: 'active', tags: [], created: '', updated: '2026-12-16T21:40:00Z', version: 'v1', sections });
    mockFetch(() => (state === 'down' ? { status: 500, body: { error: 'restarting' } }
      : { body: { project: project(state === 'ok' ? { Accounts: 'Old.' } : {}), links: [], todos: [], tasks: [], notes: [], journal: [] } }));
    const home = wrap(<ProjectHome slug="trails" />);
    const { rerender } = render(home);
    await screen.findByText('Old.');
    click('Edit Accounts'); type(SECTION, 'New.');
    state = 'down';
    act(() => emitFileEvent({ type: 'change', rel: 'projects/trails/project.md' }));
    await screen.findByText(/Couldn't refresh this page: restarting/);
    expect(box(SECTION).value).toBe('New.');
    state = 'removed';
    rerender(wrap(<p>Board</p>)); rerender(home);
    await waitFor(() => expect(box(SECTION).value).toBe('New.'));
  });
});

describe('journal draft and closing the tab', () => {
  const Warn = () => { useWarnBeforeClosing(); return null; };
  const blocked = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };

  it('keeps a half-written entry with its project, and warns before the tab closes', async () => {
    mockFetch((c) => (c.method === 'GET' ? { body: [] } : { body: { entry: null, todos: [] } }));
    const journal = wrap(<><Warn /><Journal projects={projects} /></>);
    const { rerender } = render(journal);
    expect(blocked()).toBe(false);
    type('Entry', 'Half a thought');
    fireEvent.change(screen.getByLabelText('Project'), { target: { value: 'trails' } });
    expect(blocked()).toBe(true);
    rerender(wrap(<Warn />));
    expect(blocked()).toBe(true);
    rerender(journal);
    expect(box('Entry').value).toBe('Half a thought');
    expect((screen.getByLabelText('Project') as HTMLSelectElement).value).toBe('trails');
    click('Save entry');
    await waitFor(() => expect(box('Entry').value).toBe(''));
    expect(blocked()).toBe(false);
  });
});
