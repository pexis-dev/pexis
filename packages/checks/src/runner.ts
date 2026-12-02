// Checks a whole site by calling its request handler directly: no server, no
// network. Pages are parsed with happy-dom with scripts disabled, which is how
// a crawler that does not run JavaScript sees them.

import { Window } from 'happy-dom';
import { checkPage, checkSiteFiles } from './engine.js';
import { RULESET_VERSION, type Finding, type Overrides } from './types.js';

export type FetchHandler = (request: Request) => Response | Promise<Response>;

export interface SiteCheckOptions {
  handler: FetchHandler;
  /** The site's public origin, for example https://example.com. Used for canonical and sitemap URLs. */
  origin: string;
  /** Paths of the public pages to check, for example ["/", "/menu"]. */
  paths: string[];
  overrides?: Overrides;
}

export interface Report {
  ruleset: string;
  origin: string;
  pages: string[];
  findings: Finding[];
  errors: number;
  warnings: number;
}

async function fetchText(handler: FetchHandler, url: string, accept: string): Promise<{ status: number; type: string; text: string }> {
  const response = await handler(new Request(url, { headers: { accept } }));
  return { status: response.status, type: response.headers.get('content-type') ?? '', text: await response.text() };
}

function sitemapFromRobots(robots: string | null): string | null {
  const match = robots?.match(/^\s*sitemap\s*:\s*(\S+)\s*$/im);
  return match?.[1] ?? null;
}

export async function checkSite(options: SiteCheckOptions): Promise<Report> {
  const origin = options.origin.replace(/\/+$/, '');
  const overrides = options.overrides ?? {};
  const findings: Finding[] = [];
  const pages: string[] = [];

  const window = new Window({
    url: origin,
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
      disableIframePageLoading: true,
    },
  });

  try {
    for (const path of options.paths) {
      const url = new URL(path, origin);
      pages.push(url.href);
      const page = await fetchText(options.handler, url.href, 'text/html');
      if (page.status !== 200 || !page.type.includes('text/html')) {
        if (overrides['site/page-status'] !== 'off') {
          findings.push({
            rule: 'site/page-status',
            category: 'seo',
            evidence: 'standard',
            severity: overrides['site/page-status'] ?? 'error',
            path: url.pathname,
            message: `Expected status 200 with HTML, got ${page.status} ${page.type || '(no content type)'}.`,
          });
        }
        continue;
      }
      const parser = new window.DOMParser();
      const document = parser.parseFromString(page.text, 'text/html') as unknown as Document;
      // Fetch the linked Markdown version through the handler, when it is on
      // this site, so the parity rule can compare the two.
      const alternate = Array.from(document.querySelectorAll('link[rel~="alternate" i]')).find((l) =>
        (l.getAttribute('type') ?? '').toLowerCase().startsWith('text/markdown'),
      );
      const href = alternate?.getAttribute('href');
      let markdown: Awaited<ReturnType<typeof fetchText>> | null = null;
      if (href && URL.canParse(href, url)) {
        const mdUrl = new URL(href, url);
        if (mdUrl.origin === url.origin) markdown = await fetchText(options.handler, mdUrl.href, 'text/markdown');
      }
      findings.push(...checkPage({ url, document, markdown }, { overrides }));
    }

    const robots = await fetchText(options.handler, `${origin}/robots.txt`, 'text/plain');
    const robotsTxt = robots.status === 200 ? robots.text : null;
    const sitemapUrl = sitemapFromRobots(robotsTxt);
    // The sitemap named in robots.txt may be on the public origin; fetch its
    // path through the handler.
    const sitemapPath = sitemapUrl && URL.canParse(sitemapUrl) ? new URL(sitemapUrl).pathname : '/sitemap.xml';
    const sitemap = await fetchText(options.handler, `${origin}${sitemapPath}`, 'application/xml');
    const sitemapXml = sitemap.status === 200 && sitemap.text.includes('<urlset') ? sitemap.text : null;

    findings.push(...checkSiteFiles({ origin, pages, robotsTxt, sitemapXml }, { overrides }));
  } finally {
    await window.happyDOM.close();
  }

  return {
    ruleset: RULESET_VERSION,
    origin,
    pages,
    findings,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
  };
}
