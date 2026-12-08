// Bun adapter. Bun speaks the Fetch API natively, so the app's fetch handler
// is the server; this adds the same Host checking as the Node adapter.
// getContext() works without setup: Bun provides AsyncLocalStorage, which the
// core finds through process.getBuiltinModule.

import { forwardedClient, hostFromHeader, type Connection } from '@pexis/core';
// Bun runs node:fs, so the Node adapter's file serving works here unchanged.
import { publicFiles } from '@pexis/node/static';

/**
 * A function that answers a web request, such as an app's `fetch`.
 *
 * The optional `connection` carries the client's address, which the adapter
 * fills in so the app never reads it from headers.
 *
 * @category plugins
 */
export type FetchHandler = (request: Request, connection?: Connection) => Response | Promise<Response>;

/** Settings for `serve`: where to listen and which requests to accept. */
export interface ServeOptions {
  /**
   * The port to listen on.
   *
   * @default 3000
   */
  port?: number;
  /**
   * The address to listen on. Use `0.0.0.0` to accept connections from other
   * machines. It is also added to the host names this server answers to.
   *
   * @default 'localhost'
   */
  hostname?: string;
  /** Host names this server answers to. Default: the app origin's host and localhost addresses. Stops DNS rebinding. */
  allowedHosts?: string[];
  /** How many proxies in front of this server append to X-Forwarded-For. Default 0. See @pexis/node. */
  trustedProxies?: number;
  /** A folder of files served as they are, before the app (public/). pexis build sets it. See @pexis/node. */
  publicDir?: string;
  /**
   * Whether the server stops itself on SIGTERM and SIGINT: it stops listening
   * and calls `app.stop()`, waiting at most two seconds, then exits as the
   * signal would have. Set it to false when the app handles those signals
   * itself, for example to keep answering while a load balancer moves to the
   * new server, and to let running work finish: the app then closes the
   * server and calls `app.stop()` when it is ready.
   *
   * @default true
   * @experimental
   */
  stopOnSignals?: boolean;
}

interface BunServer {
  port: number;
  stop(closeActiveConnections?: boolean): void;
  requestIP(request: Request): { address: string } | null;
}

interface BunGlobal {
  serve(options: { port: number; hostname: string; fetch: (request: Request, server: BunServer) => Response | Promise<Response> }): BunServer;
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
/** How often serve() runs the app's background work (app.tick()). */
const TICK_MS = 30_000;

type Servable = FetchHandler | { fetch: FetchHandler; config?: { origin: string }; tick?: () => Promise<void>; stop?: () => Promise<void> };

/** How long a stop may take before the process exits anyway, as on Node. */
const STOP_MS = 2_000;
const SIGNALS = ['SIGTERM', 'SIGINT'] as const;
type StopSignal = (typeof SIGNALS)[number];
// Bun's process, as far as stopping uses it (the package has no Node types).
declare const process: {
  on(signal: StopSignal, listener: (signal: StopSignal) => void): void;
  off(signal: StopSignal, listener: (signal: StopSignal) => void): void;
  listenerCount(signal: StopSignal): number;
  kill(pid: number, signal: StopSignal): void;
  pid: number;
};

/** On SIGTERM or SIGINT: runs stop(), waiting at most STOP_MS, then exits as the signal would have. */
function stopOnSignals(stop: () => Promise<void>): void {
  const onSignal = async (signal: StopSignal): Promise<void> => {
    for (const s of SIGNALS) process.off(s, onSignal);
    await Promise.race([stop().catch(() => {}), new Promise((resolve) => setTimeout(resolve, STOP_MS))]);
    if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  };
  for (const s of SIGNALS) process.on(s, onSignal);
}

/**
 * Whether a request's Host header names one of the allowed host names.
 *
 * The port is ignored. A request with no Host header, or one that cannot be
 * read, is not allowed.
 *
 * @category plugins
 * @param request The incoming request.
 * @param allowed Lowercase host names, without ports.
 * @returns True when the request's host is in `allowed`.
 */
export function hostAllowed(request: Request, allowed: ReadonlySet<string>): boolean {
  const host = hostFromHeader(request.headers.get('host') ?? undefined);
  return host !== null && allowed.has(host);
}

/**
 * The request with its URL's host taken from the checked Host header, or null
 * when the two cannot be made one URL (a port past 65535, another scheme).
 * Bun builds request.url itself, and from a proxy-style target
 * ("GET http://evil.example/ HTTP/1.1") its host would be the client's
 * choice, not the one the allowlist checked.
 */
function withCheckedHost(request: Request): Request | null {
  let url: URL;
  let checked: URL;
  try {
    url = new URL(request.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    checked = new URL(`${url.protocol}//${(request.headers.get('host') ?? '').trim().toLowerCase()}`);
  } catch {
    return null;
  }
  if (checked.port === '0') return null;
  if (url.host === checked.host) return request;
  // Concatenated, not resolved, so a path such as "//evil.example/x" stays a path.
  const init: RequestInit & { duplex?: 'half' } = { method: request.method, headers: request.headers, signal: request.signal, redirect: request.redirect };
  if (request.body) {
    init.body = request.body;
    init.duplex = 'half';
  }
  return new Request(`${checked.origin}${url.pathname}${url.search}`, init);
}

/**
 * Wraps an app's fetch with Host checking. Exported for tests and custom servers.
 *
 * Requests for other hosts get a 403, and a Host header with a port no URL
 * can hold gets a 400. The app sees a URL whose host is the checked Host
 * header, never one from a proxy-style request target. When `publicDir` is
 * set, files from that folder are answered after the host check and before
 * the app.
 *
 * @category plugins
 * @param app The app from `createApp()`, or a bare fetch handler.
 * @param options The same settings `serve` takes; only `hostname`, `allowedHosts` and `publicDir` matter here. Default: `{}`.
 * @returns A fetch handler that checks the host first.
 */
export function guarded(app: Servable, options: ServeOptions = {}): FetchHandler {
  const handler: FetchHandler = typeof app === 'function' ? app : (request, connection) => app.fetch(request, connection);
  const appHost = typeof app === 'function' ? undefined : app.config?.origin ? new URL(app.config.origin).hostname : undefined;
  const allowed = new Set([...LOOPBACK, options.hostname ?? 'localhost', ...(appHost ? [appHost] : []), ...(options.allowedHosts ?? [])].map((h) => h.toLowerCase()));
  const files = options.publicDir ? publicFiles(options.publicDir) : null;
  return async (request, connection) => {
    if (!hostAllowed(request, allowed)) {
      return new Response('Blocked request: this server does not answer to that host. Add it to allowedHosts if it is yours.', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    const checked = withCheckedHost(request);
    if (!checked) return new Response('Bad request.', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    // Files from public/ first, after the host check, as on Node.
    const file = files ? await files(checked) : null;
    return file ?? handler(checked, connection);
  };
}

// A Bun server goes on running after a response, so work such as a job can start at once.
const keepRunning = (work: Promise<unknown>): void => void work.catch((error: unknown) => console.error('[pexis] Work after a response failed:', error instanceof Error ? error.name : 'Error'));

/**
 * Starts a Bun web server for an app, with Host checking, the client's address
 * and public files, as `@pexis/node` does on Node.
 *
 * The app's background work (`app.tick()`, such as due jobs) runs every 30
 * seconds while the server is up. On SIGTERM or SIGINT it stops the server
 * and calls `app.stop()`, waiting at most two seconds, as on Node, unless
 * `stopOnSignals` is false. Throws when not run under Bun.
 *
 * @param app The app from `createApp()`, or a bare fetch handler.
 * @param options Where to listen and which requests to accept. Default: `{}`.
 * @returns Bun's server, with its `port` and a `stop()` method.
 * @example
 * ```ts
 * import { serve } from '@pexis/bun';
 * import app from './app.js';
 *
 * serve(app, { port: 3000 });
 * ```
 */
export function serve(app: Servable, options: ServeOptions = {}): BunServer {
  const bun = (globalThis as { Bun?: BunGlobal }).Bun;
  if (!bun) throw new Error('@pexis/bun: run this with Bun. On Node, use @pexis/node.');
  const handler = guarded(app, options);
  const server = bun.serve({
    port: options.port ?? 3000,
    hostname: options.hostname ?? 'localhost',
    fetch: (request, server) => {
      const clientAddress = forwardedClient(server.requestIP(request)?.address, request.headers.get('x-forwarded-for'), options.trustedProxies ?? 0);
      return handler(request, { ...(clientAddress ? { clientAddress } : {}), waitUntil: keepRunning });
    },
  });
  const appStop = typeof app === 'function' || !app.stop ? null : app.stop.bind(app);
  if (options.stopOnSignals !== false) {
    stopOnSignals(async () => {
      server.stop();
      await appStop?.();
    });
  }
  const tick = typeof app === 'function' || !app.tick ? null : app.tick.bind(app);
  if (!tick) return server;
  // unref() lets the process exit when nothing else keeps it alive.
  const timer = setInterval(() => void tick(), TICK_MS);
  (timer as { unref?: () => void }).unref?.();
  const stop = server.stop.bind(server);
  server.stop = (closeActiveConnections) => {
    clearInterval(timer);
    stop(closeActiveConnections);
  };
  return server;
}
