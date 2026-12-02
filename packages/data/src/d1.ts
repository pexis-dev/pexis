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
  prepare(query: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<unknown[]>;
  exec(query: string): Promise<unknown>;
}

export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  all(): Promise<{ results: unknown[] }>;
  run(): Promise<{ meta: { changes?: number; last_row_id?: number } }>;
}

/**
 * The binding itself, or a function returning it, for code that only has the
 * binding during a request.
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
      const { meta } = await statement(text, params).run();
      return { changes: meta.changes ?? 0, ...(meta.last_row_id === undefined ? {} : { lastInsertRowid: meta.last_row_id }) };
    },
    async exec(text) {
      await get().exec(text);
    },
    async batch(statements) {
      await get().batch(statements.map((s) => statement(s.text, s.params)));
    },
    async transaction() {
      throw new Error(
        'Cloudflare D1 does not support transactions that wait on other work. Group the writes that must succeed together with db.batch([...]), which D1 runs atomically.',
      );
    },
  });
}
