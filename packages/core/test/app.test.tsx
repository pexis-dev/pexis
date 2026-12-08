import { describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin, jsonLd } from '../src/app.js';
import { getContext } from '../src/context.js';
import { raw } from '../src/html.js';
import { defineLayout, definePage, notFound, redirect } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';
import type { ActionEvent, Context } from '../src/types.js';

const origin = 'https://example.com';
const get = (app: { fetch(r: Request): Promise<Response> }, path: string, init: RequestInit = {}) =>
  app.fetch(new Request(`${origin}${path}`, init));

const home = definePage({
  path: '/',
  head: { title: 'Home', description: 'The home page.', structuredData: { '@type': 'Organization', name: 'Ex <script>' } },
  render: () => <h1>Home</h1>,
});

const items: Record<string, string> = { soup: 'Soup', 'pie-day': 'Pie' };
const item = definePage({
  path: '/items/:id',
  load: ({ params }) => (params.id === 'old' ? redirect('/items/soup', 301) : items[params.id] ?? notFound()),
  head: (name) => ({ title: name, description: `About ${name}.` }),
  render: ({ data, params }) => (
    <p>
      {data} ({params.id})
    </p>
  ),
  entries: () => Object.keys(items).map((id) => ({ id })),
});

const docs = definePage({ path: '/docs/*', head: { title: 'Docs', description: 'Docs.' }, render: ({ params }) => <p>{params['*']}</p> });
const secret = definePage({ path: '/drafts', index: false, head: { title: 'Drafts', description: 'Drafts.' }, render: () => <p>draft</p> });

describe('pages and routing', () => {
  const app = createApp({ origin, pages: [home, item, docs, secret] });

  it('writes the whole document: lang, charset, viewport, title, description, canonical, JSON-LD', async () => {
    const res = await get(app, '/');
    const body = await res.text();
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(body).toMatch(/^<!doctype html>\n<html lang="en">/);
    for (const tag of [
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<title>Home</title>',
      '<meta name="description" content="The home page.">',
      '<link rel="canonical" href="https://example.com/">',
      '<main><h1>Home</h1></main>',
    ]) {
      expect(body).toContain(tag);
    }
    expect(body).toContain('"@context":"https://schema.org","@type":"Organization","name":"Ex \\u003cscript>"');
  });

  it('matches parameters, loads data, and fills the canonical URL from the real path', async () => {
    const body = await (await get(app, '/items/pie-day')).text();
    expect(body).toContain('<p>Pie (pie-day)</p>');
    expect(body).toContain('<link rel="canonical" href="https://example.com/items/pie-day">');
  });

  it('handles notFound(), redirect() and wildcards', async () => {
    expect((await get(app, '/items/nope')).status).toBe(404);
    const moved = await get(app, '/items/old');
    expect(moved.status).toBe(301);
    expect(moved.headers.get('location')).toBe('https://example.com/items/soup');
    expect(await (await get(app, '/docs/a/b%20c')).text()).toContain('<p>a/b c</p>');
  });

  it('never lets a catch-all page answer for its own base path or the home page', async () => {
    const page = (path: string, text: string) => definePage({ path, head: { title: text, description: `${text}.` }, render: () => <h1>{text}</h1>, ...(path.includes('*') ? { entries: () => [{ '*': 'a b/c' }] } : {}) });
    const site = createApp({ origin, pages: [page('/*', 'Catch-all'), page('/', 'Home'), page('/docs', 'Docs home'), page('/docs/*', 'Docs page')] });
    expect(await (await get(site, '/')).text()).toContain('<h1>Home</h1>');
    expect(await (await get(site, '/docs')).text()).toContain('<h1>Docs home</h1>');
    expect(await (await get(site, '/docs/intro')).text()).toContain('<h1>Docs page</h1>');
    expect(await (await get(site, '/anything/else')).text()).toContain('<h1>Catch-all</h1>');
    // Without a page of its own, the base path is not found rather than caught.
    const docsOnly = createApp({ origin, pages: [page('/docs/*', 'Docs page')] });
    expect((await get(docsOnly, '/docs')).status).toBe(404);
    // Catch-all values in the sitemap are encoded segment by segment.
    expect(await site.entries()).toContain('/docs/a%20b/c');
  });

  it('marks unindexed pages noindex and lists only indexed URLs in entries()', async () => {
    const res = await get(app, '/drafts');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(await res.text()).toContain('<meta name="robots" content="noindex">');
    expect(await app.entries()).toEqual(['/', '/items/soup', '/items/pie-day']);
    // The checks still read the pages kept out of search.
    expect(await app.entries({ private: true })).toEqual(['/drafts']);
  });

  it('answers HEAD without a body, and 404 for unknown paths', async () => {
    const head = await get(app, '/', { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    const missing = await get(app, '/nope');
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain('<meta name="robots" content="noindex">');
  });

  it('refuses invalid setups', () => {
    expect(() => createApp({ origin: 'example.com' })).toThrow(/absolute/);
    expect(() => definePage({ path: 'no-slash', head: { title: 't', description: 'd' }, render: () => null })).toThrow();
    expect(() => definePage({ path: '/a/*/b', head: { title: 't', description: 'd' }, render: () => null })).toThrow(/last segment/);
    expect(() => definePage({ path: '/', head: { title: '', description: 'd' }, render: () => null })).toThrow(/title/);
    expect(() => createApp({ origin, pages: [home, definePage({ path: '/', head: { title: 't', description: 'd' }, render: () => null })] })).toThrow(/Two pages/);
  });
});

describe('jsonLd', () => {
  it('keeps structured data from closing its script block', () => {
    const out = jsonLd({ '@type': 'Thing', name: '</script><script>alert(1)</script>' });
    expect(out).not.toContain('</script>');
    expect(JSON.parse(out).name).toBe('</script><script>alert(1)</script>');
  });
});

describe('layouts and context', () => {
  it('wraps pages in the layout, and getContext() works in any component', async () => {
    const Crumb = () => <span>{getContext().url.pathname}</span>;
    const layout = defineLayout(({ children }) => (
      <>
        <header>
          <Crumb />
        </header>
        <main>{children}</main>
      </>
    ));
    const app = createApp({ origin, layout, pages: [home] });
    expect(await (await get(app, '/')).text()).toContain('<body>\n<header><span>/</span></header><main><h1>Home</h1></main>');
  });

  it('keeps each request’s context separate across concurrent async work', async () => {
    const Slow = async () => {
      await new Promise((r) => setTimeout(r, Math.random() * 10));
      return <i>{getContext().params.id}</i>;
    };
    const page = definePage({ path: '/c/:id', head: { title: 'C', description: 'C.' }, render: () => <Slow /> });
    const app = createApp({ origin, pages: [page] });
    const bodies = await Promise.all(['1', '2', '3', '4', '5'].map(async (id) => [id, await (await get(app, `/c/${id}`)).text()] as const));
    for (const [id, body] of bodies) expect(body).toContain(`<i>${id}</i>`);
  });

  it('explains getContext() outside a request', () => {
    expect(() => getContext()).toThrow(/outside a request/);
  });

  it('falls back to a plain error page when the layout itself fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = defineLayout(() => {
      throw new Error('layout bug');
    });
    const app = createApp({ origin, layout: broken, pages: [home] });
    const res = await get(app, '/');
    expect(res.status).toBe(500);
    expect(await res.text()).toContain('<h1>Something went wrong</h1>');
    error.mockRestore();
  });
});

describe('actions', () => {
  const events: ActionEvent[] = [];
  const book = defineAction({
    name: 'book',
    title: 'Book',
    description: 'Books a table.',
    risk: 'write',
    public: true,
    input: { name: field.text({ label: 'Name' }) },
    run: ({ name }, ctx) => ({ message: `Booked for ${name} at ${ctx.url.pathname}.` }),
  });
  const plugin = definePlugin({ name: 'listener', setup: (api) => api.onAction((e) => events.push(e)) });
  const app = createApp({ origin, pages: [home], actions: [book], plugins: [plugin] });
  const post = (body: Record<string, string>, headers: Record<string, string> = {}) =>
    get(app, '/actions/book', { method: 'POST', body: new URLSearchParams(body), headers });

  it('runs with the full context and answers JSON or an HTML page in the site shell', async () => {
    const json = await post({ name: 'Ada' }, { accept: 'application/json' });
    expect(await json.json()).toEqual({ ok: true, message: 'Booked for Ada at /actions/book.' });
    const page = await post({ name: 'Ada' });
    const body = await page.text();
    expect(body).toContain('<p role="status">Booked for Ada at /actions/book.</p>');
    expect(body).toContain('<meta name="robots" content="noindex">');
  });

  it('re-renders the form with errors, and reports events without values', async () => {
    const res = await post({ name: '', csrf: 'x' });
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('aria-invalid="true"');
    const last = events.at(-1)!;
    expect(last).toMatchObject({ action: 'book', outcome: 'invalid', via: 'form', fields: ['name'] });
    expect(JSON.stringify(last)).not.toContain('csrf');
  });

  it('publishes tool descriptors', async () => {
    expect((await (await get(app, '/pexis/actions.json')).json()).tools[0].name).toBe('book');
  });

  it('warns at startup about write actions nobody guarded', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = defineAction({ name: 'wipe', title: 'Wipe', description: 'Wipes.', risk: 'write', input: {}, run: () => ({ message: '' }) });
    createApp({ origin, actions: [open] });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"wipe" changes data but has no permission check'));
    warn.mockRestore();
  });
});

describe('CSRF protection', () => {
  const book = defineAction({ name: 'book', title: 'Book', description: 'Books.', risk: 'write', public: true, input: {}, run: () => ({ message: 'ok' }) });
  const app = createApp({ origin, actions: [book], trustedOrigins: ['https://shop.example.com'] });
  const post = (headers: Record<string, string>) => get(app, '/actions/book', { method: 'POST', body: new URLSearchParams(), headers: { accept: 'application/json', ...headers } });

  it('refuses cross-site browser requests', async () => {
    expect((await post({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'same-site', origin: 'https://sub.example.com' })).status).toBe(403);
    expect((await post({ origin: 'https://evil.example' })).status).toBe(403);
  });

  it('allows same-origin, trusted origins, and non-browser clients', async () => {
    expect((await post({ 'sec-fetch-site': 'same-origin', origin })).status).toBe(200);
    expect((await post({ origin })).status).toBe(200);
    expect((await post({ 'sec-fetch-site': 'cross-site', origin: 'https://shop.example.com' })).status).toBe(200);
    expect((await post({})).status).toBe(200);
  });

  it('refuses Origin: null, and falls back to Referer when Origin is missing', async () => {
    expect((await post({ origin: 'null' })).status).toBe(403);
    expect((await post({ 'sec-fetch-site': 'cross-site', origin: 'null' })).status).toBe(403);
    expect((await post({ referer: 'https://evil.example/page' })).status).toBe(403);
    // A look-alike host is not the same origin.
    expect((await post({ referer: 'https://example.com.evil.example/' })).status).toBe(403);
    expect((await post({ referer: 'not a url' })).status).toBe(403);
    expect((await post({ referer: `${origin}/book` })).status).toBe(200);
    expect((await post({ referer: 'https://shop.example.com/cart' })).status).toBe(200);
  });
});

describe('plugins and middleware', () => {
  it('adds routes, head and body markup, and runs middleware in order around the request', async () => {
    const order: string[] = [];
    const first = definePlugin({
      name: 'first',
      setup(api) {
        api.route('GET', '/hello.txt', () => new Response('hi'));
        api.head((ctx) => (ctx.route.kind === 'page' ? <meta name="x-first" content="1" /> : null));
        api.bodyEnd(() => raw('<!-- end -->'));
        api.use(async (_ctx, next) => {
          order.push('first:before');
          const res = await next();
          order.push('first:after');
          return res;
        });
      },
    });
    const second = definePlugin({
      name: 'second',
      requires: ['first'],
      setup(api) {
        api.use(async (ctx: Context, next) => {
          order.push(`second:${ctx.route.kind}`);
          return next();
        });
      },
    });
    const app = createApp({
      origin,
      pages: [home],
      plugins: [first, second],
      middleware: [async (_ctx, next) => (order.push('app'), next())],
    });
    const body = await (await get(app, '/')).text();
    expect(body).toContain('<meta name="x-first" content="1">\n</head>');
    expect(body).toContain('<!-- end -->\n</body>');
    expect(order).toEqual(['first:before', 'second:page', 'app', 'first:after']);
    expect(await (await get(app, '/hello.txt')).text()).toBe('hi');
  });

  it('can answer early with another page, fetched through the whole app', async () => {
    const gate = definePlugin({
      name: 'gate',
      setup(api) {
        api.use(async (ctx, next) => (ctx.url.pathname === '/copy' ? api.fetch(new Request(new URL('/', ctx.url))) : next()), {
          answers: (url) => url.pathname === '/copy',
        });
      },
    });
    const app = createApp({ origin, pages: [home], plugins: [gate] });
    expect(await (await get(app, '/copy')).text()).toContain('<h1>Home</h1>');
    expect(app.matches(new Request(`${origin}/copy`))).toBe(true);
  });

  it('checks plugin names and order', () => {
    const a = definePlugin({ name: 'a', setup: () => {} });
    const b = definePlugin({ name: 'b', requires: ['a'], setup: () => {} });
    expect(() => createApp({ origin, plugins: [b, a] })).toThrow(/needs "a" listed before it/);
    expect(() => createApp({ origin, plugins: [a, a] })).toThrow(/listed twice/);
    expect(() => definePlugin({ name: 'Bad Name', setup: () => {} })).toThrow();
  });
});

describe('navigation enhancements', () => {
  const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> });

  it('are off by default', async () => {
    const body = await (await createApp({ origin, pages: [page] }).fetch(new Request(`${origin}/`))).text();
    expect(body).not.toContain('@view-transition');
    expect(body).not.toContain('speculationrules');
  });

  it('add CSS view transitions, respecting reduced motion, and prefetch rules that skip actions and sign-in', async () => {
    const signIn = definePlugin({ name: 'sign-in', setup: (api) => api.noPrefetch('/account/') });
    const app = createApp({ origin, pages: [page], plugins: [signIn], navigation: { viewTransitions: true, prefetch: 'moderate' } });
    const res = await app.fetch(new Request(`${origin}/`));
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy')!)![1];
    const body = await res.text();
    expect(body).toContain('@view-transition{navigation:auto}');
    expect(body).toContain('prefers-reduced-motion: reduce');
    const rules = JSON.parse(new RegExp(`<script type="speculationrules" nonce="${nonce!.replace(/[+/]/g, '\\$&')}">(.*?)</script>`).exec(body)![1]!);
    expect(rules.prefetch[0].eagerness).toBe('moderate');
    expect(rules.prefetch[0].where.and[1].not.href_matches).toEqual(['/actions/*', '/pexis/*', '/account/*']);
    expect(() => createApp({ origin, plugins: [definePlugin({ name: 'bad', setup: (api) => api.noPrefetch('account') })] })).toThrow(/starts and ends with \//);
    expect(rules.prerender).toBeUndefined();
  });
});

describe('responses a page controls', () => {
  const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> });
  const gone = definePage({
    path: '/old-offer',
    head: { title: 'Offer ended', description: 'This offer has ended.' },
    load: (ctx) => {
      ctx.response.status = 410;
      ctx.response.headers.set('cache-control', 'public, max-age=60');
      ctx.response.headers.append('set-cookie', 'seen=1; Path=/; Secure; HttpOnly; SameSite=Lax');
      ctx.response.headers.append('set-cookie', 'theme=dark; Path=/; Secure; SameSite=Lax');
      return null;
    },
    render: () => <p>This offer has ended.</p>,
  });
  const sneaky = definePage({
    path: '/sneaky',
    head: { title: 'Sneaky', description: 'Sneaky.' },
    load: (ctx) => {
      ctx.response.headers.set('content-security-policy', "default-src *");
      return null;
    },
    render: () => <p>x</p>,
  });
  const bounce = definePage({ path: '/bounce', head: { title: 'B', description: 'B.' }, load: (ctx) => { ctx.response.status = 301; return null; }, render: () => <p>x</p> });
  const app = createApp({ origin, pages: [home, gone, sneaky, bounce] });

  it('sets the status, headers and cookies a page asks for', async () => {
    const res = await get(app, '/old-offer');
    expect(res.status).toBe(410);
    expect(res.headers.get('cache-control')).toBe('public, max-age=60');
    expect(res.headers.getSetCookie()).toEqual(['seen=1; Path=/; Secure; HttpOnly; SameSite=Lax', 'theme=dark; Path=/; Secure; SameSite=Lax']);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('never lets a page weaken security headers or fake a redirect', async () => {
    const error = console.error;
    console.error = () => {};
    try {
      const res = await get(app, '/sneaky');
      expect(res.status).toBe(500);
      expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
      expect((await get(app, '/bounce')).status).toBe(500);
    } finally {
      console.error = error;
    }
  });

  it('answers a wrong method with 405 and Allow, and OPTIONS with 204', async () => {
    const post = await get(app, '/', { method: 'POST', headers: { origin }, body: '' });
    expect(post.status).toBe(405);
    expect(post.headers.get('allow')).toBe('GET, HEAD');
    const options = await get(app, '/', { method: 'OPTIONS' });
    expect(options.status).toBe(204);
    expect(options.headers.get('allow')).toBe('GET, HEAD');
    expect((await get(app, '/nowhere', { method: 'POST', headers: { origin }, body: '' })).status).toBe(404);
  });

  it('sends a trailing slash to the page without it, keeping the query', async () => {
    const res = await get(app, '/old-offer/?ref=mail');
    expect(res.status).toBe(308);
    expect(res.headers.get('location')).toBe('/old-offer?ref=mail');
    expect((await get(app, '/nowhere/')).status).toBe(404);
  });

  it('gives every response the baseline security headers', async () => {
    const tools = await get(app, '/pexis/actions.json');
    expect(tools.headers.get('x-content-type-options')).toBe('nosniff');
    expect(tools.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(tools.headers.get('strict-transport-security')).toBe('max-age=15552000');
    const redirect = await get(app, '/old-offer/');
    expect(redirect.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('never lets action results be cached', async () => {
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'read', input: {}, run: () => ({ message: 'pong' }) });
    const withAction = createApp({ origin, actions: [ping] });
    for (const accept of ['application/json', 'text/html']) {
      expect((await get(withAction, '/actions/ping', { headers: { accept } })).headers.get('cache-control')).toBe('no-store');
    }
  });
});

describe('error pages', () => {
  const broken = definePage({ path: '/broken', head: { title: 'B', description: 'B.' }, render: () => { throw new Error('boom'); } });
  const app = createApp({
    origin,
    pages: [broken],
    layout: defineLayout(({ children }) => <main class="site">{children}</main>),
    errorPages: {
      notFound: { head: { title: 'Lost?', description: 'No page here.' }, render: () => <h1>We could not find that</h1> },
      serverError: { head: { title: 'Sorry', description: 'Something broke.' }, render: () => <h1>Sorry, that broke</h1> },
    },
  });

  it('are your own, in the site layout, with the right status', async () => {
    const missing = await get(app, '/nope');
    expect(missing.status).toBe(404);
    const body = await missing.text();
    expect(body).toContain('<main class="site"><h1>We could not find that</h1></main>');
    expect(body).toContain('<title>Lost?</title>');
    expect(body).toContain('noindex');
    const error = console.error;
    console.error = () => {};
    try {
      const failed = await get(app, '/broken');
      expect(failed.status).toBe(500);
      expect(await failed.text()).toContain('<h1>Sorry, that broke</h1>');
    } finally {
      console.error = error;
    }
  });

  it('fall back to the built-in page when your error page itself fails', async () => {
    const shaky = createApp({ origin, pages: [broken], errorPages: { serverError: { head: { title: 'S', description: 'S.' }, render: () => { throw new Error('also broken'); } } } });
    const error = console.error;
    console.error = () => {};
    try {
      const failed = await get(shaky, '/broken');
      expect(failed.status).toBe(500);
      expect(await failed.text()).toContain('Something went wrong');
    } finally {
      console.error = error;
    }
  });
});

describe('plugin routes', () => {
  const page = definePage({ path: '/about', head: { title: 'About', description: 'About.' }, render: () => <p>About</p> });
  let n = 0;
  const withRoute = (method: 'GET' | 'POST', path: string) => definePlugin({ name: `route-${++n}`, setup: (api) => api.route(method, path, () => new Response('ok')) });

  it('are checked like page paths, and may not clash or hide a page', () => {
    expect(() => createApp({ origin, plugins: [withRoute('GET', '/*.md')] })).toThrow(/Plugin route GET "\/\*\.md" is not valid/);
    expect(() => createApp({ origin, plugins: [withRoute('GET', '/a/*/b')] })).toThrow(/\* must be the last segment/);
    expect(() => createApp({ origin, plugins: [definePlugin({ name: 'twice', setup: (api) => { api.route('GET', '/x/:id', () => new Response()); api.route('GET', '/x/:slug', () => new Response()); } })] })).toThrow(/Two plugin routes claim GET \/x\/:slug/);
    expect(() => createApp({ origin, pages: [page], plugins: [withRoute('GET', '/about')] })).toThrow(/also a page/);
    // The same path under another method is fine.
    expect(() => createApp({ origin, pages: [page], plugins: [withRoute('POST', '/about')] })).not.toThrow();
  });

  it('get the app body limit', () => {
    let seen = 0;
    createApp({ origin, security: { maxBodyBytes: 2048 }, plugins: [definePlugin({ name: 'reader', setup: (api) => void (seen = api.maxBodyBytes) })] });
    expect(seen).toBe(2048);
  });
});

describe('an action called with the wrong method', () => {
  const find = defineAction({ name: 'find', title: 'Find', description: 'Finds.', risk: 'read', public: true, input: {}, run: () => ({ message: 'found' }) });
  const save = defineAction({ name: 'save', title: 'Save', description: 'Saves.', risk: 'write', public: true, input: {}, run: () => ({ message: 'saved' }) });
  const app = createApp({ origin, actions: [find, save] });

  it('answers JSON naming the method to use, with Allow, when JSON is asked for', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/find`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{}' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(await res.json()).toEqual({ ok: false, message: 'Use GET or HEAD for this address.' });
    const get = await app.fetch(new Request(`${origin}/actions/save`, { headers: { accept: 'application/json' } }));
    expect(get.headers.get('allow')).toBe('POST');
    expect(await get.json()).toEqual({ ok: false, message: 'Use POST for this address.' });
  });

  it('answers a page otherwise, like any address', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/find`, { method: 'POST', headers: { origin }, body: '' }));
    expect(res.status).toBe(405);
    expect(res.headers.get('allow')).toBe('GET, HEAD');
    expect(await res.text()).toContain('<h1>Method not allowed</h1>');
  });
});

describe('refused action calls', () => {
  it('are recorded, so floods and bad requests show in the admin', async () => {
    const events: ActionEvent[] = [];
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
    const app = createApp({
      origin,
      actions: [ping],
      // The 405 is turned away before the limit counts; the 413 is the one call allowed.
      security: { maxBodyBytes: 10, rateLimit: { actions: { limit: 1, windowSeconds: 60 } } },
      plugins: [definePlugin({ name: 'listen', setup: (api) => api.onAction((e) => events.push(e)) })],
    });
    const call = (init: RequestInit) => app.fetch(new Request(`${origin}/actions/ping`, { headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, ...init }), { clientAddress: '203.0.113.5' });
    expect((await call({ method: 'GET' })).status).toBe(405);
    expect((await call({ method: 'POST', body: JSON.stringify({ a: 'far too long a body' }) })).status).toBe(413);
    expect((await call({ method: 'POST', body: '{}' })).status).toBe(429);
    expect(events.map((e) => `${e.outcome} ${e.status}`)).toEqual(['refused 405', 'refused 413', 'refused 429']);
    expect(events.every((e) => e.fields.length === 0)).toBe(true);
  });
});

describe('smaller routing and rendering fixes', () => {
  it('checks redirect statuses, renders plain text, and keeps encoded slashes in catch-alls', async () => {
    expect(() => redirect('/x', 999 as never)).toThrow(/999 is not a redirect status/);
    const text = definePage({ path: '/text', head: { title: 'T', description: 'T.' }, render: () => 'Fish & chips' as never });
    const files = definePage({ path: '/files/*', head: { title: 'F', description: 'F.' }, entries: () => [], render: ({ params }) => <p>{params['*']}</p> });
    const app = createApp({ origin, pages: [text, files] });
    expect(await (await get(app, '/text')).text()).toContain('<main>Fish &amp; chips</main>');
    expect(await (await get(app, '/files/a%2F..%2Fb/c%20d')).text()).toContain('<p>a%2F..%2Fb/c d</p>');
  });
});
