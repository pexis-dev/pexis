// Request context storage: found on the host, installed by an adapter, or
// missing (a host without AsyncLocalStorage), where pages still work with ctx.
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { getContext, hasContextStorage, peekContext, runWithContext, setContextStorage, type ContextStorage } from '../src/context.js';
import { definePage } from '../src/page.js';
import type { Context } from '../src/types.js';

const KEY = Symbol.for('pexis.context-storage');
const origin = 'https://example.com';
// Back to "not detected yet", so the next call detects again.
const reset = () => {
  (globalThis as Record<symbol, unknown>)[KEY] = undefined;
};
afterEach(reset);

function Greeting() {
  return <p>Path: {getContext().url.pathname}</p>;
}

const viaGetContext = definePage({ path: '/implicit', head: { title: 'Implicit', description: 'Uses getContext.' }, render: () => <Greeting /> });
const viaCtx = definePage({ path: '/explicit', head: { title: 'Explicit', description: 'Uses ctx.' }, render: ({ ctx }) => <p>Path: {ctx.url.pathname}</p> });
const app = () => createApp({ origin, pages: [viaGetContext, viaCtx] });
const text = async (path: string) => (await app().fetch(new Request(`${origin}${path}`))).text();

describe('context storage', () => {
  it('is found on Node through process.getBuiltinModule, and follows a request across await', async () => {
    reset();
    expect(hasContextStorage()).toBe(true);
    expect(await text('/implicit')).toContain('<p>Path: /implicit</p>');
  });

  it('says clearly when getContext() is called outside a request', () => {
    reset();
    expect(peekContext()).toBeUndefined();
    expect(() => getContext()).toThrow('outside a request');
  });

  it('without storage, getContext() explains what to do, and pages that use ctx still work', async () => {
    setContextStorage(null);
    expect(hasContextStorage()).toBe(false);
    expect(peekContext()).toBeUndefined();
    expect(() => getContext()).toThrow('nodejs_compat');
    // runWithContext still runs the work, just without storage.
    expect(runWithContext({} as Context, () => 42)).toBe(42);
    expect(await text('/explicit')).toContain('<p>Path: /explicit</p>');
    // A page that needs getContext() fails as a server error, not a crash.
    const failing = await app().fetch(new Request(`${origin}/implicit`));
    expect(failing.status).toBe(500);
  });

  it('uses storage an adapter installs', async () => {
    let current: Context | undefined;
    let runs = 0;
    const simple: ContextStorage = {
      run(ctx, fn) {
        runs++;
        const before = current;
        current = ctx;
        try {
          return fn();
        } finally {
          current = before;
        }
      },
      get: () => current,
    };
    setContextStorage(simple);
    expect(hasContextStorage()).toBe(true);
    await text('/explicit');
    expect(runs).toBeGreaterThan(0);
  });

  it('is shared by two copies of the core in one process', () => {
    const shared: ContextStorage = { run: (_ctx, fn) => fn(), get: () => ({ url: new URL(`${origin}/other-copy`) }) as Context };
    // What a second copy of the core would do: write under the same registered symbol.
    (globalThis as Record<symbol, unknown>)[KEY] = shared;
    expect(getContext().url.pathname).toBe('/other-copy');
  });
});
