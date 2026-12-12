import { definePlugin, type Context, type Plugin } from '@pexis/core';
import { htmlToMarkdown, markdownPath, pagePathForMarkdown } from './convert.js';

export { htmlToMarkdown, markdownPath, pagePathForMarkdown, parseHtml, decodeEntities, UNTRUSTED_NOTICE, type MarkdownOptions } from './convert.js';

// q-value for a media type in an Accept header; 0 when it is not listed.
function quality(accept: string, type: string): number {
  let best = 0;
  for (const part of accept.split(',')) {
    const [media, ...params] = part.trim().toLowerCase().split(';');
    if (media !== type) continue;
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    best = Math.max(best, q ? Number(q.slice(2)) || 0 : 1);
  }
  return best;
}

function prefersMarkdown(request: Request): boolean {
  const accept = request.headers.get('accept') ?? '';
  return quality(accept, 'text/markdown') > quality(accept, 'text/html');
}

function addVary(headers: Headers, value: string): void {
  const vary = headers.get('vary');
  if (!vary) headers.set('vary', value);
  else if (!vary.toLowerCase().split(/\s*,\s*/).includes(value.toLowerCase())) headers.set('vary', `${vary}, ${value}`);
}

function isHtml(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('text/html');
}

async function toMarkdown(page: Response, url: URL): Promise<Response> {
  const markdown = htmlToMarkdown(await page.text(), { url: url.href });
  const canonical = /^url: "(.*)"$/m.exec(markdown)?.[1];
  const headers = new Headers({ 'content-type': 'text/markdown; charset=utf-8' });
  // The same caching as the page it comes from: a signed-in person's page is
  // "private, no-store" and varies by Cookie, and a shared cache must never
  // hand their Markdown copy to someone else.
  const cacheControl = page.headers.get('cache-control');
  if (cacheControl) headers.set('cache-control', cacheControl);
  const vary = page.headers.get('vary');
  if (vary) headers.set('vary', vary);
  // Another view of the same page: search engines should credit the HTML page.
  if (canonical) headers.set('link', `<${canonical}>; rel="canonical"`);
  addVary(headers, 'Accept');
  return new Response(markdown, { status: 200, headers });
}

const isIndexedPage = (ctx: Context): boolean => ctx.route.kind === 'page' && ctx.route.page.index;

/**
 * A Markdown version of every indexed page, converted from its rendered HTML:
 * at <path>.md, and at the page URL for clients that prefer text/markdown.
 * Each page links its Markdown version in <head> and in a Link header.
 * Pages marked `index: false` get no Markdown version.
 *
 * @example
 * ```ts
 * createApp({ origin, pages, plugins: [markdown()] });
 * ```
 */
export function markdown(): Plugin {
  return definePlugin({
    name: 'markdown',
    setup(api) {
      api.head((ctx) =>
        isIndexedPage(ctx) ? <link rel="alternate" type="text/markdown" href={markdownPath(ctx.url.pathname)} /> : null,
      );

      api.use(async (ctx, next) => {
        const { request, url } = ctx;
        if (request.method !== 'GET' && request.method !== 'HEAD') return next();

        // /menu.md, /index.md, /menu/leek-soup.md. Checked before the matched
        // route, because "/menu/:dish" would otherwise claim "leek-soup.md".
        const pagePath = pagePathForMarkdown(url.pathname);
        if (pagePath !== null && pagePath.startsWith('/') && !pagePath.startsWith('//')) {
          // The HTML page goes through the whole app, middleware included, with
          // the visitor's own headers, so the Markdown version is only ever what
          // that visitor could see as HTML.
          const headers = new Headers(request.headers);
          headers.set('accept', 'text/html');
          const page = await api.fetch(new Request(new URL(pagePath, url), { headers }), { ...(ctx.clientAddress ? { clientAddress: ctx.clientAddress } : {}), external: true });
          if (page.ok && isHtml(page) && !page.headers.get('x-robots-tag')?.includes('noindex')) {
            return toMarkdown(page, new URL(pagePath, url));
          }
        }

        if (!isIndexedPage(ctx)) return next();
        const response = await next();
        if (!response.ok || !isHtml(response)) return response;
        if (prefersMarkdown(request)) return toMarkdown(response, url);

        const headers = new Headers(response.headers);
        headers.append('link', `<${markdownPath(url.pathname)}>; rel="alternate"; type="text/markdown"`);
        addVary(headers, 'Accept');
        return new Response(response.body, { status: response.status, headers });
      }, {
        // Mounted in another server, Pexis takes the .md copies of its pages.
        answers: (url, method) => (method === 'GET' || method === 'HEAD') && pagePathForMarkdown(url.pathname) !== null,
      });
    },
  });
}
