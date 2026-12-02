// SQLite on Bun with the built-in bun:sqlite module.

import { Database as BunDatabase } from 'bun:sqlite';
import { createDatabase, type Database, type Row } from './index.js';
import { singleConnectionDriver } from './single.js';

export interface SqliteOptions {
  /** File path, or ":memory:". */
  file: string;
}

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
