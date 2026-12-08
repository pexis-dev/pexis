import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp, defineAction, definePage, field } from '@pexis/core';
import { sessions } from '@pexis/sessions';
import { afterAll, describe, expect, it } from 'vitest';
import { admin, staffAction } from '@pexis/admin';
import { auth, oidc } from '@pexis/auth';
import { approvals } from '@pexis/approvals';
import { scriptedModel } from '@pexis/ai';
import { models } from '@pexis/models';
import { approvalStore, auditStore, data, usageStore, rateLimitStore, sessionStore, sql } from '../src/index.js';
import { sqlite } from '../src/node.js';
import { retryWhileBusy, singleConnectionDriver } from '../src/single.js';

const dir = mkdtempSync(join(tmpdir(), 'pexis-data-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('sql``', () => {
  it('turns every value into a bound parameter', () => {
    const evil = "x'; DROP TABLE users; --";
    const q = sql`SELECT * FROM users WHERE name = ${evil} AND age > ${30} AND active = ${true}`;
    expect(q.text).toBe('SELECT * FROM users WHERE name = ? AND age > ? AND active = ?');
    expect(q.params).toEqual([evil, 30, 1]);
  });

  it('splices nested fragments, lists and checked identifiers', () => {
    const where = sql`status = ${'open'}`;
    const q = sql`SELECT * FROM ${sql.id('orders')} WHERE ${where} AND id IN (${sql.list([1, 2, 3])})`;
    expect(q.text).toBe('SELECT * FROM "orders" WHERE status = ? AND id IN (?, ?, ?)');
    expect(q.params).toEqual(['open', 1, 2, 3]);
    expect(() => sql.id('orders; DROP TABLE x')).toThrow(/plain identifier/);
    expect(() => sql.list([])).toThrow();
  });

  it('refuses values that would be ambiguous', () => {
    expect(() => sql`SELECT ${undefined}`).toThrow(/null/);
    expect(() => sql`SELECT ${{ a: 1 }}`).toThrow(/JSON/);
    expect(sql`SELECT ${new Date('2026-12-01T00:00:00Z')}`.params).toEqual(['2026-12-01T00:00:00.000Z']);
  });
});

describe('sqlite on node:sqlite', () => {
  it('stores and reads rows, and never runs a value as SQL', async () => {
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL)' }]);
    const evil = "Robert'); DROP TABLE users; --";
    const { lastInsertRowid } = await db.run(sql`INSERT INTO users (name) VALUES (${evil})`);
    expect(Number(lastInsertRowid)).toBe(1);
    expect(await db.get(sql`SELECT name FROM users WHERE id = ${1}`)).toEqual({ name: evil });
    expect(await db.all(sql`SELECT count(*) AS n FROM users`)).toEqual([{ n: 1 }]);
    // A plain string is refused: queries must be sql`` so values are parameters.
    await expect(db.all('SELECT 1' as never)).rejects.toThrow(/sql`/);
    db.close();
  });

  it('runs each migration once, in order, and rolls back a failing one', async () => {
    const db = sqlite({ file: ':memory:' });
    const first = [
      { id: '001-a', sql: 'CREATE TABLE a (x)' },
      { id: '002-b', sql: 'CREATE TABLE b (y)' },
    ];
    expect(await db.migrate(first)).toEqual(['001-a', '002-b']);
    expect(await db.migrate(first)).toEqual([]);
    await expect(db.migrate([...first, { id: '003-bad', sql: 'CREATE TABLE c (z); THIS IS NOT SQL' }])).rejects.toThrow();
    const tables = (await db.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`)).map((t) => t.name);
    expect(tables).not.toContain('c');
    expect((await db.all(sql`SELECT id FROM pexis_migrations`)).map((r) => r.id)).toEqual(['001-a', '002-b']);
    await expect(db.migrate([{ id: 'x', sql: '' }, { id: 'x', sql: '' }])).rejects.toThrow(/Two migrations/);
    db.close();
  });

  it('applies each migration once when several processes start on one file together', async () => {
    // Separate processes, as servers would be: node:sqlite connections in one
    // process wait for each other's locks by blocking the thread they share.
    const file = join(mkdtempSync(join(tmpdir(), 'pexis-race-')), 'race.db');
    const migrations = [
      { id: '001-race', sql: 'CREATE TABLE race (n INTEGER NOT NULL)' },
      // Slow enough that the other processes arrive while it runs.
      { id: '002-race', sql: 'INSERT INTO race (n) WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 300000) SELECT x FROM c' },
      { id: '003-race', sql: 'INSERT INTO race (n) VALUES (-1)' },
    ];
    const driver = pathToFileURL(fileURLToPath(new URL('../dist/node.js', import.meta.url))).href;
    const script = `const { sqlite } = await import(${JSON.stringify(driver)});
      const db = sqlite({ file: ${JSON.stringify(file)} });
      console.log(JSON.stringify(await db.migrate(${JSON.stringify(migrations)})));`;
    const runs = await Promise.all(
      Array.from({ length: 4 }, () =>
        new Promise<string[]>((resolve, reject) =>
          execFile(process.execPath, ['--input-type=module', '-e', script], (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(JSON.parse(stdout) as string[]))),
        ),
      ),
    );
    expect(runs.flat().sort()).toEqual(['001-race', '002-race', '003-race']);
    const db = sqlite({ file });
    expect(await db.get(sql`SELECT count(*) AS rows, min(n) AS low FROM race`)).toEqual({ rows: 300001, low: -1 });
    db.close();
  });

  it('tries turning on WAL again while another process holds the file, and gives up only after the wait', () => {
    const busy = Object.assign(new Error('database is locked'), { errcode: 5 });
    const ran: string[] = [];
    let refusals = 2;
    singleConnectionDriver({
      all: () => [],
      run: () => ({ changes: 0 }),
      exec: (text) => {
        ran.push(text);
        if (text.includes('journal_mode') && refusals-- > 0) throw busy;
      },
      close: () => {},
    });
    expect(ran).toEqual(['PRAGMA busy_timeout = 5000', 'PRAGMA journal_mode = WAL', 'PRAGMA journal_mode = WAL', 'PRAGMA journal_mode = WAL', 'PRAGMA foreign_keys = ON']);
    // Other errors are not retried, and a lock that outlasts the wait is reported.
    const other = new Error('no such table');
    let tries = 0;
    expect(() => retryWhileBusy(() => { tries++; throw other; }, 1000, () => {})).toThrow(other);
    expect(tries).toBe(1);
    expect(() => retryWhileBusy(() => { throw busy; }, 0, () => {})).toThrow('database is locked');
  });

  it('commits, rolls back, and nests transactions with savepoints', async () => {
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT)' }]);
    await db.transaction(async (tx) => {
      await tx.run(sql`INSERT INTO t VALUES (${'kept'})`);
    });
    await expect(
      db.transaction(async (tx) => {
        await tx.run(sql`INSERT INTO t VALUES (${'dropped'})`);
        throw new Error('fail');
      }),
    ).rejects.toThrow('fail');
    await db.transaction(async (tx) => {
      await tx.run(sql`INSERT INTO t VALUES (${'outer'})`);
      await tx
        .transaction(async (inner) => {
          await inner.run(sql`INSERT INTO t VALUES (${'inner'})`);
          throw new Error('inner fails');
        })
        .catch(() => {});
    });
    expect((await db.all<{ v: string }>(sql`SELECT v FROM t ORDER BY rowid`)).map((r) => r.v)).toEqual(['kept', 'outer']);
    db.close();
  });

  it('keeps another request’s write when a concurrent transaction rolls back', async () => {
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT)' }]);
    let midway!: () => void;
    const reached = new Promise<void>((r) => (midway = r));
    const a = db
      .transaction(async (tx) => {
        await tx.run(sql`INSERT INTO t VALUES (${'a'})`);
        midway();
        await new Promise((r) => setTimeout(r, 20));
        throw new Error('a rolls back');
      })
      .catch(() => {});
    await reached;
    // Request B writes while A's transaction is open and waiting.
    const b = db.run(sql`INSERT INTO t VALUES (${'b'})`);
    await Promise.all([a, b]);
    expect((await db.all<{ v: string }>(sql`SELECT v FROM t`)).map((r) => r.v)).toEqual(['b']);
    db.close();
  });
});

describe('concurrency on one connection', () => {
  it('runs two transactions that start together one after the other', async () => {
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT)' }]);
    const write = (v: string) => db.transaction(async (tx) => {
      await tx.run(sql`INSERT INTO t VALUES (${v})`);
      await new Promise((r) => setTimeout(r, 5));
    });
    await Promise.all([write('a'), write('b'), write('c')]);
    expect((await db.all<{ v: string }>(sql`SELECT v FROM t ORDER BY v`)).map((r) => r.v)).toEqual(['a', 'b', 'c']);
    db.close();
  });

  it('keeps a write issued just before another request’s transaction rolls back', async () => {
    const db = sqlite({ file: ':memory:' });
    await db.migrate([{ id: '001', sql: 'CREATE TABLE t (v TEXT)' }]);
    const plain = db.run(sql`INSERT INTO t VALUES (${'kept'})`);
    const failing = db
      .transaction(async (tx) => {
        await tx.run(sql`INSERT INTO t VALUES (${'dropped'})`);
        throw new Error('roll back');
      })
      .catch(() => {});
    expect((await plain).changes).toBe(1);
    await failing;
    expect((await db.all<{ v: string }>(sql`SELECT v FROM t`)).map((r) => r.v)).toEqual(['kept']);
    db.close();
  });
});

describe('persistent sessions and the data plugin', () => {
  it('keeps sessions across restarts in the same database file', async () => {
    const file = join(dir, 'sessions.sqlite');
    const login = defineAction({ name: 'login', title: 'Log in', description: 'Signs in.', risk: 'write', public: true, input: { id: field.text({ label: 'Id' }) }, run: ({ id }, ctx) => (ctx.session.signIn({ id }), { message: 'in' }) });
    const who = definePage({ path: '/', head: { title: 'Who', description: 'Who.' }, render: ({ ctx }) => <p>{ctx.user?.id ?? 'nobody'}</p> });
    const boot = () => {
      const db = sqlite({ file });
      return { db, app: createApp({ origin: 'https://example.com', pages: [who], actions: [login], plugins: [sessions({ store: sessionStore(db) })] }) };
    };
    const first = boot();
    const res = await first.app.fetch(new Request('https://example.com/actions/login', { method: 'POST', body: new URLSearchParams({ id: 'ada' }), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    const cookie = res.headers.getSetCookie()[0]!.split(';')[0]!;
    first.db.close();
    // A new process: the same database, a fresh app.
    const second = boot();
    expect(await (await second.app.fetch(new Request('https://example.com/', { headers: { cookie } }))).text()).toContain('<p>ada</p>');
    const stored = await second.db.all<{ key: string }>(sql`SELECT key FROM pexis_sessions`);
    expect(stored).toHaveLength(1);
    expect(cookie).not.toContain(stored[0]!.key);
    second.db.close();
  });

  it('puts the database on ctx.db, runs migrations first, and shows tables in the admin', async () => {
    const db = sqlite({ file: ':memory:' });
    const dishes = definePage({
      path: '/',
      head: { title: 'Dishes', description: 'Dishes.' },
      load: async ({ db }) => db.all<{ name: string }>(sql`SELECT name FROM dishes ORDER BY name`),
      render: ({ data: rows }) => <ul>{rows.map((r) => <li>{r.name}</li>)}</ul>,
    });
    const app = createApp({
      origin: 'https://example.com',
      pages: [dishes],
      plugins: [
        data({ db, migrations: [{ id: '001', sql: "CREATE TABLE dishes (name TEXT); INSERT INTO dishes VALUES ('soup'), ('cod');" }] }),
        admin({ password: 'correct-horse-battery' }),
      ],
    });
    expect(await (await app.fetch(new Request('https://example.com/'))).text()).toContain('<ul><li>cod</li><li>soup</li></ul>');
    const panel = await (await app.fetch(new Request('https://example.com/pexis/admin/data', { headers: { authorization: `Basic ${btoa('a:correct-horse-battery')}` } }))).text();
    expect(panel).toContain('<code>dishes</code></td><td>2</td>');
    db.close();
  });
});

describe('shared rate-limit store', () => {
  it('counts across servers sharing one database file', async () => {
    const file = join(dir, 'limits.sqlite');
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Says pong.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
    const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Home</p> });
    // Two servers, each with its own connection to the same file.
    const servers = [sqlite({ file }), sqlite({ file })].map((db) => ({
      db,
      app: createApp({ origin: 'https://example.com', pages: [home], actions: [ping], security: { rateLimit: { actions: { limit: 3, windowSeconds: 60 }, store: rateLimitStore(db) } } }),
    }));
    const call = (i: number) =>
      servers[i % 2]!.app.fetch(new Request('https://example.com/actions/ping', { method: 'POST', body: '', headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }), { clientAddress: '203.0.113.7' });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await call(i)).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    for (const s of servers) s.db.close();
  });

  it('never loses a count under concurrent hits', async () => {
    const db = sqlite({ file: ':memory:' });
    const store = rateLimitStore(db);
    const results = await Promise.all(Array.from({ length: 50 }, () => store.hit('k', 60_000)));
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect((await store.get('k'))?.count).toBe(50);
    expect(await store.get('other')).toBeNull();
    db.close();
  });
});

describe('migration failures', () => {
  it('are retried on the next request instead of failing until a restart', async () => {
    const db = sqlite({ file: ':memory:' });
    let attempts = 0;
    const flaky = { ...db, migrate: async (m: Parameters<typeof db.migrate>[0]) => (++attempts === 1 ? Promise.reject(new Error('database busy')) : db.migrate(m)) };
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>ok</p> });
    const app = createApp({ origin: 'https://example.com', pages: [page], plugins: [data({ db: flaky, migrations: [] })] });
    const quiet = console.error;
    console.error = () => {};
    try {
      expect((await app.fetch(new Request('https://example.com/'))).status).toBe(500);
    } finally {
      console.error = quiet;
    }
    expect((await app.fetch(new Request('https://example.com/'))).status).toBe(200);
    db.close();
  });
});

describe('approvalStore', () => {
  const book = () => {
    const booked: unknown[] = [];
    const action = defineAction({
      name: 'book',
      title: 'Book',
      description: 'Books a table.',
      risk: 'write',
      confirm: true,
      public: true,
      input: { guests: field.integer({ label: 'Guests', min: 1 }) },
      run: (input) => {
        booked.push(input);
        return { message: `Booked for ${input.guests}.` };
      },
    });
    return { action, booked };
  };

  it('lets one server stage a request and another approve it, once', async () => {
    const file = join(dir, 'approvals.db');
    const servers = [0, 1].map(() => {
      const db = sqlite({ file });
      const { action, booked } = book();
      return { db, booked, app: createApp({ origin: 'https://example.com', actions: [action], plugins: [approvals({ store: approvalStore(db) })] }) };
    });
    const staged = await servers[0]!.app.fetch(
      new Request('https://example.com/pexis/approvals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'book', input: { guests: 3 } }) }),
    );
    const url = (await staged.json()).approval.url as string;
    const decide = (i: number) =>
      servers[i]!.app.fetch(
        new Request(url, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://example.com', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
          body: 'decision=approve',
        }),
      );
    // Two clicks on two servers at once: only one runs the action.
    await Promise.all([decide(1), decide(0)]);
    expect(servers[0]!.booked.length + servers[1]!.booked.length).toBe(1);
    const status = await (await servers[0]!.app.fetch(new Request(url, { headers: { accept: 'application/json' } }))).json();
    expect(status.approval).toMatchObject({ action: 'book', status: 'done', message: 'Booked for 3.' });

    const stored = await servers[0]!.db.all(sql`SELECT * FROM pexis_approvals`);
    expect(stored).toHaveLength(1);
    // Only the hash of the link's secret is kept, and the values are gone once decided.
    expect(stored[0]!.id_hash).not.toBe(url.split('/').pop());
    expect(stored[0]!.input).toBe('{}');
    expect(await approvalStore(servers[1]!.db).recent(5)).toEqual([{ action: 'book', status: 'done', createdAt: expect.any(Number), expiresAt: expect.any(Number), decidedAt: expect.any(Number) }]);
    for (const s of servers) s.db.close();
  });

  it('does not change an expired request', async () => {
    const db = sqlite({ file: ':memory:' });
    const store = approvalStore(db);
    const base = { action: 'book', input: { guests: 2 }, userId: null, createdAt: Date.now(), decidedAt: null, message: null };
    await store.create({ ...base, key: 'old', status: 'pending', expiresAt: Date.now() - 1 });
    await store.create({ ...base, key: 'new', status: 'pending', expiresAt: Date.now() + 60_000 });
    expect(await store.update('old', 'pending', { status: 'running' })).toBe(false);
    expect(await store.update('new', 'pending', { status: 'running', decidedAt: 1 })).toBe(true);
    expect(await store.update('new', 'pending', { status: 'running' })).toBe(false);
    expect(await store.update('new', 'running', { status: 'done', message: 'ok', clearInput: true })).toBe(true);
    expect(await store.get('new')).toMatchObject({ status: 'done', message: 'ok', input: {}, decidedAt: 1 });
    db.close();
  });
});

describe('usageStore', () => {
  it('lets several servers spend one daily token budget', async () => {
    const file = join(dir, 'usage.db');
    // A different prompt each call, so no reply comes from the cache, and of one length, so each costs the same tokens.
    let call = 0;
    const page = definePage({
      path: '/',
      head: { title: 'Home', description: 'Home page.' },
      load: async (ctx) => (await ctx.ai.answer({ task: 'greeting', ask: { system: 'Greet.', prompt: `Say hello ${call++}.`, parse: (t) => t }, fallback: () => 'Hello.' })).source,
      render: ({ data }) => <p>{data}</p>,
    });
    const servers = [0, 1].map(() => {
      const db = sqlite({ file });
      const small = scriptedModel(['Hi!', 'Hi!', 'Hi!']);
      return { db, small, app: createApp({ origin: 'https://example.com', pages: [page], plugins: [data({ db }), models({ small, tokensPerDay: 10, store: usageStore(db) })] }) };
    });
    const sources: string[] = [];
    for (const i of [0, 1, 0]) sources.push((await (await servers[i]!.app.fetch(new Request('https://example.com/'))).text()).match(/<p>(\w+)<\/p>/)![1]!);
    // Each call uses 6 tokens: the first fits, the second takes the day over 10, the third is refused.
    expect(sources).toEqual(['model', 'model', 'fallback']);
    const store = usageStore(servers[1]!.db);
    expect(await store.tokensOn(new Date().toISOString().slice(0, 10))).toBe(12);
    const recent = await store.recent(10);
    expect(recent.map((r) => r.kind)).toEqual(['answer', 'answer', 'call', 'answer', 'call']);
    expect(recent[2]).toMatchObject({ kind: 'call', task: 'greeting', provider: 'scripted', model: 'scripted', outcome: 'accepted' });
    expect(JSON.stringify(recent)).not.toContain('hello');
    for (const s of servers) s.db.close();
  });

  it('keeps prompt-cache tokens and server tools, and counts the cache in the day’s tokens', async () => {
    const db = sqlite({ file: join(dir, 'usage-cache.db') });
    const store = usageStore(db);
    const at = Date.now();
    const searched = { kind: 'call' as const, at, task: 'listings', provider: 'p', model: 'm', outcome: 'accepted' as const, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 20, serverToolCalls: 3, durationMs: 7 };
    const plain = { kind: 'call' as const, at: at + 1, task: 'listings', provider: 'p', model: 'm', outcome: 'refused' as const, inputTokens: 1, outputTokens: 0, durationMs: 2 };
    await store.record(searched);
    await store.record(plain);
    expect(await store.tokensOn(new Date(at).toISOString().slice(0, 10))).toBe(136);
    expect(await store.recent(2)).toEqual([plain, searched]);
    db.close();
  });
});

describe('auditStore', () => {
  it('records staff changes made on one server for the admin on another, without values', async () => {
    const file = join(dir, 'audit.db');
    const note = 'card ending 4242';
    const edit = staffAction({
      name: 'edit_note',
      title: 'Edit note',
      description: 'Changes a booking’s note.',
      risk: 'write',
      input: { booking: field.integer({ label: 'Booking' }), note: field.text({ label: 'Note' }) },
      record: (input) => `booking:${input.booking}`,
      run: () => ({ message: 'Saved.' }),
    });
    const login = defineAction({ name: 'login', title: 'Log in', description: 'Signs in a test user.', risk: 'write', public: true, input: {}, run: (_i, ctx) => (ctx.session.signIn({ id: 'test:ada' }), { message: 'in' }) });
    const servers = [0, 1].map(() => {
      const db = sqlite({ file });
      const app = createApp({
        origin: 'https://example.com',
        actions: [login, edit],
        plugins: [
          data({ db }),
          sessions({ store: sessionStore(db) }),
          auth({ providers: [oidc({ id: 'test', name: 'Test ID', clientId: 'client', clientSecret: 'test-secret', issuer: 'https://id.example' })] }),
          admin({ password: 'correct horse battery', staff: 'test:ada', audit: auditStore(db) }),
        ],
      });
      return { db, app };
    });
    const browser = { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' };
    const signedIn = await servers[0]!.app.fetch(new Request('https://example.com/actions/login', { method: 'POST', headers: browser, body: '' }));
    const cookie = signedIn.headers.get('set-cookie')!.split(';')[0]!;
    const res = await servers[0]!.app.fetch(new Request('https://example.com/actions/edit_note', { method: 'POST', headers: { ...browser, cookie }, body: new URLSearchParams({ booking: '7', note }) }));
    expect(res.status).toBe(200);

    const page = await (await servers[1]!.app.fetch(new Request('https://example.com/pexis/admin/audit', { headers: { authorization: `Basic ${btoa('admin:correct horse battery')}` } }))).text();
    expect(page).toContain('<code>booking:7</code>');
    expect(page).not.toContain('4242');
    const entries = await auditStore(servers[1]!.db).recent(10);
    expect(entries).toEqual([{ id: expect.any(String), at: expect.any(Number), actor: 'test:ada', action: 'edit_note', record: 'booking:7', fields: ['booking', 'note'], outcome: 'done' }]);
    const rows = await servers[1]!.db.all(sql`SELECT * FROM pexis_audit`);
    expect(JSON.stringify(rows)).not.toContain(note);
    for (const s of servers) s.db.close();
  });

  it('sets an outcome once', async () => {
    const db = sqlite({ file: join(dir, 'audit-once.db') });
    const store = auditStore(db);
    const id = await store.begin({ at: 1, actor: 'test:ada', action: 'delete_booking', record: null, fields: [] });
    expect((await store.recent(1))[0]).toMatchObject({ id, outcome: 'started', record: null });
    await store.finish(id, 'done');
    await store.finish(id, 'failed');
    expect((await store.recent(1))[0]!.outcome).toBe('done');
    db.close();
  });
});
