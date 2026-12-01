import { describe, expect, it } from 'vitest';
import * as demo from '../../../examples/basic/app.ts';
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

  it('passes the demo app with no errors', async () => {
    const report = await checkSite({ handler: demo.handler, origin: demo.origin, paths: demo.paths });
    expect(report.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });
});
