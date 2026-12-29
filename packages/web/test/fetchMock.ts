import { vi } from 'vitest';

export interface Call { method: string; url: string; body: any; headers: Record<string, string> }
type Handler = (c: Call) => { status?: number; body?: unknown } | undefined;

/** Replace fetch with a tiny router; returns the list of calls made. */
export function mockFetch(handler: Handler): Call[] {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = {
      method: init.method ?? 'GET', url, headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(c);
    const r = handler(c) ?? { status: 404, body: { error: `unmocked ${c.method} ${url}` } };
    return new Response(JSON.stringify(r.body ?? null), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}
