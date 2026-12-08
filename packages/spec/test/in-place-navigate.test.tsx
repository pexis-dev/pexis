// @vitest-environment happy-dom
// Conformance for pages loaded into the layout (px-navigate, "Updating part
// of the page"): a link to another page of the site replaces only the region
// the layout holds pages in, through the real server, and the rest of the
// page stays as it is; anything that cannot be done that way loads as a page.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateInPlace } from '../../client/src/in-place.js';
import { Region, createApp, defineLayout, definePage, definePlugin, escapeHtml, getContext, globalCss, hasInPlaceForms, raw } from '../../core/src/index.js';

const origin = location.origin;
let version = '1';
let routeVisits = 0;
let release: (() => void) | null = null;

function NavLink({ href, children }: { href: string; children: string }) {
  const { url } = getContext();
  return (
    <a href={href} aria-current={url.pathname === href ? 'page' : undefined}>
      {children}
    </a>
  );
}

const layout = defineLayout(({ children }) => (
  <>
    <header>
      <Region id="nav">
        <nav aria-label="Main">
          <NavLink href="/">Home</NavLink> <NavLink href="/menu">Menu</NavLink>
        </nav>
      </Region>
      <details id="account" open>
        <summary>Account</summary>
        <p>Signed in.</p>
      </details>
    </header>
    <main>
      <Region id="page" navigate>
        {children}
      </Region>
    </main>
  </>
));
const plainLayout = defineLayout(({ children }) => <main>{children}</main>);

const page = (path: string, title: string, body: unknown, extra: Partial<Parameters<typeof definePage>[0]> = {}) =>
  definePage({ path, head: { title, description: `${title}, described.` }, render: () => <>{body}</>, ...extra });

const pages = [
  page('/', 'Home', (
    <>
      <h1>Home</h1>
      <p>
        <a id="to-menu" href="/menu">See the menu</a> <a id="to-dish" href="/menu#tea">Tea</a> <a id="to-plain" href="/plain">Plain</a> <a id="to-map" href="/map">Map</a>
        <a id="to-route" href="/auth/start">Sign in</a> <a id="to-slow" href="/slow">Slow</a> <a id="to-missing" href="/nowhere">Missing</a>
      </p>
      <p>
        <a id="file" href="/feed.xml">Feed</a> <a id="own" href="/pexis/admin">Admin</a> <a id="blank" href="/menu" target="_blank">New tab</a> <a id="saved" href="/menu" download>Save</a>
      </p>
      <div px-trust="untrusted">
        <a id="planted" href="/menu">A review’s link</a>
      </div>
    </>
  )),
  page('/menu', 'Menu', (
    <>
      <h1>Menu</h1>
      <p id="tea">Tea, 3</p>
    </>
  )),
  page('/plain', 'Plain', <h1>Plain</h1>, { layout: plainLayout }),
  page('/map', 'Map', <h1>Map</h1>),
  definePage({
    path: '/slow',
    head: { title: 'Slow', description: 'Slow.' },
    load: () => new Promise<void>((resolve) => (release = resolve)),
    render: () => <h1>Slow</h1>,
  }),
];

const styles = [globalCss`body { margin: 0 }`];
const app = createApp({
  origin,
  layout,
  pages,
  styles,
  plugins: [
    definePlugin({
      name: 'scripts',
      setup(api) {
        api.route('GET', '/auth/start', () => {
          routeVisits++;
          return new Response('started');
        });
        api.bodyEnd((ctx) => (hasInPlaceForms(ctx) ? raw(`<script type="module" src="/pexis/in-place.js?v=${version}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
        api.bodyEnd((ctx) => (ctx.url.pathname === '/map' ? raw(`<script type="module" src="/pexis/map.js?v=1" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
      },
    }),
  ],
});

const sent: Request[] = [];
let assign: ReturnType<typeof vi.fn>;
let scrolled: ReturnType<typeof vi.fn>;

// Scripts the page names are only markup here: happy-dom does not load them.
(window as unknown as { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: boolean } } }).happyDOM.settings.handleDisabledFileLoadingAsSuccess = true;
window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin' } });
  sent.push(request.clone());
  return app.fetch(request);
}) as typeof fetch;
updateInPlace(document);

async function load(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  const html = await (await app.fetch(new Request(`${origin}${path}`))).text();
  document.documentElement.lang = /<html lang="([^"]+)"/.exec(html)![1]!;
  // Scripts stay as markup, as a page holds them; parsed this way they never run.
  document.head.innerHTML = /<head>([\s\S]*)<\/head>/.exec(html)![1]!;
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!;
}

async function settle(): Promise<void> {
  for (let i = 0; i < 40 && document.getElementById('page')!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 0));
}

const click = (id: string, init: MouseEventInit = {}): boolean => document.getElementById(id)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));

beforeEach(() => {
  version = '1';
  routeVisits = 0;
  sent.length = 0;
  assign = vi.fn();
  Object.defineProperty(window.location, 'assign', { value: assign, configurable: true, writable: true });
  scrolled = vi.fn();
  window.scrollTo = scrolled as unknown as typeof window.scrollTo;
});

afterEach(() => vi.restoreAllMocks());

describe('pages loaded into the layout', () => {
  it('replaces only the page’s region, with its head, its menu and focus, and keeps the rest of the page', async () => {
    await load('/');
    const header = document.querySelector('header')!;
    const account = document.getElementById('account')!;
    expect(document.getElementById('page')!.hasAttribute('px-navigate')).toBe(true);
    expect(click('to-menu')).toBe(false);
    await settle();
    const request = sent.at(-1)!;
    expect(new URL(request.url).pathname).toBe('/menu');
    expect(request.headers.get('px-target')).toBe('page');
    expect(request.headers.get('px-navigate')).toBe('1');
    expect(request.headers.get('px-page')).toBe('/');
    expect(document.querySelector('#page h1')!.textContent).toBe('Menu');
    expect(location.pathname).toBe('/menu');
    expect(document.title).toBe('Menu');
    expect(document.querySelector('meta[name="description"]')!.getAttribute('content')).toBe('Menu, described.');
    expect(document.querySelector('link[rel="canonical"]')!.getAttribute('href')).toBe(`${origin}/menu`);
    // The rest of the page is the same: the same elements, the menu still open.
    expect(document.querySelector('header')).toBe(header);
    expect(document.getElementById('account')).toBe(account);
    expect((account as HTMLDetailsElement).open).toBe(true);
    // The layout's regions come back with the page: the menu marks it.
    expect(document.querySelector('nav [aria-current="page"]')!.textContent).toBe('Menu');
    expect(document.querySelector('template')).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('#page h1'));
    expect(scrolled).toHaveBeenCalledWith(0, 0);
  });

  it('brings the page back on Back, where the person left it', async () => {
    await load('/');
    Object.defineProperty(window, 'scrollY', { value: 240, configurable: true });
    click('to-menu');
    await settle();
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    expect(document.title).toBe('Menu');
    // Back: the browser restores the earlier entry, then says so.
    const earlier = window.history.state as Record<string, unknown>;
    window.history.back();
    await new Promise((r) => setTimeout(r, 20));
    if (location.pathname !== '/') {
      // happy-dom may not move through history: go there as a browser would.
      window.history.replaceState(earlier, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate', { state: earlier }));
    }
    await settle();
    expect(document.querySelector('#page h1')!.textContent).toBe('Home');
    expect(document.title).toBe('Home');
    expect(sent.at(-1)!.headers.get('px-navigate')).toBe('1');
    expect(document.querySelector('nav [aria-current="page"]')!.textContent).toBe('Home');
    expect(scrolled).toHaveBeenLastCalledWith(0, 240);
  });

  it('goes to the element the link names, and shows it', async () => {
    await load('/');
    click('to-dish');
    await settle();
    expect(location.pathname + location.hash).toBe('/menu#tea');
    expect(document.activeElement).toBe(document.getElementById('tea'));
  });

  it('loads as a page what cannot be loaded into the layout, and visits it once', async () => {
    await load('/');
    click('to-plain');
    await settle();
    // Another layout: the server says so without rendering the page.
    expect(assign).toHaveBeenCalledWith(`${origin}/plain`);
    expect(document.querySelector('#page h1')!.textContent).toBe('Home');
    click('to-route');
    await settle();
    expect(assign).toHaveBeenCalledWith(`${origin}/auth/start`);
    expect(routeVisits).toBe(0);
    click('to-missing');
    await settle();
    expect(assign).toHaveBeenCalledWith(`${origin}/nowhere`);
    const replies = await Promise.all(['/plain', '/auth/start', '/nowhere'].map((path) => app.fetch(new Request(`${origin}${path}`, { headers: { accept: 'text/html', 'px-target': 'page', 'px-navigate': '1', 'px-page': '/' } }))));
    for (const reply of replies) {
      expect(reply.status).toBe(204);
      expect(reply.headers.get('px-target')).toBeNull();
    }
    expect(routeVisits).toBe(0);
  });

  it('adds a script the new page needs with the page’s nonce, and loads the page when the site’s scripts are newer', async () => {
    await load('/');
    const nonce = document.querySelector<HTMLStyleElement>('style[nonce]')!.getAttribute('nonce');
    click('to-map');
    await settle();
    const added = document.querySelector('script[src="/pexis/map.js?v=1"]')!;
    expect(added.getAttribute('type')).toBe('module');
    expect(added.getAttribute('nonce')).toBe(nonce);
    // The one it already runs is not added again.
    expect(document.querySelectorAll('script[src^="/pexis/in-place.js"]')).toHaveLength(1);
    await load('/');
    version = '2';
    click('to-menu');
    await settle();
    expect(assign).toHaveBeenCalledWith(`${origin}/menu`);
    expect(document.querySelector('#page h1')!.textContent).toBe('Home');
  });

  it('lets a later link win over one still loading', async () => {
    await load('/');
    click('to-slow');
    await new Promise((r) => setTimeout(r, 5));
    click('to-menu');
    await settle();
    release?.();
    await new Promise((r) => setTimeout(r, 20));
    expect(document.querySelector('#page h1')!.textContent).toBe('Menu');
    expect(location.pathname).toBe('/menu');
    expect(assign).not.toHaveBeenCalled();
  });

  it('leaves files, Pexis’s own addresses, other windows, downloads and links in untrusted content to the browser', async () => {
    await load('/');
    for (const id of ['file', 'own', 'blank', 'saved', 'planted']) expect(click(id)).toBe(true);
    expect(click('to-menu', { ctrlKey: true })).toBe(true);
    expect(sent).toHaveLength(0);
  });
});

describe('the server’s reply to a navigation', () => {
  const get = (path: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${origin}${path}`, { headers: { accept: 'text/html', 'px-target': 'page', 'px-page': '/', ...headers } }));

  it('starts with the page’s head and scripts, and ends with the layout’s other regions', async () => {
    const reply = await get('/map', { 'px-navigate': '1' });
    expect(reply.headers.get('px-url')).toBe('/map');
    expect(reply.headers.get('px-also')).toBe('nav');
    const body = await reply.text();
    expect(body.startsWith(`<template px-head lang="en"><title>Map</title><meta name="description" content="Map, described."><link rel="canonical" href="${origin}/map"><script type="module" src="/pexis/in-place.js?v=1"></script><script type="module" src="/pexis/map.js?v=1"></script></template><h1>Map</h1>`)).toBe(true);
    expect(body).toContain('<template px-region="nav">');
  });

  it('gives any page sent in place its head, without scripts or the layout’s regions unless it is a navigation', async () => {
    const reply = await get('/map');
    expect(reply.headers.get('px-also')).toBeNull();
    const body = await reply.text();
    expect(body.startsWith('<template px-head lang="en"><title>Map</title>')).toBe(true);
    expect(body).not.toContain('<script');
  });

  it('refuses a navigation it cannot answer with module scripts alone', async () => {
    const inline = createApp({
      origin,
      layout,
      pages,
      plugins: [definePlugin({ name: 'inline', setup: (api) => api.bodyEnd((ctx) => raw(`<script nonce="${escapeHtml(ctx.nonce)}">window.ready = true</script>`)) })],
    });
    const reply = await inline.fetch(new Request(`${origin}/menu`, { headers: { accept: 'text/html', 'px-target': 'page', 'px-page': '/', 'px-navigate': '1' } }));
    expect(reply.status).toBe(204);
    expect(reply.headers.get('px-target')).toBeNull();
  });
});

describe('<Region navigate>', () => {
  it('may appear once on a page', async () => {
    const twice = createApp({ origin, pages: [definePage({ path: '/', head: { title: 'T', description: 'T.' }, render: () => <><Region id="a" navigate /><Region id="b" navigate /></> })] });
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await twice.fetch(new Request(`${origin}/`))).status).toBe(500);
    expect(String(errors.mock.calls.flat().join(' '))).toMatch(/Two <Region navigate>s/);
  });
});
