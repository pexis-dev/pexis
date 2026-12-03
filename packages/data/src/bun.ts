// SQLite on Bun with the built-in bun:sqlite module.

import { Database as BunDatabase } from 'bun:sqlite';
import { createDatabase, type Database, type Row } from './index.js';
import { singleConnectionDriver } from './single.js';

/** What sqlite() takes. */
export interface SqliteOptions {
  /** File path, or ":memory:". */
  file: string;
}

/**
 * SQLite through Bun's built-in bun:sqlite module: nothing to install. One
 * connection, so it suits one server.
 *
 * @param options The file, or ":memory:".
 * @example
 * ```ts
 * const db = sqlite({ file: 'data.db' });
 * ```
 */
export function sqlite(options: SqliteOptions): Database {
  const engine = new BunDatabase(options.file);
  return createDatabase(
    singleConnectionDriver({
      all: (text, params) => engine.query(text).all(...params) as Row[],
      run: (text, params) => {
        const result = engine.query(text).run(...params);
        return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
      },
      exec: (text) => engine.exec(text),
      close: () => engine.close(),
    }),
  );
}
