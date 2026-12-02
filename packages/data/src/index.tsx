// The Pexis data layer: SQLite next to the renderer, so reads take
// microseconds. A thin, safe layer, not an ORM:
// - queries are written as sql`` templates, where every value is a bound
//   parameter;
// - migrations run once each, in order, recorded in a table;
// - ctx.db in every page, action and plugin;
// - a persistent session store for @pexis/sessions;
// - an admin page listing tables and row counts.
// Drivers adapt a SQLite engine: @pexis/data/node (node:sqlite), @pexis/data/bun
// (bun:sqlite) and @pexis/data/d1 (Cloudflare D1).

import { definePlugin, type Context, type Plugin, type RateLimitStore } from '@pexis/core';
import type { SessionStore, StoredSession } from '@pexis/sessions';
import { splitStatements } from './split.js';
import { isSql, sql, type Sql, type SqlValue } from './sql.js';

export { sql, type Sql, type SqlValue } from './sql.js';

export type Row = Record<string, unknown>;

/** What a SQLite engine provides. Async, so remote engines such as Cloudflare D1 fit too. */
export interface Driver {
  all(text: string, params: SqlValue[]): Promise<Row[]>;
  run(text: string, params: SqlValue[]): Promise<{ changes: number; lastInsertRowid?: number | bigint }>;
  /** Runs several statements of trusted SQL, for migrations. */
  exec(text: string): Promise<void>;
  /** Runs fn in a transaction: commit on success, roll back on error. */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
  /**
   * Runs statements atomically, all or none. For engines whose only atomic
   * unit is a batch (Cloudflare D1). Without it, a transaction is used.
   */
  batch?(statements: { text: string; params: SqlValue[] }[]): Promise<void>;
  close?(): void;
}

export interface Migration {
  /** Unique and ordered, such as "001-create-bookings". Never rename one that has run. */
  id: string;
  sql: string;
}

export interface Database {
  /** Every row. */
  all<T extends Row = Row>(query: Sql): Promise<T[]>;
  /** The first row, or undefined. */
  get<T extends Row = Row>(query: Sql): Promise<T | undefined>;
  /** For INSERT, UPDATE and DELETE. */
  run(query: Sql): Promise<{ changes: number; lastInsertRowid?: number | bigint }>;
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>;
  /** Runs writes atomically, all or none. Works on every driver, including D1, which has no transaction(). */
  batch(queries: readonly Sql[]): Promise<void>;
  /** Applies migrations that have not run yet, in order. Returns the ids applied. */
  migrate(migrations: readonly Migration[]): Promise<string[]>;
  close(): void;
}

declare module '@pexis/core' {
  interface Context {
    /** The app's database. From @pexis/data. */
    db: Database;
  }
}

const MIGRATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export function createDatabase(driver: Driver): Database {
  const assertQuery = (query: Sql): void => {
    if (!isSql(query)) {
      throw new Error('Queries must be written as sql`...`, so values are bound parameters.');
    }
  };
  const db: Database = {
    async all<T extends Row>(query: Sql) {
      assertQuery(query);
      return (await driver.all(query.text, query.params)) as T[];
    },
    async get<T extends Row>(query: Sql) {
      assertQuery(query);
      return (await driver.all(query.text, query.params))[0] as T | undefined;
    },
    async run(query) {
      assertQuery(query);
      return driver.run(query.text, query.params);
    },
    transaction: (fn) => driver.transaction(() => fn(db)),
    async batch(queries) {
      queries.forEach(assertQuery);
      const statements = queries.map((q) => ({ text: q.text, params: q.params }));
      if (driver.batch) return driver.batch(statements);
      await driver.transaction(async () => {
        for (const s of statements) await driver.run(s.text, s.params);
      });
    },
    async migrate(migrations) {
      const ids = new Set<string>();
      for (const m of migrations) {
        if (!MIGRATION_ID.test(m.id)) throw new Error(`Migration id "${m.id}" must be letters, digits, ".", "_" and "-".`);
        if (ids.has(m.id)) throw new Error(`Two migrations have the id "${m.id}".`);
        ids.add(m.id);
      }
      await driver.exec('CREATE TABLE IF NOT EXISTS pexis_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)');
      const done = new Set((await driver.all('SELECT id FROM pexis_migrations', [])).map((r) => String(r.id)));
      const applied: string[] = [];
      for (const m of migrations) {
        if (done.has(m.id)) continue;
        const record = { text: 'INSERT INTO pexis_migrations (id, applied_at) VALUES (?, ?)', params: [m.id, new Date().toISOString()] };
        if (driver.batch) {
          // One atomic batch: every statement of the migration plus its record.
          await driver.batch([...splitStatements(m.sql).map((text) => ({ text, params: [] })), record]);
        } else {
          await driver.transaction(async () => {
            await driver.exec(m.sql);
            await driver.run(record.text, record.params);
          });
        }
        applied.push(m.id);
      }
      return applied;
    },
    close: () => driver.close?.(),
  };
  return db;
}

/**
 * A one-time setup promise that is forgotten if it fails, so the next request
 * tries again instead of failing until the server restarts.
 */
function retryable<T>(promise: Promise<T>, forget: () => void): Promise<T> {
  promise.catch(forget);
  return promise;
}

// --- Sessions ----------------------------------------------------------------------

/**
 * Stores @pexis/sessions sessions in the database, so they survive restarts
 * and are shared by every server using the same database.
 */
export function sessionStore(db: Database): SessionStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(db.migrate([
      {
        id: 'pexis-sessions-001',
        sql: 'CREATE TABLE pexis_sessions (key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at INTEGER NOT NULL); CREATE INDEX pexis_sessions_expiry ON pexis_sessions (expires_at);',
      },
    ]), () => (ready = undefined)));
  let lastSweep = 0;
  return {
    async get(key) {
      await init();
      const row = await db.get<{ value: string; expires_at: number }>(sql`SELECT value, expires_at FROM pexis_sessions WHERE key = ${key}`);
      if (!row) return undefined;
      if (Number(row.expires_at) <= Date.now()) {
        await db.run(sql`DELETE FROM pexis_sessions WHERE key = ${key}`);
        return undefined;
      }
      return JSON.parse(row.value) as StoredSession;
    },
    async set(key, value, expiresAt) {
      await init();
      await db.run(
        sql`INSERT INTO pexis_sessions (key, value, expires_at) VALUES (${key}, ${JSON.stringify(value)}, ${expiresAt})
            ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      );
      // Clear out expired sessions now and then.
      if (Date.now() - lastSweep > 10 * 60 * 1000) {
        lastSweep = Date.now();
        await db.run(sql`DELETE FROM pexis_sessions WHERE expires_at <= ${Date.now()}`);
      }
    },
    async delete(key) {
      await init();
      await db.run(sql`DELETE FROM pexis_sessions WHERE key = ${key}`);
    },
  };
}

// --- Rate limits -------------------------------------------------------------------

/**
 * Keeps rate-limit counts in the database, so every server using the same
 * database (a shared SQLite file, or Cloudflare D1) counts together:
 * createApp({ security: { rateLimit: { store: rateLimitStore(db) } } }).
 * Each hit is one atomic statement, so concurrent requests never lose a count.
 */
export function rateLimitStore(db: Database): RateLimitStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([{ id: 'pexis-rate-limits-001', sql: 'CREATE TABLE pexis_rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL)' }]),
      () => (ready = undefined),
    ));
  let lastSweep = 0;
  return {
    async hit(key, windowMs) {
      await init();
      const now = Date.now();
      const row = await db.get<{ count: number; reset_at: number }>(
        sql`INSERT INTO pexis_rate_limits (key, count, reset_at) VALUES (${key}, 1, ${now + windowMs})
            ON CONFLICT (key) DO UPDATE SET
              count = CASE WHEN reset_at <= ${now} THEN 1 ELSE count + 1 END,
              reset_at = CASE WHEN reset_at <= ${now} THEN ${now + windowMs} ELSE reset_at END
            RETURNING count, reset_at`,
      );
      // Clear out finished windows now and then, so the table stays small.
      if (now - lastSweep > 60_000) {
        lastSweep = now;
        await db.run(sql`DELETE FROM pexis_rate_limits WHERE reset_at <= ${now}`);
      }
      return { count: Number(row!.count), resetAt: Number(row!.reset_at) };
    },
    async get(key) {
      await init();
      const row = await db.get<{ count: number; reset_at: number }>(sql`SELECT count, reset_at FROM pexis_rate_limits WHERE key = ${key} AND reset_at > ${Date.now()}`);
      return row ? { count: Number(row.count), resetAt: Number(row.reset_at) } : null;
    },
  };
}

// --- Plugin ------------------------------------------------------------------------

export interface DataOptions {
  db: Database;
  /** Applied when the app starts handling requests, before the first one is served. */
  migrations?: Migration[];
}

/** Puts the database on ctx.db, runs migrations, and adds a Data page to the admin. */
export function data(options: DataOptions): Plugin {
  return definePlugin({
    name: 'data',
    setup(api) {
      let migrated: Promise<unknown> | undefined;
      api.use(async (ctx: Context, next) => {
        // Migrations finish before any request reads the database.
        await (migrated ??= retryable(options.db.migrate(options.migrations ?? []), () => (migrated = undefined)));
        ctx.db = options.db;
        return next();
      });
      api.adminPanel({
        path: 'data',
        title: 'Data',
        async render() {
          const tables = await options.db.all<{ name: string }>(
            sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' AND name NOT LIKE '!_cf!_%' ESCAPE '!' ORDER BY name`,
          );
          const counts = await Promise.all(
            tables.map(async (t) => ({ name: t.name, rows: Number((await options.db.get<{ n: number }>(sql`SELECT count(*) AS n FROM ${sql.id(t.name)}`))?.n ?? 0) })),
          );
          return (
            <section>
              <table>
                <caption>Tables</caption>
                <thead>
                  <tr>
                    <th scope="col">Table</th>
                    <th scope="col">Rows</th>
                  </tr>
                </thead>
                <tbody>
                  {counts.map((t) => (
                    <tr>
                      <td>
                        <code>{t.name}</code>
                      </td>
                      <td>{t.rows}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          );
        },
      });
    },
  });
}
