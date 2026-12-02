import { describe, expect, it } from 'vitest';
import { robotsTxt, sitemapXml } from '../src/files.js';

describe('site files', () => {
  it('writes robots.txt with a Content-Signal line and the sitemap', () => {
    expect(
      robotsTxt({
        sitemap: 'https://example.com/sitemap.xml',
        disallow: ['/actions/'],
        contentSignals: { search: true, aiInput: true, aiTrain: false },
      }),
    ).toBe(
      'User-agent: *\nContent-Signal: search=yes, ai-input=yes, ai-train=no\nDisallow: /actions/\n\nSitemap: https://example.com/sitemap.xml\n',
    );
  });

  it('allows everything by default', () => {
    expect(robotsTxt()).toBe('User-agent: *\nAllow: /\n');
  });

  it('escapes sitemap URLs', () => {
    expect(sitemapXml(['https://example.com/?a=1&b=2'])).toContain('<loc>https://example.com/?a=1&amp;b=2</loc>');
  });
});
