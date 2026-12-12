// @vitest-environment happy-dom
/** @jsxImportSource @pexis/core */
// The live-region script in a page, with push: one stream per tab, no polling
// while it is open, polling and growing retries while it is not, and no
// connection while the tab is hidden. One page, followed step by step.
import { createApp, definePage } from '@pexis/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { defineLive, live, LIVE_SCRIPT_PATH } from '../src/live.js';

class FakeEventSource {
  static all: FakeEventSource[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private changed: ((event: { data: string }) => void)[] = [];
  readonly url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, listener: (event: { data: string }) => void) {
    if (type === 'changed') this.changed.push(listener);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.();
  }
  send(data: string) {
    for (const listener of this.changed) listener({ data });
  }
  fail() {
    this.onerror?.();
  }
}

const open = () => FakeEventSource.all.filter((s) => !s.closed);
let hidden = false;
const fetched: string[] = [];
let version = 0;
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('the live-region script with push', () => {
  beforeAll(async () => {
    const stock = defineLive({ name: 'stock', every: 10, push: true, render: () => null });
    const app = createApp({ origin: 'https://shop.example', pages: [definePage({ path: '/', head: { title: 'Menu', description: 'Menu.' }, render: () => null })], plugins: [live([stock])] });
    const script = await (await app.fetch(new Request(`https://shop.example${LIVE_SCRIPT_PATH}`))).text();
    vi.useFakeTimers();
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    vi.stubGlobal('EventSource', FakeEventSource);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        fetched.push(url);
        return new Response(`<p>version ${++version}</p>`, { headers: { 'content-type': 'text/html' } });
      }),
    );
    document.body.innerHTML =
      '<div px-live="stock" px-live-every="10" px-live-params="dish=soup" px-live-push role="status" aria-label="Soup"><p>version 0</p></div>' +
      '<div px-live="clock" px-live-every="5" role="status" aria-label="Clock"><p>tick</p></div>';
    new Function(script)();
    await settle();
  });

  afterAll(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('opens one stream, for the pushed region only', () => {
    expect(open().map((s) => s.url)).toEqual(['/pexis/live-events?r=stock%3Fdish%3Dsoup']);
  });

  it('polls every region until the stream opens', async () => {
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetched.filter((u) => u.startsWith('/pexis/live/stock'))).toHaveLength(1);
    expect(fetched.filter((u) => u === '/pexis/live/clock')).toHaveLength(2);
  });

  it('fetches the pushed region once when the stream opens, then stops polling it', async () => {
    fetched.length = 0;
    open()[0]!.open();
    await settle();
    expect(fetched).toEqual(['/pexis/live/stock?dish=soup']);
    fetched.length = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(fetched.filter((u) => u.startsWith('/pexis/live/stock'))).toEqual([]);
    // The region with no push keeps polling.
    expect(fetched.filter((u) => u === '/pexis/live/clock')).toHaveLength(6);
  });

  it('fetches the region when the server says it changed, and swaps it in', async () => {
    fetched.length = 0;
    open()[0]!.send('stock?dish=soup');
    await settle();
    expect(fetched).toEqual(['/pexis/live/stock?dish=soup']);
    expect(document.querySelector('[px-live="stock"]')!.innerHTML).toBe(`<p>version ${version}</p>`);
    open()[0]!.send('menu');
    await settle();
    expect(fetched).toHaveLength(1);
  });

  it('closes the stream while the tab is hidden, and fetches nothing', async () => {
    hidden = true;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(open()).toEqual([]);
    fetched.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetched).toEqual([]);
  });

  it('opens a new stream when the tab is shown again, and polled regions catch up at once', async () => {
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(open()).toHaveLength(1);
    expect(fetched).toEqual(['/pexis/live/clock']);
    open()[0]!.open();
    await settle();
    expect(fetched).toContain('/pexis/live/stock?dish=soup');
  });

  it('polls while the stream is down, and tries again after 1, then 2 seconds', async () => {
    const before = FakeEventSource.all.length;
    open()[0]!.fail();
    expect(open()).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeEventSource.all.length).toBe(before + 1);
    open()[0]!.fail();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(FakeEventSource.all.length).toBe(before + 1);
    fetched.length = 0;
    await vi.advanceTimersByTimeAsync(9_000);
    expect(FakeEventSource.all.length).toBe(before + 2);
    // The pushed region was polled while there was no stream.
    expect(fetched.filter((u) => u.startsWith('/pexis/live/stock'))).toHaveLength(1);
  });

  it('follows the page: a region removed from it leaves the stream', async () => {
    open()[0]!.open();
    document.querySelector('[px-live="stock"]')!.remove();
    await settle();
    expect(open()).toEqual([]);
  });
});
