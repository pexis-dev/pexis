// Implicit request context. getContext() returns the context of the request
// being handled, without passing it through every component.
//
// It needs storage that follows a request across `await`: AsyncLocalStorage.
// The core finds it without importing anything host-specific, through
// process.getBuiltinModule('node:async_hooks'), which Node (22.3+), Bun and
// Deno provide; Cloudflare Workers provide it with the nodejs_compat flag.
// Adapters or tests can also install storage with setContextStorage().

import type { Context } from './types.js';

/**
 * Storage that follows a request across `await`, such as AsyncLocalStorage.
 * Pexis finds it on Node, Bun, Deno and Workers (with nodejs_compat); adapters
 * and tests can install their own.
 *
 * @category plugins
 */
export interface ContextStorage {
  /** Runs fn with ctx as the current context. */
  run<T>(ctx: Context, fn: () => T): T;
  /** The current context, or undefined outside a request. */
  get(): Context | undefined;
}

// Kept on globalThis under a registered symbol, so two copies of the core in
// one process (a common bundling accident) still share one storage.
const KEY = Symbol.for('pexis.context-storage');
type Holder = { [KEY]?: ContextStorage | null };
const holder = globalThis as Holder;

interface AsyncLocalStorageLike<T> {
  run<R>(store: T, fn: () => R): R;
  getStore(): T | undefined;
}

function detect(): ContextStorage | null {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const hooks = proc?.getBuiltinModule?.('node:async_hooks') as
    | { AsyncLocalStorage?: new <T>() => AsyncLocalStorageLike<T> }
    | undefined;
  if (!hooks?.AsyncLocalStorage) return null;
  const als = new hooks.AsyncLocalStorage<Context>();
  return { run: (ctx, fn) => als.run(ctx, fn), get: () => als.getStore() };
}

function storage(): ContextStorage | null {
  if (holder[KEY] === undefined) holder[KEY] = detect();
  return holder[KEY] ?? null;
}

/**
 * Installs request context storage, replacing the detected one. Pass null to turn it off.
 *
 * @category plugins
 * @param next The storage, or null.
 */
export function setContextStorage(next: ContextStorage | null): void {
  holder[KEY] = next;
}

/**
 * The current request's context, or undefined outside a request. Never throws.
 *
 * @category plugins
 */
export function peekContext(): Context | undefined {
  return storage()?.get();
}

/** Whether request context storage is available on this host. */
export function hasContextStorage(): boolean {
  return storage() !== null;
}

/**
 * Runs fn with ctx as the current request's context, so getContext() finds it.
 *
 * @category plugins
 * @param ctx The request's context.
 * @param fn The work to run in it.
 */
export function runWithContext<T>(ctx: Context, fn: () => T): T {
  const s = storage();
  return s ? s.run(ctx, fn) : fn();
}

/**
 * The context of the request being handled. A plain function, not a hook:
 * call it anywhere, in any order, during a request.
 */
export function getContext(): Context {
  const s = storage();
  if (!s) {
    throw new Error(
      'getContext() needs AsyncLocalStorage, and this host does not provide it (on Cloudflare Workers, turn on the nodejs_compat flag). Install storage with setContextStorage(), or pass ctx explicitly.',
    );
  }
  const ctx = s.get();
  if (!ctx) {
    throw new Error(
      'getContext() was called outside a request: at module load, or in a callback that outlived its request. Call it while rendering a page or handling an action, or pass ctx explicitly.',
    );
  }
  return ctx;
}
