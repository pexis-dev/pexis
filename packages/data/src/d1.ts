// Cloudflare D1. D1 is SQLite run by Cloudflare, reached through a Worker
// binding. It has no transactions that wait on other work (BEGIN and COMMIT
// are refused); its atomic unit is batch(), so db.batch() and migrations use
// it, and db.transaction() explains the limit instead of pretending.
//
//   import { env } from 'cloudflare:workers';
//   const db = d1(() => env.DB);

import { createDatabase, type Database, type Row, type SqlValue } from './index.js';

/** The part of a D1 binding this driver uses. */
export interface D1DatabaseLike {
  /** Prepares a statement. */
  prepare(query: string): D1StatementLike;
  /** Runs statements atomically. */
  batch(statements: D1StatementLike[]): Promise<{ meta: { changes?: number; last_row_id?: number } }[]>;
  /** Runs trusted SQL, for migrations. */
  exec(query: string): Promise<unknown>;
}

/** The part of a D1 prepared statement this driver uses. */
export interface D1StatementLike {
  /** Binds the statement's values. */
  bind(...values: unknown[]): D1StatementLike;
  /** Runs it and returns every row. */
  all(): Promise<{ results: unknown[] }>;
  /** Runs a write. */
  run(): Promise<{ meta: { changes?: number; last_row_id?: number } }>;
}

/**
 * Cloudflare D1, through a Worker binding. D1 has no transactions: use
 * `db.batch()` for writes that must happen together.
 *
 * @param binding The binding itself, or a function returning it, for code that only has the binding during a request.
 * @example
 * ```ts
 * import { env } from 'cloudflare:workers';
 * const db = d1(() => env.DB);
 * ```
 */
export function d1(binding: D1DatabaseLike | (() => D1DatabaseLike)): Database {
  const get = typeof binding === 'function' ? binding : () => binding;
  const statement = (text: string, params: SqlValue[]) => {
    const prepared = get().prepare(text);
    return params.length ? prepared.bind(...params) : prepared;
  };
  return createDatabase({
    async all(text, params) {
      return (await statement(text, params).all()).results as Row[];
    },
    async run(text, params) {
      return changed((await statement(text, params).run()).meta);
    },
    async exec(text) {
      await get().exec(text);
    },
    async batch(statements) {
      return (await get().batch(statements.map((s) => statement(s.text, s.params)))).map((result) => changed(result.meta));
    },
    async transaction() {
      throw new Error(
        'Cloudflare D1 does not support transactions that wait on other work. Group the writes that must succeed together with db.batch([...]), which D1 runs atomically.',
      );
    },
  });
}

/** What a write changed, as Database.run() says it. */
function changed(meta: { changes?: number; last_row_id?: number }): { changes: number; lastInsertRowid?: number } {
  return { changes: meta.changes ?? 0, ...(meta.last_row_id === undefined ? {} : { lastInsertRowid: meta.last_row_id }) };
}
