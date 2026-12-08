import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { d1, type D1DatabaseLike, type D1StatementLike } from '../src/d1.js';
import { rateLimitStore, sql } from '../src/index.js';
import { splitStatements } from '../src/split.js';

// bun:sqlite does not exist on Node; stand in for it with node:sqlite, using
// the method names and return shapes Bun documents.
vi.mock('bun:sqlite', () => ({
  Database: class {
    #db: DatabaseSync;
    constructor(file: string) {
      this.#db = new DatabaseSync(file);
    }
    query(text: string) {
      const statement = this.#db.prepare(text);
      return { all: (...p: never[]) => statement.all(...p), run: (...p: never[]) => statement.run(...p) };
    }
    exec(text: string) {
      this.#db.exec(text);
    }
    close() {
      this.#db.close();
    }
  },
}));

/** A D1 binding backed by node:sqlite, with D1's rules: no BEGIN or COMMIT, batches are atomic. */
function fakeD1(): D1DatabaseLike & { engine: DatabaseSync } {
  const engine = new DatabaseSync(':memory:');
  const make = (text: string, params: unknown[] = []): D1StatementLike & { text: string; params: unknown[] } => {
    if (/^\s*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT)\b/i.test(text)) throw new Error('D1_ERROR: transactions are not supported');
    return {
      text,
      params,
      bind: (...values) => make(text, values),
      all: async () => ({ results: engine.prepare(text).all(...(params as never[])) }),
      run: async () => {
        const r = engine.prepare(text).run(...(params as never[]));
        return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      },
    };
  };
  // D1 runs one batch at a time per database.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    engine,
    prepare: (text) => make(text),
    batch(statements) {
      const result = queue.then(async () => {
        engine.exec('BEGIN');
        try {
          const out = [];
          for (const s of statements as ReturnType<typeof make>[]) out.push(await s.run());
          engine.exec('COMMIT');
          return out;
        } catch (error) {
          engine.exec('ROLLBACK');
          throw error;
        }
      });
      queue = result.catch(() => {});
      return result;
    },
    exec: async (text) => engine.exec(text),
  };
}

describe('splitStatements', () => {
  it('splits on semicolons outside strings, names, comments and trigger bodies', () => {
    const migration = `
      -- the menu; with a comment
      CREATE TABLE "odd;name" (note TEXT DEFAULT 'a;b', other TEXT DEFAULT 'it''s; fine');
      /* block; comment */
      CREATE TRIGGER stamp AFTER INSERT ON "odd;name" BEGIN
        UPDATE "odd;name" SET note = 'x;y' WHERE rowid = new.rowid;
        SELECT 1;
      END;
      INSERT INTO [odd;name] (note) VALUES ('z');
    `;
    const parts = splitStatements(migration);
    expect(parts).toHaveLength(3);
    expect(parts[0]).toMatch(/^-- the menu; with a comment\s+CREATE TABLE "odd;name" .*'it''s; fine'\)$/);
    expect(parts[1]).toMatch(/^\/\* block; comment \*\/\s+CREATE TRIGGER stamp[\s\S]*SELECT 1;\s+END$/);
    expect(parts[2]).toBe("INSERT INTO [odd;name] (note) VALUES ('z')");
    expect(splitStatements('-- only a comment;\n')).toEqual([]);
  });
});

describe('Cloudflare D1 driver', () => {
  it('reads and writes with bound parameters', async () => {
    const binding = fakeD1();
    const db = d1(binding);
    await db.migrate([{ id: '001', sql: 'CREATE TABLE dishes (id INTEGER PRIMARY KEY, name TEXT NOT NULL); CREATE INDEX dishes_name ON dishes (name);' }]);
    const evil = "x'); DROP TABLE dishes; --";
    const { lastInsertRowid, changes } = await db.run(sql`INSERT INTO dishes (name) VALUES (${evil})`);
    expect([Number(lastInsertRowid), changes]).toEqual([1, 1]);
    expect(await db.get(sql`SELECT name FROM dishes WHERE id = ${1}`)).toEqual({ name: evil });
  });

  it('applies each migration atomically, as one batch', async () => {
    const binding = fakeD1();
    const db = d1(binding);
    await expect(db.migrate([{ id: '001', sql: 'CREATE TABLE a (x); CREATE TABLE b (y); THIS IS NOT SQL;' }])).rejects.toThrow();
    const tables = binding.engine.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
    expect(tables).not.toContain('a');
    expect(binding.engine.prepare('SELECT count(*) AS n FROM pexis_migrations').get()).toEqual({ n: 0 });
    expect(await db.migrate([{ id: '001', sql: 'CREATE TABLE a (x); CREATE TABLE b (y);' }])).toEqual(['001']);
    expect(await db.migrate([{ id: '001', sql: 'CREATE TABLE a (x); CREATE TABLE b (y);' }])).toEqual([]);
  });

  it('applies each migration once when Workers start together, as libSQL does', async () => {
    // Each Worker has its own Database over the same binding. The loser's
    // batch fails on the winner's record and rolls back, so nothing runs twice.
    const binding = fakeD1();
    const migrations = [
      { id: '001', sql: 'CREATE TABLE t (v TEXT NOT NULL)' },
      { id: '002', sql: "INSERT INTO t VALUES ('seed')" },
    ];
    const applied = await Promise.all([d1(binding), d1(binding), d1(binding)].map((db) => db.migrate(migrations)));
    expect(applied.flat().sort()).toEqual(['001', '002']);
    expect(binding.engine.prepare('SELECT v FROM t').all()).toEqual([{ v: 'seed' }]);
    // A migration that fails for its own reasons still fails.
    await expect(d1(binding).migrate([...migrations, { id: '003', sql: 'NOT SQL' }])).rejects.toThrow();
  });

  it('groups writes with batch(), and explains that D1 has no waiting transactions', async () => {
    const db = d1(fakeD1());
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT NOT NULL)' }]);
    await expect(db.batch([sql`INSERT INTO t VALUES (${'a'})`, sql`INSERT INTO t VALUES (${null})`])).rejects.toThrow();
    expect(await db.all(sql`SELECT v FROM t`)).toEqual([]);
    expect(await db.batch([sql`INSERT INTO t VALUES (${'a'})`, sql`INSERT INTO t VALUES (${'b'})`])).toEqual([{ changes: 1, lastInsertRowid: 1 }, { changes: 1, lastInsertRowid: 2 }]);
    expect(await db.all(sql`SELECT v FROM t ORDER BY v`)).toEqual([{ v: 'a' }, { v: 'b' }]);
    await expect(db.transaction(async () => 1)).rejects.toThrow(/db\.batch/);
  });

  it('keeps shared rate-limit counts', async () => {
    const store = rateLimitStore(d1(fakeD1()));
    await store.hit('k', 60_000);
    expect((await store.hit('k', 60_000)).count).toBe(2);
  });

  it('accepts a function, for bindings only available during a request', async () => {
    const binding = fakeD1();
    let calls = 0;
    const db = d1(() => (calls++, binding));
    await db.all(sql`SELECT 1 AS one`);
    expect(calls).toBe(1);
  });
});

describe('Bun driver', () => {
  it('runs on bun:sqlite with the same guarantees as Node', async () => {
    const { sqlite } = await import('../src/bun.js');
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT)' }]);
    await db.run(sql`INSERT INTO t VALUES (${'kept'})`);
    await expect(
      db.transaction(async (tx) => {
        await tx.run(sql`INSERT INTO t VALUES (${'dropped'})`);
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');
    await db.batch([sql`INSERT INTO t VALUES (${'batched'})`]);
    expect((await db.all<{ v: string }>(sql`SELECT v FROM t ORDER BY rowid`)).map((r) => r.v)).toEqual(['kept', 'batched']);
    db.close();
  });
});

describe('review fixes in the data layer', () => {
  it('only runs queries built with sql``', async () => {
    const db = d1(fakeD1());
    await expect(db.run({ text: 'DROP TABLE x', params: [] } as never)).rejects.toThrow(/sql`/);
  });
});
