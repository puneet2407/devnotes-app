import { watch } from 'chokidar';
import path from 'node:path';
import type { Devnotes } from './store.js';

export type ChangeEvent = { type: 'add' | 'change' | 'unlink'; rel: string };

/**
 * Watches the notes folder for edits made anywhere (dashboard, VS Code, Claude) and reports
 * markdown changes (and .vault.json, credential metadata) as paths relative to the root. Temp files from atomic writes, the trash and
 * the index folder are ignored.
 */
export function watchNotes(store: Devnotes, onChange: (e: ChangeEvent) => void): () => Promise<void> {
  const w = watch(store.root, {
    ignoreInitial: true,
    awaitWriteFinish: { stabilityThreshold: 120, pollInterval: 40 },
    ignored: (p: string) => {
      const rel = store.rel(p);
      return rel.startsWith('.trash') || rel.startsWith('.devnotes') || rel.startsWith('.git') || /\.tmp-[0-9a-f]+$/.test(p);
    },
  });
  const emit = (type: ChangeEvent['type']) => (p: string) => {
    const rel = store.rel(p);
    if (path.extname(p) === '.md' || rel === '.vault.json') onChange({ type, rel });
  };
  w.on('add', emit('add')).on('change', emit('change')).on('unlink', emit('unlink'));
  return () => w.close();
}
