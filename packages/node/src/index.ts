// Node adapter: serves a Pexis app with node:http, and installs request context
// storage (AsyncLocalStorage) so getContext() works. Kept out of the core so
// the core runs unchanged on Bun, Deno and Workers.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { forwardedClient, hostFromHeader, setContextStorage, type Connection, type Context } from '@pexis/core';
import { publicFiles } from './static.js';

export { publicFiles, type PublicFiles } from './static.js';

export type FetchHandler = (request: Request, connection?: Connection) => Response | Promise<Response>;

const storage = new AsyncLocalStorage<Context>();

/**
 * Installs AsyncLocalStorage for getContext(). The core already detects it on
 * Node 22.3 and later; this is for older runtimes and for explicit setups.
 */
export function installContextStorage(): void {
  setContextStorage({ run: (ctx, fn) => storage.run(ctx, fn), get: () => storage.getStore() });
}

export interface ServeOptions {
  port?: number;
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
   */
  trustedProxies?: number;
  /**
   * A folder of files served as they are, before the app: public/ for
   * images, fonts and icons. pexis build and pexis dev set it for you.
   */
  publicDir?: string;
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** The host name from a Host header, without the port, lowercased; null if the header is malformed. */
export const hostName = hostFromHeader;

function toRequest(req: IncomingMessage, base: string): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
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

/** Serves an app (anything with a fetch method) or a plain fetch handler. */
export function serve(app: FetchHandler | { fetch: FetchHandler; config?: { origin: string } }, options: ServeOptions = {}): Server {
  const handler: FetchHandler = typeof app === 'function' ? app : (request, connection) => app.fetch(request, connection);
  const port = options.port ?? 3000;
  const hostname = options.hostname ?? 'localhost';
  const appHost = typeof app === 'function' ? undefined : app.config?.origin ? new URL(app.config.origin).hostname : undefined;
  const allowed = new Set(
    [...LOOPBACK, hostname, ...(appHost ? [appHost] : []), ...(options.allowedHosts ?? [])].map((h) => h.toLowerCase()),
  );
  // The public origin, for requests to the app's own host name, so links,
  // redirects and the cross-site check see the real scheme behind a TLS proxy.
  const publicOrigin = typeof app === 'function' || !app.config?.origin ? null : new URL(app.config.origin);

  const files = options.publicDir ? publicFiles(options.publicDir) : null;

  const server = createServer(async (req, res) => {
    const host = hostName(req.headers.host);
    if (!host || !allowed.has(host)) {
      res.statusCode = 403;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end(`Blocked request: this server does not answer to the host "${String(req.headers.host ?? '').slice(0, 100)}". Add it to allowedHosts if it is yours.`);
      return;
    }
    // Only origin-form targets ("/path?query"). Proxy-style absolute URLs and
    // "*" are refused, so the URL is always built from a checked host.
    if (!req.url?.startsWith('/')) {
      res.statusCode = 400;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end('Bad request target.');
      return;
    }
    // The Host header has passed the allowlist above, so it can name the base.
    const base = publicOrigin && host === publicOrigin.hostname.toLowerCase() ? publicOrigin.origin : `http://${String(req.headers.host).trim().toLowerCase()}`;
    try {
      const forwarded = req.headers['x-forwarded-for'];
      const clientAddress = forwardedClient(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? null), options.trustedProxies ?? 0);
      const request = toRequest(req, base);
      const response = (files && (await files(request))) ?? (await handler(request, clientAddress ? { clientAddress } : {}));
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
            if (done) break;
            res.write(value);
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
  });

  server.listen(port, hostname);
  return server;
}
