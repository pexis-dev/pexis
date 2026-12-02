import { createApp, definePage, notFound } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { markdown } from '../src/index.js';

const origin = 'https://example.com';
const menu = definePage({ path: '/menu', head: { title: 'Menu', description: 'The menu.' }, render: () => <><h1>Menu</h1><p>Soup</p></> });
const dish = definePage({
  path: '/menu/:dish',
  load: ({ params }) => (params.dish === 'soup' ? 'Soup' : notFound()),
  head: (name) => ({ title: name, description: `About ${name}.` }),
  render: ({ data }) => <h1>{data}</h1>,
  entries: () => [{ dish: 'soup' }],
});
const drafts = definePage({ path: '/drafts', index: false, head: { title: 'Drafts', description: 'Drafts.' }, render: () => <p>secret</p> });
const app = createApp({ origin, pages: [menu, dish, drafts], plugins: [markdown()] });
const get = (path: string, accept = 'text/html') => app.fetch(new Request(`${origin}${path}`, { headers: { accept } }));

describe('markdown plugin', () => {
  it('serves <path>.md, including under a route with parameters', async () => {
    const res = await get('/menu.md');
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('link')).toBe('<https://example.com/menu>; rel="canonical"');
    expect(await res.text()).toContain('# Menu\n\nSoup');
    // "/menu/:dish" must not claim "soup.md" as a dish.
    expect(await (await get('/menu/soup.md')).text()).toContain('# Soup');
    expect((await get('/menu/nope.md')).status).toBe(404);
  });

  it('serves Markdown at the page URL when preferred, HTML otherwise', async () => {
    expect((await get('/menu', 'text/markdown')).headers.get('content-type')).toContain('text/markdown');
    for (const accept of ['text/html', 'text/html, text/markdown', '*/*']) {
      expect((await get('/menu', accept)).headers.get('content-type'), accept).toContain('text/html');
    }
  });

  it('links the Markdown version from indexed pages only', async () => {
    const page = await get('/menu');
    expect(page.headers.get('link')).toBe('</menu.md>; rel="alternate"; type="text/markdown"');
    expect(page.headers.get('vary')).toBe('Accept');
    expect(await page.text()).toContain('<link rel="alternate" type="text/markdown" href="/menu.md">');
    const hidden = await get('/drafts');
    expect(hidden.headers.get('link')).toBeNull();
    expect(await hidden.text()).not.toContain('text/markdown');
    expect((await get('/drafts.md')).status).toBe(404);
  });
});
