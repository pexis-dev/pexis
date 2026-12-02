// SQLite on Node with the built-in node:sqlite module: no native add-on to
// install.

import { DatabaseSync } from 'node:sqlite';
import { createDatabase, type Database, type Row } from './index.js';
import { singleConnectionDriver } from './single.js';

export interface SqliteOptions {
  /** File path, or ":memory:". */
  file: string;
}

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
