import { describe, expect, it } from 'vitest';
import demo from '../../../examples/basic/dist/app.js';
import { formatReport } from '../src/report.js';
import { checkSite } from '../src/runner.js';

const bare = async (request: Request): Promise<Response> => {
  const { pathname } = new URL(request.url);
  if (pathname === '/') {
    return new Response('<html><head><title>Hi</title></head><body><script>alert(1)</script><p>Hi</p></body></html>', {
      headers: { 'content-type': 'text/html' },
    });
  }
  return new Response('Not found', { status: 404 });
};

describe('checkSite', () => {
  it('checks pages and site files through the handler, without running scripts', async () => {
    const report = await checkSite({ handler: bare, origin: 'https://example.com', paths: ['/', '/missing'] });
    const rules = report.findings.map((f) => f.rule);
    expect(rules).toContain('seo/meta-description');
    expect(rules).toContain('site/sitemap');
    expect(report.findings.find((f) => f.rule === 'site/page-status')?.path).toBe('/missing');
    expect(report.errors).toBeGreaterThan(0);
    expect(formatReport(report)).toMatch(/\d+ errors, \d+ warnings/);
  });

  it('passes the demo app with no errors or warnings, Markdown parity included', async () => {
    const report = await checkSite({ handler: (r) => demo.fetch(r), origin: demo.config.origin, paths: await demo.entries() });
    expect(report.findings).toEqual([]);
  });

  it('fetches the linked Markdown version and flags a broken one', async () => {
    const page = '<html lang="en"><head><title>T</title><link rel="alternate" type="text/markdown" href="/index.md"></head><body><main><p>Hello there</p></main></body></html>';
    const handler = async (request: Request) =>
      new URL(request.url).pathname === '/'
        ? new Response(page, { headers: { 'content-type': 'text/html' } })
        : new Response('Not found', { status: 404 });
    const report = await checkSite({ handler, origin: 'https://example.com', paths: ['/'] });
    expect(report.findings.find((f) => f.rule === 'geo/markdown-parity')?.message).toMatch(/answered 404/);
  });
});

describe('pages kept out of search', () => {
  it('are checked by every rule but the search ones, and counted', async () => {
    const { createApp, definePage, redirect } = await import('@pexis/core');
    const { siteFiles } = await import('@pexis/site-files');
    const { pagesOf } = await import('../src/runner.js');
    const { jsx, Fragment } = await import('@pexis/core/jsx-runtime');
    const home = definePage({ path: '/', head: { title: 'Home', description: 'The home page of this test site.' }, render: () => jsx('h1', { children: 'Home' }) });
    // A short description, noindex, not in the sitemap: all fine for a private page. The image without alt is not.
    const account = definePage({ path: '/account', index: false, head: { title: 'Your account', description: 'Yours.' }, render: () => jsx(Fragment, { children: [jsx('h1', { children: 'Account' }), jsx('p', { children: jsx('img', { src: '/me.png' } as never) })] }) });
    const settings = definePage({ path: '/settings', index: false, head: { title: 'Settings', description: 'Yours.' }, load: () => redirect('/sign-in'), render: () => null });
    const deal = definePage({ path: '/deals/:id', index: false, head: { title: 'Deal', description: 'A deal.' }, render: () => null });
    const app = createApp({ origin: 'https://example.com', pages: [home, account, settings, deal], plugins: [siteFiles()] });

    const pages = await pagesOf(app);
    expect(pages).toEqual({ loadsData: true, paths: ['/'], privatePaths: ['/account', '/settings'], skipped: [{ path: '/deals/:id', reason: 'has parameters and no entries() to list its addresses', linked: { private: true } }] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...pages });
    expect(report.privatePages).toEqual(['https://example.com/account']);
    expect(report.findings.filter((f) => f.path === '/account').map((f) => f.rule)).toEqual(['accessibility/img-alt']);
    // A page that wants a signed-in person is skipped, not an error; the sitemap is not expected to list private pages.
    expect(report.skipped).toEqual([{ path: '/deals/:id', reason: 'has parameters and no entries() to list its addresses, and no page checked links to one', linked: { private: true } }, { path: '/settings', reason: 'answers 303 to a visitor who is not signed in' }]);
    expect(report.findings.filter((f) => f.rule.startsWith('site/'))).toEqual([]);
    const text = formatReport(report);
    expect(text).toContain('Not checked\n  /deals/:id  has parameters and no entries() to list its addresses, and no page checked links to one\n  /settings  answers 303 to a visitor who is not signed in');
    expect(text).toContain('Checked 2 pages (1 kept out of search), skipped 2.');
  });

  it('skip robots.txt and the sitemap when no page is public, as for a console on part of a site', async () => {
    const { createApp, definePage } = await import('@pexis/core');
    const { pagesOf } = await import('../src/runner.js');
    const { jsx, Fragment } = await import('@pexis/core/jsx-runtime');
    // A signed-in console whose other paths, robots.txt included, are served elsewhere (S3).
    const product = definePage({
      path: '/org/github/products/:product',
      index: false,
      head: { title: 'GitHub', description: 'Choose what a product may do on GitHub.' },
      render: ({ params }) => jsx(Fragment, { children: [jsx('h1', { children: `${params.product} on GitHub` }), jsx('p', { children: jsx('img', { src: '/gh.png' } as never) })] }),
      // Example addresses for the checks: a private page is never in the sitemap.
      entries: () => [{ product: 'petros' }],
    });
    const app = createApp({ origin: 'https://example.com', pages: [product] });
    const pages = await pagesOf(app);
    expect(pages).toEqual({ loadsData: false, paths: [], privatePaths: ['/org/github/products/petros'], skipped: [] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...pages });
    // The page's own accessibility is still checked; nothing asks for files the app does not own.
    expect(report.findings.map((f) => f.rule)).toEqual(['accessibility/img-alt']);
    expect(formatReport(report)).toContain('robots.txt and the sitemap were not checked: no page is public.');
  });

  it('still ask for robots.txt and the sitemap once one page is public', async () => {
    const { createApp, definePage } = await import('@pexis/core');
    const { pagesOf } = await import('../src/runner.js');
    const { jsx } = await import('@pexis/core/jsx-runtime');
    const home = definePage({ path: '/', head: { title: 'Home', description: 'The home page of this test site.' }, render: () => jsx('h1', { children: 'Home' }) });
    const app = createApp({ origin: 'https://example.com', pages: [home] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...(await pagesOf(app)) });
    expect(report.findings.map((f) => f.rule)).toEqual(expect.arrayContaining(['site/robots-txt', 'site/sitemap']));
    expect(formatReport(report)).not.toContain('were not checked');
  });

  it('never let an empty run look like a pass', async () => {
    const report = await checkSite({ handler: bare, origin: 'https://example.com', paths: [] });
    expect(formatReport(report)).toContain('Checked 0 pages, skipped 0.');
  });
});

describe('an app read on this machine', () => {
  // An app with no accounts that serves its pages only on this machine.
  async function localOnly() {
    const { createApp, definePage, notFound } = await import('@pexis/core');
    const { siteFiles } = await import('@pexis/site-files');
    const { jsx } = await import('@pexis/core/jsx-runtime');
    const local = (ctx: { clientAddress?: string }) => (ctx.clientAddress === '127.0.0.1' ? {} : notFound());
    const home = definePage({
      path: '/',
      index: false,
      head: { title: 'Deals', description: 'Your deals.' },
      load: local,
      render: () => jsx('h1', { children: ['Deals ', jsx('a', { href: '/deals/7', children: 'Deal 7' }), jsx('a', { href: '/deals/8', children: 'Deal 8' })] }),
    });
    const deal = definePage({ path: '/deals/:id', index: false, head: { title: 'Deal', description: 'One deal.' }, load: local, render: () => jsx('h1', { children: ['Deal ', jsx('a', { href: '/deals/7/report', children: 'Report' })] }) });
    const report = definePage({ path: '/deals/:id/report', index: false, head: { title: 'Report', description: 'A report.' }, load: local, render: () => jsx('p', { children: jsx('img', { src: '/chart.png' } as never) }) });
    const orphan = definePage({ path: '/drafts/:id', index: false, head: { title: 'Draft', description: 'A draft.' }, load: local, render: () => jsx('h1', { children: 'Draft' }) });
    return createApp({ origin: 'http://localhost:3000', pages: [home, deal, report, orphan], plugins: [siteFiles()] });
  }

  it('fails, loudly, when no page could be read', async () => {
    const app = await localOnly();
    const { pagesOf } = await import('../src/runner.js');
    // Without a client address, every page answers 404.
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...(await pagesOf(app)) });
    expect(report.pages).toEqual([]);
    expect(report.privatePages).toEqual([]);
    expect(report.errors).toBe(1);
    const nothing = report.findings.find((f) => f.rule === 'site/pages-read');
    expect(nothing).toMatchObject({ severity: 'error', path: null });
    expect(nothing?.message).toContain('No page could be read');
    // Turning it off does not make an empty run pass.
    const off = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...(await pagesOf(app)), overrides: { 'site/pages-read': 'off' } });
    expect(off.errors).toBe(1);
  });

  it('is read as a visitor on this machine, and follows links to pages it cannot list', async () => {
    const app = await localOnly();
    const { appHandler, pagesOf } = await import('../src/runner.js');
    const report = await checkSite({ handler: appHandler(app), origin: app.config.origin, ...(await pagesOf(app)) });
    // The first link to each pattern, then links on the pages found that way.
    expect(report.privatePages).toEqual(['http://localhost:3000/', 'http://localhost:3000/deals/7', 'http://localhost:3000/deals/7/report']);
    expect(report.findings.filter((f) => f.path === '/deals/7/report').map((f) => f.rule)).toContain('accessibility/img-alt');
    expect(report.skipped).toEqual([{ path: '/drafts/:id', reason: 'has parameters and no entries() to list its addresses, and no page checked links to one', linked: { private: true } }]);
    expect(report.findings.some((f) => f.rule === 'site/pages-read')).toBe(false);
  });
});

// PEX-151: an app showed people's and models' text on every page, marked none of it, and passed.
describe('agents/untrusted-content', () => {
  const run = async (marked: boolean, withLoad: boolean) => {
    const { createApp, definePage, Untrusted } = await import('@pexis/core');
    const { pagesOf } = await import('../src/runner.js');
    const { jsx } = await import('@pexis/core/jsx-runtime');
    const thread = definePage({
      path: '/thread',
      index: false,
      head: { title: 'Support thread', description: 'A support thread.' },
      ...(withLoad ? { load: () => ({ text: 'My order is late.' }) } : {}),
      render: () => jsx('main', { children: [jsx('h1', { children: 'Thread' }), marked ? jsx(Untrusted, { as: 'p', children: 'My order is late.' }) : jsx('p', { children: 'My order is late.' })] }),
    });
    const app = createApp({ origin: 'https://example.com', pages: [thread] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...(await pagesOf(app)) });
    return report.findings.filter((f) => f.rule === 'agents/untrusted-content');
  };

  it('warns once when pages load data and none marks anything untrusted', async () => {
    const found = await run(false, true);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: 'warning', path: null });
    expect(found[0]!.message).toContain('<Untrusted>');
  });

  it('is quiet when a page marks content untrusted, or no page loads data', async () => {
    expect(await run(true, true)).toEqual([]);
    expect(await run(false, false)).toEqual([]);
  });
});
