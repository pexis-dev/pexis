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
    expect(pages).toEqual({ paths: ['/'], privatePaths: ['/account', '/settings'], skipped: [{ path: '/deals/:id', reason: 'has parameters and no entries() to list its addresses' }] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin: app.config.origin, ...pages });
    expect(report.privatePages).toEqual(['https://example.com/account']);
    expect(report.findings.filter((f) => f.path === '/account').map((f) => f.rule)).toEqual(['accessibility/img-alt']);
    // A page that wants a signed-in person is skipped, not an error; the sitemap is not expected to list private pages.
    expect(report.skipped).toEqual([{ path: '/deals/:id', reason: 'has parameters and no entries() to list its addresses' }, { path: '/settings', reason: 'answers 303 to a visitor who is not signed in' }]);
    expect(report.findings.filter((f) => f.rule.startsWith('site/'))).toEqual([]);
    const text = formatReport(report);
    expect(text).toContain('Not checked\n  /deals/:id  has parameters and no entries() to list its addresses\n  /settings  answers 303 to a visitor who is not signed in');
    expect(text).toContain('Checked 2 pages (1 kept out of search), skipped 2.');
  });

  it('never let an empty run look like a pass', async () => {
    const report = await checkSite({ handler: bare, origin: 'https://example.com', paths: [] });
    expect(formatReport(report)).toContain('Checked 0 pages, skipped 0.');
  });
});
