// Connects to the database a URL names, loading only that database's driver,
// so an app installs just the one client it uses:
//
//   const db = await connect(process.env.DATABASE_URL);
//
//   postgres://… or postgresql://…   PostgreSQL     (npm install pg)
//   mysql://…                         MySQL/MariaDB  (npm install mysql2)
//   libsql://…, wss://…, https://…    Turso          (npm install @libsql/client; set DATABASE_AUTH_TOKEN)
//   file:… or a path ending .db, .sqlite or .sqlite3, or :memory:
//                                     SQLite built into Node or Bun (nothing to install)
//
// Cloudflare D1 is reached through a Worker binding, not a URL: use d1().
// Error messages never include the URL, which may hold a password.

import type { Database } from './index.js';

const CLIENTS = { postgres: 'pg', mysql: 'mysql2', libsql: '@libsql/client' } as const;

async function load<T>(kind: keyof typeof CLIENTS, importer: () => Promise<T>): Promise<T> {
  try {
    return await importer();
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      throw new Error(`This database needs its client. Run: npm install ${CLIENTS[kind]}`);
    }
    throw error;
  }
}

/** What connect() takes besides the URL. */
export interface ConnectOptions {
  /** For Turso. Default: the DATABASE_AUTH_TOKEN environment variable. */
  authToken?: string;
}

/**
 * Connects to the database a URL names, loading only that database's
 * driver: postgres:// (pg), mysql:// (mysql2), libsql:// (@libsql/client), or
 * file:, a .db path or :memory: for the SQLite built into Node and Bun.
 * Error messages never include the URL, which may hold a password.
 *
 * @param url The database URL, from the environment.
 * @param options The auth token, for Turso.
 * @example
 * ```ts
 * const db = await connect(process.env.DATABASE_URL ?? 'file:data.db');
 * ```
 */
export async function connect(url: string | undefined, options: ConnectOptions = {}): Promise<Database> {
  if (!url) throw new Error('connect(): no database URL. Set DATABASE_URL, for example postgres://… or file:data.db.');
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1]?.toLowerCase();

  if (scheme === 'postgres' || scheme === 'postgresql') {
    const { postgres } = await load('postgres', () => import('./postgres.js'));
    return postgres({ url });
  }
  if (scheme === 'mysql') {
    const { mysql } = await load('mysql', () => import('./mysql.js'));
    return mysql({ url });
  }
  if (scheme === 'libsql' || scheme === 'wss' || scheme === 'https' || scheme === 'ws' || scheme === 'http') {
    const { libsql } = await load('libsql', () => import('./libsql.js'));
    const authToken = options.authToken ?? (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.DATABASE_AUTH_TOKEN;
    return libsql({ url, ...(authToken ? { authToken } : {}) });
  }
  // A local SQLite file, on the runtime's built-in engine.
  const file = scheme === 'file' ? url.slice('file:'.length).replace(/^\/\//, '') : url;
  if (url === ':memory:' || scheme === 'file' || (!scheme && /\.(?:db|sqlite3?)$/i.test(url))) {
    if ((globalThis as { Bun?: unknown }).Bun) {
      const { sqlite } = await import('./bun.js');
      return sqlite({ file });
    }
    const { sqlite } = await import('./node.js');
    return sqlite({ file });
  }
  throw new Error(`connect(): unknown database URL scheme${scheme ? ` "${scheme}"` : ''}. Use postgres://, mysql://, libsql://, or file: for SQLite.`);
}
