import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';

const SQLITE_BUSY = 5;

/**
 * One writer at a time for the whole notes folder, across processes: the dashboard, an MCP server
 * per Claude session and the plugin's hooks all write to it.
 *
 * The lock is an open write transaction on an empty SQLite file (nothing is ever stored in it).
 * The OS drops it when its process ends, however it ends, so it can't be left behind. Waiting is
 * async, never a blocked event loop. Calls that overlap inside one process share the lock, so a
 * holder may call `hold` again; KeyedMutex keeps writes to one file apart within the process.
 */
export class FolderLock {
  private holders = 0;
  private acquired: Promise<void> | null = null;
  private db: DatabaseSync | null = null;

  constructor(private readonly file: string, private readonly waitMs = 10_000) {}

  async hold<T>(fn: () => Promise<T>): Promise<T> {
    this.holders++;
    try {
      await (this.acquired ??= this.acquire());
      return await fn();
    } finally {
      if (--this.holders === 0) {
        this.db?.close(); // ends the transaction, which releases the lock
        this.db = null;
        this.acquired = null;
      }
    }
  }

  private async acquire(): Promise<void> {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const db = new DatabaseSync(this.file);
    const deadline = Date.now() + this.waitMs;
    try {
      for (;;) {
        try { db.exec('BEGIN IMMEDIATE'); break; }
        catch (e) { if (((e as { errcode?: number }).errcode ?? 0) % 256 !== SQLITE_BUSY) throw e; }
        if (Date.now() > deadline) throw new Error('Another program is busy writing to the notes folder, so nothing was saved. Try again.');
        await sleep(2 + Math.random() * 20);
      }
    } catch (e) { db.close(); throw e; }
    this.db = db;
  }
}
