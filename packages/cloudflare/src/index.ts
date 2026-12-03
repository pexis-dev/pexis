// Cloudflare Workers adapter.
//
//   import app from './app.js';
//   import { worker } from '@pexis/cloudflare';
//   export default worker(app);
//
// Needs the nodejs_compat compatibility flag, which gives Workers the
// AsyncLocalStorage that getContext() uses. The Worker's bindings (env) and
// waitUntil are available to pages, actions and plugins as ctx.cloudflare.
// Cloudflare routes requests by host name, so no Host checking is needed.

import { definePlugin, type Context, type Plugin } from '@pexis/core';

/**
 * The parts of a Worker's execution context (the third argument to its
 * `fetch`) that this adapter uses.
 *
 * @category plugins
 */
export interface ExecutionContextLike {
  /** Keeps the Worker running until the promise settles, after the response is sent. */
  waitUntil(promise: Promise<unknown>): void;
  /** Sends the request on to the origin server if the Worker throws. Not used by Pexis. */
  passThroughOnException?(): void;
}

/**
 * What a page, action or plugin sees as `ctx.cloudflare` on Cloudflare Workers.
 *
 * Present only when the `cloudflare` plugin is added and the app runs
 * through `worker`.
 */
export interface CloudflareBindings<Env = Record<string, unknown>> {
  /**
   * The Worker's bindings, as set up in the Wrangler configuration: KV
   * namespaces, D1 databases, secrets and other variables, by name.
   */
  env: Env;
  /** Keeps work going after the response is sent, such as logging. */
  waitUntil(promise: Promise<unknown>): void;
}

declare module '@pexis/core' {
  interface Context {
    /** The Worker's bindings and waitUntil. Present when running on Cloudflare Workers. */
    cloudflare?: CloudflareBindings;
  }
}

// Bindings for each request, looked up by the Request object itself.
const bindings = new WeakMap<Request, CloudflareBindings>();

type AppLike = { fetch(request: Request, connection?: { clientAddress?: string }): Promise<Response> };

/**
 * Turns an app into a Worker's default export.
 *
 * Each request's bindings are kept for the `cloudflare` plugin, and the
 * client's address is taken from the CF-Connecting-IP header, which
 * Cloudflare sets at its edge. Needs the `nodejs_compat` compatibility flag.
 *
 * @param app The app from `createApp()`.
 * @returns An object with the `fetch(request, env, ctx)` method Workers call.
 * @example
 * ```ts
 * import { worker } from '@pexis/cloudflare';
 * import app from './app.js';
 *
 * export default worker(app);
 * ```
 */
export function worker<Env = Record<string, unknown>>(app: AppLike): { fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> } {
  return {
    fetch(request, env, ctx) {
      bindings.set(request, { env: env as Record<string, unknown>, waitUntil: (p) => ctx.waitUntil(p) });
      // Cloudflare sets CF-Connecting-IP at its edge and overwrites any value a
      // client sends, so on Workers it is the real client address.
      const clientAddress = request.headers.get('cf-connecting-ip');
      return app.fetch(request, clientAddress ? { clientAddress } : {});
    },
  };
}

/** Exposes the Worker's bindings as ctx.cloudflare. Add it to the app's plugins. */
export function cloudflare(): Plugin {
  return definePlugin({
    name: 'cloudflare',
    setup(api) {
      api.use(async (ctx: Context, next) => {
        const found = bindings.get(ctx.request);
        if (found) ctx.cloudflare = found;
        return next();
      });
    },
  });
}
