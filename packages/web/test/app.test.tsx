import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { App } from '../src/App';
import { ToastProvider } from '../src/toast';
import { mockFetch } from './fetchMock';

beforeEach(() => { vi.stubGlobal('EventSource', class { close() {} addEventListener() {} removeEventListener() {} }); location.hash = '#/trash'; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); location.hash = ''; });

const open = (readOnly: string | null, credentials = false) => {
  mockFetch((c) => ({ body: c.url === '/api/health' ? { ok: true, root: '/n', version: '1.0.0', readOnly } : c.url === '/api/settings' ? { sessionSummaries: false, credentials } : [] }));
  render(<ToastProvider><App /></ToastProvider>);
};

it('says on every page why a folder from a newer Devnotes is read-only', async () => {
  open('These notes were last written by a newer Devnotes.');
  expect((await screen.findByRole('alert')).textContent).toBe('Read-only. These notes were last written by a newer Devnotes.');
});

it('says nothing otherwise', async () => {
  open(null);
  await screen.findByText('/n');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the Credentials page and link only when credentials are turned on', async () => {
  location.hash = '#/credentials';
  open(null);
  await screen.findByText('/n');
  await screen.findByText(/^Credentials are turned off/);
  expect(screen.queryByText('Credentials')).toBeNull();
  cleanup();
  open(null, true);
  expect((await screen.findAllByText('Credentials')).length).toBeGreaterThan(1); // the link and the page title
});
