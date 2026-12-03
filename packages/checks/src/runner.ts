// Checks a whole site by calling its request handler directly: no server, no
// network. Pages are parsed with happy-dom with scripts disabled, which is how
// a crawler that does not run JavaScript sees them.

import { Window } from 'happy-dom';
import { checkPage, checkSiteFiles } from './engine.js';
import { rules as builtInRules } from './rules.js';
import { RULESET_VERSION, type Finding, type Overrides, type Resource, type Rule } from './types.js';

export type FetchHandler = (request: Request) => Response | Promise<Response>;

export interface SiteCheckOptions {
  handler: FetchHandler;
  /** The site's public origin, for example https://example.com. Used for canonical and sitemap URLs. */
  origin: string;
  /** Paths of the public pages to check, for example ["/", "/menu"]. */
  paths: string[];
  overrides?: Overrides;
  /** Extra rules from plugins and the app, run alongside the built-in ones. */
  rules?: readonly Rule[];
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
  // x-pexis-devtools: off asks a Pexis app for the page without the dev
  // toolbar, so the checks measure what production visitors get.
  const response = await handler(new Request(url, { headers: { accept, 'x-pexis-devtools': 'off' } }));
  return { status: response.status, type: response.headers.get('content-type') ?? '', text: await response.text() };
}

const bytes = (text: string): number => new TextEncoder().encode(text).length;

// Inline scripts and styles, plus same-origin external ones fetched through
// the handler. Cross-origin files are not fetched and so not counted.
async function measure(handler: FetchHandler, document: Document, page: URL): Promise<Resource[]> {
  const out: Resource[] = [];
  for (const script of Array.from(document.querySelectorAll('script'))) {
    const type = (script.getAttribute('type') ?? '').trim().toLowerCase();
    if (type === 'application/ld+json' || type === 'importmap' || type === 'speculationrules') continue;
    const src = script.getAttribute('src');
    if (!src) {
      out.push({ kind: 'script', url: null, bytes: bytes(script.textContent ?? ''), text: script.textContent ?? '' });
      continue;
    }
    if (!URL.canParse(src, page)) continue;
    const url = new URL(src, page);
    if (url.origin !== page.origin) continue;
    const file = await fetchText(handler, url.href, '*/*');
    if (file.status === 200) out.push({ kind: 'script', url: url.href, bytes: bytes(file.text), text: file.text });
  }
  for (const style of Array.from(document.querySelectorAll('style'))) {
    out.push({ kind: 'style', url: null, bytes: bytes(style.textContent ?? '') });
  }
  for (const link of Array.from(document.querySelectorAll('link[rel~="stylesheet" i][href]'))) {
    const href = link.getAttribute('href')!;
    if (!URL.canParse(href, page)) continue;
    const url = new URL(href, page);
    if (url.origin !== page.origin) continue;
    const file = await fetchText(handler, url.href, 'text/css');
    if (file.status === 200) out.push({ kind: 'style', url: url.href, bytes: bytes(file.text) });
  }
  return out;
}

function sitemapFromRobots(robots: string | null): string | null {
  const match = robots?.match(/^\s*sitemap\s*:\s*(\S+)\s*$/im);
  return match?.[1] ?? null;
}

/** Drops trailing slashes. A loop: a regular expression for this is slow on long runs of slashes. */
function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
}

export async function checkSite(options: SiteCheckOptions): Promise<Report> {
  const origin = trimSlashes(options.origin);
  const overrides = options.overrides ?? {};
  const allRules = [...builtInRules, ...(options.rules ?? [])];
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
    // The site's declared tools, to compare with the forms on each page.
    let serverTools: Record<string, unknown> | null = null;
    const declared = await fetchText(options.handler, `${origin}/pexis/actions.json`, 'application/json');
    if (declared.status === 200) {
      try {
        const parsed = JSON.parse(declared.text) as { tools?: { name: string }[] };
        // url and method say where to send a tool, which a form says with its own attributes.
        if (Array.isArray(parsed.tools)) serverTools = Object.fromEntries(parsed.tools.map(({ url: _url, method: _method, ...t }: { name: string; url?: unknown; method?: unknown }) => [t.name, t]));
      } catch {
        // Not a Pexis site, or not JSON: skip the comparison.
      }
    }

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
      const resources = await measure(options.handler, document, url);
      findings.push(...checkPage({ url, document, markdown, resources, serverTools }, { overrides, rules: allRules }));
    }

    const robots = await fetchText(options.handler, `${origin}/robots.txt`, 'text/plain');
    const robotsTxt = robots.status === 200 ? robots.text : null;
    const sitemapUrl = sitemapFromRobots(robotsTxt);
    // The sitemap named in robots.txt may be on the public origin; fetch its
    // path through the handler.
    const sitemapPath = sitemapUrl && URL.canParse(sitemapUrl) ? new URL(sitemapUrl).pathname : '/sitemap.xml';
    const sitemap = await fetchText(options.handler, `${origin}${sitemapPath}`, 'application/xml');
    const sitemapXml = sitemap.status === 200 && sitemap.text.includes('<urlset') ? sitemap.text : null;

    findings.push(...checkSiteFiles({ origin, pages, robotsTxt, sitemapXml }, { overrides, rules: allRules }));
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
