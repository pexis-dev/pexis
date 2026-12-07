/** @jsxImportSource @pexis/core */
import { createApp, definePage } from '@pexis/core';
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
    expect(html).toContain(`<script type="module" src="${LIVE_SCRIPT_PATH}" nonce="`);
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
