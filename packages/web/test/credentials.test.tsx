import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, act } from '@testing-library/react';
import { Credentials } from '../src/components/Credentials';
import { expiryNote, logSentence, rotationDue } from '../src/credentials';
import { ToastProvider } from '../src/toast';
import type { Credential, ProjectSummary } from '../src/types';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const projects: ProjectSummary[] = [{ slug: 'trails', name: 'Trails', status: 'active', updated: '' }];
const cred = (over: Partial<Credential> = {}): Credential => ({
  id: 'C1', name: 'Alert SMTP password', project: 'trails', type: 'password', env: 'ALERT_SMTP_PASS',
  username: 'alerts@example.test', created: '2026-10-28T10:00:00Z', updated: '2026-10-28T10:00:00Z',
  valueSetAt: '2026-10-28T10:00:00Z', version: 'v1', hasValue: true, ...over,
});
const SECRET = 'app-pass-DO-NOT-SHOW';

describe('credential helpers', () => {
  it('works out rotation and expiry', () => {
    expect(rotationDue(cred({ rotateDays: 90 }))).toEqual({ due: '2027-01-26', overdue: false });
    expect(rotationDue(cred({ rotateDays: 10 }))?.overdue).toBe(true);
    expect(rotationDue(cred())).toBeNull();
    expect(expiryNote(cred({ expires: '2026-12-20' }), '2026-12-17')).toEqual({ text: 'expires in 3 days', warn: true });
    expect(expiryNote(cred({ expires: '2026-12-01' }), '2026-12-17')).toEqual({ text: 'expired', warn: true });
    expect(logSentence({ at: '', id: 'C1', action: 'ran', by: 'claude', detail: 'python monitor.py → exit 0' }))
      .toBe('Claude ran python monitor.py → exit 0 with it. You approved with Touch ID.');
  });
});

describe('Credentials screen', () => {
  const routes = (opts: { approve?: boolean } = {}) => mockFetch((c) => {
    if (c.url === '/api/credentials' && c.method === 'GET') return { body: [cred(), cred({ id: 'C2', name: 'DB', env: undefined, hasValue: false, username: undefined })] };
    if (c.url.endsWith('/log')) return { body: [{ at: '2026-12-15T10:00:00Z', id: 'C1', action: 'ran', by: 'claude', detail: 'python monitor.py → exit 0' }] };
    if (c.url.endsWith('/reveal')) return opts.approve === false ? { status: 403, body: { error: 'Not approved', code: 'DENIED' } } : { body: { value: SECRET } };
    if (c.url.endsWith('/copy')) return { body: { clearsIn: 30 } };
    if (c.url.endsWith('/value')) return { body: cred({ id: 'C2', hasValue: true }) };
    if (c.method === 'POST' && c.url === '/api/credentials') return { status: 201, body: cred({ id: 'C3', name: c.body.name }) };
  });
  const renderAt = (id?: string) => render(<ToastProvider><Credentials projects={projects} id={id} /></ToastProvider>);

  it('lists names and env names, never a value', async () => {
    routes();
    renderAt();
    expect(await screen.findByText('Alert SMTP password')).toBeTruthy();
    expect(screen.getByText('ALERT_SMTP_PASS')).toBeTruthy();
    expect(screen.getByText(/no value yet/)).toBeTruthy();
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it('reveals after approval, hides again after 30 seconds, and copies without the value reaching the page', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const calls = routes();
    renderAt('C1');
    expect((await screen.findByText(/Claude ran python monitor.py/)).textContent).toContain('You approved with Touch ID');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByText(SECRET)).toBeTruthy();
    await act(async () => {}); // let the reveal's effect start its 30-second timer
    expect(calls.find((c) => c.url.endsWith('/reveal'))!.headers['x-devnotes']).toBe('1');

    act(() => { vi.advanceTimersByTime(29_000); });
    expect(screen.getByText(SECRET)).toBeTruthy();
    act(() => { vi.advanceTimersByTime(1_000); });
    await waitFor(() => expect(document.body.textContent).not.toContain(SECRET));

    fireEvent.click(screen.getByRole('button', { name: 'Copy secret' }));
    expect((await screen.findByRole('status')).textContent).toContain('The clipboard clears in 30 seconds');
  });

  it('says so when Touch ID is refused', async () => {
    routes({ approve: false });
    renderAt('C1');
    fireEvent.click(await screen.findByRole('button', { name: 'Reveal' }));
    expect((await screen.findByRole('status')).textContent).toContain('Not approved.');
    expect(screen.getByText('•••• •••• •••• ••••')).toBeTruthy();
  });

  it('asks for the value of a placeholder and saves it to the Keychain', async () => {
    const calls = routes();
    renderAt('C2');
    fireEvent.change(await screen.findByLabelText('Value'), { target: { value: 'postgres://x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save to Keychain' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ value: 'postgres://x' }));
    expect(calls.find((c) => c.method === 'PUT')!.url).toBe('/api/credentials/C2/value');
  });

  it('adds a credential with its value', async () => {
    const calls = routes();
    renderAt();
    fireEvent.click(await screen.findByRole('button', { name: 'New credential' }));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Stripe key' } });
    fireEvent.change(screen.getByLabelText(/Env variable/), { target: { value: 'stripe_key' } });
    fireEvent.change(screen.getByLabelText(/^Value/), { target: { value: SECRET } });
    fireEvent.click(screen.getByRole('button', { name: 'Add credential' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'POST')).toBeTruthy());
    expect(calls.find((c) => c.method === 'POST')!.body).toEqual({ name: 'Stripe key', project: 'trails', type: 'api-key', env: 'STRIPE_KEY', value: SECRET });
  });
});
