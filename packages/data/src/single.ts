// A Driver over one synchronous SQLite connection (node:sqlite, bun:sqlite).
// Statements run in microseconds and are wrapped in promises to match the
// Driver interface.
//
// One connection serves every request, so transactions need care: while one
// request has a transaction open and is awaiting something, another request's
// statements would otherwise run inside it (and vanish if it rolls back). The
// driver tracks which async flow owns the open transaction; statements from
// any other flow wait until it ends. Nested transactions in the same flow use
// savepoints.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Driver, Row, SqlValue } from './index.js';

export interface SyncEngine {
  all(text: string, params: SqlValue[]): Row[];
  run(text: string, params: SqlValue[]): { changes: number; lastInsertRowid?: number | bigint };
  /** Several statements of trusted SQL. */
  exec(text: string): void;
  close(): void;
}

/** Whether a SQLite error says another connection holds a lock (SQLITE_BUSY), from node:sqlite or bun:sqlite. */
function isBusy(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { errcode?: unknown; errno?: unknown; code?: unknown; message?: unknown };
  return e.errcode === 5 || e.errno === 5 || e.code === 'SQLITE_BUSY' || (typeof e.message === 'string' && /database is locked/i.test(e.message));
}

/**
 * Runs a statement again while SQLite answers SQLITE_BUSY, for up to
 * timeoutMs. The connection is synchronous, so the wait between tries blocks
 * the thread; it happens only while opening, before any request is served.
 */
export function retryWhileBusy(run: () => void, timeoutMs = 5000, sleep: (ms: number) => void = sleepSync): void {
  const deadline = Date.now() + timeoutMs;
  for (let wait = 10; ; wait = Math.min(wait * 2, 200)) {
    try {
      run();
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() + wait > deadline) throw error;
      sleep(wait);
    }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function singleConnectionDriver(engine: SyncEngine): Driver {
  // A short wait instead of an error when another process holds a lock, then
  // write-ahead logging and enforced foreign keys. The wait comes first: turning
  // on WAL needs a lock, which another process opening the file may hold.
  // SQLite does not always use that wait for it: while several processes open
  // one file together, one can be told "database is locked" at once, so a
  // server starting beside another would fail (one run in six in a test of
  // four). So the switch is tried again for as long as the wait would last.
  engine.exec('PRAGMA busy_timeout = 5000');
  retryWhileBusy(() => engine.exec('PRAGMA journal_mode = WAL'));
  engine.exec('PRAGMA foreign_keys = ON');

  // The nesting depth of the transaction this async flow owns, if any.
  const owner = new AsyncLocalStorage<{ depth: number }>();
  // Resolves when the open transaction (if any) ends.
  let open: Promise<void> = Promise.resolve();

  // Runs fn as soon as no other flow's transaction is open. The check and fn
  // happen in the same synchronous step after the last await, so no other
  // request can open a transaction in between.
  const whenFree = async <T>(fn: () => T): Promise<T> => {
    for (;;) {
      const current = open;
      await current;
      if (current === open) return fn();
    }
  };
  // Statements outside a transaction wait for any open one to finish;
  // statements inside the flow's own transaction run straight away.
  const outside = <T>(fn: () => T): Promise<T> => (owner.getStore() ? Promise.resolve().then(fn) : whenFree(fn));

  return {
    all: (text, params) => outside(() => engine.all(text, params)),
    run: (text, params) => outside(() => engine.run(text, params)),
    exec: (text) => outside(() => engine.exec(text)),
    async transaction(fn) {
      const store = owner.getStore();
      if (store) {
        // Nested: a savepoint inside the transaction this flow already owns.
        const name = `pexis_sp_${store.depth}`;
        engine.exec(`SAVEPOINT ${name}`);
        store.depth += 1;
        try {
          const result = await fn();
          engine.exec(`RELEASE ${name}`);
          return result;
        } catch (error) {
          engine.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
          throw error;
        } finally {
          store.depth -= 1;
        }
      }
      // Wait for any open transaction, then claim the connection and BEGIN in
      // the same synchronous step.
      let release!: () => void;
      const mine = new Promise<void>((resolve) => (release = resolve));
      const started = whenFree(() => {
        open = mine;
        engine.exec('BEGIN');
      });
      try {
        await started;
      } catch (error) {
        release();
        throw error;
      }
      try {
        return await owner.run({ depth: 1 }, async () => {
          try {
            const result = await fn();
            engine.exec('COMMIT');
            return result;
          } catch (error) {
            engine.exec('ROLLBACK');
            throw error;
          }
        });
      } finally {
        release();
      }
    },
    close: () => engine.close(),
  };
}
