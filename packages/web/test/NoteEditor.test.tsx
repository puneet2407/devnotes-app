import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { NoteEditor } from '../src/components/NoteEditor';
import { ToastProvider } from '../src/toast';
import { emitFileEvent } from '../src/events';
import type { Note } from '../src/types';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

const projects = [{ slug: 'trails', name: 'Trails', status: 'active' as const, updated: '' }];
const note = (version: string, body: string): Note => ({
  id: 'N1', project: 'trails', title: 'Gotcha', tags: ['gotcha'], source: 'you', created: '', updated: '2026-12-16T21:40:00Z',
  body, version, file: 'projects/trails/notes/2026-12-16-gotcha.md',
});

const renderEditor = () => render(<ToastProvider><NoteEditor id="N1" projects={projects} /></ToastProvider>);
const bodyBox = () => screen.getByLabelText('Note (markdown)') as HTMLTextAreaElement;

describe('NoteEditor conflicts', () => {
  it('on a stale save shows the banner, keeps my text, and "Keep mine" saves against the version on disk', async () => {
    let disk = note('v1', 'Original.');
    const calls = mockFetch((c) => {
      if (c.method === 'GET') return { body: disk };
      if (c.method === 'PUT' && c.body.expectedVersion === 'v1') return { status: 409, body: { current: 'v2' } };
      if (c.method === 'PUT' && c.body.expectedVersion === 'v2') { disk = note('v3', c.body.body); return { body: disk }; }
    });
    renderEditor();
    await waitFor(() => expect(bodyBox().value).toBe('Original.'));

    fireEvent.change(bodyBox(), { target: { value: 'Mine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('This note changed since you opened it');
    expect(bodyBox().value).toBe('Mine.');

    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(calls.filter((c) => c.method === 'PUT').map((c) => c.body.expectedVersion)).toEqual(['v1', 'v2']);
    expect(bodyBox().value).toBe('Mine.');
    expect(screen.getByText('Saved')).toBeTruthy();
  });

  it('"Reload theirs" replaces my draft with the file on disk', async () => {
    let disk = note('v1', 'Original.');
    mockFetch((c) => {
      if (c.method === 'GET') return { body: disk };
      if (c.method === 'PUT') { disk = note('v2', 'Typed in VS Code.'); return { status: 409, body: { current: 'v2' } }; }
    });
    renderEditor();
    await waitFor(() => expect(bodyBox().value).toBe('Original.'));
    fireEvent.change(bodyBox(), { target: { value: 'Mine.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Reload theirs' }));
    await waitFor(() => expect(bodyBox().value).toBe('Typed in VS Code.'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a change on disk while I have unsaved edits shows the banner at once', async () => {
    let disk = note('v1', 'Original.');
    mockFetch(() => ({ body: disk }));
    renderEditor();
    await waitFor(() => expect(bodyBox().value).toBe('Original.'));
    fireEvent.change(bodyBox(), { target: { value: 'Mine.' } });

    disk = note('v2', 'Claude edited this.');
    await act(async () => emitFileEvent({ type: 'change', rel: disk.file }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(bodyBox().value).toBe('Mine.');
  });

  it('a change on disk with no unsaved edits just reloads; my own save echoing back is ignored', async () => {
    let disk = note('v1', 'Original.');
    mockFetch((c) => {
      if (c.method === 'PUT') { disk = note('v2', c.body.body); return { body: disk }; }
      return { body: disk };
    });
    renderEditor();
    await waitFor(() => expect(bodyBox().value).toBe('Original.'));

    // My save, then the watcher reports it while I keep typing: no banner.
    fireEvent.change(bodyBox(), { target: { value: 'Saved text.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    fireEvent.change(bodyBox(), { target: { value: 'Saved text. And more.' } });
    await act(async () => emitFileEvent({ type: 'change', rel: disk.file }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(bodyBox().value).toBe('Saved text. And more.');

    // Back to clean, then an outside edit: follows along silently.
    fireEvent.change(bodyBox(), { target: { value: 'Saved text.' } });
    disk = note('v3', 'Edited in VS Code.');
    await act(async () => emitFileEvent({ type: 'change', rel: disk.file }));
    await waitFor(() => expect(bodyBox().value).toBe('Edited in VS Code.'));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
