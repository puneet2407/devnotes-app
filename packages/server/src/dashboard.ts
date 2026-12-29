// startDashboard: the dashboard process (API, web app, live refresh). Used by `devnotes-dashboard`
// and by `devnotes serve`, the command the launchd agent runs.
import { Devnotes, SearchIndex, watchNotes } from '@devnotes/core';
import type { Keychain } from '@devnotes/keychain';
import { createApp } from './app.js';

export interface DashboardOptions {
  /** Defaults to $DEVNOTES_PORT, then 7337. 0 picks a free port (tests). */
  port?: number;
  /** Built web app; skipped if missing. */
  webRoot?: string;
  /** Defaults to ~/devnotes or $DEVNOTES_HOME. */
  dn?: Devnotes;
  keychain?: Keychain;
}

export interface Dashboard {
  url: string;
  root: string;
  close(): Promise<void>;
}

export function defaultPort(): number {
  const n = Number(process.env.DEVNOTES_PORT ?? 7337);
  return Number.isInteger(n) && n >= 0 && n < 65536 ? n : 7337;
}

export async function startDashboard(opts: DashboardOptions = {}): Promise<Dashboard> {
  const dn = opts.dn ?? new Devnotes();
  await dn.init();
  const index = new SearchIndex(dn);
  await index.rebuild();

  const { app, broadcast } = createApp({ dn, index, webRoot: opts.webRoot, ...(opts.keychain ? { keychain: opts.keychain } : {}) });

  // Edits from any editor, Claude or this dashboard: refresh the index, then tell open pages.
  const stopWatching = watchNotes(dn, (e) => {
    index.reindexFile(e.rel)
      .catch((err) => console.error(`devnotes: reindex failed for ${e.rel}: ${err.message}`))
      .finally(() => broadcast(e));
  });

  try {
    await app.listen({ host: '127.0.0.1', port: opts.port ?? defaultPort() });
  } catch (err) {
    await stopWatching().catch(() => undefined);
    index.close();
    throw err;
  }
  const addr = app.server.address();
  const port = typeof addr === 'object' && addr ? addr.port : opts.port;

  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    root: dn.root,
    async close() {
      if (closed) return;
      closed = true;
      await stopWatching().catch(() => undefined);
      await app.close().catch(() => undefined);
      index.close();
    },
  };
}
