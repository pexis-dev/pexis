// Node adapter: serves a Pexis app with node:http, and installs request context
// storage (AsyncLocalStorage) so getContext() works. Kept out of the core so
// the core runs unchanged on Bun, Deno and Workers.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { isIP, type Socket } from 'node:net';
import { Readable } from 'node:stream';
import { forwardedClient, hostFromHeader, setContextStorage, type Connection, type Context } from '@pexis/core';
import { publicFiles } from './static.js';

export { publicFiles, type PublicFiles } from './static.js';

/**
 * A function that answers a web-standard Request, as an app's fetch method
 * does. The connection carries the client's address, which the adapter reads
 * from the socket.
 */
export type FetchHandler = (request: Request, connection?: Connection) => Response | Promise<Response>;

const storage = new AsyncLocalStorage<Context>();

/**
 * Installs AsyncLocalStorage for getContext(). The core already detects it on
 * Node 22.3 and later; this is for older runtimes and for explicit setups.
 *
 * @category plugins
 */
export function installContextStorage(): void {
  setContextStorage({ run: (ctx, fn) => storage.run(ctx, fn), get: () => storage.getStore() });
}

/** Options for serve(): where to listen, and what to trust. */
export interface ServeOptions {
  /**
   * The port to listen on.
   *
   * @default 3000
   */
  port?: number;
  /**
   * The host name or address to listen on. "localhost" accepts connections
   * from this machine only; use "0.0.0.0" to accept them from others, such as
   * inside a container.
   *
   * @default "localhost"
   */
  hostname?: string;
  /**
   * Host names this server answers to. Requests for any other Host are
   * refused, which stops DNS rebinding: a hostile site pointing its own name
   * at this machine. Default: the app origin's host, the listening hostname,
   * and localhost addresses. Add your public names when behind a proxy that
   * passes the original Host.
   */
  allowedHosts?: string[];
  /**
   * How many proxies (load balancers, CDNs) sit in front of this server and
   * append to X-Forwarded-For. The client's address, used for rate limiting,
   * is read that many entries from the right. Default 0: the socket's
   * address. Set it only to the exact number, or clients can forge their address.
   * Not on AWS Lambda, where only the first, client-written entry reaches the
   * server: use clientAddressFrom there.
   */
  trustedProxies?: number;
  /**
   * Where the client's address comes from on hosts whose X-Forwarded-For
   * cannot be trusted at any count of trustedProxies, as on AWS Lambda.
   *
   * - `"cloudfront"`: CloudFront's `CloudFront-Viewer-Address` header. Needs
   *   originSecret, so only requests that came through CloudFront are read.
   *   A request with the secret but without the header is answered 502: the
   *   origin request policy does not forward it.
   * - `"lambda"`: the caller's address that Lambda Web Adapter passes in
   *   `x-amzn-request-context`, for a function URL with nothing in front.
   *   Read only when running on Lambda; requests without it, such as the
   *   adapter's readiness check, use the socket's address.
   *
   * X-Forwarded-For is not used, so trustedProxies must be 0.
   *
   * @experimental
   */
  clientAddressFrom?: 'cloudfront' | 'lambda';
  /**
   * Host names a proxy in front sends in place of the public one, such as a
   * Lambda function URL's own name behind CloudFront. Requests for them are
   * answered as the app's public origin, so links, redirects and the
   * cross-site check see the real site. `*.on.aws` matches any name ending
   * in `.on.aws`.
   */
  originHosts?: string[];
  /**
   * A secret the proxy in front sends in the `x-pexis-origin-secret` header,
   * as a CloudFront origin custom header. Requests without it are refused,
   * so nobody can reach the server around the proxy. The header never
   * reaches the app.
   */
  originSecret?: string;
  /**
   * A folder of files served as they are, before the app: public/ for
   * images, fonts and icons. pexis build and pexis dev set it for you.
   */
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

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];
const ORIGIN_SECRET = 'x-pexis-origin-secret';
const VIEWER_ADDRESS = 'cloudfront-viewer-address';
const REQUEST_CONTEXT = 'x-amzn-request-context';
/** Methods the Fetch standard forbids in a Request, which a client can still send. */
const FORBIDDEN_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK']);

/**
 * The address from CloudFront-Viewer-Address, which is the address and the
 * port: "198.51.100.10:46532", or an IPv6 address with the port after its
 * last colon, bracketed or not. Anything else, such as two values joined by
 * a comma, gives undefined.
 */
function viewerAddress(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.trim();
  const bracketed = /^\[([^\]]+)\]:\d{1,5}$/.exec(v);
  const port = v.lastIndexOf(':');
  const host = bracketed ? bracketed[1]! : port > 0 && /^\d{1,5}$/.test(v.slice(port + 1)) ? v.slice(0, port) : '';
  return isIP(host) ? host : undefined;
}

/** The caller's address from Lambda Web Adapter's request context, as JSON. */
function lambdaCaller(value: string | string[] | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const context = JSON.parse(value) as { http?: { sourceIp?: unknown }; identity?: { sourceIp?: unknown } } | null;
    const address = context?.http?.sourceIp ?? context?.identity?.sourceIp;
    return typeof address === 'string' && isIP(address) ? address : undefined;
  } catch {
    return undefined;
  }
}

/** Compares in time that does not depend on where the strings differ. */
function sameSecret(given: string, expected: string): boolean {
  const a = new TextEncoder().encode(given);
  const b = new TextEncoder().encode(expected);
  let diff = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) diff |= (a[i] ?? 0) ^ b[i]!;
  return diff === 0;
}
/** How often serve() runs the app's background work (app.tick()). */
const TICK_MS = 30_000;
const isLoopback = (host: string | undefined): boolean => {
  const name = hostFromHeader(host);
  return name !== null && LOOPBACK.includes(name);
};
const isLoopbackAddress = (address: string | undefined): boolean =>
  address !== undefined && (address === '::1' || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/i.test(address));

/** The port in a Host header that hostFromHeader() accepted, or undefined without one. */
function portOf(host: string): number | undefined {
  const match = /:(\d{1,5})$/.exec(host.trim());
  return match ? Number(match[1]) : undefined;
}

/**
 * Whether the client reset a TCP connection before its request was answered.
 * Its address can no longer be read (often not even when the connection is
 * accepted), so running the request would skip the rate limits that count
 * by address, and the answer could not be delivered anyway. A Unix socket
 * has neither address, and is not this.
 */
const peerGone = (socket: Socket): boolean => !socket.remoteAddress && Boolean(socket.localAddress);

/** Waits until a response can take more data, or is closed. */
function drained(res: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      res.off('drain', done);
      res.off('close', done);
      res.off('error', done);
      resolve();
    };
    res.on('drain', done);
    res.on('close', done);
    res.on('error', done);
  });
}

/**
 * The host name from a Host header, without the port, lowercased; null if the
 * header is malformed.
 *
 * @category plugins
 */
export const hostName = hostFromHeader;

/** How many Host headers a request sent; rawHeaders keeps every one, as name and value pairs. */
function hostCount(rawHeaders: string[]): number {
  let count = 0;
  for (let i = 0; i < rawHeaders.length; i += 2) if (rawHeaders[i]!.toLowerCase() === 'host') count++;
  return count;
}

function toRequest(req: IncomingMessage, base: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (key === ORIGIN_SECRET) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(key, v);
    else if (value !== undefined) headers.set(key, value);
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const init: RequestInit & { duplex?: 'half' } = { method: req.method ?? 'GET', headers };
  if (hasBody) {
    init.body = Readable.toWeb(req) as ReadableStream<Uint8Array>;
    init.duplex = 'half';
  }
  // Concatenated, not resolved: resolving "//evil.example/x" against the base
  // would make evil.example the host. The path is checked to start with "/"
  // before this is called.
  return new Request(new URL(`${base}${req.url}`), init);
}

type Servable = FetchHandler | { fetch: FetchHandler; config?: { origin: string }; matches?: (request: Request) => boolean; tick?: () => Promise<void>; stop?: () => Promise<void> };

/** How long a stop may take before the process exits anyway, so a restart is not held up. */
const STOP_MS = 2_000;
const stoppers = new Set<() => Promise<void>>();
const SIGNALS = ['SIGTERM', 'SIGINT'] as const;

async function onSignal(signal: NodeJS.Signals): Promise<void> {
  // A second signal while stopping ends the process at once, as it would have.
  for (const s of SIGNALS) process.off(s, onSignal);
  const all = Promise.all([...stoppers].map((stop) => stop().catch(() => {})));
  await Promise.race([all, new Promise((resolve) => setTimeout(resolve, STOP_MS).unref())]);
  // Exit as the signal would have, unless the app listens for it itself.
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
}

/** Stops the server and tells the app (app.stop()) when the process is asked to stop. */
function stopOnSignals(stop: () => Promise<void>): () => void {
  if (stoppers.size === 0) for (const s of SIGNALS) process.on(s, onSignal);
  stoppers.add(stop);
  return () => {
    stoppers.delete(stop);
    if (stoppers.size === 0) for (const s of SIGNALS) process.off(s, onSignal);
  };
}

/**
 * Answers one Node request with the app: the Host check, the public origin,
 * the client's address, public files, and the response, streamed. Shared by
 * serve() and toNodeHandler(), so a mounted app behaves as a served one.
 */
function nodeResponder(app: Servable, options: ServeOptions & { listening?: string }) {
  const handler: FetchHandler = typeof app === 'function' ? app : (request, connection) => app.fetch(request, connection);
  const appHost = typeof app === 'function' ? undefined : app.config?.origin ? new URL(app.config.origin).hostname : undefined;
  const allowed = new Set([...LOOPBACK, ...(options.listening ? [options.listening] : []), ...(appHost ? [appHost] : []), ...(options.allowedHosts ?? [])].map((h) => h.toLowerCase()));
  // The public origin, for requests to the app's own host name, so links,
  // redirects and the cross-site check see the real scheme behind a TLS proxy.
  const publicOrigin = typeof app === 'function' || !app.config?.origin ? null : new URL(app.config.origin);
  const proxyNames = (options.originHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean);
  const viaProxy = (host: string) => proxyNames.some((name) => (name.startsWith('*.') ? host.endsWith(name.slice(1)) && host.length > name.length - 1 : host === name));
  const secret = options.originSecret ?? '';
  if (options.originSecret !== undefined && secret.length < 16) throw new Error('originSecret must be at least 16 characters: a long random value, kept in a secret store.');
  const from = options.clientAddressFrom;
  if (from !== undefined && from !== 'cloudfront' && from !== 'lambda') throw new Error(`clientAddressFrom must be "cloudfront" or "lambda", not "${String(from).slice(0, 40)}".`);
  if (from && (options.trustedProxies ?? 0) > 0) throw new Error('clientAddressFrom replaces X-Forwarded-For: set trustedProxies (PEXIS_TRUSTED_PROXIES) to 0 or leave it out. Check the Dockerfile too: an ENV line in the image sets it even when the host does not.');
  // Without the secret, anyone who reaches the server directly could send
  // the header and choose their own address.
  if (from === 'cloudfront' && !secret) throw new Error('clientAddressFrom "cloudfront" needs originSecret, so only requests through CloudFront are read.');
  // Off Lambda nothing replaces a client's own x-amzn-request-context.
  const onLambda = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME);
  const files = options.publicDir ? publicFiles(options.publicDir) : null;
  // A Node server goes on running after a response, so work such as a job
  // can start at once; on Lambda the sandbox is frozen once it answers.
  const waitUntil = onLambda ? undefined : (work: Promise<unknown>) => void work.catch((error: unknown) => console.error('[pexis] Work after a response failed:', error instanceof Error ? error.name : 'Error'));

  /** The client's address, or null when the proxy left out the header it must send. */
  function clientOf(req: IncomingMessage): string | undefined | null {
    if (from === 'cloudfront') return viewerAddress(req.headers[VIEWER_ADDRESS]) ?? null;
    if (from === 'lambda') return (onLambda ? lambdaCaller(req.headers[REQUEST_CONTEXT]) : undefined) ?? req.socket.remoteAddress;
    const forwarded = req.headers['x-forwarded-for'];
    return forwardedClient(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? null), options.trustedProxies ?? 0);
  }

  /** The request's origin and client address, or a reason to refuse it. */
  function baseOf(req: IncomingMessage): { base: string; clientAddress: string | undefined } | { refuse: number; message: string } {
    if (secret) {
      const given = req.headers[ORIGIN_SECRET];
      if (typeof given !== 'string' || !sameSecret(given, secret)) return { refuse: 403, message: 'Blocked request: this server answers only through its proxy.' };
    }
    // Node keeps the first Host and drops the rest, while a proxy in front may
    // read another, so the two would disagree on the host. RFC 9112 requires 400.
    if (hostCount(req.rawHeaders) > 1) return { refuse: 400, message: 'Bad request: more than one Host header.' };
    const host = hostName(req.headers.host);
    if (!host || !(allowed.has(host) || viaProxy(host))) {
      return { refuse: 403, message: `Blocked request: this server does not answer to the host "${String(req.headers.host ?? '').slice(0, 100)}". Add it to allowedHosts if it is yours.` };
    }
    // The URL parser refuses a port past 65535, and would throw later.
    const port = portOf(String(req.headers.host));
    if (port !== undefined && (port < 1 || port > 65535)) return { refuse: 400, message: 'Bad request: the Host header has no valid port.' };
    // Only origin-form targets ("/path?query"). Proxy-style absolute URLs and
    // "*" are refused, so the URL is always built from a checked host.
    if (!req.url?.startsWith('/')) return { refuse: 400, message: 'Bad request target.' };
    // The Fetch standard forbids these methods, so no Request can carry them:
    // building one would throw, answer 500 and log a stack trace on every try.
    // 501, since no page on this server can support them.
    if (FORBIDDEN_METHODS.has((req.method ?? '').toUpperCase())) return { refuse: 501, message: 'This server does not support that method.' };
    const clientAddress = clientOf(req);
    // Refused rather than counted under one shared address, so a policy that
    // does not forward the header shows up on the first request.
    if (clientAddress === null) return { refuse: 502, message: 'Bad gateway: CloudFront did not send CloudFront-Viewer-Address. Forward it in the origin request policy, as the managed AllViewerExceptHostHeader policy does.' };
    // The Host header has passed the allowlist above, so it can name the base.
    return { clientAddress, base: publicOrigin && (host === publicOrigin.hostname.toLowerCase() || viaProxy(host)) ? publicOrigin.origin : `http://${String(req.headers.host).trim().toLowerCase()}` };
  }

  async function respond(req: IncomingMessage, res: ServerResponse, base: string, clientAddress: string | undefined): Promise<void> {
    try {
      const request = toRequest(req, base);
      const response = (files && (await files(request))) ?? (await handler(request, { ...(clientAddress ? { clientAddress } : {}), ...(waitUntil ? { waitUntil } : {}) }));
      const cookies = response.headers.getSetCookie();
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') res.setHeader(key, value);
      });
      if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      res.statusCode = response.status;
      if (response.body) {
        // A client that goes away cancels the body, so a long-lived stream
        // (server-sent events) stops producing instead of running forever.
        const reader = response.body.getReader();
        const cancel = (): void => void reader.cancel().catch(() => {});
        res.once('close', cancel);
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done || res.destroyed) break;
            // A client that stops reading must not make the server hold the
            // whole body in memory: wait until the socket takes more.
            if (!res.write(value)) await drained(res);
          }
        } finally {
          res.off('close', cancel);
        }
      }
      res.end();
    } catch (error) {
      console.error(error);
      if (!res.headersSent) res.statusCode = 500;
      res.end('Internal server error');
    }
  }

  function refuse(res: ServerResponse, status: number, message: string): void {
    res.statusCode = status;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end(message);
  }

  return { baseOf, respond, refuse, files };
}

/**
 * Serves an app (anything with a fetch method) or a plain fetch handler with
 * node:http.
 *
 * Requests for a host name the server does not answer to are refused with
 * 403, and files in publicDir are answered before the app. Errors are logged
 * and answered with 500. The app's background work (`app.tick()`, such as
 * due jobs) runs every 30 seconds; on AWS Lambda it runs when Lambda Web
 * Adapter passes a scheduled event to `AWS_LWA_PASS_THROUGH_PATH` instead.
 * On SIGTERM or SIGINT it stops listening and calls `app.stop()`, which
 * aborts `ctx.signal` on running requests and lets plugins record work cut
 * off, waiting at most two seconds, then exits as the signal would have
 * (unless the app listens for the signal itself). With `stopOnSignals: false`
 * it does none of this, and the app stops the server and calls `app.stop()`.
 *
 * @example
 * ```ts
 * import { serve } from '@pexis/node';
 * import app from './app.js';
 *
 * serve(app, { port: 3000 });
 * ```
 *
 * @param app The app from createApp(), or a fetch handler.
 * @param options Where to listen, and what to trust. Default: port 3000 on localhost.
 * @returns The Node server, already listening. Listen for its "error" event to catch a port that is taken.
 */
export function serve(app: Servable, options: ServeOptions = {}): Server {
  const port = options.port ?? 3000;
  const hostname = options.hostname ?? 'localhost';
  const node = nodeResponder(app, { ...options, listening: hostname });
  const tick = typeof app === 'function' || !app.tick ? null : app.tick.bind(app);
  // On AWS Lambda the sandbox is frozen between requests, so a timer would
  // fire at random. Lambda Web Adapter passes events that are not web
  // requests (a schedule) to this path on the loopback address instead.
  const lambdaEvents = process.env.AWS_LAMBDA_FUNCTION_NAME ? (process.env.AWS_LWA_PASS_THROUGH_PATH ?? '/events') : null;
  const server = createServer((req, res) => {
    if (peerGone(req.socket)) return void req.socket.destroy();
    // The Host header alone is the client's to choose: the event must also
    // come from this machine, where Lambda Web Adapter runs.
    if (tick && lambdaEvents && req.method === 'POST' && req.url === lambdaEvents && isLoopback(req.headers.host) && isLoopbackAddress(req.socket.remoteAddress)) {
      // Ticks only run work that is due, so a stray call does no harm.
      req.resume();
      void tick().finally(() => res.writeHead(204).end());
      return;
    }
    const at = node.baseOf(req);
    if ('refuse' in at) return node.refuse(res, at.refuse, at.message);
    void node.respond(req, res, at.base, at.clientAddress);
  });
  if (tick && !lambdaEvents) {
    // Background work for a long-running server. unref() lets the process
    // exit when nothing else keeps it alive.
    const timer = setInterval(() => void tick(), TICK_MS);
    timer.unref();
    server.on('close', () => clearInterval(timer));
  }
  const appStop = typeof app === 'function' || !app.stop ? null : app.stop.bind(app);
  if (options.stopOnSignals !== false) {
    const forget = stopOnSignals(async () => {
      server.close();
      server.closeIdleConnections();
      await appStop?.();
    });
    server.on('close', forget);
  }
  server.listen(port, hostname);
  return server;
}

/**
 * Options for toNodeHandler(): those of serve() other than where to listen
 * and when to stop, since the existing server already listens, and its app
 * calls `app.stop()` when it stops.
 */
export interface NodeHandlerOptions extends Omit<ServeOptions, 'port' | 'hostname' | 'stopOnSignals'> {}

/**
 * Mounts a Pexis app inside an existing Node server, as middleware for
 * Express, Connect, Fastify (through @fastify/middie) or a plain http server.
 *
 * Pexis answers the requests it has a route for (its pages, /actions/... and
 * /pexis/..., and files in publicDir) and passes every other request to next(),
 * so the existing site keeps working around it. Without next, it answers
 * everything. Mount it before any body parser, so Pexis reads the request
 * body itself, with its own limits.
 *
 * A request for a host name the app does not answer to goes to next(), or is
 * refused with 403 without it.
 *
 * @example In an Express app
 * ```ts
 * import express from 'express';
 * import { toNodeHandler } from '@pexis/node';
 * import app from './app.js';
 *
 * const site = express();
 * site.use(toNodeHandler(app));
 * site.listen(3000);
 * ```
 *
 * @param app The app from createApp(), or a fetch handler.
 * @param options What to trust, and where public files are. Default: none.
 * @returns Node middleware: `(req, res, next?)`.
 */
export function toNodeHandler(app: Servable, options: NodeHandlerOptions = {}): (req: IncomingMessage, res: ServerResponse, next?: (error?: unknown) => void) => void {
  const node = nodeResponder(app, options);
  const matches = typeof app === 'function' || !app.matches ? null : app.matches.bind(app);
  return (req, res, next) => {
    // Checked before any await, as in serve().
    if (peerGone(req.socket)) return void req.socket.destroy();
    const at = node.baseOf(req);
    if ('refuse' in at) {
      if (next) return next();
      return node.refuse(res, at.refuse, at.message);
    }
    // Nothing a request does may become an unhandled rejection, which would
    // end the whole process and every other request with it.
    (async () => {
      if (next) {
        const probe = new Request(new URL(`${at.base}${req.url}`), { method: req.method ?? 'GET' });
        const ours = (matches ? matches(probe) : true) || (node.files ? Boolean(await node.files(probe)) : false);
        if (!ours) return next();
      }
      await node.respond(req, res, at.base, at.clientAddress);
    })().catch((error: unknown) => {
      console.error(error);
      if (res.headersSent) return void res.destroy();
      res.statusCode = 500;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('Internal server error');
    });
  };
}
