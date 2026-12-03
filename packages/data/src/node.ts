// SQLite on Node with the built-in node:sqlite module: no native add-on to
// install.

import { DatabaseSync } from 'node:sqlite';
import { createDatabase, type Database, type Row } from './index.js';
import { singleConnectionDriver } from './single.js';

/** What sqlite() takes. */
export interface SqliteOptions {
  /** File path, or ":memory:". */
  file: string;
}

/**
 * SQLite through Node's built-in node:sqlite module: nothing to install. One
 * connection, so it suits one server.
 *
 * @param options The file, or ":memory:".
 * @example
 * ```ts
 * const db = sqlite({ file: 'data.db' });
 * ```
 */
export function sqlite(options: SqliteOptions): Database {
  const engine = new DatabaseSync(options.file);
  return createDatabase(
    singleConnectionDriver({
      all: (text, params) => engine.prepare(text).all(...(params as never[])) as Row[],
      run: (text, params) => {
        const result = engine.prepare(text).run(...(params as never[]));
        return { changes: Number(result.changes), lastInsertRowid: result.lastInsertRowid };
      },
      exec: (text) => engine.exec(text),
      close: () => engine.close(),
    }),
  );
}
