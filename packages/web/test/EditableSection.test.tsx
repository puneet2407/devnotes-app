import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { EditableSection } from '../src/components/EditableSection';
import { mockFetch } from './fetchMock';

afterEach(() => { cleanup(); sessionStorage.clear(); vi.unstubAllGlobals(); });

describe('EditableSection', () => {
  it('saves against the version it was opened at, even after a live reload, and shows the conflict', async () => {
    const calls = mockFetch(() => ({ status: 409, body: { current: 'v2' } }));
    const props = { slug: 'trails', heading: 'Where you left off', onSaved: vi.fn(), onReload: vi.fn() };
    const { rerender } = render(<EditableSection {...props} text="Polling works." version="v1" />);
    expect(screen.getByText('Polling works.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Edit Where you left off' }));
    // Claude updates the card while the section is open; the page reloads underneath.
    rerender(<EditableSection {...props} text="Claude: launchd next." version="v2" />);
    const box = screen.getByLabelText('Where you left off (markdown)') as HTMLTextAreaElement;
    expect(box.value).toBe('Polling works.');
    fireEvent.change(box, { target: { value: 'My update.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect((await screen.findByRole('alert')).textContent).toContain('This section changed since you opened it');
    expect(calls[0]!.body).toEqual({ heading: 'Where you left off', text: 'My update.', expectedVersion: 'v1' });
    expect(box.value).toBe('My update.');

    fireEvent.click(screen.getByRole('button', { name: 'Reload theirs' }));
    await waitFor(() => expect(props.onReload).toHaveBeenCalled());
    expect(screen.getByText('Claude: launchd next.')).toBeTruthy();
  });
});
