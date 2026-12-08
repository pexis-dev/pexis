// libSQL: Turso's hosted SQLite, or a local file, through @libsql/client,
// which the app installs: npm install @libsql/client.
//
//   libsql({ url: 'libsql://my-db.turso.io', authToken: process.env.TURSO_AUTH_TOKEN })
//   libsql({ url: 'file:data.db' })
//
// A transaction opens its own session on the server; statements inside it
// (found through the async flow) go there, and everything else goes to the
// client.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createClient, type InArgs, type ResultSet, type Transaction } from '@libsql/client';
import { createDatabase, type Database, type Row, type SqlValue } from './index.js';
import { withoutUrl } from './url-error.js';

/** What libsql() takes. */
export interface LibsqlOptions {
  /** libsql://, https://, wss:// or file: URL. */
  url: string;
  /** For Turso. Read it from the environment. */
  authToken?: string;
}

const args = (params: SqlValue[]): InArgs => params as InArgs;

// Result rows are array-like objects; copy them into plain rows by column name.
const rowsOf = (result: ResultSet): Row[] => result.rows.map((r) => Object.fromEntries(result.columns.map((c, i) => [c, r[i]])));

/**
 * libSQL: Turso's hosted SQLite, or a local file, through @libsql/client
 * (`npm install @libsql/client`). connect() picks it for libsql:// URLs.
 *
 * @param options The URL, and the auth token for Turso.
 * @example
 * ```ts
 * const db = libsql({ url: 'libsql://my-db.turso.io', authToken: process.env.TURSO_AUTH_TOKEN });
 * ```
 */
export function libsql(options: LibsqlOptions): Database {
  const client = withoutUrl('libsql', 'libsql://host, https://host or file:path', () => createClient({ url: options.url, ...(options.authToken ? { authToken: options.authToken } : {}) }));
  const owner = new AsyncLocalStorage<{ tx: Transaction; depth: number }>();
  const target = () => owner.getStore()?.tx ?? client;

  return createDatabase({
    dialect: 'sqlite',
    async all(text, params) {
      return rowsOf(await target().execute({ sql: text, args: args(params) }));
    },
    async run(text, params) {
      return changed(await target().execute({ sql: text, args: args(params) }));
    },
    async exec(text) {
      await target().executeMultiple(text);
    },
    async batch(statements) {
      const store = owner.getStore();
      if (store) {
        const results = [];
        for (const s of statements) results.push(changed(await store.tx.execute({ sql: s.text, args: args(s.params) })));
        return results;
      }
      const results = await client.batch(
        statements.map((s) => ({ sql: s.text, args: args(s.params) })),
        'write',
      );
      return results.map(changed);
    },
    async transaction(fn) {
      const store = owner.getStore();
      if (store) {
        const name = `pexis_sp_${store.depth}`;
        await store.tx.execute(`SAVEPOINT ${name}`);
        store.depth += 1;
        try {
          const result = await fn();
          await store.tx.execute(`RELEASE ${name}`);
          return result;
        } catch (error) {
          await store.tx.execute(`ROLLBACK TO ${name}`);
          throw error;
        } finally {
          store.depth -= 1;
        }
      }
      const tx = await client.transaction('write');
      try {
        const result = await owner.run({ tx, depth: 1 }, fn);
        await tx.commit();
        return result;
      } catch (error) {
        await tx.rollback().catch(() => {});
        throw error;
      } finally {
        tx.close();
      }
    },
    close: () => client.close(),
  });
}

/** What a write changed, as Database.run() says it. */
function changed(result: { rowsAffected: number; lastInsertRowid?: bigint | undefined }): { changes: number; lastInsertRowid?: bigint } {
  return { changes: result.rowsAffected, ...(result.lastInsertRowid === undefined ? {} : { lastInsertRowid: result.lastInsertRowid }) };
}
