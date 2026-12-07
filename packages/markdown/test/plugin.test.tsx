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

describe('Markdown views of a personal page', () => {
  it('keep the page’s caching, so a shared cache never serves one person’s copy to another', async () => {
    const account = definePage({
      path: '/account',
      head: { title: 'Account', description: 'Your account.' },
      load: (ctx) => {
        ctx.response.headers.set('cache-control', 'private, no-store');
        ctx.response.headers.set('vary', 'Cookie');
        return 'Ada';
      },
      render: ({ data }) => <h1>Account of {data}</h1>,
    });
    const app = createApp({ origin, pages: [account], plugins: [markdown()] });
    for (const [path, accept] of [['/account.md', 'text/html'], ['/account', 'text/markdown']] as const) {
      const res = await app.fetch(new Request(`${origin}${path}`, { headers: { accept } }));
      expect(await res.text(), path).toContain('# Account of Ada');
      expect(res.headers.get('cache-control'), path).toBe('private, no-store');
      expect(res.headers.get('vary'), path).toBe('Cookie, Accept');
    }
  });
});

describe('Markdown views and the app’s own middleware', () => {
  it('give an agent only what the same visitor could see as HTML', async () => {
    const secret = definePage({ path: '/members', head: { title: 'Members', description: 'For members only, behind a middleware check.' }, render: () => <p>The members-only offer is twenty percent off.</p> });
    const app = createApp({
      origin: 'https://example.com',
      pages: [secret],
      plugins: [markdown()],
      // A guard written as app middleware, not in the page.
      middleware: [async (ctx, next) => (ctx.url.pathname === '/members' && ctx.request.headers.get('cookie') !== 'member=1' ? new Response('Sign in first.', { status: 401 }) : next())],
    });
    expect((await app.fetch(new Request('https://example.com/members'))).status).toBe(401);
    const md = await app.fetch(new Request('https://example.com/members.md'));
    expect(md.status).not.toBe(200);
    expect(await md.text()).not.toContain('twenty percent');
    const allowed = await app.fetch(new Request('https://example.com/members.md', { headers: { cookie: 'member=1' } }));
    expect(await allowed.text()).toContain('twenty percent');
  });
});

describe('Markdown views of "//host" paths', () => {
  it('are redirected to the site’s own path, so their links can never point elsewhere', async () => {
    const page = definePage({ path: '/:slug', head: { title: 'Page', description: 'A page with a parameter.' }, render: () => <a href="/account">Account</a> });
    const app = createApp({ origin: 'https://example.com', pages: [page], plugins: [markdown()] });
    const res = await app.fetch(new Request('https://example.com//evil.example.md'));
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/evil.example.md');
  });
});
