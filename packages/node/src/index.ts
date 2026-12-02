// Node adapter: serves a Pexis app with node:http, and installs request context
// storage (AsyncLocalStorage) so getContext() works. Kept out of the core so
// the core runs unchanged on Bun, Deno and Workers.

import { AsyncLocalStorage } from 'node:async_hooks';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Readable } from 'node:stream';
import { forwardedClient, setContextStorage, type Connection, type Context } from '@pexis/core';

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
}

const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** The host name from a Host header, without the port, lowercased. */
export function hostName(header: string | undefined): string | null {
  if (!header) return null;
  const value = header.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? null : value.slice(0, end + 1);
  }
  return value.split(':')[0] || null;
}

function toRequest(req: IncomingMessage, origin: string): Request {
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
  return new Request(new URL(req.url ?? '/', origin), init);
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
  // A fixed origin, not the Host header, so a forged Host cannot change URLs.
  const origin = `http://${hostname}:${port}`;

  const server = createServer(async (req, res) => {
    const host = hostName(req.headers.host);
    if (!host || !allowed.has(host)) {
      res.statusCode = 403;
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.end(`Blocked request: this server does not answer to the host "${String(req.headers.host ?? '').slice(0, 100)}". Add it to allowedHosts if it is yours.`);
      return;
    }
    try {
      const forwarded = req.headers['x-forwarded-for'];
      const clientAddress = forwardedClient(req.socket.remoteAddress, Array.isArray(forwarded) ? forwarded.join(',') : (forwarded ?? null), options.trustedProxies ?? 0);
      const response = await handler(toRequest(req, origin), clientAddress ? { clientAddress } : {});
      const cookies = response.headers.getSetCookie();
      response.headers.forEach((value, key) => {
        if (key !== 'set-cookie') res.setHeader(key, value);
      });
      if (cookies.length > 0) res.setHeader('set-cookie', cookies);
      res.statusCode = response.status;
      if (response.body) {
        for await (const chunk of response.body) res.write(chunk);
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
