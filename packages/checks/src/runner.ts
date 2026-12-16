// Checks a whole site by calling its request handler directly: no server, no
// network. Pages are parsed with happy-dom with scripts disabled, which is how
// a crawler that does not run JavaScript sees them.

import { openParser } from '#parser';
import { checkPage, checkSiteFiles } from './engine.js';
import { rules as builtInRules } from './rules.js';
import { RULESET_VERSION, type Finding, type Overrides, type Resource, type Rule } from './types.js';

/** A function that answers a web request, such as `(request) => app.fetch(request)`. */
export type FetchHandler = (request: Request) => Response | Promise<Response>;

/** Settings for `checkSite`: which site to check, which pages, and how strictly. */
export interface SiteCheckOptions {
  /**
   * Answers the checker's requests. The site is called directly, with no
   * server or network, so it can be checked before it is deployed.
   */
  handler: FetchHandler;
  /** The site's public origin, for example https://example.com. Used for canonical and sitemap URLs. */
  origin: string;
  /** Paths of the public pages to check, for example ["/", "/menu"]. */
  paths: string[];
  /**
   * Paths of pages kept out of search (`index: false`), such as account
   * pages: checked by every rule that applies to them (all but most search
   * rules, see `Rule.privatePages`), and left out of the sitemap checks. One
   * that does not answer 200 with HTML to a visitor who is not signed in is
   * skipped, not an error.
   *
   * @experimental
   */
  privatePaths?: string[];
  /**
   * Pages the caller could not list, such as a page with parameters and no
   * entries(), to report as skipped.
   *
   * @experimental
   */
  skipped?: SkippedPage[];
  /**
   * Whether any of the app's pages loads data (has `load()`), for
   * `agents/untrusted-content`. `pagesOf` sets it.
   */
  loadsData?: boolean;
  /** Severities by rule id, to raise, lower or turn off ("off") a rule for this project. */
  overrides?: Overrides;
  /** Extra rules from plugins and the app, run alongside the built-in ones. */
  rules?: readonly Rule[];
}

/**
 * A page the checks did not read, and why.
 *
 * @experimental
 */
export interface SkippedPage {
  /** The page's path, or its path pattern when it has parameters. */
  path: string;
  /** Why it was not checked, in a few words. */
  reason: string;
  /**
   * For a page with parameters that the app cannot list: `checkSite` looks
   * on the pages it read for a link to an address this path matches, such as
   * `/deals/7` for `/deals/:id`, and checks the first one instead. `private`
   * says whether the page is kept out of search.
   *
   * @experimental
   */
  linked?: {
    /** Whether the page is kept out of search (`index: false`), so it is checked as a private page. */
    private: boolean;
  };
}

/**
 * An app as a handler for `checkSite`, called as a visitor on this machine
 * (127.0.0.1), which is where the checks run. An app that serves its pages
 * only on the machine it runs on, with no accounts, can then be read.
 *
 * @category plugins
 * @experimental
 * @param app The app from createApp(), or anything whose `fetch` takes the connection's client address.
 */
export function appHandler(app: {
  /** Answers a request, given the connection's client address. */
  fetch(request: Request, connection?: { clientAddress?: string }): Promise<Response>;
}): FetchHandler {
  return (request) => app.fetch(request, { clientAddress: '127.0.0.1' });
}

/** Whether a path is one of the addresses of a page path such as /deals/:id or /docs/*. */
function matchesPattern(pattern: string, pathname: string): boolean {
  const want = pattern.split('/').filter(Boolean);
  const have = pathname.split('/').filter(Boolean);
  for (let i = 0; i < want.length; i++) {
    if (want[i] === '*') return have.length > i;
    if (have[i] === undefined) return false;
    if (!want[i]!.startsWith(':') && want[i] !== have[i]) return false;
  }
  return have.length === want.length;
}

/**
 * The parts of a Pexis app `pagesOf` reads.
 *
 * @category plugins
 * @experimental
 */
export interface AppPages {
  /** The app's public page paths, or with `{ private: true }` those kept out of search. */
  entries(options?: { private?: boolean }): Promise<string[]>;
  /** The app's pages, to find those it cannot list. */
  pages?: readonly { path: string; hasParams: boolean; index?: boolean; entries?: unknown; load?: unknown }[];
}

/**
 * Which pages of a Pexis app to check: the public ones, those kept out of
 * search, and those it cannot list (a page with parameters and no
 * entries()), as `checkSite` takes them.
 *
 * @category plugins
 * @experimental
 * @param app The app from createApp().
 */
export async function pagesOf(app: AppPages): Promise<Pick<SiteCheckOptions, 'paths'> & Required<Pick<SiteCheckOptions, 'privatePaths' | 'skipped' | 'loadsData'>>> {
  return {
    loadsData: (app.pages ?? []).some((page) => typeof page.load === 'function'),
    paths: await app.entries(),
    privatePaths: await app.entries({ private: true }),
    skipped: (app.pages ?? [])
      .filter((page) => page.hasParams && !page.entries)
      .map((page) => ({ path: page.path, reason: 'has parameters and no entries() to list its addresses', linked: { private: page.index === false } })),
  };
}

/** The result of `checkSite`. Print it with `formatReport`. */
export interface Report {
  /** The ruleset version the site was checked against, `RULESET_VERSION`. */
  ruleset: string;
  /** The site's origin, without a trailing slash. */
  origin: string;
  /** Absolute URLs of the public pages that were checked. */
  pages: string[];
  /**
   * Absolute URLs of the pages kept out of search that were checked.
   *
   * @experimental
   */
  privatePages: string[];
  /**
   * Pages that were not checked, and why.
   *
   * @experimental
   */
  skipped: SkippedPage[];
  /** Everything the checks found, page findings first, then site-wide ones. */
  findings: Finding[];
  /** How many findings are errors. More than zero should fail the build. */
  errors: number;
  /** How many findings are warnings. */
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

/**
 * Checks a whole site against the ruleset: each page, then the site's
 * robots.txt and sitemap. When no public page was checked (every page is
 * private), the search rules about robots.txt and the sitemap are skipped.
 *
 * Pages are fetched through the handler and read with scripts turned off, as
 * a crawler that does not run JavaScript sees them. Same-origin scripts and
 * stylesheets are fetched to measure their size, and a page's linked Markdown
 * version is fetched to compare with it. A page that does not answer with
 * status 200 and HTML is reported as a `site/page-status` error. A page in
 * `skipped` with `linked` is checked through the first link to it found on
 * the pages read. When no page could be read at all, a `site/pages-read`
 * error says so, whatever the overrides say, so an empty run never passes.
 *
 * @param options The site, the pages to check and any overrides.
 * @returns The findings, with counts of errors and warnings. Throws on Cloudflare Workers, which lack what the page parser needs.
 * @example
 * ```ts
 * import { appHandler, checkSite, formatReport, pagesOf } from '@pexis/checks';
 * import app from './app.js';
 *
 * const report = await checkSite({
 *   handler: appHandler(app),
 *   origin: app.config.origin,
 *   ...(await pagesOf(app)),
 * });
 * console.log(formatReport(report));
 * ```
 */
export async function checkSite(options: SiteCheckOptions): Promise<Report> {
  const origin = trimSlashes(options.origin);
  const overrides = options.overrides ?? {};
  const allRules = [...builtInRules, ...(options.rules ?? [])];
  // Search, answer and generative engines never see a private page, so their
  // rules do not apply, except those that also serve people (Rule.privatePages).
  const privateRules = allRules.filter((rule) => rule.privatePages ?? !['seo', 'aeo', 'geo'].includes(rule.category));
  const findings: Finding[] = [];
  const pages: string[] = [];
  const privatePages: string[] = [];
  const skipped: SkippedPage[] = [...(options.skipped ?? [])];

  const parser = await openParser(origin);
  let marksUntrusted = false;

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

    // Same-origin links on the pages read, in order, to reach pages the app cannot list.
    const links: string[] = [];
    const read = new Set<string>();
    const checkOne = async (path: string, isPrivate: boolean): Promise<void> => {
      const url = new URL(path, origin);
      read.add(url.pathname + url.search);
      const page = await fetchText(options.handler, url.href, 'text/html');
      // A private page often needs a signed-in person; the checks are not one.
      if (isPrivate && (page.status !== 200 || !page.type.includes('text/html'))) {
        skipped.push({ path: url.pathname + url.search, reason: `answers ${page.status} to a visitor who is not signed in` });
        return;
      }
      (isPrivate ? privatePages : pages).push(url.href);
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
        return;
      }
      const document = parser.parse(page.text);
      if (document.querySelector('[px-trust="untrusted"], [data-px-trust="untrusted"]')) marksUntrusted = true;
      for (const a of Array.from(document.querySelectorAll('a[href]'))) {
        const href = a.getAttribute('href')!;
        if (!URL.canParse(href, url)) continue;
        const target = new URL(href, url);
        if (target.origin === url.origin) links.push(target.pathname + target.search);
      }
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
      findings.push(...checkPage({ url, document, markdown, resources, serverTools }, { overrides, rules: isPrivate ? privateRules : allRules }));
    };

    for (const path of options.paths) await checkOne(path, false);
    for (const path of options.privatePaths ?? []) await checkOne(path, true);
    // A page found through a link can link to another that could not be
    // listed (a deal's report from the deal), so look again until none is found.
    for (let found = true; found; ) {
      found = false;
      for (const entry of skipped) {
        if (!entry.linked) continue;
        const link = links.find((l) => !read.has(l) && matchesPattern(entry.path, new URL(l, origin).pathname));
        if (!link) continue;
        skipped.splice(skipped.indexOf(entry), 1);
        await checkOne(link, entry.linked.private);
        found = true;
        break;
      }
    }
    for (const entry of skipped) if (entry.linked) entry.reason += ', and no page checked links to one';

    // Nothing read, nothing checked: never a clean report (AGENTS.md, rule 7).
    // Not subject to overrides, since turning it off would only hide that.
    const pageCount = options.paths.length + (options.privatePaths?.length ?? 0) + (options.skipped?.length ?? 0);
    if (pageCount > 0 && pages.length + privatePages.length === 0) {
      findings.push({
        rule: 'site/pages-read',
        category: 'seo',
        evidence: 'standard',
        severity: 'error',
        path: null,
        message: `No page could be read, so nothing was checked: all ${skipped.length} were skipped (listed under "Not checked"). The checks visit as someone on this machine who is not signed in: give pages with parameters entries(), and let at least one page answer that visitor.`,
      });
    }

    const robots = await fetchText(options.handler, `${origin}/robots.txt`, 'text/plain');
    const robotsTxt = robots.status === 200 ? robots.text : null;
    const sitemapUrl = sitemapFromRobots(robotsTxt);
    // The sitemap named in robots.txt may be on the public origin; fetch its
    // path through the handler.
    const sitemapPath = sitemapUrl && URL.canParse(sitemapUrl) ? new URL(sitemapUrl).pathname : '/sitemap.xml';
    const sitemap = await fetchText(options.handler, `${origin}${sitemapPath}`, 'application/xml');
    const sitemapXml = sitemap.status === 200 && sitemap.text.includes('<urlset') ? sitemap.text : null;

    // With no public page there is nothing for a sitemap to list or for
    // robots.txt to open up, so the search rules about them do not apply. It
    // is also how an app serving only private paths of a larger site, whose
    // other server keeps those files, passes without turning rules off.
    findings.push(...checkSiteFiles({ origin, pages, robotsTxt, sitemapXml, loadsData: options.loadsData === true && pages.length + privatePages.length > 0, marksUntrusted }, { overrides, rules: pages.length ? allRules : privateRules }));
  } finally {
    await parser.close();
  }

  return {
    ruleset: RULESET_VERSION,
    origin,
    pages,
    privatePages,
    skipped,
    findings,
    errors: findings.filter((f) => f.severity === 'error').length,
    warnings: findings.filter((f) => f.severity === 'warning').length,
  };
}
