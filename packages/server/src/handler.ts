import { renderForm } from './form.js';
import { escapeHtml, html, htmlResponse, type SafeHtml } from './html.js';
import { htmlToMarkdown, markdownPath, pagePathForMarkdown } from './markdown.js';
import type { Action, ActionResult, Registry } from './registry.js';
import { validate } from './schema.js';

export type RouteHandler = (request: Request) => Response | Promise<Response>;

export interface HandlerOptions {
  registry: Registry;
  /** Page routes keyed by "METHOD /path", for example "GET /". */
  routes?: Record<string, RouteHandler>;
  /** Wraps the default result and error pages in the site's layout. */
  layout?: (title: string, body: SafeHtml) => SafeHtml;
  /**
   * Serve a Markdown version of every GET page route, at <path>.md and to
   * clients that ask for text/markdown, and link it from the HTML. Default true.
   */
  markdown?: boolean;
  /**
   * Called after every action call, for logging and the admin. Never receives
   * input values, only field names, so personal data does not leak into logs.
   */
  onAction?: (event: ActionEvent) => void;
  /**
   * Extra handlers tried before page routes, such as the admin. Each returns a
   * Response for requests it owns, or undefined to pass.
   */
  extensions?: Extension[];
}

export type Extension = (request: Request) => Response | undefined | Promise<Response | undefined>;

export interface ActionEvent {
  action: string;
  /** ISO timestamp. */
  at: string;
  /** "json" for scripts and agents asking for JSON, "form" for a plain form submission. */
  via: 'json' | 'form';
  outcome: Outcome['kind'];
  status: number;
  durationMs: number;
  /** Names of the input fields that were sent. Values are never recorded. */
  fields: string[];
  userAgent: string | null;
}

export type Outcome =
  | { kind: 'done'; result: ActionResult }
  | { kind: 'invalid'; errors: Record<string, string>; values: Record<string, unknown> }
  | { kind: 'forbidden' }
  | { kind: 'failed' };

const ACTION_PATH = /^\/actions\/([a-z][a-z0-9_]{0,63})$/;
export const TOOLS_PATH = '/pexis/actions.json';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

function wantsJson(request: Request): boolean {
  return (request.headers.get('accept') ?? '').includes('application/json');
}

async function readInput(request: Request, url: URL): Promise<Record<string, unknown>> {
  if (request.method === 'GET') return Object.fromEntries(url.searchParams);
  const type = request.headers.get('content-type') ?? '';
  if (type.includes('application/json')) {
    const body: unknown = await request.json();
    return typeof body === 'object' && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  }
  const form = await request.formData();
  const out: Record<string, unknown> = {};
  for (const [key, value] of form) {
    // Single-value inputs only in this draft; the first value wins.
    if (!(key in out) && typeof value === 'string') out[key] = value;
  }
  return out;
}

export async function runAction(action: Action, request: Request, input: Record<string, unknown>): Promise<Outcome> {
  const ctx = { request };
  if (action.permission && !(await action.permission(ctx))) return { kind: 'forbidden' };
  const checked = validate(action.input, input);
  if (!checked.ok) return { kind: 'invalid', errors: checked.errors, values: input };
  try {
    return { kind: 'done', result: await action.run(checked.value, ctx) };
  } catch (error) {
    // The cause stays in the server log; callers get a generic message.
    console.error(`Action "${action.name}" failed:`, error);
    return { kind: 'failed' };
  }
}

const STATUS: Record<Outcome['kind'], number> = { done: 200, invalid: 422, forbidden: 403, failed: 500 };

function toJson(outcome: Outcome): Response {
  switch (outcome.kind) {
    case 'done':
      return json({ ok: true, message: outcome.result.message, data: outcome.result.data }, 200);
    case 'invalid':
      return json({ ok: false, message: 'Some values need fixing.', errors: outcome.errors }, 422);
    case 'forbidden':
      return json({ ok: false, message: 'You are not allowed to do this.' }, 403);
    case 'failed':
      return json({ ok: false, message: 'Something went wrong. Nothing was changed.' }, 500);
  }
}

function defaultLayout(title: string, body: SafeHtml): SafeHtml {
  return html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title></head><body><main>${body}</main></body></html>`;
}

function backLink(request: Request): string {
  // Only follow the Referer back to our own origin.
  const referer = request.headers.get('referer');
  if (referer && URL.canParse(referer) && new URL(referer).origin === new URL(request.url).origin) {
    return referer;
  }
  return '/';
}

function toHtml(action: Action, outcome: Outcome, request: Request, layout: HandlerOptions['layout']): Response {
  const wrap = layout ?? defaultLayout;
  const back = backLink(request);
  let body: SafeHtml;
  switch (outcome.kind) {
    case 'done':
      body = html`<h1>${action.title}</h1><p role="status">${outcome.result.message}</p><p><a href="${back}">Back</a></p>`;
      break;
    case 'invalid':
      body = html`<h1>${action.title}</h1><p role="alert">Some values need fixing.</p>${renderForm(action, { values: outcome.values, errors: outcome.errors })}`;
      break;
    case 'forbidden':
      body = html`<h1>Not allowed</h1><p>You are not allowed to do this.</p><p><a href="${back}">Back</a></p>`;
      break;
    case 'failed':
      body = html`<h1>Something went wrong</h1><p>Nothing was changed. Please try again.</p><p><a href="${back}">Back</a></p>`;
      break;
  }
  return htmlResponse(wrap(action.title, body), { status: STATUS[outcome.kind] });
}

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

function isHtml(response: Response): boolean {
  return (response.headers.get('content-type') ?? '').includes('text/html');
}

function addVary(headers: Headers, value: string): void {
  const vary = headers.get('vary');
  if (!vary) headers.set('vary', value);
  else if (!vary.toLowerCase().split(/\s*,\s*/).includes(value.toLowerCase())) headers.set('vary', `${vary}, ${value}`);
}

// `explicit` is true for a /path.md request, which must only ever return a
// Markdown view of an HTML page; a negotiated request falls back to the page.
async function asMarkdown(route: RouteHandler, request: Request, pagePath: string, explicit: boolean): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = pagePath;
  const headers = new Headers(request.headers);
  headers.set('accept', 'text/html');
  const page = await route(new Request(url, { method: 'GET', headers }));
  if (!page.ok || !isHtml(page)) {
    return explicit ? new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } }) : page;
  }
  const markdown = htmlToMarkdown(await page.text(), { url: url.href });
  const canonical = /^url: "(.*)"$/m.exec(markdown)?.[1];
  const out = new Headers({ 'content-type': 'text/markdown; charset=utf-8' });
  // The Markdown is another view of the same page, so search engines should
  // credit the HTML page rather than index this one separately.
  if (canonical) out.set('link', `<${canonical}>; rel="canonical"`);
  addVary(out, 'Accept');
  return new Response(markdown, { status: 200, headers: out });
}

// Advertises the Markdown view on an HTML page: a Link header, and a <link>
// element in the head unless the page already has one.
async function withMarkdownLink(page: Response, pagePath: string): Promise<Response> {
  if (!page.ok || !isHtml(page)) return page;
  const href = markdownPath(pagePath);
  const headers = new Headers(page.headers);
  headers.append('link', `<${href}>; rel="alternate"; type="text/markdown"`);
  addVary(headers, 'Accept');
  let body = await page.text();
  if (!/type\s*=\s*["']?text\/markdown/i.test(body) && /<\/head>/i.test(body)) {
    body = body.replace(/<\/head>/i, `<link rel="alternate" type="text/markdown" href="${escapeHtml(href)}">\n</head>`);
  }
  headers.delete('content-length');
  return new Response(body, { status: page.status, statusText: page.statusText, headers });
}

/**
 * A web-standard request handler: (Request) => Promise<Response>. Runs on any
 * host that speaks Fetch; see ./node.ts for a Node adapter.
 */
export function createHandler(options: HandlerOptions): (request: Request) => Promise<Response> {
  const { registry, routes = {}, layout, markdown = true, onAction, extensions = [] } = options;

  const report = (event: ActionEvent): void => {
    if (!onAction) return;
    try {
      onAction(event);
    } catch (error) {
      // A broken logger must not break the action.
      console.error('onAction failed:', error);
    }
  };

  return async (request) => {
    const url = new URL(request.url);

    for (const extension of extensions) {
      const response = await extension(request);
      if (response) return response;
    }

    if (request.method === 'GET' && url.pathname === TOOLS_PATH) {
      return json({ tools: registry.describe() });
    }

    const match = ACTION_PATH.exec(url.pathname);
    if (match) {
      const action = registry.get(match[1] ?? '');
      if (!action) return json({ ok: false, message: 'No such action.' }, 404);
      if (request.method !== action.method) {
        return new Response('Method not allowed', { status: 405, headers: { allow: action.method } });
      }
      let input: Record<string, unknown>;
      try {
        input = await readInput(request, url);
      } catch {
        return json({ ok: false, message: 'The request body could not be read.' }, 400);
      }
      const started = performance.now();
      const outcome = await runAction(action, request, input);
      const viaJson = wantsJson(request);
      report({
        action: action.name,
        at: new Date().toISOString(),
        via: viaJson ? 'json' : 'form',
        outcome: outcome.kind,
        status: STATUS[outcome.kind],
        durationMs: Math.round((performance.now() - started) * 10) / 10,
        fields: Object.keys(input).filter((key) => key in action.input),
        userAgent: request.headers.get('user-agent'),
      });
      return viaJson ? toJson(outcome) : toHtml(action, outcome, request, layout);
    }

    const route = routes[`${request.method} ${url.pathname}`];
    if (route) {
      if (!markdown || request.method !== 'GET') return route(request);
      if (prefersMarkdown(request)) return asMarkdown(route, request, url.pathname, false);
      return withMarkdownLink(await route(request), url.pathname);
    }

    if (markdown && request.method === 'GET') {
      const pagePath = pagePathForMarkdown(url.pathname);
      const pageRoute = pagePath === null ? undefined : routes[`GET ${pagePath}`];
      if (pagePath !== null && pageRoute) return asMarkdown(pageRoute, request, pagePath, true);
    }

    return htmlResponse((layout ?? defaultLayout)('Not found', html`<h1>Not found</h1><p><a href="/">Home</a></p>`), {
      status: 404,
    });
  };
}
