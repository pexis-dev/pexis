// PostgreSQL through node-postgres (pg), which the app installs:
// npm install pg. Works with any Postgres: RDS, Aurora, Supabase, Neon,
// Railway, and Cloudflare Workers through Hyperdrive.
//
// A pool of connections serves requests. A transaction takes one connection
// for itself; statements inside it (found through the async flow) use that
// connection, and everything else uses the pool.

import { AsyncLocalStorage } from 'node:async_hooks';
import pg from 'pg';
import { createDatabase, type Database, type Row, type SqlValue } from './index.js';
import { withoutUrl } from './url-error.js';

/** What postgres() takes. */
export interface PostgresOptions {
  /** A connection string: postgres://user:password@host:5432/name. Read it from the environment. */
  url: string;
  /** Most connections the pool opens. Default 10. */
  max?: number;
}

type Client = Pick<pg.PoolClient, 'query'>;

// pg sends a Uint8Array as an array; Buffer is how it sends bytea. Large
// integers go as text, which Postgres converts exactly.
const values = (params: SqlValue[]): unknown[] => params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : typeof p === 'bigint' ? p.toString() : p));

/**
 * PostgreSQL through node-postgres (`npm install pg`), with a pool of
 * connections. Works with RDS, Aurora, Supabase, Neon, Railway, and Workers
 * through Hyperdrive. connect() picks it for postgres:// URLs.
 *
 * @param options The connection string and pool size.
 * @example
 * ```ts
 * const db = postgres({ url: process.env.DATABASE_URL! });
 * ```
 */
export function postgres(options: PostgresOptions): Database {
  const FORM = 'postgres://user:password@host:5432/name';
  // The pool reads the URL only when it first connects, so a client is made
  // (not connected) to read it now, while its errors can still be replaced.
  withoutUrl('postgres', FORM, () => new pg.Client({ connectionString: options.url }));
  const pool = withoutUrl('postgres', FORM, () => new pg.Pool({ connectionString: options.url, max: options.max ?? 10 }));
  // An idle connection that fails must not crash the process.
  pool.on('error', (error) => console.error('[pexis] Postgres connection error:', error.message));
  const owner = new AsyncLocalStorage<{ client: pg.PoolClient; depth: number }>();
  const client = (): Client => owner.getStore()?.client ?? pool;

  return createDatabase({
    dialect: 'postgres',
    async all(text, params) {
      return (await client().query(text, values(params))).rows as Row[];
    },
    async run(text, params) {
      const result = await client().query(text, values(params));
      return { changes: result.rowCount ?? 0 };
    },
    async exec(text) {
      // Without parameters, Postgres runs several statements in one call.
      await client().query(text);
    },
    async transaction(fn) {
      const store = owner.getStore();
      if (store) {
        const name = `pexis_sp_${store.depth}`;
        await store.client.query(`SAVEPOINT ${name}`);
        store.depth += 1;
        try {
          const result = await fn();
          await store.client.query(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (error) {
          await store.client.query(`ROLLBACK TO SAVEPOINT ${name}`);
          throw error;
        } finally {
          store.depth -= 1;
        }
      }
      const connection = await pool.connect();
      try {
        await connection.query('BEGIN');
        const result = await owner.run({ client: connection, depth: 1 }, fn);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        await connection.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        connection.release();
      }
    },
    async lock(fn) {
      // Its own connection, outside the pool, so a pool of one still serves fn.
      // A transaction-scoped lock, because poolers in transaction mode (PgBouncer,
      // Supabase, Neon, Hyperdrive) keep one server connection only for the
      // length of a transaction: a session lock could stay behind on it.
      const holder = withoutUrl('postgres', FORM, () => new pg.Client({ connectionString: options.url }));
      holder.on('error', (error) => console.error('[pexis] Postgres connection error:', error.message));
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`SELECT pg_advisory_xact_lock(hashtext('pexis_migrations'))`);
        return await fn();
      } finally {
        // Ending the transaction releases the lock; so would losing the connection.
        await holder.query('ROLLBACK').catch(() => {});
        await holder.end().catch(() => {});
      }
    },
    close: () => pool.end(),
  });
}
