// MySQL and MariaDB through mysql2, which the app installs: npm install mysql2.
// Works with RDS, Aurora, PlanetScale's MySQL protocol, and self-hosted servers.
//
// Statements are prepared on the server, so values travel separately from the
// query text. A transaction takes one connection for itself; statements inside
// it (found through the async flow) use that connection.
//
// MySQL commits each schema change (CREATE, ALTER, DROP) as it runs, so a
// migration that fails part way can leave its earlier statements applied.

import { AsyncLocalStorage } from 'node:async_hooks';
import client from 'mysql2/promise';
import { createDatabase, type Database, type Row, type SqlValue } from './index.js';
import { splitStatements } from './split.js';

/** What mysql() takes. */
export interface MysqlOptions {
  /** A connection string: mysql://user:password@host:3306/name. Read it from the environment. */
  url: string;
  /** Most connections the pool opens. Default 10. */
  max?: number;
}

type Connection = Pick<client.PoolConnection, 'execute' | 'query'>;

const values = (params: SqlValue[]): unknown[] => params.map((p) => (p instanceof Uint8Array ? Buffer.from(p) : typeof p === 'bigint' ? p.toString() : p));

/**
 * MySQL and MariaDB through mysql2 (`npm install mysql2`), with a pool of
 * connections and server-side prepared statements. MySQL commits each schema
 * change as it runs, so a migration that fails part way can leave its earlier
 * statements applied. connect() picks it for mysql:// URLs.
 *
 * @param options The connection string and pool size.
 */
export function mysql(options: MysqlOptions): Database {
  // Large integers come back as exact strings rather than rounded numbers.
  const pool = client.createPool({ uri: options.url, connectionLimit: options.max ?? 10, supportBigNumbers: true, bigNumberStrings: true });
  const owner = new AsyncLocalStorage<{ connection: client.PoolConnection; depth: number }>();
  const connection = (): Connection => owner.getStore()?.connection ?? pool;

  return createDatabase({
    dialect: 'mysql',
    async all(text, params) {
      const [rows] = await connection().execute(text, values(params) as never);
      return rows as Row[];
    },
    async run(text, params) {
      const [result] = await connection().execute(text, values(params) as never);
      const header = result as client.ResultSetHeader;
      return { changes: header.affectedRows ?? 0, ...(header.insertId ? { lastInsertRowid: header.insertId } : {}) };
    },
    async exec(text) {
      // One statement at a time: the pool does not allow several per call.
      for (const statement of splitStatements(text)) await connection().query(statement);
    },
    async transaction(fn) {
      const store = owner.getStore();
      if (store) {
        const name = `pexis_sp_${store.depth}`;
        await store.connection.query(`SAVEPOINT ${name}`);
        store.depth += 1;
        try {
          const result = await fn();
          await store.connection.query(`RELEASE SAVEPOINT ${name}`);
          return result;
        } catch (error) {
          await store.connection.query(`ROLLBACK TO SAVEPOINT ${name}`);
          throw error;
        } finally {
          store.depth -= 1;
        }
      }
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await owner.run({ connection: conn, depth: 1 }, fn);
        await conn.commit();
        return result;
      } catch (error) {
        await conn.rollback().catch(() => {});
        throw error;
      } finally {
        conn.release();
      }
    },
    async lock(fn) {
      // A named lock on its own connection, outside the pool, so a pool of one
      // still serves fn. Schema changes commit as they run, so a transaction
      // cannot hold a lock across them; a named lock lasts until released, or
      // until its connection closes.
      const holder = await client.createConnection({ uri: options.url });
      try {
        const [rows] = await holder.query(`SELECT GET_LOCK('pexis_migrations', 3600) AS got`);
        if (Number((rows as Row[])[0]?.got) !== 1) throw new Error('Waited an hour for another server to finish migrating this database.');
        try {
          return await fn();
        } finally {
          await holder.query(`SELECT RELEASE_LOCK('pexis_migrations')`).catch(() => {});
        }
      } finally {
        await holder.end().catch(() => {});
      }
    },
    close: () => pool.end(),
  });
}

