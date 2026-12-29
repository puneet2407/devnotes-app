import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Devnotes } from './store.js';
import type { SearchDoc } from './types.js';

export interface SearchHit extends Omit<SearchDoc, 'body'> { snippet: string; score: number }

/**
 * Full-text index (SQLite FTS5, built into Node), in memory and private to this process: every
 * process rebuilds it at start and keeps it fresh with its own watcher, so a shared file would
 * only add lock errors. It's a cache: `rebuild()` recreates it from the markdown files at any time.
 */
export class SearchIndex {
  private db: DatabaseSync;

  constructor(private readonly store: Devnotes, file = ':memory:') {
    if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS docs USING fts5(
      id UNINDEXED, kind UNINDEXED, project UNINDEXED, path UNINDEXED, title, body,
      tokenize = 'porter unicode61'
    )`);
  }

  async rebuild(): Promise<number> {
    const docs: SearchDoc[] = [];
    for (const rel of await this.store.allFiles()) docs.push(...(await this.store.searchDocsForFile(rel)));
    this.db.exec('BEGIN');
    try {
      this.db.exec('DELETE FROM docs');
      this.insert(docs);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return docs.length;
  }

  /** Re-index one file after it changed or was deleted. */
  async reindexFile(rel: string): Promise<void> {
    const docs = await this.store.searchDocsForFile(rel);
    this.db.exec('BEGIN');
    try {
      this.db.prepare('DELETE FROM docs WHERE path = ?').run(rel);
      this.insert(docs);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  private insert(docs: SearchDoc[]) {
    const stmt = this.db.prepare('INSERT INTO docs (id, kind, project, path, title, body) VALUES (?, ?, ?, ?, ?, ?)');
    for (const d of docs) stmt.run(d.id, d.kind, d.project, d.path, d.title, d.body);
  }

  /** Prefix search over titles and bodies. Plain words only: FTS operators in the query are treated as text. */
  search(query: string, opts: { project?: string; kinds?: SearchDoc['kind'][]; limit?: number } = {}): SearchHit[] {
    const terms = query.split(/\s+/).map((t) => t.replace(/"/g, '')).filter(Boolean);
    if (!terms.length) return [];
    const match = terms.map((t) => `"${t}"*`).join(' ');
    const where = ['docs MATCH ?'];
    const args: (string | number)[] = [match];
    if (opts.project) { where.push('project = ?'); args.push(opts.project); }
    if (opts.kinds?.length) { where.push(`kind IN (${opts.kinds.map(() => '?').join(',')})`); args.push(...opts.kinds); }
    args.push(opts.limit ?? 20);
    const rows = this.db.prepare(
      `SELECT id, kind, project, path, title,
              snippet(docs, 5, '«', '»', '…', 12) AS snippet,
              bm25(docs, 5.0, 1.0) AS score
       FROM docs WHERE ${where.join(' AND ')} ORDER BY score LIMIT ?`,
    ).all(...args) as unknown as SearchHit[];
    return rows.map((r) => ({ ...r }));
  }

  close() { this.db.close(); }
}
