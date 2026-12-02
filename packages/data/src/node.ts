// SQLite on Node with the built-in node:sqlite module: no native add-on to
// install. Reads and writes are synchronous in the engine and take
// microseconds; they are wrapped in promises to match the Driver interface.
//
// One connection serves every request, so transactions need care: while one
// request has a transaction open and is awaiting something, another request's
// statements would otherwise run inside it (and vanish if it rolls back). The
// driver tracks which async flow owns the open transaction; statements from
// any other flow wait until it ends. Nested transactions in the same flow use
// savepoints.

import { AsyncLocalStorage } from 'node:async_hooks';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase, type Database, type Driver } from './index.js';

export interface SqliteOptions {
  /** File path, or ":memory:". */
  file: string;
}

export function sqlite(options: SqliteOptions): Database {
  const engine = new DatabaseSync(options.file);
  // Write-ahead logging, enforced foreign keys, and a short wait instead of an
  // error when another process holds a lock.
  engine.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

  // The nesting depth of the transaction this async flow owns, if any.
  const owner = new AsyncLocalStorage<{ depth: number }>();
  // Resolves when the open transaction (if any) ends.
  let open: Promise<void> = Promise.resolve();

  // Statements outside a transaction wait for any open one to finish.
  const outside = async (): Promise<void> => {
    if (owner.getStore()) return;
    let current: Promise<void>;
    do {
      current = open;
      await current;
    } while (current !== open);
  };

  const driver: Driver = {
    async all(text, params) {
      await outside();
      return engine.prepare(text).all(...(params as never[])) as Record<string, unknown>[];
    },
    async run(text, params) {
      await outside();
      const result = engine.prepare(text).run(...(params as never[]));
      return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
    },
    async exec(text) {
      await outside();
      engine.exec(text);
    },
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
      // Wait for any open transaction, then claim the connection.
      let release!: () => void;
      const mine = new Promise<void>((resolve) => (release = resolve));
      let current: Promise<void>;
      do {
        current = open;
        await current;
      } while (current !== open);
      open = mine;
      try {
        return await owner.run({ depth: 1 }, async () => {
          engine.exec('BEGIN');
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
  return createDatabase(driver);
}
