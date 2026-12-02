// Bun adapter. Bun speaks the Fetch API natively, so the app's fetch handler
// is the server; this adds the same Host checking as the Node adapter.
// getContext() works without setup: Bun provides AsyncLocalStorage, which the
// core finds through process.getBuiltinModule.

import { forwardedClient, type Connection } from '@pexis/core';

export type FetchHandler = (request: Request, connection?: Connection) => Response | Promise<Response>;

export interface ServeOptions {
  port?: number;
  hostname?: string;
  /** Host names this server answers to. Default: the app origin's host and localhost addresses. Stops DNS rebinding. */
  allowedHosts?: string[];
  /** How many proxies in front of this server append to X-Forwarded-For. Default 0. See @pexis/node. */
  trustedProxies?: number;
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

export function hostAllowed(request: Request, allowed: ReadonlySet<string>): boolean {
  const header = request.headers.get('host');
  if (!header) return false;
  const value = header.trim().toLowerCase();
  const host = value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : value.split(':')[0];
  return !!host && allowed.has(host);
}

/** Wraps an app's fetch with Host checking. Exported for tests and custom servers. */
export function guarded(app: FetchHandler | { fetch: FetchHandler; config?: { origin: string } }, options: ServeOptions = {}): FetchHandler {
  const handler: FetchHandler = typeof app === 'function' ? app : (request, connection) => app.fetch(request, connection);
  const appHost = typeof app === 'function' ? undefined : app.config?.origin ? new URL(app.config.origin).hostname : undefined;
  const allowed = new Set([...LOOPBACK, options.hostname ?? 'localhost', ...(appHost ? [appHost] : []), ...(options.allowedHosts ?? [])].map((h) => h.toLowerCase()));
  return (request, connection) => {
    if (!hostAllowed(request, allowed)) {
      return new Response('Blocked request: this server does not answer to that host. Add it to allowedHosts if it is yours.', {
        status: 403,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });
    }
    return handler(request, connection);
  };
}

export function serve(app: FetchHandler | { fetch: FetchHandler; config?: { origin: string } }, options: ServeOptions = {}): BunServer {
  const bun = (globalThis as { Bun?: BunGlobal }).Bun;
  if (!bun) throw new Error('@pexis/bun: run this with Bun. On Node, use @pexis/node.');
  const handler = guarded(app, options);
  return bun.serve({
    port: options.port ?? 3000,
    hostname: options.hostname ?? 'localhost',
    fetch: (request, server) => {
      const clientAddress = forwardedClient(server.requestIP(request)?.address, request.headers.get('x-forwarded-for'), options.trustedProxies ?? 0);
      return handler(request, clientAddress ? { clientAddress } : {});
    },
  });
}
