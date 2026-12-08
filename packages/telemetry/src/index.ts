// OpenTelemetry for Pexis, with no SDK: traces built here and sent over
// OTLP/HTTP as JSON, which every standard collector accepts (the OpenTelemetry
// Collector, Grafana, Honeycomb, Datadog, Jaeger). W3C Trace Context links a
// request to the services around it.
//
// Configured the standard way, by environment variables:
//   OTEL_EXPORTER_OTLP_ENDPOINT (or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT)
//   OTEL_EXPORTER_OTLP_HEADERS  (such as an API key for a hosted collector)
//   OTEL_SERVICE_NAME
//   OTEL_TRACES_SAMPLER / OTEL_TRACES_SAMPLER_ARG (always_on, always_off,
//     traceidratio, parentbased_*)
// Without an endpoint nothing is sent anywhere.
//
// Never recorded: query strings, form or JSON values, cookies, prompts,
// replies, SQL values, user ids. Spans carry names, routes, statuses,
// durations and token counts.

import { definePlugin, peekContext, type ActionEvent, type Context, type Plugin, type PluginApi } from '@pexis/core';

type AttributeValue = string | number | boolean;

/**
 * One finished span: a request, an action called from another, a database
 * query or a model call. What a custom `export` function receives.
 *
 * @experimental
 * @category plugins
 */
export interface SpanData {
  /** The trace's id: 32 lowercase hex digits, shared by every span in the trace. */
  traceId: string;
  /** This span's id: 16 lowercase hex digits. */
  spanId: string;
  /** The parent span's id, for a child span or a request that arrived with a traceparent header. */
  parentSpanId?: string;
  /** What the span is, such as "GET /menu/:dish", "db SELECT" or "chat <model>". */
  name: string;
  /** OTLP span kind: 1 internal, 2 server, 3 client. */
  kind: 1 | 2 | 3;
  /** When it started, in nanoseconds since 1 January 1970. */
  startNs: bigint;
  /** When it ended, in nanoseconds since 1 January 1970. */
  endNs: bigint;
  /** Names, routes, statuses and token counts. Never values people typed, SQL or prompts. */
  attributes: Record<string, AttributeValue>;
  /** Whether it failed: a 5xx response, a failed query or a failed call. */
  error: boolean;
}

/**
 * Options for telemetry(). Most apps pass none and set the OTEL_* environment
 * variables instead.
 *
 * @experimental
 */
export interface TelemetryOptions {
  /** The environment variables to read the OTEL_* settings from. Default: process.env. */
  env?: Record<string, string | undefined>;
  /** Where spans go. Default: OTLP/HTTP JSON to the configured endpoint. For tests. */
  export?: (spans: SpanData[]) => Promise<void>;
  /** Spans held before sending. Default 512. */
  batchSize?: number;
  /** Milliseconds between sends. Default 5000. */
  intervalMs?: number;
}

const hex = (bytes: number) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const nowNs = (): bigint => BigInt(Math.round((performance.timeOrigin + performance.now()) * 1000)) * 1000n;
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/**
 * A parsed W3C traceparent header, or null when it is missing or invalid
 * (all-zero ids are invalid).
 *
 * @experimental
 * @category plugins
 * @param header The header's value, or null when the request has none.
 */
export function parseTraceparent(header: string | null): { traceId: string; spanId: string; sampled: boolean } | null {
  const m = header ? TRACEPARENT.exec(header.trim().toLowerCase()) : null;
  if (!m || /^0+$/.test(m[1]!) || /^0+$/.test(m[2]!)) return null;
  return { traceId: m[1]!, spanId: m[2]!, sampled: (parseInt(m[3]!, 16) & 1) === 1 };
}

/**
 * Whether a new trace is sampled, from OTEL_TRACES_SAMPLER and its argument.
 * Supports always_on, always_off and traceidratio, each with a parentbased_
 * form that follows the caller's decision. Default: parentbased_always_on.
 *
 * @experimental
 * @category plugins
 * @param env The environment variables to read.
 * @returns A function of the trace id and the parent's decision (null with no parent) that says whether to record the trace.
 */
export function sampler(env: Record<string, string | undefined>): (traceId: string, parentSampled: boolean | null) => boolean {
  const name = (env.OTEL_TRACES_SAMPLER ?? 'parentbased_always_on').trim();
  const ratio = Math.min(1, Math.max(0, Number(env.OTEL_TRACES_SAMPLER_ARG ?? '1') || 0));
  // Deterministic by trace id, so every service in a trace decides alike.
  const byRatio = (traceId: string) => parseInt(traceId.slice(-8), 16) / 0xffffffff < ratio;
  const root = name.endsWith('always_off') ? () => false : name.endsWith('traceidratio') ? byRatio : () => true;
  const parentBased = name.startsWith('parentbased_');
  return (traceId, parentSampled) => (parentBased && parentSampled !== null ? parentSampled : root(traceId));
}

/**
 * The OTLP/HTTP JSON body for spans, as a collector's /v1/traces endpoint
 * accepts it.
 *
 * @experimental
 * @category plugins
 * @param service The service name, as in OTEL_SERVICE_NAME.
 * @param spans The finished spans to send.
 * @returns The body, to pass to JSON.stringify().
 */
export function otlpJson(service: string, spans: SpanData[]): unknown {
  const attr = (key: string, value: AttributeValue) => ({
    key,
    value: typeof value === 'string' ? { stringValue: value } : typeof value === 'boolean' ? { boolValue: value } : Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value },
  });
  return {
    resourceSpans: [
      {
        resource: { attributes: [attr('service.name', service), attr('telemetry.sdk.name', 'pexis')] },
        scopeSpans: [
          {
            scope: { name: '@pexis/telemetry' },
            spans: spans.map((s) => ({
              traceId: s.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              kind: s.kind,
              startTimeUnixNano: String(s.startNs),
              endTimeUnixNano: String(s.endNs),
              attributes: Object.entries(s.attributes).map(([k, v]) => attr(k, v)),
              status: { code: s.error ? 2 : 1 },
            })),
          },
        ],
      },
    ],
  };
}

/** "key=value,key2=value2", values URL-encoded, as OTEL_EXPORTER_OTLP_HEADERS is written. */
function parseHeaders(raw: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const pair of (raw ?? '').split(',')) {
    const i = pair.indexOf('=');
    if (i > 0) out[pair.slice(0, i).trim()] = decodeURIComponent(pair.slice(i + 1).trim());
  }
  return out;
}

interface ActiveSpan {
  traceId: string;
  spanId: string;
  sampled: boolean;
  attributes: Record<string, AttributeValue>;
}

// Kept on globalThis under a registered symbol, so the database and model
// wrappers find the tracer however the app bundles its packages.
const KEY = Symbol.for('pexis.telemetry');
interface Tracer {
  /** The span of the current request, if any. */
  current(): ActiveSpan | undefined;
  /** Records a finished child span of the current request. */
  child(name: string, kind: 1 | 3, startNs: bigint, endNs: bigint, attributes: Record<string, AttributeValue>, error: boolean): void;
}
const holder = globalThis as { [KEY]?: Tracer };

/**
 * Traces every request (with its route, action and status) and sends the
 * spans to the OTLP endpoint in OTEL_EXPORTER_OTLP_ENDPOINT. Without one, does
 * nothing.
 *
 * Also reads OTEL_EXPORTER_OTLP_TRACES_ENDPOINT, OTEL_EXPORTER_OTLP_HEADERS,
 * OTEL_SERVICE_NAME, OTEL_TRACES_SAMPLER and OTEL_TRACES_SAMPLER_ARG. An
 * incoming traceparent header links the request to its caller. A collector
 * that is down never affects the site: the batch is dropped and that is
 * logged once.
 *
 * @example
 * ```ts
 * import { createApp } from '@pexis/core';
 * import { telemetry } from '@pexis/telemetry';
 *
 * export default createApp({
 *   plugins: [telemetry()],
 * });
 * ```
 *
 * @experimental
 * @param options Mostly for tests. Default: settings from process.env.
 */
export function telemetry(options: TelemetryOptions = {}): Plugin {
  const env = options.env ?? (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const base = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? (env.OTEL_EXPORTER_OTLP_ENDPOINT ? `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, '')}/v1/traces` : undefined);
  const service = env.OTEL_SERVICE_NAME?.trim() || 'pexis-app';
  const headers = parseHeaders(env.OTEL_EXPORTER_OTLP_HEADERS);
  const sample = sampler(env);
  const batchSize = options.batchSize ?? 512;
  const exporter =
    options.export ??
    (base
      ? async (spans: SpanData[]) => {
          const response = await fetch(base, {
            method: 'POST',
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(otlpJson(service, spans)),
            signal: AbortSignal.timeout(10_000),
          });
          if (!response.ok) throw new Error(`the collector answered ${response.status}`);
        }
      : null);

  const queue: SpanData[] = [];
  let warned = false;
  async function flush(): Promise<void> {
    if (!exporter || queue.length === 0) return;
    const batch = queue.splice(0, queue.length);
    try {
      await exporter(batch);
    } catch (error) {
      // Telemetry never breaks the site: the batch is dropped and that is said once.
      if (!warned) console.error('[pexis] Could not send traces:', (error as Error).message);
      warned = true;
    }
  }
  const push = (span: SpanData) => {
    if (!exporter) return;
    queue.push(span);
    if (queue.length >= batchSize) void flush();
  };
  if (exporter) {
    const timer = setInterval(() => void flush(), options.intervalMs ?? 5000);
    (timer as { unref?: () => void }).unref?.();
  }

  const spans = new WeakMap<Context, ActiveSpan>();
  holder[KEY] = {
    current: () => {
      const ctx = peekContext();
      return ctx ? spans.get(ctx) : undefined;
    },
    child(name, kind, startNs, endNs, attributes, error) {
      const parent = this.current();
      if (!parent?.sampled) return;
      push({ traceId: parent.traceId, spanId: hex(8), parentSpanId: parent.spanId, name, kind, startNs, endNs, attributes, error });
    },
  };

  return definePlugin({
    name: 'telemetry',
    setup(api: PluginApi) {
      api.use(async (ctx, next) => {
        if (!exporter) return next();
        const parent = parseTraceparent(ctx.request.headers.get('traceparent'));
        const traceId = parent?.traceId ?? hex(16);
        const span: ActiveSpan = { traceId, spanId: hex(8), sampled: sample(traceId, parent ? parent.sampled : null), attributes: {} };
        spans.set(ctx, span);
        const start = nowNs();
        let status = 500;
        try {
          const response = await next();
          status = response.status;
          return response;
        } finally {
          if (span.sampled) {
            // The route pattern, never the path or the query string: a path
            // can hold a secret (an approval link) or an email address.
            const route = ctx.route.kind === 'page' ? ctx.route.page.path : ctx.route.kind === 'action' ? `/actions/${ctx.route.action.name}` : ctx.route.kind === 'route' ? ctx.route.path : null;
            push({
              traceId,
              spanId: span.spanId,
              ...(parent ? { parentSpanId: parent.spanId } : {}),
              name: `${ctx.request.method} ${route ?? 'unmatched'}`,
              kind: 2,
              startNs: start,
              endNs: nowNs(),
              attributes: {
                'http.request.method': ctx.request.method,
                ...(route ? { 'http.route': route } : {}),
                'http.response.status_code': status,
                ...(ctx.agent ? { 'pexis.agent': true } : {}),
                ...span.attributes,
              },
              error: status >= 500,
            });
          }
        }
      });

      // Action outcomes on the request's span (and calls between actions as children).
      api.onAction((event: ActionEvent) => {
        const span = holder[KEY]?.current();
        if (!span) return;
        if (event.via === 'call') {
          const end = nowNs();
          holder[KEY]!.child(`action ${event.action}`, 1, end - BigInt(Math.round(event.durationMs * 1e6)), end, { 'pexis.action': event.action, 'pexis.action.outcome': event.outcome }, event.outcome === 'failed');
        } else {
          span.attributes['pexis.action'] = event.action;
          span.attributes['pexis.action.outcome'] = event.outcome;
          span.attributes['pexis.action.via'] = event.via;
        }
      });
    },
  });
}

// --- Wrappers for the database and the model layer ---------------------------------

interface DatabaseLike {
  readonly dialect: string;
  all(query: unknown): Promise<unknown[]>;
  get(query: unknown): Promise<unknown>;
  run(query: unknown): Promise<unknown>;
  batch(queries: readonly unknown[]): Promise<unknown>;
}

/** The statement's first keyword (SELECT, INSERT, ...): never the text, which can name values in some drivers' errors. */
function operationOf(query: unknown): string {
  const text = (query as { parts?: readonly string[] })?.parts?.[0] ?? '';
  return /^\s*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? 'QUERY';
}

/**
 * The database, with each query traced as a child of the request:
 * data({ db: tracedDatabase(db) }). Records the operation and the database
 * system, never the SQL or its values.
 *
 * @experimental
 * @param db The database to trace, from @pexis/data.
 * @returns The same database, with all(), get(), run() and batch() traced.
 */
export function tracedDatabase<D extends DatabaseLike>(db: D): D {
  const traced = (name: 'all' | 'get' | 'run' | 'batch') =>
    async (query: unknown) => {
      const start = nowNs();
      let error = false;
      try {
        return await (db[name] as (q: unknown) => Promise<unknown>).call(db, query);
      } catch (e) {
        error = true;
        throw e;
      } finally {
        const op = name === 'batch' ? 'BATCH' : operationOf(query);
        holder[KEY]?.child(`db ${op}`, 3, start, nowNs(), { 'db.system.name': db.dialect, 'db.operation.name': op }, error);
      }
    };
  return new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'all' || prop === 'get' || prop === 'run' || prop === 'batch') return traced(prop);
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

interface UsageStoreLike {
  // never: any store's record() fits, whatever records it takes.
  record(entry: never): Promise<void>;
}

/**
 * The model layer's usage store, with each model call also traced as a child
 * of the request, with its token counts (OpenTelemetry's gen_ai attributes):
 * models({ store: tracedUsage(usageStore(db)) }). Prompts and replies are never
 * in a span.
 *
 * @experimental
 * @param store The usage store to wrap, such as usageStore(db) from @pexis/data.
 * @returns The same store, with each recorded model call also traced.
 */
export function tracedUsage<S extends UsageStoreLike>(store: S): S {
  return new Proxy(store, {
    get(target, prop, receiver) {
      if (prop !== 'record') {
        const value = Reflect.get(target, prop, receiver);
        return typeof value === 'function' ? value.bind(target) : value;
      }
      return async (entry: Parameters<S['record']>[0]) => {
        if ((entry as { kind?: unknown }).kind === 'call') {
          const e = entry as unknown as {
            at: number;
            task: string;
            provider: string;
            model: string;
            outcome: string;
            inputTokens: number;
            outputTokens: number;
            cacheReadTokens?: number;
            cacheWriteTokens?: number;
            durationMs: number;
          };
          const end = nowNs();
          holder[KEY]?.child(
            `chat ${e.model}`,
            3,
            end - BigInt(Math.round(e.durationMs * 1e6)),
            end,
            {
              'gen_ai.provider.name': e.provider,
              'gen_ai.request.model': e.model,
              // OpenTelemetry counts cached input inside input_tokens, and the cache apart as well.
              'gen_ai.usage.input_tokens': e.inputTokens + (e.cacheReadTokens ?? 0) + (e.cacheWriteTokens ?? 0),
              'gen_ai.usage.output_tokens': e.outputTokens,
              ...(e.cacheReadTokens ? { 'gen_ai.usage.cache_read.input_tokens': e.cacheReadTokens } : {}),
              ...(e.cacheWriteTokens ? { 'gen_ai.usage.cache_creation.input_tokens': e.cacheWriteTokens } : {}),
              'pexis.ai.task': e.task,
              'pexis.ai.outcome': e.outcome,
            },
            e.outcome === 'failed',
          );
        }
        return target.record(entry);
      };
    },
  });
}
