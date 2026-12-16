import { scriptedModel, type Model } from '@pexis/ai';
import { createApp, defineAction, definePage, definePlugin, field, type Context, type Plugin } from '@pexis/core';
// From source, like the other packages' tests, so one Context type is in play.
import { connect } from '../../data/src/connect.js';
import { data, sql } from '../../data/src/index.js';
import { memoryUsageStore, models, text } from '../../models/src/index.js';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { otlpJson, parseTraceparent, sampler, telemetry, tracedDatabase, tracedFetch, tracedUsage, type SpanData } from '../src/index.js';

const ORIGIN = 'https://shop.example';
const dir = mkdtempSync(join(tmpdir(), 'pexis-otel-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const env = { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://collector.invalid:4318', OTEL_SERVICE_NAME: 'shop' };

describe('trace context', () => {
  it('reads a valid traceparent and refuses broken ones', () => {
    expect(parseTraceparent('00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01')).toEqual({ traceId: '4bf92f3577b34da6a3ce929d0e0e4736', spanId: '00f067aa0ba902b7', sampled: true });
    for (const bad of [null, '', 'garbage', '00-00000000000000000000000000000000-00f067aa0ba902b7-01', '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01', '01-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01']) {
      expect(parseTraceparent(bad)).toBeNull();
    }
  });

  it('samples by the standard variables, following the parent', () => {
    expect(sampler({})('a'.repeat(32), null)).toBe(true);
    expect(sampler({ OTEL_TRACES_SAMPLER: 'always_off' })('a'.repeat(32), null)).toBe(false);
    expect(sampler({})('a'.repeat(32), false)).toBe(false);
    const half = sampler({ OTEL_TRACES_SAMPLER: 'traceidratio', OTEL_TRACES_SAMPLER_ARG: '0.5' });
    expect(half('0'.repeat(24) + '00000001', null)).toBe(true);
    expect(half('0'.repeat(24) + 'ffffffff', null)).toBe(false);
  });
});

describe('OTLP/HTTP JSON', () => {
  it('is what a collector expects, and is sent with the configured headers', async () => {
    const received: { headers: Record<string, string | string[] | undefined>; body: any }[] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        received.push({ headers: req.headers, body: JSON.parse(raw) });
        res.writeHead(200).end('{}');
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Hi</p> });
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, OTEL_SERVICE_NAME: 'shop', OTEL_EXPORTER_OTLP_HEADERS: 'x-api-key=abc%20123' }, batchSize: 1 })] });
    await app.fetch(new Request(`${ORIGIN}/`));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    server.close();
    expect(received[0]!.headers['x-api-key']).toBe('abc 123');
    const rs = received[0]!.body.resourceSpans[0];
    expect(rs.resource.attributes).toContainEqual({ key: 'service.name', value: { stringValue: 'shop' } });
    const span = rs.scopeSpans[0].spans[0];
    expect(span).toMatchObject({ name: 'GET /', kind: 2, status: { code: 1 } });
    expect(span.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(span.attributes).toContainEqual({ key: 'http.response.status_code', value: { intValue: '200' } });
    expect(BigInt(span.endTimeUnixNano) >= BigInt(span.startTimeUnixNano)).toBe(true);
  });

  it('encodes numbers and booleans the OTLP way', () => {
    const body = otlpJson('s', [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'x', kind: 1, startNs: 1n, endNs: 2n, attributes: { n: 3, f: 0.5, b: true }, error: true }]) as any;
    expect(body.resourceSpans[0].scopeSpans[0].spans[0].attributes).toEqual([
      { key: 'n', value: { intValue: '3' } },
      { key: 'f', value: { doubleValue: 0.5 } },
      { key: 'b', value: { boolValue: true } },
    ]);
    expect(body.resourceSpans[0].scopeSpans[0].spans[0].status).toEqual({ code: 2 });
  });
});

describe('the plugin', () => {
  it('counts prompt-cache tokens in a model span the OpenTelemetry way', async () => {
    const spans: SpanData[] = [];
    const cached: Model = { provider: 'p', model: 'm', generate: async () => ({ text: 'Tasty.', usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 300, cacheWriteTokens: 20 }, incomplete: false }) };
    const page = definePage({
      path: '/',
      head: { title: 'Home', description: 'Home page.' },
      load: (ctx: Context) => ctx.ai.answer({ task: 'blurb', ask: { system: 'Describe.', prompt: 'Describe.', parse: text({ max: 50 }) }, fallback: () => 'A dish.' }),
      render: ({ data: a }) => <p>{a.value}</p>,
    });
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env, export: async (batch) => void spans.push(...batch), batchSize: 1 }), models({ large: cached, store: tracedUsage(memoryUsageStore()) })] });
    await app.fetch(new Request(`${ORIGIN}/`));
    await vi.waitFor(() => expect(spans.some((s) => s.name.startsWith('chat '))).toBe(true));
    // input_tokens includes cached input; the cache counts are also given apart.
    expect(spans.find((s) => s.name.startsWith('chat '))!.attributes).toMatchObject({
      'gen_ai.usage.input_tokens': 330,
      'gen_ai.usage.output_tokens': 4,
      'gen_ai.usage.cache_read.input_tokens': 300,
      'gen_ai.usage.cache_creation.input_tokens': 20,
    });
  });

  it('traces requests, actions, queries and model calls, without any values', async () => {
    const spans: SpanData[] = [];
    const db = tracedDatabase(await connect(`file:${join(dir, 'a.db')}`));
    const usage = tracedUsage(memoryUsageStore());
    const dish = definePage({
      path: '/menu/:dish',
      head: { title: 'Dish', description: 'A dish.' },
      load: async (ctx: Context) => {
        await ctx.db.all(sql`SELECT ${'secret-param'} AS x`);
        return ctx.ai.answer({ task: 'blurb', ask: { system: 'Describe.', prompt: 'secret-prompt', parse: text({ max: 50 }) }, fallback: () => 'A dish.' });
      },
      render: ({ data: a }) => <p>{a.value}</p>,
      entries: () => [],
    });
    const note = defineAction({ name: 'note', title: 'Note', description: 'Notes.', risk: 'write', public: true, input: { text: field.text({ label: 'Text', max: 50 }) }, run: () => ({ message: 'ok' }) });
    const app = createApp({
      origin: ORIGIN,
      pages: [dish],
      actions: [note],
      plugins: [telemetry({ env, export: async (batch) => void spans.push(...batch), batchSize: 1 }), data({ db }), models({ large: scriptedModel(['Tasty.']), store: usage })],
    });
    await app.fetch(new Request(`${ORIGIN}/menu/secret-dish?email=secret@example.com`, { headers: { traceparent: '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01' } }));
    await app.fetch(new Request(`${ORIGIN}/actions/note`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN }, body: '{"text":"secret-value"}' }));
    await vi.waitFor(() => expect(spans.length).toBeGreaterThanOrEqual(4));

    const request = spans.find((s) => s.name === 'GET /menu/:dish')!;
    expect(request).toMatchObject({ kind: 2, traceId: '4bf92f3577b34da6a3ce929d0e0e4736', parentSpanId: '00f067aa0ba902b7', attributes: { 'http.route': '/menu/:dish', 'http.response.status_code': 200 } });
    // The path's values never leave: only the route pattern does.
    expect(request.attributes).not.toHaveProperty('url.path');
    const query = spans.find((s) => s.name === 'db SELECT')!;
    expect(query).toMatchObject({ kind: 3, traceId: request.traceId, parentSpanId: request.spanId, attributes: { 'db.system.name': 'sqlite', 'db.operation.name': 'SELECT' } });
    const model = spans.find((s) => s.name.startsWith('chat '))!;
    expect(model).toMatchObject({ parentSpanId: request.spanId, attributes: { 'gen_ai.provider.name': 'scripted', 'pexis.ai.task': 'blurb', 'pexis.ai.outcome': 'accepted' } });
    expect(model.attributes['gen_ai.usage.input_tokens']).toBeGreaterThan(0);
    const action = spans.find((s) => s.name === 'POST /actions/note')!;
    expect(action.attributes).toMatchObject({ 'pexis.action': 'note', 'pexis.action.outcome': 'done', 'pexis.action.via': 'json' });

    const all = JSON.stringify(spans, (_k, v) => (typeof v === 'bigint' ? String(v) : v));
    for (const secret of ['secret@example.com', 'secret-dish', 'secret-param', 'secret-prompt', 'secret-value', 'Tasty']) expect(all).not.toContain(secret);
    db.close();
  });

  it('does nothing without an endpoint', async () => {
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Hi</p> });
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env: {} })] });
    expect((await app.fetch(new Request(`${ORIGIN}/`))).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('never breaks the site when the collector is down, and says so once', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Hi</p> });
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env, export: async () => { throw new Error('connection refused'); }, batchSize: 1 })] });
    for (let i = 0; i < 3; i++) expect((await app.fetch(new Request(`${ORIGIN}/`))).status).toBe(200);
    await vi.waitFor(() => expect(errors).toHaveBeenCalledTimes(1));
    errors.mockRestore();
  });
});

describe('when traces are sent', () => {
  const home = () => definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Hi</p> });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts no timer until there is a span to send, then sends spans together', async () => {
    const started = vi.spyOn(globalThis, 'setTimeout');
    const interval = vi.spyOn(globalThis, 'setInterval');
    const batches: SpanData[][] = [];
    const app = createApp({ origin: ORIGIN, security: { timeoutSeconds: false }, pages: [home()], plugins: [telemetry({ env, export: async (b) => void batches.push(b), intervalMs: 20 })] });
    expect(started).not.toHaveBeenCalled();
    expect(interval).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) await app.fetch(new Request(`${ORIGIN}/`));
    expect(batches).toHaveLength(0);
    await vi.waitFor(() => expect(batches.map((b) => b.length)).toEqual([3]));
  });

  it('on Lambda, sends each request’s spans beside the next request, and the last when it stops', async () => {
    const sent: number[] = [];
    let answer = () => {};
    const collector = new Promise<void>((resolve) => (answer = resolve));
    const app = createApp({
      origin: ORIGIN,
      security: { timeoutSeconds: false },
      pages: [home()],
      plugins: [telemetry({ env: { ...env, AWS_LAMBDA_FUNCTION_NAME: 'site' }, export: async (b) => { await collector; sent.push(b.length); } })],
    });
    const timers = vi.spyOn(globalThis, 'setTimeout');
    // The collector has not answered, and the pages do not wait for it.
    for (let i = 0; i < 3; i++) expect((await app.fetch(new Request(`${ORIGIN}/`))).status).toBe(200);
    expect(sent).toEqual([]);
    expect(timers).not.toHaveBeenCalled();
    const stopped = app.stop();
    answer();
    await stopped;
    expect(sent).toEqual([1, 1, 1]);
  });

  it('tries spans that failed to send once more, then drops them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const tries: number[] = [];
    const app = createApp({ origin: ORIGIN, pages: [home()], plugins: [telemetry({ env: { ...env, AWS_LAMBDA_FUNCTION_NAME: 'site' }, export: async (b) => { tries.push(b.length); throw new Error('cut off'); } })] });
    for (let i = 0; i < 5; i++) {
      await app.fetch(new Request(`${ORIGIN}/`));
      await new Promise((r) => setTimeout(r));
    }
    // The span just made, and the one that failed before it: never a growing pile.
    expect(tries).toEqual([1, 2, 2, 2]);
  });

  it('on Workers, sends through waitUntil(), and says when the cloudflare() plugin is missing', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const sent: SpanData[] = [];
    const work: Promise<unknown>[] = [];
    const bindings = definePlugin({ name: 'cloudflare', setup: (api) => api.use((ctx, next) => { (ctx as unknown as { cloudflare: unknown }).cloudflare = { env: {}, waitUntil: (p: Promise<unknown>) => void work.push(p) }; return next(); }) });
    const make = (plugins: Plugin[]) => createApp({ origin: ORIGIN, pages: [home()], plugins: [...plugins, telemetry({ env, export: async (b) => void sent.push(...b), intervalMs: 5 })] });
    const app = make([bindings]);
    await app.fetch(new Request(`${ORIGIN}/`));
    expect(sent).toHaveLength(0);
    await Promise.all(work);
    expect(sent).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
    const without = make([]);
    for (let i = 0; i < 2; i++) expect((await without.fetch(new Request(`${ORIGIN}/`))).status).toBe(200);
    expect(errors).toHaveBeenCalledTimes(1);
    expect(String(errors.mock.calls[0]![0])).toContain('cloudflare()');
  });
});

// PEX-158: a page's calls to another API had no spans, so a trace could not say which call was slow.
describe('calls to other services', () => {
  let api: ReturnType<typeof createServer>;
  let apiUrl = '';
  const seen: (string | undefined)[] = [];
  afterAll(() => api?.close());
  const start = () =>
    new Promise<void>((resolve) => {
      api = createServer((req, res) => {
        seen.push(req.headers.traceparent as string | undefined);
        setTimeout(() => res.writeHead(req.url?.startsWith('/broken') ? 503 : 200, { 'content-type': 'application/json' }).end('{"id":"u1"}'), 20);
      }).listen(0, '127.0.0.1', () => {
        apiUrl = `http://127.0.0.1:${(api.address() as AddressInfo).port}`;
        resolve();
      });
    });

  it('traces each call as a client span with a name, method, host and status, never the path', async () => {
    await start();
    const exported: SpanData[] = [];
    const page = definePage({
      path: '/account',
      head: { title: 'Account', description: 'Your account.' },
      load: async () => {
        await tracedFetch('GET /me', `${apiUrl}/me?token=secret-in-query`);
        await tracedFetch('GET /orders', `${apiUrl}/broken/orders`);
        return {};
      },
      render: () => <p>Account</p>,
    });
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env, export: async (spans) => void exported.push(...spans), intervalMs: 1 })] });
    await (await app.fetch(new Request(`${ORIGIN}/account`))).text();
    await vi.waitFor(() => expect(exported.filter((s) => s.kind === 3)).toHaveLength(2));
    const request = exported.find((s) => s.kind === 2)!;
    const [me, orders] = exported.filter((s) => s.kind === 3);
    expect(me).toMatchObject({ name: 'GET /me', traceId: request.traceId, parentSpanId: request.spanId, error: false, attributes: { 'http.request.method': 'GET', 'server.address': '127.0.0.1', 'http.response.status_code': 200 } });
    expect(orders).toMatchObject({ name: 'GET /orders', error: true, attributes: { 'http.response.status_code': 503 } });
    const text = JSON.stringify(exported, (_key, value) => (typeof value === 'bigint' ? String(value) : value));
    expect(text).not.toContain('secret-in-query');
    expect(text).not.toContain('/broken');
    // The other service's spans join the same trace, under this call's span.
    expect(seen[0]).toBe(`00-${request.traceId}-${me!.spanId}-01`);
  });

  it('is plain fetch outside a traced request', async () => {
    seen.length = 0;
    expect((await tracedFetch('GET /me', `${apiUrl}/me`)).status).toBe(200);
    expect(seen[0]).toBeUndefined();
  });

  it('ends a streamed page’s span at its first bytes, with the rest as a child span', async () => {
    const exported: SpanData[] = [];
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    async function Slow() {
      await gate;
      return <p>Later</p>;
    }
    const page = definePage({ path: '/slow', stream: true, head: { title: 'Slow', description: 'Slow.' }, render: () => <><h1>Now</h1><Slow /></> });
    const app = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env, export: async (spans) => void exported.push(...spans), intervalMs: 1 })] });
    const res = await app.fetch(new Request(`${ORIGIN}/slow`));
    await new Promise((r) => setTimeout(r, 30));
    open();
    await res.text();
    await vi.waitFor(() => expect(exported.find((s) => s.name === 'stream body')).toBeDefined());
    const request = exported.find((s) => s.kind === 2)!;
    const body = exported.find((s) => s.name === 'stream body')!;
    expect(body.parentSpanId).toBe(request.spanId);
    expect(body.startNs).toBe(request.endNs);
    expect(body.endNs - body.startNs).toBeGreaterThan(20_000_000n);
  });

  // PEX-158: a trace said the request was slow, not which part of the page.
  it('traces a page’s load and each async component as child spans, by name only', async () => {
    const exported: SpanData[] = [];
    async function Status() {
      await new Promise((r) => setTimeout(r, 25));
      return <p>Up</p>;
    }
    async function Broken(): Promise<never> {
      await Promise.resolve();
      throw new Error('down');
    }
    function Cards() {
      return <p>Cards</p>;
    }
    const page = definePage({
      path: '/home/:id',
      head: { title: 'Home', description: 'Home.' },
      load: async () => {
        await new Promise((r) => setTimeout(r, 10));
        return { secret: 'value-never-traced' };
      },
      render: () => <><Cards /><Status /></>,
    });
    const broken = definePage({ path: '/broken', head: { title: 'Broken', description: 'Broken.' }, render: () => <Broken /> });
    const app = createApp({ origin: ORIGIN, pages: [page, broken], plugins: [telemetry({ env, export: async (spans) => void exported.push(...spans), intervalMs: 1 })] });
    await (await app.fetch(new Request(`${ORIGIN}/home/42`))).text();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await app.fetch(new Request(`${ORIGIN}/broken`));
    vi.restoreAllMocks();
    await vi.waitFor(() => expect(exported.find((s) => s.name === 'render Broken')).toBeDefined());
    const request = exported.find((s) => s.name === 'GET /home/:id')!;
    const load = exported.find((s) => s.name === 'load /home/:id')!;
    const status = exported.find((s) => s.name === 'render Status')!;
    expect(load.parentSpanId).toBe(request.spanId);
    expect(load.attributes).toEqual({ 'pexis.render.kind': 'load' });
    expect(load.endNs - load.startNs).toBeGreaterThan(5_000_000n);
    expect(status.parentSpanId).toBe(request.spanId);
    expect(status.endNs - status.startNs).toBeGreaterThan(20_000_000n);
    expect(status.error).toBe(false);
    // Only async components: a plain one takes no time worth a span.
    expect(exported.find((s) => s.name === 'render Cards')).toBeUndefined();
    expect(exported.find((s) => s.name === 'render Broken')!.error).toBe(true);
    expect(JSON.stringify(exported, (_k, v) => (typeof v === 'bigint' ? String(v) : v))).not.toMatch(/value-never-traced|\/home\/42/);
  });

  it('times nothing when telemetry has nowhere to send', async () => {
    const seen: string[] = [];
    const listen = definePlugin({ name: 'listen', setup: (api) => api.onRender((event) => void seen.push(event.name)) });
    async function Status() {
      await Promise.resolve();
      return <p>Up</p>;
    }
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <Status /> });
    await (await createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env: {} })] }).fetch(new Request(`${ORIGIN}/`))).text();
    await (await createApp({ origin: ORIGIN, pages: [page], plugins: [listen] }).fetch(new Request(`${ORIGIN}/`))).text();
    expect(seen).toEqual(['Status']);
  });

  it('shows the calls in a Server-Timing header in development, with no collector', async () => {
    const page = definePage({
      path: '/dev',
      head: { title: 'Dev', description: 'Dev.' },
      load: async () => {
        await tracedFetch('GET "/me"', `${apiUrl}/me`);
        return {};
      },
      render: () => <p>Dev</p>,
    });
    const dev = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env: { NODE_ENV: 'development' } })] });
    const timing = (await dev.fetch(new Request(`${ORIGIN}/dev`))).headers.get('server-timing');
    expect(timing).toMatch(/^s0;desc="GET  \/me ";dur=\d+\.\d, s1;desc="load \/dev";dur=\d+\.\d$/);
    const prod = createApp({ origin: ORIGIN, pages: [page], plugins: [telemetry({ env: { NODE_ENV: 'production' } })] });
    expect((await prod.fetch(new Request(`${ORIGIN}/dev`))).headers.get('server-timing')).toBeNull();
  });
});
