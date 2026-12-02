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

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

export interface CloudflareBindings<Env = Record<string, unknown>> {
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

type AppLike = { fetch(request: Request): Promise<Response> };

/** The Worker's default export. */
export function worker<Env = Record<string, unknown>>(app: AppLike): { fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> } {
  return {
    fetch(request, env, ctx) {
      bindings.set(request, { env: env as Record<string, unknown>, waitUntil: (p) => ctx.waitUntil(p) });
      return app.fetch(request);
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
