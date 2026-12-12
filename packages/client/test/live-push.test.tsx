/** @jsxImportSource @pexis/core */
// Push for live regions, on the server: the stream that tells open pages a
// region changed, carrying only its name and params.
import { createApp, definePage } from '@pexis/core';
import { describe, expect, it, vi } from 'vitest';
import { defineLive, live, LIVE_EVENTS_PATH, type LiveRelay } from '../src/live.js';

const ORIGIN = 'https://shop.example';

function regions(push = true) {
  const stock = defineLive({ name: 'stock', every: 60, push, render: (_ctx, params) => <p>{params.dish ?? 'all'} in stock</p> });
  const menu = defineLive({ name: 'menu', every: 60, push, render: () => <p>Menu</p> });
  return { stock, menu };
}

function appWith(options: { push?: boolean; relay?: LiveRelay } = {}) {
  const { stock, menu } = regions(options.push ?? true);
  const page = definePage({ path: '/', head: { title: 'Menu', description: 'Menu.' }, render: () => <stock.Region params={{ dish: 'soup' }} label="Soup in stock" /> });
  const clock = defineLive({ name: 'clock', every: 5, render: () => <p>Now</p> });
  return { stock, menu, clock, app: createApp({ origin: ORIGIN, pages: [page], plugins: [live([stock, menu, clock], options.relay ? { relay: options.relay } : {})] }) };
}

const eventsUrl = (...keys: string[]) => `${ORIGIN}${LIVE_EVENTS_PATH}?${new URLSearchParams(keys.map((k) => ['r', k]))}`;

/** Opens a stream as a page would, and reads what it is sent. */
async function open(app: ReturnType<typeof createApp>, keys: string[], clientAddress = '203.0.113.1') {
  const res = await app.fetch(new Request(eventsUrl(...keys)), { clientAddress });
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let text = '';
  // A read still waiting when the last read() gave up: the next one takes it over, so no chunk is lost.
  let waiting: Promise<ReadableStreamReadResult<Uint8Array>> | null = null;
  return {
    res,
    /** Everything sent so far, after giving queued events a moment to arrive. */
    async read(): Promise<string> {
      if (!reader) return text;
      for (;;) {
        waiting ??= reader.read();
        const next = await Promise.race([waiting, new Promise<null>((resolve) => setTimeout(() => resolve(null), 20))]);
        if (!next) return text;
        waiting = null;
        if (next.done) return text;
        text += decoder.decode(next.value, { stream: true });
      }
    },
    close: () => reader?.cancel(),
  };
}

describe('push for live regions', () => {
  it('marks a pushed region in the page, and leaves others to poll', async () => {
    const pushed = await (await appWith().app.fetch(new Request(`${ORIGIN}/`))).text();
    expect(pushed).toContain('<div px-live="stock" px-live-every="60" px-live-params="dish=soup" px-live-push role="status" aria-label="Soup in stock">');
    const polled = await (await appWith({ push: false }).app.fetch(new Request(`${ORIGIN}/`))).text();
    expect(polled).toContain('<div px-live="stock" px-live-every="60" px-live-params="dish=soup" role="status"');
  });

  it('has no stream when no region is pushed, and changed() then does nothing', async () => {
    const { app, stock } = appWith({ push: false });
    expect((await app.fetch(new Request(eventsUrl('stock')))).status).toBe(404);
    await expect(stock.changed()).resolves.toBeUndefined();
  });

  it('never streams a region that is not pushed', async () => {
    const { app } = appWith();
    expect((await app.fetch(new Request(eventsUrl('clock')))).status).toBe(204);
  });

  it('streams a change to the pages that show the region, with nothing but its name and params', async () => {
    const { app, stock } = appWith();
    const page = await open(app, ['stock?dish=soup']);
    expect(page.res.status).toBe(200);
    expect(page.res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(page.res.headers.get('cache-control')).toBe('no-store, no-transform');
    expect(page.res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(await page.read()).toBe(': live\n\n');
    await stock.changed({ dish: 'soup' });
    expect(await page.read()).toBe(': live\n\nevent: changed\ndata: stock?dish=soup\n\n');
    await page.close();
  });

  it('sends a change only to copies with the same params, or to every copy when changed() has none', async () => {
    const { app, stock, menu } = appWith();
    const page = await open(app, ['stock?dish=soup', 'stock?dish=tart', 'menu']);
    await page.read();
    await stock.changed({ dish: 'tart' });
    await menu.changed();
    await stock.changed();
    expect(await page.read()).toBe(
      ': live\n\n' +
        'event: changed\ndata: stock?dish=tart\n\n' +
        'event: changed\ndata: menu\n\n' +
        'event: changed\ndata: stock?dish=soup\n\nevent: changed\ndata: stock?dish=tart\n\n',
    );
    await page.close();
  });

  it('matches params whatever their order, and sends back the key as the page wrote it', async () => {
    const { app, stock } = appWith();
    const page = await open(app, ['stock?size=large&dish=soup']);
    await page.read();
    await stock.changed({ dish: 'soup', size: 'large' });
    expect(await page.read()).toContain('event: changed\ndata: stock?size=large&dish=soup\n\n');
    await page.close();
  });

  it('ignores keys for other regions or with line breaks, and answers 204 when none is left', async () => {
    const { app } = appWith();
    expect((await app.fetch(new Request(eventsUrl('nope', 'stock?dish=a\nevent: x')))).status).toBe(204);
    expect((await app.fetch(new Request(`${ORIGIN}${LIVE_EVENTS_PATH}`))).status).toBe(204);
  });

  it('holds at most 100 streams for one client address, then tells the page to poll', async () => {
    const { app } = appWith();
    const pages = await Promise.all(Array.from({ length: 100 }, () => open(app, ['menu'], '203.0.113.50')));
    expect(pages.every((p) => p.res.status === 200)).toBe(true);
    expect((await open(app, ['menu'], '203.0.113.50')).res.status).toBe(204);
    // Another address is not affected, and a closed stream frees its place.
    const other = await open(app, ['menu'], '203.0.113.51');
    expect(other.res.status).toBe(200);
    await pages[0]!.close();
    const again = await open(app, ['menu'], '203.0.113.50');
    expect(again.res.status).toBe(200);
    await Promise.all([...pages.slice(1), other, again].map((p) => p.close()));
  });

  it('publishes through a relay given to it, listening only while a page is connected', async () => {
    const published: string[] = [];
    let deliver: ((change: string) => void) | null = null;
    let subscriptions = 0;
    const relay: LiveRelay = {
      publish: (change) => {
        published.push(change);
      },
      subscribe: (fn) => {
        subscriptions++;
        deliver = fn;
        return () => {
          deliver = null;
        };
      },
    };
    const { app, stock } = appWith({ relay });
    await stock.changed({ size: 'large', dish: 'soup' });
    // Params sorted, so every process names the change the same way.
    expect(published).toEqual(['stock?dish=soup&size=large']);
    expect(subscriptions).toBe(0);
    const page = await open(app, ['stock?dish=soup']);
    expect(subscriptions).toBe(1);
    // A change another process published reaches this page.
    deliver!('stock?dish=soup');
    expect(await page.read()).toContain('event: changed\ndata: stock?dish=soup\n\n');
    await page.close();
    expect(deliver).toBeNull();
  });

  it('warns in production when pushed regions have no relay, as for other state kept in one server', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      appWith();
      expect(warn.mock.calls.flat().join('\n')).toContain('live region changes (a pushed region reaches only pages on the server that changed it): live([...], { relay: postgresRelay({ url }) })');
      warn.mockClear();
      appWith({ relay: { publish: () => {}, subscribe: () => () => {} } });
      appWith({ push: false });
      expect(warn.mock.calls.flat().join('\n')).not.toContain('live region changes');
    } finally {
      process.env.NODE_ENV = env;
      warn.mockRestore();
    }
  });

  it('refuses a relay that is not one, and a push that is not true or false', () => {
    const { stock } = regions();
    expect(() => live([stock], { relay: {} as LiveRelay })).toThrow('relay must have publish() and subscribe()');
    expect(() => defineLive({ name: 'odd', push: 'yes' as unknown as boolean, render: () => null })).toThrow('push must be true or false');
  });
});
