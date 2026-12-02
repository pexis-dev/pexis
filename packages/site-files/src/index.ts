import { definePlugin, type Plugin } from '@pexis/core';
import { robotsTxt, sitemapXml, textResponse, type ContentSignals } from './files.js';

export { robotsTxt, sitemapXml, textResponse, type ContentSignals, type RobotsOptions, type SitemapEntry } from './files.js';

export interface SiteFilesOptions {
  /** Your preferences for AI use, written to robots.txt as a Content-Signal line. */
  contentSignals?: ContentSignals;
  /** Extra paths crawlers should not fetch. Action endpoints and /pexis/ are always added. */
  disallow?: string[];
}

/**
 * Serves /robots.txt and /sitemap.xml. The sitemap lists every public page the
 * app knows, with route parameters filled in from each page's entries().
 */
export function siteFiles(options: SiteFilesOptions = {}): Plugin {
  return definePlugin({
    name: 'site-files',
    setup(api) {
      const origin = api.config.origin;
      const disallow = ['/actions/', '/pexis/', ...(options.disallow ?? [])];

      api.route('GET', '/robots.txt', () =>
        textResponse(
          robotsTxt({
            sitemap: new URL('/sitemap.xml', origin).href,
            disallow,
            ...(options.contentSignals ? { contentSignals: options.contentSignals } : {}),
          }),
          'text/plain; charset=utf-8',
        ),
      );

      api.route('GET', '/sitemap.xml', async () =>
        textResponse(sitemapXml((await api.entries()).map((path) => new URL(path, origin).href)), 'application/xml; charset=utf-8'),
      );
    },
  });
}
