import { renderForm } from './form.js';
import { html, htmlResponse, type SafeHtml } from './html.js';
import type { Action, ActionResult, Registry } from './registry.js';
import { validate } from './schema.js';

export type RouteHandler = (request: Request) => Response | Promise<Response>;

export interface HandlerOptions {
  registry: Registry;
  /** Page routes keyed by "METHOD /path", for example "GET /". */
  routes?: Record<string, RouteHandler>;
  /** Wraps the default result and error pages in the site's layout. */
  layout?: (title: string, body: SafeHtml) => SafeHtml;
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

/**
 * A web-standard request handler: (Request) => Promise<Response>. Runs on any
 * host that speaks Fetch; see ./node.ts for a Node adapter.
 */
export function createHandler(options: HandlerOptions): (request: Request) => Promise<Response> {
  const { registry, routes = {}, layout } = options;

  return async (request) => {
    const url = new URL(request.url);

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
      const outcome = await runAction(action, request, input);
      return wantsJson(request) ? toJson(outcome) : toHtml(action, outcome, request, layout);
    }

    const route = routes[`${request.method} ${url.pathname}`];
    if (route) return route(request);

    return htmlResponse((layout ?? defaultLayout)('Not found', html`<h1>Not found</h1><p><a href="/">Home</a></p>`), {
      status: 404,
    });
  };
}
