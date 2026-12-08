import { createApp, defineAction, definePage, definePlugin, field, renderToString, type Context, type PluginApi } from '@pexis/core';
import { sessions } from '@pexis/sessions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { backoffMs, defineJob, jobs, memoryJobStore, type JobsOptions } from '../src/index.js';
import { checkJobStore } from './store-contract.js';

const ORIGIN = 'https://shop.example';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Seen = { user: unknown; agent: Context['agent']; input: unknown; attempt: number };

function makeApp(opts: { memory?: boolean; fail?: (attempt: number) => Error | null; slow?: boolean; loadUser?: JobsOptions['loadUser'] } = {}) {
  const seen: Seen[] = [];
  const results: unknown[] = [];
  const peopleOnly = defineAction({ name: 'people_only', title: 'People only', description: 'Only people.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'ok' }) });
  const sendReceipt = defineJob({
    name: 'send_receipt',
    input: { booking: field.text({ label: 'Booking' }), guests: field.integer({ label: 'Guests', min: 1, max: 8 }) },
    attempts: 2,
    async run(ctx, input, run) {
      seen.push({ user: (ctx as Context & { user?: unknown }).user ?? null, agent: ctx.agent, input, attempt: run.attempt });
      results.push(await ctx.call(peopleOnly, {}));
      if (opts.slow) await new Promise((resolve) => setTimeout(resolve, 2_000));
      const error = opts.fail?.(run.attempt);
      if (error) throw error;
    },
    timeoutSeconds: opts.slow ? 0.05 : 60,
  });
  const nightly = defineJob({
    name: 'nightly',
    input: { note: field.text({ label: 'Note', optional: true }) },
    everySeconds: 3600,
    run(ctx, input, run) {
      seen.push({ user: (ctx as Context & { user?: unknown }).user ?? null, agent: ctx.agent, input, attempt: run.attempt });
    },
  });
  const login = defineAction({
    name: 'login',
    title: 'Log in',
    description: 'Signs in a test user.',
    risk: 'write',
    public: true,
    input: { id: field.text({ label: 'Id' }) },
    run: ({ id }, ctx) => {
      ctx.session.signIn({ id, name: 'Ada' });
      return { message: 'in' };
    },
  });
  const book = defineAction({
    name: 'book',
    title: 'Book',
    description: 'Books, and sends the receipt later.',
    risk: 'write',
    public: true,
    input: { booking: field.text({ label: 'Booking' }), guests: field.text({ label: 'Guests' }) },
    async run(input, ctx) {
      const queued = await ctx.enqueue(sendReceipt, { booking: input.booking, guests: Number(input.guests) }, { key: input.booking });
      return { message: queued.added ? 'queued' : 'already queued' };
    },
  });
  const page = definePage({
    path: '/',
    head: { title: 'Home', description: 'Home.' },
    async render({ ctx }) {
      try {
        await ctx.enqueue(sendReceipt, { booking: 'AST-9', guests: 2 });
        return <p>queued</p>;
      } catch (error) {
        return <p>{(error as Error).message}</p>;
      }
    },
  });
  let api!: PluginApi;
  const peek = definePlugin({ name: 'peek', setup: (a) => void (api = a) });
  const store = memoryJobStore();
  const app = createApp({ origin: ORIGIN, pages: [page], actions: [login, book, peopleOnly], plugins: [sessions(), jobs({ jobs: [sendReceipt, nightly], ...(opts.memory ? {} : { store }), ...(opts.loadUser ? { loadUser: opts.loadUser } : {}) }), peek] });
  return { app, seen, results, store, api: () => api, sendReceipt };
}

const post = (app: ReturnType<typeof makeApp>['app'], action: string, body: Record<string, string>, cookie = '') =>
  app.fetch(
    new Request(`${ORIGIN}/actions/${action}`, {
      method: 'POST',
      body: new URLSearchParams(body),
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    }),
  );

async function signedIn(app: ReturnType<typeof makeApp>['app']): Promise<string> {
  const res = await post(app, 'login', { id: 'ada' });
  return res.headers.getSetCookie()[0]!.split(';')[0]!;
}

describe('a job store', () => {
  it('in memory, keeps the store contract', async () => {
    await checkJobStore(memoryJobStore());
  });
});

describe('defineJob', () => {
  const run = () => {};
  it('refuses names, fields and settings it cannot run', () => {
    expect(() => defineJob({ name: 'Send', input: {}, run })).toThrow(/must start with a lowercase letter/);
    expect(() => defineJob({ name: 'x', input: { photo: field.file({ label: 'Photo', accept: ['image/png'], maxBytes: 1000 }) }, run })).toThrow(/is a file/);
    expect(() => defineJob({ name: 'x', input: { pick: field.choice({ label: 'Pick', options: () => [] }) }, run })).toThrow(/loads its options/);
    // Options a list's rows load per request are refused too.
    expect(() => defineJob({ name: 'x', input: { rows: field.list({ label: 'Rows', itemLabel: 'Row', fields: { pick: field.choice({ label: 'Pick', options: () => [] }) } }) }, run })).toThrow(/loads its options/);
    expect(() => defineJob({ name: 'x', input: {}, attempts: 0, run })).toThrow(/attempts/);
    expect(() => defineJob({ name: 'x', input: {}, timeoutSeconds: 0, run })).toThrow(/timeoutSeconds/);
    expect(() => defineJob({ name: 'x', input: {}, everySeconds: 30, run })).toThrow(/60 or more/);
    expect(() => defineJob({ name: 'x', input: { to: field.text({ label: 'To' }) }, everySeconds: 60, run })).toThrow(/must all be optional/);
  });

  it('fills in the defaults', () => {
    expect(defineJob({ name: 'x', input: {}, run })).toMatchObject({ attempts: 5, timeoutSeconds: 60, everySeconds: null });
  });

  it('spaces attempts 30 seconds apart, doubling, up to an hour', () => {
    expect([1, 2, 3, 4, 8, 20].map(backoffMs)).toEqual([30_000, 60_000, 120_000, 240_000, 3_600_000, 3_600_000]);
  });
});

describe('starting a job at once', () => {
  const postWith = (app: ReturnType<typeof makeApp>['app'], body: Record<string, string>, waitUntil?: (work: Promise<unknown>) => void) =>
    app.fetch(
      new Request(`${ORIGIN}/actions/book`, { method: 'POST', body: new URLSearchParams(body), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }),
      waitUntil ? { waitUntil } : {},
    );

  it('runs a job right after the response, where the host keeps running', async () => {
    const { app, seen } = makeApp();
    const kept: Promise<unknown>[] = [];
    const res = await postWith(app, { booking: 'AST-1', guests: '2' }, (work) => void kept.push(work));
    expect(await res.json()).toMatchObject({ ok: true, message: 'queued' });
    expect(kept).toHaveLength(1);
    await Promise.all(kept);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ input: { booking: 'AST-1', guests: 2 }, attempt: 1 });
    // Nothing is left for the next tick.
    await app.tick();
    expect(seen).toHaveLength(1);
  });

  it('runs jobs enqueued while a wake is running too', async () => {
    const { app, seen } = makeApp();
    const kept: Promise<unknown>[] = [];
    const keep = (work: Promise<unknown>) => void kept.push(work);
    await Promise.all([postWith(app, { booking: 'AST-1', guests: '2' }, keep), postWith(app, { booking: 'AST-2', guests: '2' }, keep)]);
    await Promise.all(kept);
    expect(seen.map((s) => (s.input as { booking: string }).booking).sort()).toEqual(['AST-1', 'AST-2']);
  });

  it('leaves the job to the tick where the host stops after the response, or nothing was added', async () => {
    const { app, seen } = makeApp();
    await postWith(app, { booking: 'AST-1', guests: '2' });
    expect(seen).toEqual([]);
    const kept: Promise<unknown>[] = [];
    // The same key again adds nothing, so there is nothing to start.
    await postWith(app, { booking: 'AST-1', guests: '2' }, (work) => void kept.push(work));
    expect(kept).toEqual([]);
    await app.tick();
    expect(seen).toHaveLength(1);
  });
});

describe('jobs', () => {
  it('runs a job on the next tick, acting for the person who enqueued it', async () => {
    const { app, seen, results, store } = makeApp();
    const cookie = await signedIn(app);
    const res = await post(app, 'book', { booking: 'AST-1', guests: '2' }, cookie);
    expect(await res.json()).toMatchObject({ ok: true, message: 'queued' });
    expect(seen).toEqual([]);

    await app.tick();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ user: { id: 'ada', name: 'Ada' }, input: { booking: 'AST-1', guests: 2 }, attempt: 1 });
    expect(seen[0]!.agent).toMatchObject({ user: { id: 'ada' }, clientId: 'job:send_receipt', scopes: ['actions:write'] });
    // The core treats the job as an agent: people-only actions are refused.
    expect(results[0]).toMatchObject({ ok: false, outcome: 'refused' });

    const { failures, counts } = await store.summary(5);
    expect(counts).toEqual({ pending: 0, running: 0, done: 1, failed: 0 });
    expect(failures).toEqual([]);
    // Ran once: the next tick finds nothing due.
    await app.tick();
    expect(seen).toHaveLength(1);
  });

  it('adds a job with the same key once', async () => {
    const { app } = makeApp();
    const cookie = await signedIn(app);
    expect(await (await post(app, 'book', { booking: 'AST-1', guests: '2' }, cookie)).json()).toMatchObject({ message: 'queued' });
    expect(await (await post(app, 'book', { booking: 'AST-1', guests: '2' }, cookie)).json()).toMatchObject({ message: 'already queued' });
  });

  it('acts for no one when enqueued by a visitor who is not signed in', async () => {
    const { app, seen } = makeApp();
    await post(app, 'book', { booking: 'AST-1', guests: '2' });
    await app.tick();
    expect(seen[0]).toMatchObject({ user: null, agent: undefined });
  });

  it('refuses to enqueue from a page load, or with input that does not fit, naming fields and never values', async () => {
    const { app } = makeApp();
    expect(await (await app.fetch(new Request(`${ORIGIN}/`))).text()).toContain('a GET request cannot enqueue a job');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post(app, 'book', { booking: 'AST-secret-value', guests: '99' });
    expect(res.status).toBe(500);
    const logged = vi.mocked(console.error).mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('guests');
    expect(logged).not.toContain('AST-secret-value');
  });

  it('keeps values in a list’s rows out of stored errors too, keeping only the error’s name', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pack = defineJob({
      name: 'pack',
      input: { lines: field.list({ label: 'Lines', itemLabel: 'Line', fields: { sku: field.text({ label: 'SKU' }) } }) },
      attempts: 1,
      run: (_ctx, input) => {
        throw new Error(`no stock for ${input.lines[1]!.sku}`);
      },
    });
    const order = defineAction({
      name: 'order',
      title: 'Order',
      description: 'Orders.',
      risk: 'write',
      public: true,
      input: {},
      run: async (_input, ctx) => {
        await ctx.enqueue(pack, { lines: [{ sku: 'TEA-001' }, { sku: 'CAKE-042' }] });
        return { message: 'queued' };
      },
    });
    const store = memoryJobStore();
    const app = createApp({ origin: ORIGIN, actions: [order], plugins: [sessions(), jobs({ jobs: [pack], store })] });
    await post(app, 'order', {});
    await app.tick();
    const summary = await store.summary(5);
    expect(summary.failures[0]).toMatchObject({ name: 'pack', error: 'Error in job pack (attempt 1)' });
  });

  it('retries with backoff, then gives up, keeping errors without the input values', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_800_000_000_000);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, seen, store } = makeApp({ fail: (attempt) => new Error(`could not send AST-1234 (try ${attempt})`) });
    await post(app, 'book', { booking: 'AST-1234', guests: '2' });

    await app.tick();
    expect(seen).toHaveLength(1);
    let summary = await store.summary(5);
    expect(summary.counts.pending).toBe(1);
    // Not due again until the backoff has passed.
    vi.setSystemTime(1_800_000_000_000 + 29_000);
    await app.tick();
    expect(seen).toHaveLength(1);
    vi.setSystemTime(1_800_000_000_000 + 31_000);
    await app.tick();
    expect(seen.map((s) => s.attempt)).toEqual([1, 2]);

    summary = await store.summary(5);
    expect(summary.counts.failed).toBe(1);
    expect(summary.failures[0]).toMatchObject({ name: 'send_receipt', attempts: 2, error: 'Error in job send_receipt (attempt 2)' });
    const logged = error.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('Job "send_receipt"');
    expect(logged).not.toContain('AST-1234');
  });

  it('keeps and logs no part of an error’s message, so values in any form stay out', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const secret = 'not-a-real-key-9f8e7d6c';
    const email = 'Ada.Lovelace+vip@Example.com';
    const failing = {
      // V8 quotes the start of text it cannot parse.
      parse: (s: string) => JSON.parse(s),
      encoded: (s: string) => {
        throw new Error(`HTTP 404 from https://crm.example/find?email=${encodeURIComponent(s)}`);
      },
      lowered: (s: string) => {
        throw new Error(`No customer ${s.toLowerCase()}`);
      },
      named: (s: string) => {
        throw Object.assign(new Error('x'), { name: s });
      },
    };
    const defs = Object.entries(failing).map(([name, fn]) => defineJob({ name, attempts: 1, input: { value: field.text({ label: 'Value' }) }, run: (_ctx, input) => void fn(input.value) }));
    const go = defineAction({
      name: 'go',
      title: 'Go',
      description: 'Queues the jobs.',
      risk: 'write',
      public: true,
      input: {},
      async run(_input, ctx) {
        for (const d of defs) await ctx.enqueue(d, { value: d.name === 'parse' ? secret : email });
        return { message: 'queued' };
      },
    });
    let api!: PluginApi;
    const store = memoryJobStore();
    const app = createApp({ origin: ORIGIN, actions: [go], plugins: [sessions(), jobs({ jobs: defs, store }), definePlugin({ name: 'peek', setup: (a) => void (api = a) })] });
    await post(app, 'go', {});
    await app.tick();
    const { failures } = await store.summary(10);
    expect(failures.map((f) => f.error).sort()).toEqual(['Error in job encoded (attempt 1)', 'Error in job lowered (attempt 1)', 'Error in job named (attempt 1)', 'SyntaxError in job parse (attempt 1)']);
    const panel = api.adminPanels().find((p) => p.path === 'jobs')!;
    const shown = await renderToString(await panel.render({} as Context));
    const logged = error.mock.calls.flat().map(String).join(' ');
    for (const text of [logged, shown]) {
      expect(text).toContain('in job parse (attempt 1)');
      expect(text).not.toMatch(/sk_live|lovelace|Lovelace|%40/);
    }
  });

  it('acts for the person as loadUser finds them before each attempt, and stops for one it no longer finds', async () => {
    const people = new Map<string, { id: string; name: string; role?: string } | null>([['ada', { id: 'ada', name: 'Ada', role: 'staff' }]]);
    const { app, seen, store } = makeApp({ loadUser: async (id) => people.get(id) ?? null });
    const cookie = await signedIn(app);
    await post(app, 'book', { booking: 'AST-1', guests: '2' }, cookie);
    await app.tick();
    // The fresh record, not the copy kept from the session when it was enqueued.
    expect(seen[0]).toMatchObject({ user: { id: 'ada', name: 'Ada', role: 'staff' } });
    expect(seen[0]!.agent).toMatchObject({ user: { id: 'ada', role: 'staff' }, clientId: 'job:send_receipt' });

    vi.spyOn(console, 'error').mockImplementation(() => {});
    await post(app, 'book', { booking: 'AST-2', guests: '2' }, cookie);
    people.set('ada', null);
    await app.tick();
    expect(seen).toHaveLength(1);
    const { failures, counts } = await store.summary(5);
    expect(counts).toMatchObject({ done: 1, failed: 1 });
    expect(failures[0]).toMatchObject({ attempts: 1, error: 'Stopped: loadUser did not find the person it acts for.' });
  });

  it('tries again later when loadUser itself fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const { app, seen, store } = makeApp({
      loadUser: (id) => {
        if (++calls === 1) throw new TypeError(`database down while reading ${id}`);
        return { id, name: 'Ada' };
      },
    });
    await post(app, 'book', { booking: 'AST-1', guests: '2' }, await signedIn(app));
    await app.tick();
    expect(seen).toEqual([]);
    const job = (await store.claim(Date.now() + 60_000, { send_receipt: 1 }, 1))[0];
    expect(job).toMatchObject({ attempts: 2, error: 'TypeError in job send_receipt (attempt 1)' });
  });

  it('refuses a loadUser that is not a function', () => {
    expect(() => jobs({ jobs: [], loadUser: 'ada' as never })).toThrow(/loadUser must be a function/);
  });

  it('counts an attempt that runs out of time as failed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, store } = makeApp({ slow: true });
    await post(app, 'book', { booking: 'AST-1', guests: '2' });
    await app.tick();
    const job = (await store.claim(Date.now() + 60_000, { send_receipt: 1 }, 1))[0];
    expect(job).toMatchObject({ attempts: 2, error: 'Timed out after 0.05 seconds.' });
  });

  it('runs scheduled jobs one interval after first seeing them, acting for no one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_800_000_000_000);
    const { app, seen } = makeApp();
    await app.tick();
    expect(seen).toEqual([]);
    vi.setSystemTime(1_800_000_000_000 + 3_600_000);
    await app.tick();
    expect(seen).toEqual([{ user: null, agent: undefined, input: {}, attempt: 1 }]);
    await app.tick();
    expect(seen).toHaveLength(1);
  });

  it('never runs a job for a request from outside', async () => {
    const { app, seen } = makeApp();
    const res = await app.fetch(new Request(`${ORIGIN}/pexis/jobs/run/send_receipt`, { method: 'POST', headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin' } }));
    expect(res.status).toBe(404);
    expect(seen).toEqual([]);
  });

  it('shows counts and failures in the admin, never input values', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(1_800_000_000_000);
    const { app, api } = makeApp({ fail: () => new Error('nope') });
    await post(app, 'book', { booking: 'AST-777', guests: '2' });
    await app.tick();
    vi.setSystemTime(1_800_000_000_000 + 60_000);
    await app.tick();
    const panel = api().adminPanels().find((p) => p.path === 'jobs')!;
    const text = await renderToString(await panel.render({} as Context));
    expect(panel.title).toBe('Background jobs');
    expect(text).toContain('<caption>Jobs that failed after their last attempt</caption>');
    expect(text).toContain('Error in job send_receipt (attempt 2)');
    expect(text).not.toContain('AST-777');
  });

  it('warns that jobs are kept in memory without a store', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    makeApp({ memory: true });
    vi.unstubAllEnvs();
    expect(warn.mock.calls.flat().join(' ')).toMatch(/background jobs/);
  });
});

describe('a job cut off when the server stops', () => {
  function stoppable(attempts: number) {
    const events: string[] = [];
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const fetchListings = defineJob({
      name: 'fetch_listings',
      input: {},
      attempts,
      async run(ctx) {
        started();
        // As a child process or a fetch given ctx.signal would.
        await new Promise<void>((_, reject) => ctx.signal.addEventListener('abort', () => {
          events.push('aborted');
          reject(ctx.signal.reason);
        }));
      },
    });
    const start = defineAction({
      name: 'start',
      title: 'Start',
      description: 'Starts the fetch.',
      risk: 'write',
      public: true,
      input: {},
      run: async (_input, ctx) => ({ message: (await ctx.enqueue(fetchListings, {})).id ?? '' }),
    });
    const store = memoryJobStore();
    const app = createApp({ origin: ORIGIN, actions: [start], plugins: [jobs({ jobs: [fetchListings], store })] });
    return { app, store, events, running };
  }

  it('names the attempt whose lease ran out, not the claim that found it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, store } = stoppable(1);
    const id = ((await (await post(app, 'start', {})).json()) as { message: string }).message;
    // A server that died during its attempt without a signal: a claim, then nothing.
    await store.claim(Date.now(), { fetch_listings: 1 }, 10);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await app.tick();
    expect(await store.get(id)).toMatchObject({ status: 'failed', attempts: 2 });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0]![0])).toMatch(/failed on attempt 1 of 1, and will not be tried again: Stopped: the last attempt did not finish before its lease ran out/);
  });

  it('aborts ctx.signal, and records the attempt so the job runs again at once', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, store, events, running } = stoppable(3);
    const id = ((await (await post(app, 'start', {})).json()) as { message: string }).message;
    const tick = app.tick();
    await running;
    expect((await store.get(id))!.status).toBe('running');
    await app.stop();
    expect(events).toEqual(['aborted']);
    const job = (await store.get(id))!;
    expect(job).toMatchObject({ status: 'pending', attempts: 1, lockedUntil: null, error: 'Interrupted: the server stopped during attempt 1.' });
    expect(job.runAt).toBeLessThanOrEqual(Date.now());
    expect(log).toHaveBeenCalledWith('[pexis] reload interrupted job fetch_listings (attempt 1 of 3; it runs again when the server is back)');
    await tick;
    // The attempt's own end is not recorded over the stop's, nor logged as a failure.
    expect((await store.get(id))!.status).toBe('pending');
    expect(error).not.toHaveBeenCalled();
    // A stopping server claims nothing more.
    await app.tick();
    expect((await store.get(id))!.status).toBe('pending');
  });

  it('fails a job cut off on its last attempt, saying why, and says "Stopping" in production', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    try {
      const { app, store, running } = stoppable(1);
      const id = ((await (await post(app, 'start', {})).json()) as { message: string }).message;
      void app.tick();
      await running;
      await app.stop();
      expect(await store.get(id)).toMatchObject({ status: 'failed', error: 'Stopped: the server stopped during the last attempt (1).' });
      expect(log).toHaveBeenCalledWith('[pexis] Stopping interrupted job fetch_listings (attempt 1 of 1, the last: it will not run again)');
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
