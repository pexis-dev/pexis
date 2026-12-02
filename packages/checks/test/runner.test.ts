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
