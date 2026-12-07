// The Pexis data layer: SQLite next to the renderer, so reads take
// microseconds. A thin, safe layer, not an ORM:
// - queries are written as sql`` templates, where every value is a bound
//   parameter;
// - migrations run once each, in order, recorded in a table;
// - ctx.db in every page, action and plugin;
// - persistent stores for @pexis/sessions, rate limits, @pexis/approvals,
//   @pexis/models usage, the @pexis/admin audit log and @pexis/auth/server grants;
// - an admin page listing tables and row counts.
// Drivers adapt a database: @pexis/data/node (node:sqlite), @pexis/data/bun
// (bun:sqlite), @pexis/data/d1 (Cloudflare D1), @pexis/data/libsql (Turso),
// @pexis/data/postgres and @pexis/data/mysql. connect(url) from
// @pexis/data/connect picks one from a connection URL. Each driver for a
// server database needs that database's client installed by the app.

import { definePlugin, type Context, type Plugin, type RateLimitStore } from '@pexis/core';
import type { AuditEntry, AuditOutcome, AuditStore } from '@pexis/admin';
import { APPROVAL_RETENTION_MS, STUCK_MS, type ApprovalStatus, type ApprovalStore, type StoredApproval, type StoredWrite, type UndoStatus, type UndoStore } from '@pexis/approvals';
import { dayOf, tokensOf, type AnswerSource, type AnswerStore, type CallRecord, type KeptAnswer, type UsageRecord, type UsageStore } from '@pexis/models';
import { DONE_RETENTION_MS, FAILED_RETENTION_MS, type JobStatus, type JobStore, type JobUser, type StoredJob } from '@pexis/jobs';
import type { SessionStore, StoredSession } from '@pexis/sessions';
import type { WebhookStore } from '@pexis/webhooks';
import type { CodeDetails, OAuthGrant, OAuthStore, SecretKind, StoredSecret } from '@pexis/auth/server';
import type { Account, AccountStore } from '@pexis/auth';
import { splitStatements } from './split.js';
import { isSql, render, sql, type Dialect, type Sql, type SqlValue } from './sql.js';

export { render, sql, type Dialect, type Sql, type SqlValue } from './sql.js';
export { searchIndex, words, type SearchHit, type SearchIndex, type SearchOptions } from './search.js';

/** A row from a query: column names to values. */
export type Row = Record<string, unknown>;

/**
 * What a database engine provides. Statements arrive already written for its
 * dialect: the right placeholders and identifier quotes.
 *
 * @category plugins
 */
export interface Driver {
  /** Default "sqlite". */
  dialect?: Dialect;
  /** Runs a query and returns every row. */
  all(text: string, params: SqlValue[]): Promise<Row[]>;
  /** Runs a write and says how many rows it changed. */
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
  /**
   * Runs fn while holding a lock that every server using this database
   * shares, so they migrate one at a time. For engines whose schema changes
   * cannot be made atomic with a migration's record (MySQL), or that can fail
   * when two servers create the same table at once (Postgres). Without it,
   * migrations rely on each one's record being written in the same
   * transaction or batch.
   */
  lock?<T>(fn: () => Promise<T>): Promise<T>;
  /** Closes the connection. */
  close?(): void;
}

/** One change to the database's schema, applied once and remembered by its id. */
export interface Migration {
  /** Unique and ordered, such as "001-create-bookings". Never rename one that has run. */
  id: string;
  /** The SQL to run: trusted text you wrote, one or more statements. */
  sql: string;
}

/**
 * A database, as `ctx.db`: queries written with sql``, so every value is a
 * bound parameter, on SQLite, Postgres, MySQL, libSQL or D1.
 */
export interface Database {
  /** Every row. */
  all<T extends Row = Row>(query: Sql): Promise<T[]>;
  /** The first row, or undefined. */
  get<T extends Row = Row>(query: Sql): Promise<T | undefined>;
  /** For INSERT, UPDATE and DELETE. */
  run(query: Sql): Promise<{ changes: number; lastInsertRowid?: number | bigint }>;
  /** Runs fn in a transaction: commit when it returns, roll back when it throws. Not on D1: use batch(). */
  transaction<T>(fn: (db: Database) => Promise<T>): Promise<T>;
  /** Runs writes atomically, all or none. Works on every driver, including D1, which has no transaction(). */
  batch(queries: readonly Sql[]): Promise<void>;
  /** Applies migrations that have not run yet, in order. Returns the ids applied. */
  migrate(migrations: readonly Migration[]): Promise<string[]>;
  /** The database's own tables, by name. */
  tables(): Promise<string[]>;
  /** Which SQL the database speaks, for the rare query that must differ. */
  readonly dialect: Dialect;
  /** Closes the connection. */
  close(): void | Promise<void>;
}

declare module '@pexis/core' {
  interface Context {
    /** The app's database. From @pexis/data. */
    db: Database;
  }
}

const MIGRATION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

// A store creates its table on first use and remembers that it did. When the
// first use is inside db.transaction() (the engine runs it on the
// transaction's connection, and SQLite has only one), the table is created
// inside that transaction, and a rollback removes it again. So each
// transaction keeps a list of what to forget if it rolls back, found through
// the async flow. Hosts without AsyncLocalStorage (Workers without
// nodejs_compat) only run D1 there, which has no transactions.
interface Frame {
  forget: (() => void)[];
}
interface FlowStorage<T> {
  getStore(): T | undefined;
  run<R>(store: T, fn: () => R): R;
}
const frames: FlowStorage<Frame> | null = (() => {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const hooks = proc?.getBuiltinModule?.('node:async_hooks') as { AsyncLocalStorage?: new <T>() => FlowStorage<T> } | undefined;
  return hooks?.AsyncLocalStorage ? new hooks.AsyncLocalStorage<Frame>() : null;
})();

/** Runs fn as one transaction frame: on rollback its list runs; on commit it joins the enclosing transaction's, which may still roll back. */
async function inFrame<T>(start: (fn: () => Promise<T>) => Promise<T>, fn: () => Promise<T>): Promise<T> {
  if (!frames) return start(fn);
  const parent = frames.getStore();
  const frame: Frame = { forget: [] };
  let result: T;
  try {
    result = await start(() => frames.run(frame, fn));
  } catch (error) {
    for (const forget of frame.forget) forget();
    throw error;
  }
  parent?.forget.push(...frame.forget);
  return result;
}

/**
 * A database from a driver: what connect() and the driver functions return.
 * For a database engine Pexis does not have a driver for.
 *
 * @category plugins
 * @param driver The engine's driver.
 */
export function createDatabase(driver: Driver): Database {
  const dialect = driver.dialect ?? 'sqlite';
  const assertQuery = (query: Sql): void => {
    if (!isSql(query)) {
      throw new Error('Queries must be written as sql`...`, so values are bound parameters.');
    }
  };
  const text = (query: Sql): string => render(query, dialect);
  const db: Database = {
    dialect,
    async all<T extends Row>(query: Sql) {
      assertQuery(query);
      return (await driver.all(text(query), query.params)) as T[];
    },
    async get<T extends Row>(query: Sql) {
      assertQuery(query);
      return (await driver.all(text(query), query.params))[0] as T | undefined;
    },
    async run(query) {
      assertQuery(query);
      return driver.run(text(query), query.params);
    },
    transaction: (fn) => inFrame((inside) => driver.transaction(inside), () => fn(db)),
    async batch(queries) {
      queries.forEach(assertQuery);
      const statements = queries.map((q) => ({ text: text(q), params: q.params }));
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
      const recorded = async (id: string): Promise<boolean> => (await db.get(sql`SELECT id FROM pexis_migrations WHERE id = ${id}`)) !== undefined;
      const run = async (): Promise<string[]> => {
        await driver.exec('CREATE TABLE IF NOT EXISTS pexis_migrations (id VARCHAR(200) PRIMARY KEY, applied_at VARCHAR(40) NOT NULL)');
        const done = new Set((await db.all(sql`SELECT id FROM pexis_migrations`)).map((r) => String(r.id)));
        const applied: string[] = [];
        for (const m of migrations) {
          if (done.has(m.id)) continue;
          const record = sql`INSERT INTO pexis_migrations (id, applied_at) VALUES (${m.id}, ${new Date().toISOString()})`;
          try {
            if (driver.batch) {
              // One atomic batch: every statement of the migration plus its record.
              await driver.batch([...splitStatements(m.sql).map((t) => ({ text: t, params: [] })), { text: text(record), params: record.params }]);
            } else {
              // Atomic on SQLite and Postgres. MySQL commits each schema change as
              // it runs, so a failing migration there can leave earlier statements applied.
              await driver.transaction(async () => {
                await driver.exec(m.sql);
                await driver.run(text(record), record.params);
              });
            }
          } catch (error) {
            // Another server sharing the database applied it first. Its record
            // made this attempt fail and roll back, so the migration ran once.
            if (await recorded(m.id).catch(() => false)) continue;
            throw error;
          }
          applied.push(m.id);
        }
        return applied;
      };
      // Servers that start together take turns where the engine has a lock;
      // elsewhere the record in each migration's own transaction decides.
      return driver.lock ? driver.lock(run) : run();
    },
    async tables() {
      const rows =
        dialect === 'sqlite'
          ? await db.all<{ name: string }>(
              sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite!_%' ESCAPE '!' AND name NOT LIKE '!_cf!_%' ESCAPE '!' ORDER BY name`,
            )
          : await db.all<{ name: string }>(
              dialect === 'postgres'
                ? sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY 1`
                : sql`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE() AND table_type = 'BASE TABLE' ORDER BY 1`,
            );
      return rows.map((r) => String(r.name ?? (r as Row).NAME));
    },
    close: () => driver.close?.(),
  };
  return db;
}

/**
 * A one-time setup promise that is forgotten if it fails, so the next request
 * tries again instead of failing until the server restarts. Forgotten too if
 * it started inside a transaction that then rolls back, taking the setup's
 * tables with it.
 */
function retryable<T>(promise: Promise<T>, forget: () => void): Promise<T> {
  promise.catch(forget);
  frames?.getStore()?.forget.push(forget);
  return promise;
}

// --- Sessions ----------------------------------------------------------------------

/**
 * Stores @pexis/sessions sessions in the database, so they survive restarts
 * and are shared by every server using the same database.
 *
 * @param db The database, from connect() or a driver.
 */
export function sessionStore(db: Database): SessionStore {
  const key = sql.id('key');
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-sessions-001',
          sql: render(
            sql`CREATE TABLE pexis_sessions (${key} VARCHAR(128) PRIMARY KEY, value TEXT NOT NULL, expires_at BIGINT NOT NULL); CREATE INDEX pexis_sessions_expiry ON pexis_sessions (expires_at);`,
            db.dialect,
          ),
        },
      ]),
      () => (ready = undefined),
    ));
  let lastSweep = 0;
  return {
    async get(id) {
      await init();
      const row = await db.get<{ value: string; expires_at: number }>(sql`SELECT value, expires_at FROM pexis_sessions WHERE ${key} = ${id}`);
      if (!row) return undefined;
      if (Number(row.expires_at) <= Date.now()) {
        await db.run(sql`DELETE FROM pexis_sessions WHERE ${key} = ${id}`);
        return undefined;
      }
      return JSON.parse(row.value) as StoredSession;
    },
    async set(id, value, expiresAt) {
      await init();
      const insert = sql`INSERT INTO pexis_sessions (${key}, value, expires_at) VALUES (${id}, ${JSON.stringify(value)}, ${expiresAt})`;
      await db.run(
        db.dialect === 'mysql'
          ? sql`${insert} AS new ON DUPLICATE KEY UPDATE value = new.value, expires_at = new.expires_at`
          : sql`${insert} ON CONFLICT (${key}) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
      );
      // Clear out expired sessions now and then.
      if (Date.now() - lastSweep > 10 * 60 * 1000) {
        lastSweep = Date.now();
        await db.run(sql`DELETE FROM pexis_sessions WHERE expires_at <= ${Date.now()}`);
      }
    },
    async delete(id) {
      await init();
      await db.run(sql`DELETE FROM pexis_sessions WHERE ${key} = ${id}`);
    },
  };
}

// --- Rate limits -------------------------------------------------------------------

/**
 * Keeps rate-limit counts in the database, so every server using the same
 * database (a shared SQLite file, or Cloudflare D1) counts together:
 * createApp({ security: { rateLimit: { store: rateLimitStore(db) } } }).
 * Each hit is one atomic statement, so concurrent requests never lose a count.
 *
 * @param db The database, from connect() or a driver.
 */
export function rateLimitStore(db: Database): RateLimitStore {
  const key = sql.id('key');
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-rate-limits-001',
          sql: render(sql`CREATE TABLE pexis_rate_limits (${key} VARCHAR(200) PRIMARY KEY, count INTEGER NOT NULL, reset_at BIGINT NOT NULL)`, db.dialect),
        },
      ]),
      () => (ready = undefined),
    ));
  let lastSweep = 0;
  type Counted = { count: number; reset_at: number };

  const count = async (id: string, windowMs: number, now: number): Promise<Counted> => {
    if (db.dialect === 'mysql') {
      // MySQL has no RETURNING: count and read back inside one transaction,
      // which holds the row's lock between the two.
      return db.transaction(async (tx) => {
        await tx.run(
          sql`INSERT INTO pexis_rate_limits (${key}, count, reset_at) VALUES (${id}, 1, ${now + windowMs})
              ON DUPLICATE KEY UPDATE count = IF(reset_at <= ${now}, 1, count + 1), reset_at = IF(reset_at <= ${now}, ${now + windowMs}, reset_at)`,
        );
        return (await tx.get<Counted>(sql`SELECT count, reset_at FROM pexis_rate_limits WHERE ${key} = ${id}`))!;
      });
    }
    return (await db.get<Counted>(
      sql`INSERT INTO pexis_rate_limits (${key}, count, reset_at) VALUES (${id}, 1, ${now + windowMs})
          ON CONFLICT (${key}) DO UPDATE SET
            count = CASE WHEN pexis_rate_limits.reset_at <= ${now} THEN 1 ELSE pexis_rate_limits.count + 1 END,
            reset_at = CASE WHEN pexis_rate_limits.reset_at <= ${now} THEN ${now + windowMs} ELSE pexis_rate_limits.reset_at END
          RETURNING count, reset_at`,
    ))!;
  };

  return {
    async hit(id, windowMs) {
      await init();
      const now = Date.now();
      const row = await count(id, windowMs, now);
      // Clear out finished windows now and then, so the table stays small.
      if (now - lastSweep > 60_000) {
        lastSweep = now;
        await db.run(sql`DELETE FROM pexis_rate_limits WHERE reset_at <= ${now}`);
      }
      return { count: Number(row.count), resetAt: Number(row.reset_at) };
    },
    async get(id) {
      await init();
      const row = await db.get<Counted>(sql`SELECT count, reset_at FROM pexis_rate_limits WHERE ${key} = ${id} AND reset_at > ${Date.now()}`);
      return row ? { count: Number(row.count), resetAt: Number(row.reset_at) } : null;
    },
  };
}

// --- Approvals ---------------------------------------------------------------------

/**
 * Keeps @pexis/approvals requests in the database, so a request staged on one
 * server can be approved on another: approvals({ store: approvalStore(db) }).
 * Every decision is one conditional UPDATE, so two clicks cannot both win.
 *
 * @param db The database, from connect() or a driver.
 */
export function approvalStore(db: Database): ApprovalStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-approvals-001',
          sql: `CREATE TABLE pexis_approvals (id_hash VARCHAR(64) PRIMARY KEY, action VARCHAR(64) NOT NULL, input TEXT NOT NULL, user_id VARCHAR(255), status VARCHAR(16) NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, decided_at BIGINT, message TEXT); CREATE INDEX pexis_approvals_created ON pexis_approvals (created_at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  type Stored = { id_hash: string; action: string; input: string; user_id: string | null; status: string; created_at: number; expires_at: number; decided_at: number | null; message: string | null };
  const toApproval = (r: Stored): StoredApproval => ({
    key: r.id_hash,
    action: r.action,
    input: JSON.parse(r.input) as Record<string, unknown>,
    userId: r.user_id,
    status: r.status as ApprovalStatus,
    createdAt: Number(r.created_at),
    expiresAt: Number(r.expires_at),
    decidedAt: r.decided_at === null ? null : Number(r.decided_at),
    message: r.message,
  });
  let lastSweep = 0;
  return {
    async create(a) {
      await init();
      await db.run(
        sql`INSERT INTO pexis_approvals (id_hash, action, input, user_id, status, created_at, expires_at, decided_at, message)
            VALUES (${a.key}, ${a.action}, ${JSON.stringify(a.input)}, ${a.userId}, ${a.status}, ${a.createdAt}, ${a.expiresAt}, ${a.decidedAt}, ${a.message})`,
      );
      // Now and then: forget the values of requests nobody decided, and drop old ones.
      const now = Date.now();
      if (now - lastSweep > 10 * 60 * 1000) {
        lastSweep = now;
        await db.batch([
          sql`UPDATE pexis_approvals SET status = 'expired', input = '{}' WHERE status = 'pending' AND expires_at <= ${now}`,
          sql`DELETE FROM pexis_approvals WHERE created_at <= ${now - APPROVAL_RETENTION_MS}`,
        ]);
      }
    },
    async get(key) {
      await init();
      const row = await db.get<Stored>(sql`SELECT * FROM pexis_approvals WHERE id_hash = ${key}`);
      return row ? toApproval(row) : undefined;
    },
    async update(key, from, change) {
      await init();
      let sets = sql`status = ${change.status}`;
      if (change.message !== undefined) sets = sql`${sets}, message = ${change.message}`;
      if (change.decidedAt !== undefined) sets = sql`${sets}, decided_at = ${change.decidedAt}`;
      if (change.clearInput) sets = sql`${sets}, input = '{}'`;
      const fresh = from === 'pending' ? sql` AND expires_at > ${Date.now()}` : sql``;
      const result = await db.run(sql`UPDATE pexis_approvals SET ${sets} WHERE id_hash = ${key} AND status = ${from}${fresh}`);
      return result.changes === 1;
    },
    async recent(limit) {
      await init();
      const rows = await db.all<Stored>(sql`SELECT action, status, created_at, expires_at, decided_at FROM pexis_approvals ORDER BY created_at DESC LIMIT ${limit}`);
      return rows.map((r) => ({ action: r.action, status: r.status as ApprovalStatus, createdAt: Number(r.created_at), expiresAt: Number(r.expires_at), decidedAt: r.decided_at === null ? null : Number(r.decided_at) }));
    },
  };
}

// --- Model usage -------------------------------------------------------------------

/** A call's optional usage counts as a CallRecord has them: zeros left out, so a plain call reads back plain. */
function usageCounts(c: Required<Pick<CallRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'serverToolCalls'>>): Pick<CallRecord, 'cacheReadTokens' | 'cacheWriteTokens' | 'serverToolCalls'> {
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v > 0));
}

/**
 * Keeps @pexis/models usage in the database, so every server spends one daily
 * token budget and the admin sees all of it: models({ store: usageStore(db) }).
 * Holds counts and names only, never prompts or replies. Records are kept 30 days.
 *
 * @param db The database, from connect() or a driver.
 */
export function usageStore(db: Database): UsageStore {
  const day = sql.id('day');
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-ai-usage-001',
          sql: render(
            sql`CREATE TABLE pexis_ai_usage (at BIGINT NOT NULL, kind VARCHAR(8) NOT NULL, task VARCHAR(64) NOT NULL, source VARCHAR(16), provider VARCHAR(64), model VARCHAR(128), outcome VARCHAR(16), input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, duration_ms INTEGER NOT NULL); CREATE INDEX pexis_ai_usage_at ON pexis_ai_usage (at); CREATE TABLE pexis_ai_days (${day} VARCHAR(10) PRIMARY KEY, tokens BIGINT NOT NULL);`,
            db.dialect,
          ),
        },
        {
          // Prompt-cache tokens and server tools (web searches), so the budget and the spend report count them.
          id: 'pexis-ai-usage-002',
          sql: 'ALTER TABLE pexis_ai_usage ADD COLUMN cache_read_tokens INTEGER NOT NULL DEFAULT 0; ALTER TABLE pexis_ai_usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0; ALTER TABLE pexis_ai_usage ADD COLUMN server_tool_calls INTEGER NOT NULL DEFAULT 0;',
        },
      ]),
      () => (ready = undefined),
    ));
  type Stored = {
    at: number;
    kind: string;
    task: string;
    source: string | null;
    provider: string | null;
    model: string | null;
    outcome: string | null;
    input_tokens: number;
    output_tokens: number;
    cache_read_tokens: number;
    cache_write_tokens: number;
    server_tool_calls: number;
    duration_ms: number;
  };
  let lastSweep = 0;
  return {
    async record(e) {
      await init();
      const call = e.kind === 'call' ? e : null;
      const insert = sql`INSERT INTO pexis_ai_usage (at, kind, task, source, provider, model, outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, server_tool_calls, duration_ms)
        VALUES (${e.at}, ${e.kind}, ${e.task}, ${e.kind === 'answer' ? e.source : null}, ${call?.provider ?? null}, ${call?.model ?? null}, ${call?.outcome ?? null}, ${call?.inputTokens ?? 0}, ${call?.outputTokens ?? 0}, ${call?.cacheReadTokens ?? 0}, ${call?.cacheWriteTokens ?? 0}, ${call?.serverToolCalls ?? 0}, ${call?.durationMs ?? 0})`;
      if (!call) {
        await db.run(insert);
      } else {
        const tokens = tokensOf(call);
        const add = sql`INSERT INTO pexis_ai_days (${day}, tokens) VALUES (${dayOf(call.at)}, ${tokens})`;
        // One atomic add, so concurrent calls on several servers never lose tokens.
        await db.batch([
          insert,
          db.dialect === 'mysql'
            ? sql`${add} ON DUPLICATE KEY UPDATE tokens = tokens + ${tokens}`
            : sql`${add} ON CONFLICT (${day}) DO UPDATE SET tokens = pexis_ai_days.tokens + ${tokens}`,
        ]);
      }
      if (e.at - lastSweep > 60 * 60_000) {
        lastSweep = e.at;
        const cutoff = e.at - 30 * 24 * 60 * 60_000;
        await db.batch([sql`DELETE FROM pexis_ai_usage WHERE at < ${cutoff}`, sql`DELETE FROM pexis_ai_days WHERE ${day} < ${dayOf(cutoff)}`]);
      }
    },
    async tokensOn(d) {
      await init();
      const row = await db.get<{ tokens: number }>(sql`SELECT tokens FROM pexis_ai_days WHERE ${day} = ${d}`);
      return Number(row?.tokens ?? 0);
    },
    async recent(limit) {
      await init();
      const rows = await db.all<Stored>(sql`SELECT * FROM pexis_ai_usage ORDER BY at DESC LIMIT ${limit}`);
      return rows.map((r): UsageRecord =>
        r.kind === 'answer'
          ? { kind: 'answer', at: Number(r.at), task: r.task, source: r.source as AnswerSource }
          : {
              kind: 'call',
              at: Number(r.at),
              task: r.task,
              provider: r.provider ?? '',
              model: r.model ?? '',
              outcome: r.outcome as CallRecord['outcome'],
              inputTokens: Number(r.input_tokens),
              outputTokens: Number(r.output_tokens),
              ...usageCounts({ cacheReadTokens: Number(r.cache_read_tokens), cacheWriteTokens: Number(r.cache_write_tokens), serverToolCalls: Number(r.server_tool_calls) }),
              durationMs: Number(r.duration_ms),
            },
      );
    },
  };
}

// --- Audit log ---------------------------------------------------------------------

/**
 * Keeps @pexis/models answers asked with keep: true in the database, so every
 * server reuses them: models({ answers: answerStore(db) }). Holds the model's
 * reply text (re-checked by the question's parse whenever used) and which
 * model wrote it, keyed by a hash of the question. Answers unused for 90 days
 * are removed. Experimental.
 *
 * @param db The database, from connect() or a driver.
 */
export function answerStore(db: Database): AnswerStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-ai-answers-001',
          sql: `CREATE TABLE pexis_ai_answers (question_hash VARCHAR(64) PRIMARY KEY, reply TEXT NOT NULL, model VARCHAR(200) NOT NULL, generated_at BIGINT NOT NULL, used_at BIGINT NOT NULL); CREATE INDEX pexis_ai_answers_used ON pexis_ai_answers (used_at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  const UNUSED_MS = 90 * 24 * 60 * 60 * 1000;
  let lastSweep = 0;
  return {
    async get(key) {
      await init();
      const row = await db.get<{ reply: string; model: string; generated_at: number; used_at: number }>(sql`SELECT reply, model, generated_at, used_at FROM pexis_ai_answers WHERE question_hash = ${key}`);
      if (!row) return undefined;
      const now = Date.now();
      // Marked as used at most once a day, so reads stay cheap.
      if (now - Number(row.used_at) > 24 * 60 * 60 * 1000) await db.run(sql`UPDATE pexis_ai_answers SET used_at = ${now} WHERE question_hash = ${key}`);
      return { text: row.reply, model: row.model, at: Number(row.generated_at) } satisfies KeptAnswer;
    },
    async set(key, answer) {
      await init();
      const now = Date.now();
      await db.batch([
        sql`DELETE FROM pexis_ai_answers WHERE question_hash = ${key}`,
        sql`INSERT INTO pexis_ai_answers (question_hash, reply, model, generated_at, used_at) VALUES (${key}, ${answer.text}, ${answer.model}, ${answer.at}, ${now})`,
      ]);
      if (now - lastSweep > 60 * 60 * 1000) {
        lastSweep = now;
        await db.run(sql`DELETE FROM pexis_ai_answers WHERE used_at <= ${now - UNUSED_MS}`);
      }
    },
  };
}

/**
 * Keeps writes agents made, for the person to undo, in the database:
 * approvals({ undoStore: undoStore(db) }). Holds each undo action's input until
 * it is used or the write expires, then deletes it. Experimental.
 *
 * @param db The database, from connect() or a driver.
 */
export function undoStore(db: Database): UndoStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-undo-001',
          sql: `CREATE TABLE pexis_undo (id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(255) NOT NULL, client_id VARCHAR(2048) NOT NULL, action VARCHAR(64) NOT NULL, action_title VARCHAR(255) NOT NULL, undo_action VARCHAR(64) NOT NULL, undo_title VARCHAR(255) NOT NULL, undo_input TEXT, input_hash VARCHAR(64), made_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, status VARCHAR(16) NOT NULL, message TEXT NOT NULL, outcome TEXT, decided_at BIGINT); CREATE INDEX pexis_undo_user ON pexis_undo (user_id); CREATE INDEX pexis_undo_expiry ON pexis_undo (expires_at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  type Row = { id: string; user_id: string; client_id: string; action: string; action_title: string; undo_action: string; undo_title: string; undo_input: string | null; input_hash: string | null; made_at: number; expires_at: number; status: string; message: string; outcome: string | null; decided_at: number | null };
  const toWrite = (r: Row): StoredWrite => ({
    id: r.id,
    userId: r.user_id,
    clientId: r.client_id,
    action: r.action,
    actionTitle: r.action_title,
    undoAction: r.undo_action,
    undoTitle: r.undo_title,
    undoInput: r.undo_input === null ? null : (JSON.parse(r.undo_input) as Record<string, unknown>),
    inputHash: r.input_hash,
    at: Number(r.made_at),
    expiresAt: Number(r.expires_at),
    status: r.status as UndoStatus,
    message: r.message,
    outcome: r.outcome,
    decidedAt: r.decided_at === null ? null : Number(r.decided_at),
  });
  let lastSweep = 0;
  return {
    async create(w) {
      await init();
      await db.run(
        sql`INSERT INTO pexis_undo (id, user_id, client_id, action, action_title, undo_action, undo_title, undo_input, input_hash, made_at, expires_at, status, message, outcome, decided_at)
            VALUES (${w.id}, ${w.userId}, ${w.clientId}, ${w.action}, ${w.actionTitle}, ${w.undoAction}, ${w.undoTitle}, ${w.undoInput === null ? null : JSON.stringify(w.undoInput)}, ${w.inputHash}, ${w.at}, ${w.expiresAt}, ${w.status}, ${w.message}, ${w.outcome}, ${w.decidedAt})`,
      );
      // Now and then: expired writes go, with their values.
      if (w.at - lastSweep > 10 * 60 * 1000) {
        lastSweep = w.at;
        await db.run(sql`DELETE FROM pexis_undo WHERE expires_at <= ${w.at}`);
      }
    },
    async get(id) {
      await init();
      const row = await db.get<Row>(sql`SELECT * FROM pexis_undo WHERE id = ${id}`);
      return row ? toWrite(row) : undefined;
    },
    async mine(userId, now, limit) {
      await init();
      const rows = await db.all<Row>(sql`SELECT * FROM pexis_undo WHERE user_id = ${userId} AND expires_at > ${now} ORDER BY made_at DESC LIMIT ${limit}`);
      return rows.map(toWrite);
    },
    async update(id, from, change, now) {
      await init();
      let sets = sql`status = ${change.status}`;
      if (change.outcome !== undefined) sets = sql`${sets}, outcome = ${change.outcome}`;
      if (change.decidedAt !== undefined) sets = sql`${sets}, decided_at = ${change.decidedAt}`;
      if (change.clearInput) sets = sql`${sets}, undo_input = NULL`;
      const where =
        from === 'pending'
          ? sql`id = ${id} AND expires_at > ${now} AND (status = ${'pending'} OR (status = ${'running'} AND decided_at <= ${now - STUCK_MS}))`
          : sql`id = ${id} AND status = ${from}`;
      const result = await db.run(sql`UPDATE pexis_undo SET ${sets} WHERE ${where}`);
      return result.changes === 1;
    },
    async markUndone(userId, undoAction, inputHash, now) {
      await init();
      await db.run(
        sql`UPDATE pexis_undo SET status = ${'undone'}, outcome = ${'Undone.'}, decided_at = ${now}, undo_input = NULL
            WHERE user_id = ${userId} AND undo_action = ${undoAction} AND input_hash = ${inputHash} AND status = ${'pending'} AND expires_at > ${now}`,
      );
    },
    async forget(userId) {
      await init();
      await db.run(sql`DELETE FROM pexis_undo WHERE user_id = ${userId}`);
    },
  };
}

/**
 * Keeps the @pexis/admin audit log of staff changes in the database:
 * admin({ staff, audit: auditStore(db) }). Holds who, which action, which
 * record, field names and the outcome, never values. Nothing is deleted:
 * how long to keep the log is the site's decision.
 *
 * @param db The database, from connect() or a driver.
 */
export function auditStore(db: Database): AuditStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-audit-001',
          sql: `CREATE TABLE pexis_audit (id VARCHAR(36) PRIMARY KEY, at BIGINT NOT NULL, actor VARCHAR(255) NOT NULL, action VARCHAR(64) NOT NULL, record_ref VARCHAR(200), field_names TEXT NOT NULL, outcome VARCHAR(16) NOT NULL); CREATE INDEX pexis_audit_at ON pexis_audit (at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  type Stored = { id: string; at: number; actor: string; action: string; record_ref: string | null; field_names: string; outcome: string };
  return {
    async begin(e) {
      await init();
      const id = crypto.randomUUID();
      await db.run(
        sql`INSERT INTO pexis_audit (id, at, actor, action, record_ref, field_names, outcome)
            VALUES (${id}, ${e.at}, ${e.actor}, ${e.action}, ${e.record}, ${JSON.stringify(e.fields)}, ${'started'})`,
      );
      return id;
    },
    async finish(id, outcome) {
      await init();
      // Only once: an entry's outcome never changes after it is set.
      await db.run(sql`UPDATE pexis_audit SET outcome = ${outcome} WHERE id = ${id} AND outcome = ${'started'}`);
    },
    async recent(limit) {
      await init();
      const rows = await db.all<Stored>(sql`SELECT * FROM pexis_audit ORDER BY at DESC, id DESC LIMIT ${limit}`);
      return rows.map(
        (r): AuditEntry => ({
          id: r.id,
          at: Number(r.at),
          actor: r.actor,
          action: r.action,
          record: r.record_ref,
          fields: JSON.parse(r.field_names) as string[],
          outcome: r.outcome as AuditOutcome,
        }),
      );
    },
  };
}

/**
 * Keeps @pexis/auth password accounts and reset tokens in the database:
 * auth({ passwords: { store: accountStore(db) } }). Passwords are stored only
 * as scrypt hashes, two-factor secrets only encrypted, and recovery codes and
 * reset tokens only as SHA-256 hashes. Using a reset token is one DELETE, so of
 * two servers using the same one, exactly one succeeds.
 *
 * @param db The database, from connect() or a driver.
 * @example
 * ```ts
 * auth({ providers: [], passwords: { store: accountStore(db) } })
 * ```
 */
export function accountStore(db: Database): AccountStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-accounts-001',
          sql: `CREATE TABLE pexis_accounts (id VARCHAR(64) PRIMARY KEY, email VARCHAR(254) NOT NULL UNIQUE, account TEXT NOT NULL, created_at BIGINT NOT NULL); CREATE TABLE pexis_reset_tokens (hash VARCHAR(64) PRIMARY KEY, account_id VARCHAR(64) NOT NULL, expires_at BIGINT NOT NULL); CREATE INDEX pexis_reset_tokens_expiry ON pexis_reset_tokens (expires_at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  // The whole account is one JSON value; the email has its own column so it stays unique.
  const read = (row: { account: string } | undefined): Account | undefined => (row ? (JSON.parse(row.account) as Account) : undefined);
  return {
    async byEmail(email) {
      await init();
      return read(await db.get<{ account: string }>(sql`SELECT account FROM pexis_accounts WHERE email = ${email}`));
    },
    async get(id) {
      await init();
      return read(await db.get<{ account: string }>(sql`SELECT account FROM pexis_accounts WHERE id = ${id}`));
    },
    async create(account) {
      await init();
      try {
        await db.run(sql`INSERT INTO pexis_accounts (id, email, account, created_at) VALUES (${account.id}, ${account.email}, ${JSON.stringify(account)}, ${account.createdAt})`);
        return account;
      } catch (error) {
        // The unique email (or id) is taken; anything else is a real failure.
        if (await db.get(sql`SELECT id FROM pexis_accounts WHERE email = ${account.email} OR id = ${account.id}`)) return null;
        throw error;
      }
    },
    async update(id, patch) {
      await init();
      // Compare and swap: the row changes only if nobody changed it since it
      // was read, so two updates at once cannot lose each other's change. No
      // transaction, so it works on D1 too.
      for (let attempt = 0; attempt < 5; attempt++) {
        const row = await db.get<{ account: string }>(sql`SELECT account FROM pexis_accounts WHERE id = ${id}`);
        if (!row) return;
        const next = JSON.stringify({ ...(JSON.parse(row.account) as Account), ...patch });
        const { changes } = await db.run(sql`UPDATE pexis_accounts SET account = ${next} WHERE id = ${id} AND account = ${row.account}`);
        if (changes === 1) return;
      }
      throw new Error('accountStore: the account kept changing while it was being updated.');
    },
    async updateIfUnchanged(id, expected, patch) {
      await init();
      const row = await db.get<{ account: string }>(sql`SELECT account FROM pexis_accounts WHERE id = ${id}`);
      if (!row || canonicalAccount(JSON.parse(row.account)) !== canonicalAccount(expected)) return false;
      // Conditional on the exact text read, so a change in between makes this a no-op.
      const next = JSON.stringify({ ...(JSON.parse(row.account) as Account), ...patch });
      const { changes } = await db.run(sql`UPDATE pexis_accounts SET account = ${next} WHERE id = ${id} AND account = ${row.account}`);
      return changes === 1;
    },
    async saveResetToken(tokenHash, accountId, expiresAt) {
      await init();
      await db.run(sql`DELETE FROM pexis_reset_tokens WHERE expires_at <= ${Date.now()}`);
      await db.run(sql`INSERT INTO pexis_reset_tokens (hash, account_id, expires_at) VALUES (${tokenHash}, ${accountId}, ${expiresAt})`);
    },
    async useResetToken(tokenHash, now) {
      await init();
      const row = await db.get<{ account_id: string; expires_at: number }>(sql`SELECT account_id, expires_at FROM pexis_reset_tokens WHERE hash = ${tokenHash}`);
      if (!row) return undefined;
      // Whoever deletes the row used the token; a second request finds nothing to delete.
      const { changes } = await db.run(sql`DELETE FROM pexis_reset_tokens WHERE hash = ${tokenHash}`);
      return changes === 1 && Number(row.expires_at) > now ? row.account_id : undefined;
    },
    async deleteResetTokens(accountId) {
      await init();
      await db.run(sql`DELETE FROM pexis_reset_tokens WHERE account_id = ${accountId}`);
    },
  };
}

/** An account as JSON with its keys in order, so two copies compare equal however they were built. */
function canonicalAccount(account: unknown): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
              .map((k) => [k, canonical((value as Record<string, unknown>)[k])]),
          )
        : value;
  return JSON.stringify(canonical(account));
}

/**
 * Keeps @pexis/auth/server grants, codes and tokens in the database:
 * oauthServer({ store: oauthStore(db) }). Secrets are stored only as SHA-256
 * hashes. Using a code or refresh token is one conditional UPDATE, so of two
 * servers using the same one, exactly one succeeds. Experimental.
 *
 * @param db The database, from connect() or a driver.
 */
export function oauthStore(db: Database): OAuthStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-oauth-001',
          sql: `CREATE TABLE pexis_oauth_grants (id VARCHAR(64) PRIMARY KEY, user_id VARCHAR(255) NOT NULL, client_id VARCHAR(2048) NOT NULL, client_name VARCHAR(255) NOT NULL, redirect_host VARCHAR(255) NOT NULL, scopes TEXT NOT NULL, created_at BIGINT NOT NULL, expires_at BIGINT NOT NULL, last_used_at BIGINT, revoked_at BIGINT); CREATE INDEX pexis_oauth_grants_user ON pexis_oauth_grants (user_id); CREATE TABLE pexis_oauth_secrets (hash VARCHAR(64) PRIMARY KEY, grant_id VARCHAR(64) NOT NULL, kind VARCHAR(8) NOT NULL, expires_at BIGINT NOT NULL, used_at BIGINT, details TEXT); CREATE INDEX pexis_oauth_secrets_grant ON pexis_oauth_secrets (grant_id);`,
        },
      ]),
      () => (ready = undefined),
    ));
  type GrantRow = { id: string; user_id: string; client_id: string; client_name: string; redirect_host: string; scopes: string; created_at: number; expires_at: number; last_used_at: number | null; revoked_at: number | null };
  type SecretRow = { hash: string; grant_id: string; kind: string; expires_at: number; used_at: number | null; details: string | null };
  const num = (v: number | null) => (v === null ? null : Number(v));
  const toGrant = (r: GrantRow): OAuthGrant => ({
    id: r.id,
    userId: r.user_id,
    clientId: r.client_id,
    clientName: r.client_name,
    redirectHost: r.redirect_host,
    scopes: JSON.parse(r.scopes) as string[],
    createdAt: Number(r.created_at),
    expiresAt: Number(r.expires_at),
    lastUsedAt: num(r.last_used_at),
    revokedAt: num(r.revoked_at),
  });
  const toSecret = (r: SecretRow): StoredSecret => ({
    hash: r.hash,
    grantId: r.grant_id,
    kind: r.kind as SecretKind,
    expiresAt: Number(r.expires_at),
    usedAt: num(r.used_at),
    ...(r.details ? { details: JSON.parse(r.details) as CodeDetails } : {}),
  });
  const insertSecret = (x: StoredSecret) =>
    sql`INSERT INTO pexis_oauth_secrets (hash, grant_id, kind, expires_at, used_at, details) VALUES (${x.hash}, ${x.grantId}, ${x.kind}, ${x.expiresAt}, ${x.usedAt}, ${x.details ? JSON.stringify(x.details) : null})`;
  let lastSweep = 0;
  return {
    async createGrant(g, code) {
      await init();
      await db.batch([
        sql`INSERT INTO pexis_oauth_grants (id, user_id, client_id, client_name, redirect_host, scopes, created_at, expires_at, last_used_at, revoked_at)
            VALUES (${g.id}, ${g.userId}, ${g.clientId}, ${g.clientName}, ${g.redirectHost}, ${JSON.stringify(g.scopes)}, ${g.createdAt}, ${g.expiresAt}, ${g.lastUsedAt}, ${g.revokedAt})`,
        insertSecret(code),
      ]);
      // Now and then: drop grants that ended, with their codes and tokens.
      if (g.createdAt - lastSweep > 10 * 60 * 1000) {
        lastSweep = g.createdAt;
        await db.batch([
          sql`DELETE FROM pexis_oauth_secrets WHERE grant_id IN (SELECT id FROM pexis_oauth_grants WHERE expires_at <= ${g.createdAt})`,
          sql`DELETE FROM pexis_oauth_grants WHERE expires_at <= ${g.createdAt}`,
        ]);
      }
    },
    async getGrant(id) {
      await init();
      const row = await db.get<GrantRow>(sql`SELECT * FROM pexis_oauth_grants WHERE id = ${id}`);
      return row ? toGrant(row) : undefined;
    },
    async use(hash, kind, now) {
      await init();
      const result = await db.run(sql`UPDATE pexis_oauth_secrets SET used_at = ${now} WHERE hash = ${hash} AND kind = ${kind} AND used_at IS NULL AND expires_at > ${now}`);
      const row = await db.get<SecretRow>(sql`SELECT * FROM pexis_oauth_secrets WHERE hash = ${hash} AND kind = ${kind}`);
      if (!row) return { ok: false, reason: 'unknown' };
      if (result.changes === 1) return { ok: true, secret: toSecret(row) };
      return row.used_at !== null ? { ok: false, reason: 'reused', grantId: row.grant_id } : { ok: false, reason: 'expired' };
    },
    async burn(hash, now) {
      await init();
      await db.run(sql`UPDATE pexis_oauth_secrets SET used_at = ${now} WHERE hash = ${hash} AND used_at IS NULL`);
    },
    async issue(list) {
      await init();
      if (list.length) await db.batch(list.map(insertSecret));
    },
    async lookup(hash) {
      await init();
      const row = await db.get<SecretRow>(sql`SELECT * FROM pexis_oauth_secrets WHERE hash = ${hash}`);
      return row ? toSecret(row) : undefined;
    },
    async access(hash, now) {
      await init();
      const row = await db.get<SecretRow>(sql`SELECT * FROM pexis_oauth_secrets WHERE hash = ${hash} AND kind = ${'access'} AND expires_at > ${now}`);
      return row ? toSecret(row) : undefined;
    },
    async revoke(grantId, now) {
      await init();
      await db.batch([
        sql`UPDATE pexis_oauth_grants SET revoked_at = ${now} WHERE id = ${grantId} AND revoked_at IS NULL`,
        // Codes stay, so a reused code is still recognized.
        sql`DELETE FROM pexis_oauth_secrets WHERE grant_id = ${grantId} AND kind <> ${'code'}`,
      ]);
    },
    async touch(grantId, now) {
      await init();
      await db.run(sql`UPDATE pexis_oauth_grants SET last_used_at = ${now} WHERE id = ${grantId} AND (last_used_at IS NULL OR last_used_at <= ${now - 60_000})`);
    },
    async grantsOf(userId, now) {
      await init();
      const rows = await db.all<GrantRow>(sql`SELECT * FROM pexis_oauth_grants WHERE user_id = ${userId} AND revoked_at IS NULL AND expires_at > ${now} ORDER BY created_at DESC`);
      return rows.map(toGrant);
    },
    async recent(limit, now) {
      await init();
      const rows = await db.all<GrantRow>(sql`SELECT * FROM pexis_oauth_grants WHERE revoked_at IS NULL AND expires_at > ${now} ORDER BY created_at DESC LIMIT ${limit}`);
      return rows.map(toGrant);
    },
  };
}

// --- Background jobs ---------------------------------------------------------------

/**
 * Keeps background jobs in the database, so every server shares the work and
 * jobs survive restarts: jobs({ store: jobStore(db) }). Each job's input is
 * kept until it finishes, then deleted; finished jobs are kept 7 days and
 * failed ones 30. Experimental.
 *
 * @param db The database, from connect() or a driver.
 */
export function jobStore(db: Database): JobStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-jobs-001',
          sql: `CREATE TABLE pexis_jobs (id VARCHAR(36) PRIMARY KEY, name VARCHAR(64) NOT NULL, dedupe_key VARCHAR(191), input TEXT NOT NULL, user_json TEXT, status VARCHAR(16) NOT NULL, attempts INTEGER NOT NULL, run_at BIGINT NOT NULL, locked_until BIGINT, error TEXT, created_at BIGINT NOT NULL, updated_at BIGINT NOT NULL); CREATE UNIQUE INDEX pexis_jobs_key ON pexis_jobs (name, dedupe_key); CREATE INDEX pexis_jobs_due ON pexis_jobs (status, run_at); CREATE TABLE pexis_job_schedules (name VARCHAR(64) PRIMARY KEY, next_at BIGINT NOT NULL);`,
        },
      ]),
      () => (ready = undefined),
    ));
  type Row = { id: string; name: string; dedupe_key: string | null; input: string; user_json: string | null; status: string; attempts: number; run_at: number; locked_until: number | null; error: string | null; created_at: number; updated_at: number };
  const toJob = (r: Row): StoredJob => ({
    id: r.id,
    name: r.name,
    input: JSON.parse(r.input) as Record<string, unknown>,
    user: r.user_json === null ? null : (JSON.parse(r.user_json) as JobUser),
    key: r.dedupe_key,
    status: r.status as JobStatus,
    attempts: Number(r.attempts),
    runAt: Number(r.run_at),
    lockedUntil: r.locked_until === null ? null : Number(r.locked_until),
    error: r.error,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  });
  const due = (now: number) => sql`((status = 'pending' AND run_at <= ${now}) OR (status = 'running' AND locked_until <= ${now}))`;
  let lastSweep = 0;
  return {
    async add(job) {
      await init();
      try {
        await db.run(
          sql`INSERT INTO pexis_jobs (id, name, dedupe_key, input, user_json, status, attempts, run_at, locked_until, error, created_at, updated_at)
              VALUES (${job.id}, ${job.name}, ${job.key}, ${JSON.stringify(job.input)}, ${job.user === null ? null : JSON.stringify(job.user)}, ${job.status}, ${job.attempts}, ${job.runAt}, ${job.lockedUntil}, ${job.error}, ${job.createdAt}, ${job.updatedAt})`,
        );
        return true;
      } catch (error) {
        // Every database refuses a second (name, key) through the unique index,
        // each with its own error; a kept job with that key is the answer.
        if (job.key !== null && (await db.get(sql`SELECT id FROM pexis_jobs WHERE name = ${job.name} AND dedupe_key = ${job.key}`))) return false;
        throw error;
      }
    },
    async get(id) {
      await init();
      const row = await db.get<Row>(sql`SELECT * FROM pexis_jobs WHERE id = ${id}`);
      return row ? toJob(row) : undefined;
    },
    async claim(now, leases, limit) {
      await init();
      const names = Object.keys(leases);
      if (names.length === 0) return [];
      if (now - lastSweep > 10 * 60 * 1000) {
        lastSweep = now;
        await db.run(sql`DELETE FROM pexis_jobs WHERE (status = 'done' AND updated_at <= ${now - DONE_RETENTION_MS}) OR (status = 'failed' AND updated_at <= ${now - FAILED_RETENTION_MS})`);
      }
      const candidates = await db.all<{ id: string; name: string; attempts: number }>(
        sql`SELECT id, name, attempts FROM pexis_jobs WHERE name IN (${sql.list(names)}) AND ${due(now)} ORDER BY run_at LIMIT ${limit}`,
      );
      const claimed: StoredJob[] = [];
      for (const c of candidates) {
        // Only the server whose update changes the row has the job: the
        // attempts count it read must still be there.
        const result = await db.run(
          sql`UPDATE pexis_jobs SET status = 'running', attempts = attempts + 1, locked_until = ${now + leases[c.name]!}, updated_at = ${now}
              WHERE id = ${c.id} AND attempts = ${Number(c.attempts)} AND ${due(now)}`,
        );
        if (result.changes !== 1) continue;
        const row = await db.get<Row>(sql`SELECT * FROM pexis_jobs WHERE id = ${c.id}`);
        if (row) claimed.push(toJob(row));
      }
      return claimed;
    },
    async settle(id, attempt, outcome, now) {
      await init();
      const sets =
        outcome.status === 'done'
          ? sql`status = 'done', input = '{}', user_json = NULL`
          : outcome.status === 'failed'
            ? sql`status = 'failed', input = '{}', user_json = NULL, error = ${outcome.error}`
            : sql`status = 'pending', run_at = ${outcome.runAt}, error = ${outcome.error}`;
      const result = await db.run(sql`UPDATE pexis_jobs SET ${sets}, locked_until = NULL, updated_at = ${now} WHERE id = ${id} AND status = 'running' AND attempts = ${attempt}`);
      return result.changes === 1;
    },
    async schedule(name, now, everyMs) {
      await init();
      try {
        await db.run(sql`INSERT INTO pexis_job_schedules (name, next_at) VALUES (${name}, ${now + everyMs})`);
        // The first call starts the clock.
        return false;
      } catch (error) {
        if (!(await db.get(sql`SELECT name FROM pexis_job_schedules WHERE name = ${name}`))) throw error;
      }
      const result = await db.run(sql`UPDATE pexis_job_schedules SET next_at = ${now + everyMs} WHERE name = ${name} AND next_at <= ${now}`);
      return result.changes === 1;
    },
    async summary(limit) {
      await init();
      const counts: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
      for (const r of await db.all<{ status: string; n: number }>(sql`SELECT status, COUNT(*) AS n FROM pexis_jobs GROUP BY status`)) {
        if (Object.hasOwn(counts, r.status)) counts[r.status as JobStatus] = Number(r.n);
      }
      const rows = await db.all<{ id: string; name: string; attempts: number; error: string | null; updated_at: number }>(
        sql`SELECT id, name, attempts, error, updated_at FROM pexis_jobs WHERE status = 'failed' ORDER BY updated_at DESC LIMIT ${limit}`,
      );
      return { counts, failures: rows.map((r) => ({ id: r.id, name: r.name, attempts: Number(r.attempts), error: r.error, updatedAt: Number(r.updated_at) })) };
    },
  };
}

// --- Webhooks ----------------------------------------------------------------------

/**
 * Remembers which webhook events were handled, in the database, so every
 * server runs each event once: webhooks({ store: webhookStore(db) }). Holds
 * the webhook's name and the event id only, for 7 days. Experimental.
 *
 * @param db The database, from connect() or a driver.
 */
export function webhookStore(db: Database): WebhookStore {
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= retryable(
      db.migrate([
        {
          id: 'pexis-webhooks-001',
          sql: `CREATE TABLE pexis_webhook_events (event_key VARCHAR(270) PRIMARY KEY, expires_at BIGINT NOT NULL); CREATE INDEX pexis_webhook_events_expiry ON pexis_webhook_events (expires_at);`,
        },
      ]),
      () => (ready = undefined),
    ));
  let lastSweep = 0;
  return {
    async claim(key, until, now) {
      await init();
      if (now - lastSweep > 10 * 60 * 1000) {
        lastSweep = now;
        await db.run(sql`DELETE FROM pexis_webhook_events WHERE expires_at <= ${now}`);
      }
      try {
        await db.run(sql`INSERT INTO pexis_webhook_events (event_key, expires_at) VALUES (${key}, ${until})`);
        return true;
      } catch (error) {
        // Kept already: claimed only if its time has passed, by one caller.
        if (!(await db.get(sql`SELECT event_key FROM pexis_webhook_events WHERE event_key = ${key}`))) throw error;
        const result = await db.run(sql`UPDATE pexis_webhook_events SET expires_at = ${until} WHERE event_key = ${key} AND expires_at <= ${now}`);
        return result.changes === 1;
      }
    },
    async release(key) {
      await init();
      await db.run(sql`DELETE FROM pexis_webhook_events WHERE event_key = ${key}`);
    },
  };
}

// --- Plugin ------------------------------------------------------------------------

/** What data() takes. */
export interface DataOptions {
  /** The database, from connect() or a driver. */
  db: Database;
  /** Applied when the app starts handling requests, before the first one is served. */
  migrations?: Migration[];
}

/**
 * Puts the database on ctx.db, runs migrations, and adds a Data page to the admin.
 *
 * @param options The database and its migrations.
 * @example
 * ```ts
 * const db = await connect(process.env.DATABASE_URL ?? 'file:data.db');
 * createApp({ origin, plugins: [data({ db })] });
 * ```
 */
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
          // Names a plain identifier can express; others are skipped rather than quoted by hand.
          const tables = (await options.db.tables()).filter((name) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name)).map((name) => ({ name }));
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
