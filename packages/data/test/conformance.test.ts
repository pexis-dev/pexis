// The same behavior from every driver. SQLite (built in) and libSQL (a local
// file) always run. Postgres and MySQL run against real servers when these
// are set, and are skipped otherwise:
//
//   PEXIS_TEST_POSTGRES_URL=postgres://user@127.0.0.1:5432/pexis_test
//   PEXIS_TEST_MYSQL_URL=mysql://root@127.0.0.1:3306/pexis_test

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import { connect } from '../src/connect.js';
import { answerStore, approvalStore, auditStore, jobStore, webhookStore, oauthStore, rateLimitStore, searchIndex, sessionStore, sql, undoStore, usageStore, type Database } from '../src/index.js';
import { checkUndoStore } from '../../approvals/test/undo-store-contract.js';
import { checkOAuthStore } from '../../auth/test/store-contract.js';
import { checkJobStore } from '../../jobs/test/store-contract.js';
import { checkWebhookStore } from '../../webhooks/test/store-contract.js';

const dir = mkdtempSync(join(tmpdir(), 'pexis-conformance-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const targets: { name: string; url: string | undefined; dialect: Database['dialect'] }[] = [
  { name: 'SQLite (node:sqlite)', url: join(dir, 'node.db'), dialect: 'sqlite' },
  { name: 'libSQL (local file)', url: `file:${join(dir, 'libsql.db')}`, dialect: 'sqlite' },
  { name: 'Postgres', url: process.env.PEXIS_TEST_POSTGRES_URL, dialect: 'postgres' },
  { name: 'MySQL', url: process.env.PEXIS_TEST_MYSQL_URL, dialect: 'mysql' },
];

for (const target of targets) {
  describe.skipIf(!target.url)(target.name, () => {
    let db: Database;
    const fresh = async () => {
      db = await connect(target.url);
      // Start clean on shared servers.
      for (const t of await db.tables()) if (t.startsWith('pexis_') || t.startsWith('conf_')) await db.run(sql`DROP TABLE ${sql.id(t)}`);
    };
    afterAll(async () => db && (await db.close()));

    it('is picked from the URL and speaks its own dialect', async () => {
      await fresh();
      expect(db.dialect).toBe(target.dialect);
    });

    it('migrates, then reads and writes with bound parameters only', async () => {
      const applied = await db.migrate([
        { id: '001', sql: 'CREATE TABLE conf_dishes (id INTEGER PRIMARY KEY, name VARCHAR(200) NOT NULL, price INTEGER, photo BLOB); CREATE INDEX conf_dishes_name ON conf_dishes (name);'.replace('BLOB', target.dialect === 'postgres' ? 'BYTEA' : 'BLOB') },
      ]);
      expect(applied).toEqual(['001']);
      expect(await db.migrate([{ id: '001', sql: 'not run again' }])).toEqual([]);

      const evil = "Robert'); DROP TABLE conf_dishes; -- ünïcödé 🍲";
      await db.run(sql`INSERT INTO conf_dishes (id, name, price, photo) VALUES (${1}, ${evil}, ${null}, ${new Uint8Array([1, 2, 255])})`);
      await db.run(sql`INSERT INTO conf_dishes (id, name, price) VALUES (${2}, ${'cod'}, ${1900})`);
      const row = await db.get<{ name: string; price: unknown; photo: Uint8Array }>(sql`SELECT name, price, photo FROM conf_dishes WHERE id = ${1}`);
      expect(row?.name).toBe(evil);
      expect(row?.price).toBeNull();
      expect([...new Uint8Array(row!.photo)]).toEqual([1, 2, 255]);
      const listed = await db.all<{ id: unknown }>(sql`SELECT id FROM conf_dishes WHERE id IN (${sql.list([1, 2, 3])}) ORDER BY id`);
      expect(listed.map((r) => Number(r.id))).toEqual([1, 2]);
      expect((await db.run(sql`UPDATE conf_dishes SET price = ${700} WHERE id = ${1}`)).changes).toBe(1);
      expect(await db.tables()).toEqual(expect.arrayContaining(['conf_dishes', 'pexis_migrations']));
    });

    // Local SQLite files (node:sqlite, libSQL) wait for another connection's
    // lock by blocking the thread, so two connections in one process cannot
    // race; that race runs in separate processes (data.test.tsx), and the
    // batch path that libSQL and D1 take is raced in drivers.test.ts.
    it.skipIf(target.dialect === 'sqlite')('applies each migration once when servers start together', async () => {
      const pause = target.dialect === 'postgres' ? 'SELECT pg_sleep(0.2);' : target.dialect === 'mysql' ? 'DO SLEEP(0.2);' : '';
      const migrations = [
        { id: '010-race', sql: 'CREATE TABLE conf_race (n INTEGER NOT NULL)' },
        { id: '011-race', sql: `INSERT INTO conf_race (n) VALUES (1); ${pause}` },
        { id: '012-race', sql: 'INSERT INTO conf_race (n) VALUES (2)' },
      ];
      const servers = await Promise.all(Array.from({ length: 4 }, () => connect(target.url)));
      try {
        const applied = await Promise.all(servers.map((server) => server.migrate(migrations)));
        expect(applied.flat().sort()).toEqual(['010-race', '011-race', '012-race']);
        expect((await db.all<{ n: unknown }>(sql`SELECT n FROM conf_race ORDER BY n`)).map((r) => Number(r.n))).toEqual([1, 2]);
      } finally {
        await Promise.all(servers.map((server) => server.close()));
      }
    });

    it('searches by words with the same SQL on every database', async () => {
      const index = searchIndex<{ title: string }>(db, { name: 'conf' });
      await index.put('a', 'Leek soup with potatoes', { title: 'Leek soup' });
      await index.put('b', 'Chocolate cake ünïcödé', { title: 'Cake' });
      expect((await index.query('potatoes soup')).map((h) => h.id)).toEqual(['a']);
      expect((await index.query('unicode chocolate'))[0]).toMatchObject({ id: 'b', meta: { title: 'Cake' } });
      await index.remove('a');
      expect(await index.query('soup')).toEqual([]);
    });

    it('keeps agent writes for undo, with one click winning', async () => {
      await checkUndoStore(undoStore(db));
    });

    it('keeps background jobs, with each one claimed by one server', async () => {
      await checkJobStore(jobStore(db));
    });

    it('remembers webhook events, with each one claimed by one server', async () => {
      await checkWebhookStore(webhookStore(db));
    });

    it('keeps model answers by question, replacing on set', async () => {
      const answers = answerStore(db);
      expect(await answers.get('q1')).toBeUndefined();
      const long = 'Guests liked the soup. ' + 'ünïcödé 🍲 '.repeat(200);
      await answers.set('q1', { text: long, model: 'anthropic/claude', at: 1_800_000_000_000 });
      expect(await answers.get('q1')).toEqual({ text: long, model: 'anthropic/claude', at: 1_800_000_000_000 });
      await answers.set('q1', { text: 'Newer.', model: 'openai/gpt', at: 1_800_000_000_001 });
      expect(await answers.get('q1')).toEqual({ text: 'Newer.', model: 'openai/gpt', at: 1_800_000_000_001 });
    });

    it('keeps model usage, prompt-cache tokens and server tools included, and adds up the day atomically', async () => {
      const usage = usageStore(db);
      const at = Date.now();
      const call = { kind: 'call' as const, at, task: 'listings', provider: 'p', model: 'm', outcome: 'accepted' as const, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 20, serverToolCalls: 3, durationMs: 7 };
      await Promise.all([usage.record(call), usage.record(call)]);
      expect(await usage.tokensOn(new Date(at).toISOString().slice(0, 10))).toBe(270);
      expect(await usage.recent(1)).toEqual([call]);
    });

    it('keeps OAuth grants, with single use that holds under a race', async () => {
      await checkOAuthStore(oauthStore(db));
    });

    it('quotes names that are reserved words', async () => {
      await db.migrate([{ id: '002', sql: `CREATE TABLE conf_words (${target.dialect === 'mysql' ? '`key`' : '"key"'} VARCHAR(50), ${target.dialect === 'mysql' ? '`order`' : '"order"'} INTEGER)` }]);
      await db.run(sql`INSERT INTO conf_words (${sql.id('key')}, ${sql.id('order')}) VALUES (${'a'}, ${1})`);
      expect(await db.get(sql`SELECT ${sql.id('key')} AS k, ${sql.id('order')} AS o FROM conf_words`)).toEqual({ k: 'a', o: 1 });
    });

    it('commits, rolls back and nests transactions', async () => {
      await db.migrate([{ id: '003', sql: 'CREATE TABLE conf_t (v VARCHAR(20) NOT NULL)' }]);
      await db.transaction(async (tx) => {
        await tx.run(sql`INSERT INTO conf_t VALUES (${'kept'})`);
        await tx.transaction(async (inner) => {
          await inner.run(sql`INSERT INTO conf_t VALUES (${'inner-dropped'})`);
          throw new Error('inner fails');
        }).catch(() => {});
      });
      await expect(
        db.transaction(async (tx) => {
          await tx.run(sql`INSERT INTO conf_t VALUES (${'dropped'})`);
          throw new Error('roll back');
        }),
      ).rejects.toThrow('roll back');
      await expect(db.batch([sql`INSERT INTO conf_t VALUES (${'b1'})`, sql`INSERT INTO conf_t VALUES (${null})`])).rejects.toThrow();
      expect((await db.all<{ v: string }>(sql`SELECT v FROM conf_t ORDER BY v`)).map((r) => r.v)).toEqual(['kept']);
    });

    it('says what each statement of a batch changed, in order', async () => {
      await db.run(sql`DELETE FROM conf_t`);
      const results = await db.batch([sql`INSERT INTO conf_t VALUES (${'x'})`, sql`INSERT INTO conf_t VALUES (${'y'})`, sql`DELETE FROM conf_t`, sql`DELETE FROM conf_t WHERE v = ${'none'}`]);
      expect(results.map((r) => r.changes)).toEqual([1, 1, 2, 0]);
      // Inside a transaction, a batch runs in it and still answers.
      expect((await db.transaction((tx) => tx.batch([sql`INSERT INTO conf_t VALUES (${'z'})`]))).map((r) => r.changes)).toEqual([1]);
      await db.run(sql`DELETE FROM conf_t`);
    });

    it('keeps another request’s write when a concurrent transaction rolls back', async () => {
      await db.run(sql`DELETE FROM conf_t`);
      let midway!: () => void;
      const reached = new Promise<void>((r) => (midway = r));
      const a = db
        .transaction(async (tx) => {
          await tx.run(sql`INSERT INTO conf_t VALUES (${'a'})`);
          midway();
          await new Promise((r) => setTimeout(r, 30));
          throw new Error('a rolls back');
        })
        .catch(() => {});
      await reached;
      await db.run(sql`INSERT INTO conf_t VALUES (${'b'})`);
      await a;
      expect((await db.all<{ v: string }>(sql`SELECT v FROM conf_t`)).map((r) => r.v)).toEqual(['b']);
    });

    it('sets a store up again when its first use was in a transaction that rolled back, and never commits that transaction', async () => {
      await db.run(sql`DELETE FROM conf_t`);
      const approvals = approvalStore(db);
      const request = (key: string) => ({ key, action: 'book', input: {}, userId: null, status: 'pending' as const, createdAt: Date.now(), expiresAt: Date.now() + 60_000, decidedAt: null, message: null });
      await expect(
        db.transaction(async (tx) => {
          await tx.run(sql`INSERT INTO conf_t VALUES (${'half-done'})`);
          // Inside a savepoint that commits, then the transaction around it rolls back.
          await tx.transaction(() => approvals.create(request('k1')));
          throw new Error('card declined');
        }),
      ).rejects.toThrow('card declined');
      // On MySQL, creating the table on the transaction's connection would have committed this.
      expect(await db.all(sql`SELECT v FROM conf_t`)).toEqual([]);
      await approvals.create(request('k2'));
      expect(await approvals.get('k2')).toMatchObject({ key: 'k2', status: 'pending' });
      expect(await approvals.get('k1')).toBeUndefined();
    });

    it('stores sessions and counts rate limits exactly under concurrency', async () => {
      const sessions = sessionStore(db);
      const value = { data: { user: { id: 'ada' } }, createdAt: 1 } as never;
      await sessions.set('s1', value, Date.now() + 60_000);
      await sessions.set('s1', { ...(value as object), createdAt: 2 } as never, Date.now() + 60_000);
      expect(await sessions.get('s1')).toEqual({ ...(value as object), createdAt: 2 });
      await sessions.delete('s1');
      expect(await sessions.get('s1')).toBeUndefined();

      const limits = rateLimitStore(db);
      const counts = await Promise.all(Array.from({ length: 25 }, () => limits.hit('client', 60_000)));
      expect(counts.map((c) => c.count).sort((x, y) => x - y)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
      expect((await limits.get('client'))?.count).toBe(25);
    });

    it('keeps the audit log, newest first, and sets each outcome once', async () => {
      const audit = auditStore(db);
      const first = await audit.begin({ at: 1000, actor: 'google:1', action: 'edit_booking', record: 'booking:7', fields: ['booking', 'note'] });
      const second = await audit.begin({ at: 2000, actor: 'google:2', action: 'delete_booking', record: null, fields: [] });
      await audit.finish(first, 'done');
      await audit.finish(first, 'failed');
      expect(await audit.recent(10)).toEqual([
        { id: second, at: 2000, actor: 'google:2', action: 'delete_booking', record: null, fields: [], outcome: 'started' },
        { id: first, at: 1000, actor: 'google:1', action: 'edit_booking', record: 'booking:7', fields: ['booking', 'note'], outcome: 'done' },
      ]);
    });
  });
}

describe('connect()', () => {
  it('names the client to install, and never echoes the URL', async () => {
    await expect(connect(undefined)).rejects.toThrow(/DATABASE_URL/);
    const error = await connect('oracle://scott:tiger@db.example/orcl').catch((e: Error) => e);
    expect(String(error)).toMatch(/unknown database URL scheme "oracle"/);
    expect(String(error)).not.toContain('tiger');
  });

  // Node's URL parser puts the whole URL on its error's `input`, which
  // console.error prints. A '#' left unencoded in a password is enough.
  it.each([
    ['mysql', 'mysql://app:S3cr3t#Pa55@db.internal:3306/shop'],
    ['postgres', 'postgres://app:S3cr3t#Pa55@db.internal:5432/shop'],
    ['libsql', 'libsql://app:S3cr3t#Pa55@db.internal'],
  ])('keeps the password out of %s client setup errors, and out of what console.error prints', async (driver, url) => {
    const error = await connect(url).then(
      () => null,
      (e: Error) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error!.message).toContain(`${driver}():`);
    expect(error).not.toHaveProperty('input');
    expect(error).not.toHaveProperty('cause');
    expect(inspect(error, { depth: 10, showHidden: true })).not.toMatch(/S3cr3t|Pa55/);
  });
});
