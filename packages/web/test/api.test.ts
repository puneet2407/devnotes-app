import { describe, it, expect, afterEach, vi } from 'vitest';
import { api, ApiError, ConflictError } from '../src/api';
import { mockFetch } from './fetchMock';

afterEach(() => vi.unstubAllGlobals());

describe('api client', () => {
  it('sends the write header on writes only', async () => {
    const calls = mockFetch((c) => ({ body: c.method === 'GET' ? [] : { id: 'L1' } }));
    await api.projects();
    await api.addLink('p', { title: 'x', url: 'https://x.dev' });
    expect(calls[0]!.headers['x-devnotes']).toBeUndefined();
    expect(calls[1]!.headers['x-devnotes']).toBe('1');
    expect(calls[1]!.headers['content-type']).toBe('application/json');
  });

  it('turns 409 into ConflictError with the version on disk, and other failures into ApiError', async () => {
    mockFetch((c) => (c.method === 'PUT' ? { status: 409, body: { code: 'CONFLICT', current: 'v2' } } : { status: 404, body: { error: 'No note N' } }));
    const conflict = await api.saveNote('N', { body: 'x', expectedVersion: 'v1' }).catch((e) => e);
    expect(conflict).toBeInstanceOf(ConflictError);
    expect(conflict.current).toBe('v2');
    const missing = await api.note('N').catch((e) => e);
    expect(missing).toBeInstanceOf(ApiError);
    expect(missing).toMatchObject({ status: 404, message: 'No note N' });
  });
});
