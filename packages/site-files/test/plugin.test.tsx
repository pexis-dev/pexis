import { createApp, definePage } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { siteFiles } from '../src/index.js';

const origin = 'https://example.com';
const pages = [
  definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> }),
  definePage({ path: '/menu/:dish', head: { title: 'Dish', description: 'Dish.' }, render: () => <h1>Dish</h1>, entries: () => [{ dish: 'soup' }, { dish: 'pie & mash' }] }),
  definePage({ path: '/drafts', index: false, head: { title: 'Drafts', description: 'Drafts.' }, render: () => <p>x</p> }),
];
const app = createApp({ origin, pages, plugins: [siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } })] });
const get = (path: string) => app.fetch(new Request(`${origin}${path}`));

describe('site-files plugin', () => {
  it('serves robots.txt with AI preferences, protected paths and the sitemap', async () => {
    expect(await (await get('/robots.txt')).text()).toBe(
      'User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nDisallow: /actions/\nDisallow: /pexis/\n\nSitemap: https://example.com/sitemap.xml\n',
    );
  });

  it('builds the sitemap from the app’s indexed pages and their entries', async () => {
    const xml = await (await get('/sitemap.xml')).text();
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(['https://example.com/', 'https://example.com/menu/soup', 'https://example.com/menu/pie%20%26%20mash']);
  });
});
