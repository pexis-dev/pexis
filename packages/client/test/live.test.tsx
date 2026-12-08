/** @jsxImportSource @pexis/core */
import { createApp, css, definePage } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { defineLive, live, LIVE_PATH, LIVE_SCRIPT_PATH } from '../src/live.js';

const ORIGIN = 'https://shop.example';
let stock = 3;
const stockLive = defineLive({ name: 'stock', every: 10, render: (_ctx, params) => <p>{params.dish ?? 'all'}: {stock} left</p> });

function setup() {
  const withRegion = definePage({ path: '/', head: { title: 'Menu', description: 'Menu.' }, render: () => <stockLive.Region params={{ dish: 'soup' }} label="Soup in stock" /> });
  const without = definePage({ path: '/about', head: { title: 'About', description: 'About.' }, render: () => <p>About us</p> });
  return createApp({ origin: ORIGIN, pages: [withRegion, without], plugins: [live([stockLive])] });
}

describe('live regions', () => {
  it('render their current content in the page, complete without JavaScript', async () => {
    stock = 3;
    const html = await (await setup().fetch(new Request(`${ORIGIN}/`))).text();
    expect(html).toContain('<div px-live="stock" px-live-every="10" px-live-params="dish=soup" role="status" aria-label="Soup in stock"><p>soup: 3 left</p></div>');
    expect(html).toMatch(new RegExp(`<script type="module" src="${LIVE_SCRIPT_PATH}\\?v=[0-9a-f]{8}" nonce="`));
  });

  it('send the script only on pages that have a region', async () => {
    const html = await (await setup().fetch(new Request(`${ORIGIN}/about`))).text();
    expect(html).not.toContain(LIVE_SCRIPT_PATH);
  });

  it('serve fresh content as a fragment, never cached', async () => {
    const app = setup();
    stock = 1;
    const res = await app.fetch(new Request(`${ORIGIN}${LIVE_PATH}/stock?dish=soup`));
    expect(await res.text()).toBe('<p>soup: 1 left</p>');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    // Inert when opened as a document, and never framed.
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect((await app.fetch(new Request(`${ORIGIN}${LIVE_PATH}/nope`))).status).toBe(404);
    const script = await (await app.fetch(new Request(`${ORIGIN}${LIVE_SCRIPT_PATH}`))).text();
    expect(script).toContain("const SELECTOR = '[px-live],[data-px-live]';");
    // Regions are found again on every tick, and ones added later start too (PEX-81).
    expect(script).toContain('new MutationObserver(scan)');
  });

  it('escapes visitor-supplied params in the fragment', async () => {
    const html = await (await setup().fetch(new Request(`${ORIGIN}${LIVE_PATH}/stock?dish=${encodeURIComponent('<img src=x onerror=alert(1)>')}`))).text();
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('<img');
  });

  it('refuse bad names, intervals and duplicates', () => {
    expect(() => defineLive({ name: 'Bad', render: () => null })).toThrow('lowercase');
    expect(() => defineLive({ name: 'fast', every: 1, render: () => null })).toThrow('5 to 3600');
    expect(() => live([stockLive, stockLive])).toThrow('two regions');
  });
});

// The guide's pattern for "the rest of the page is out of date", as written there.
describe('a live region that says the page is out of date', () => {
  let importedAt = 1;
  const lastImport = async () => importedAt;
  const freshness = defineLive({
    name: 'freshness',
    every: 15,
    render: async (_ctx, params) => {
      const latest = await lastImport(); // when the listings last changed
      return latest > Number(params.since) ? <p>New listings are in. <a href="">Show them</a></p> : null;
    },
  });
  const page = definePage({ path: '/deals', head: { title: 'Deals', description: 'Deals.' }, load: () => ({ importedAt }), render: ({ data }) => <freshness.Region params={{ since: String(data.importedAt) }} label="Listing updates" /> });
  const app = createApp({ origin: ORIGIN, pages: [page], plugins: [live([freshness])] });
  const fresh = async (since: string) => (await app.fetch(new Request(`${ORIGIN}${LIVE_PATH}/freshness?since=${encodeURIComponent(since)}`))).text();

  it('stays empty while the page is current, then offers a link that reloads it', async () => {
    importedAt = 1;
    expect(await (await app.fetch(new Request(`${ORIGIN}/deals`))).text()).toContain('<div px-live="freshness" px-live-every="15" px-live-params="since=1" role="status" aria-label="Listing updates"></div>');
    expect(await fresh('1')).toBe('');
    importedAt = 2;
    expect(await fresh('1')).toBe('<p>New listings are in. <a href="">Show them</a></p>');
    // since is visitor input: anything but a number compares false.
    expect(await fresh('soon')).toBe('');
  });
});

// A region empty at load has no rules on the page for the classes it shows later.
describe('a live region whose content brings a new class', () => {
  const alert = css`color: firebrick; font-weight: 700;`;
  let count = 0;
  const news = defineLive({ name: 'news', every: 10, render: () => (count ? <p class={alert}>{count} new</p> : null) });
  const app = createApp({ origin: ORIGIN, pages: [definePage({ path: '/', head: { title: 'News', description: 'News.' }, render: () => <news.Region label="News" /> })], plugins: [live([news])] });
  const fetchRegion = (sheets?: string) => app.fetch(new Request(`${ORIGIN}${LIVE_PATH}/news`, { headers: sheets ? { 'px-sheets': sheets } : {} }));

  it('sends its rules first, until the page says it has them', async () => {
    count = 0;
    expect(await (await app.fetch(new Request(`${ORIGIN}/`))).text()).not.toContain(alert.className);
    count = 2;
    expect(await (await fetchRegion()).text()).toBe(`<style px-sheets="${alert.className}">${alert.text}</style><p class="${alert.className}">2 new</p>`);
    expect(await (await fetchRegion(alert.className)).text()).toBe(`<p class="${alert.className}">2 new</p>`);
  });

  it('has a script that sends the sheets the page has and moves new ones to the head with its nonce', async () => {
    const script = await (await app.fetch(new Request(`${ORIGIN}${LIVE_SCRIPT_PATH}`))).text();
    expect(script).toContain("'px-sheets'");
    expect(script).toContain("style.setAttribute('nonce', nonce)");
  });
});
