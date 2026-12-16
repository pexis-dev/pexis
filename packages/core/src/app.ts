import { hasContextStorage, runWithContext } from './context.js';
import { createCors } from './cors.js';
import { crossSiteRefusal, isSafeMethod } from './csrf.js';
import { renderForm, TARGET_ID, type FormState } from './form.js';
import { IN_PLACE, type InPlaceRender } from './components.js';
import { escapeHtml, html, isSafeHtml, raw, renderToString, type Markup, type SafeHtml } from './html.js';
import { Fragment, jsx } from './jsx-runtime.js';
import { checkPath, compilePath, isSignal, type CompiledPath } from './page.js';
import { INTERNAL_REQUEST, isInternalRequest, memoryRateStore, rateLimiter, type RateLimiter, type RateLimitStore } from './rate-limit.js';
import { createRegistry, describeAction, isInvalid, type Action, type ActionResult, type ResultLink } from './registry.js';
import { streamMarkup } from './stream-markup.js';
import { allowLate, lateHtml, takeLate, wantsLate } from './later.js';
import { RENDER_LISTENERS, renderListeners, timeRender } from './render-events.js';
import { checkFileContents, fillOnce, hasRequestOptions, isFieldKey, listBounds, loadOptions, unknownKeys, validate } from './schema.js';
import { updateRows } from './rows.js';
import {
  BodyError,
  contentSecurityPolicy,
  createNonce,
  DEFAULT_ACTION_RATE_LIMIT,
  DEFAULT_MAX_BODY_BYTES,
  documentSecurityHeaders,
  readActionInput,
  type SecurityOptions,
} from './security.js';
import { fragmentStyles, sheetNames, usedStyles, type GlobalStyle } from './styles.js';
import type {
  ActionEvent,
  RenderEvent,
  AdminPanel,
  AgentIdentity,
  AgentWrite,
  AgentWriteRecorder,
  CallResult,
  CheckRuleLike,
  AppConfig,
  Connection,
  Context,
  HeadContribution,
  HeadData,
  Layout,
  Middleware,
  Page,
  Plugin,
  PluginApi,
  RouteHandler,
  Rewrite,
  RouteMatch,
  Signal,
  ErrorPage,
} from './types.js';

// Written as process.env.NODE_ENV so a Workers build, which bundles the
// packages, can replace it (Workers have no NODE_ENV at run time). A Node or
// Bun build keeps packages external, so its server sets NODE_ENV before any
// package loads. Where there is no process at all, the reference throws and
// this reads as not production.
declare const process: { env: Record<string, string | undefined> };
function fromEnv(read: () => string | undefined): string | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The one warning about state kept in memory, or null when there is nothing to say. */
export function memoryStateWarning(items: readonly string[], env: { production: boolean; singleInstance: boolean }): string | null {
  if (!items.length || !env.production || env.singleInstance) return null;
  return [
    '[pexis] This app keeps some state in one server\'s memory:',
    ...items.map((item) => `  - ${item}`),
    'On a host with several or short-lived servers (Lambda, Cloud Run, Workers, more than one container), it is lost on restart and not shared, so people are signed out at random and approvals fail. Give each a store from @pexis/data as shown, or set PEXIS_SINGLE_INSTANCE=1 if this app runs as one long-lived server.',
  ].join('\n');
}

/** What createApp() takes. Only `origin` is required. */
export interface AppOptions {
  /** Public origin, for example https://example.com. */
  origin: string;
  /**
   * Default <html lang>.
   *
   * @default "en"
   */
  lang?: string;
  /** Wraps every page body. Default: the body inside <main>. null for no wrapper. */
  layout?: Layout | null;
  /** The site's pages. With `pexis dev`, the generated `pages` from pexis.gen.ts. */
  pages?: Page[];
  /** The site's actions. With `pexis dev`, the generated `actions` from pexis.gen.ts. */
  actions?: Action[];
  /** Plugins, set up in this order. A plugin that needs another lists it in `requires`, and must come after it. */
  plugins?: Plugin[];
  /** App middleware, run after plugin middleware. */
  middleware?: Middleware[];
  /** Severity overrides for the build checks. */
  checks?: AppConfig['checks'];
  /** Other origins allowed to submit forms to this app, for example a separate front end. */
  trustedOrigins?: string[];
  /** Site-wide styles from globalCss``, included on every page before component styles. */
  styles?: GlobalStyle[];
  /** Content Security Policy and request limits. Secure by default. */
  security?: SecurityOptions;
  /** Faster, smoother navigation from the platform itself, with no JavaScript. Off by default. */
  navigation?: NavigationOptions;
  /** Your own pages for "not found" (404) and "something went wrong" (500), in the site's layout. */
  errorPages?: {
    /** Shown with 404 when no page matches, or a page's load() returns notFound(). */
    notFound?: ErrorPage;
    /** Shown with 500 when a request fails. The error is logged, never shown. */
    serverError?: ErrorPage;
  };
}

/** Navigation the browser does itself, with no JavaScript: page transitions and prefetching. Both off by default. */
export interface NavigationOptions {
  /**
   * Cross-document View Transitions: browsers animate between pages of this
   * site. Turned off for people who prefer reduced motion. Browsers without
   * support navigate as usual.
   */
  viewTransitions?: boolean;
  /**
   * Speculation Rules: the browser fetches a same-site page before the visit
   * when a visitor shows intent. "conservative" waits for a press, "moderate"
   * for a hover, "eager" starts sooner. Prefetch only: no page script runs
   * early. Never used for actions, sign-in or /pexis/ addresses.
   */
  prefetch?: false | 'conservative' | 'moderate' | 'eager';
}

const VIEW_TRANSITIONS =
  '@view-transition{navigation:auto}@media (prefers-reduced-motion: reduce){::view-transition-group(*),::view-transition-old(*),::view-transition-new(*){animation:none!important}}';

/**
 * The Speculation Rules JSON behind `navigation.prefetch`: prefetch same-site
 * links, except the given path prefixes.
 *
 * @category plugins
 * @param eagerness When the browser starts: on press, on hover, or sooner.
 * @param exclude Path prefixes never to prefetch, such as "/auth/".
 */
export function speculationRules(eagerness: 'conservative' | 'moderate' | 'eager', exclude: readonly string[]): string {
  return JSON.stringify({
    prefetch: [
      {
        where: {
          and: [
            { href_matches: '/*' },
            { not: { href_matches: exclude.map((p) => `${p}*`) } },
            { not: { selector_matches: '[rel~=nofollow], [download], [px-agent=exclude] a' } },
          ],
        },
        eagerness,
      },
    ],
  }).replaceAll('<', '\\u003c');
}

/** The app createApp() returns: the whole site as one request handler, and what plugins and tools read. */
export interface App {
  /**
   * The whole site, as one web-standard request handler. Adapters pass what
   * they know about the connection, such as the client's address.
   */
  fetch(request: Request, connection?: Connection): Promise<Response>;
  /** The app's settings. */
  readonly config: AppConfig;
  /** Every page, plugins' included, in routing order. */
  readonly pages: readonly Page[];
  /** Every action, plugins' included. */
  readonly actions: readonly Action[];
  /**
   * Every public page path, with route parameters filled in. With
   * `{ private: true }` (experimental), the paths of the pages kept out of
   * search (`index: false`) instead, for the checks that still apply to them.
   */
  entries(options?: { private?: boolean }): Promise<string[]>;
  /** Check rules from plugins and the app, for @pexis/checks. */
  readonly checkRules: readonly CheckRuleLike[];
  /**
   * Whether this app has something to say about the request: one of its pages,
   * actions or plugin routes (including the right path with the wrong method).
   * For mounting Pexis inside another server, which handles everything else.
   */
  matches(request: Request): boolean;
  /**
   * Runs the work plugins do outside requests, such as background jobs that
   * are due. The adapters call it: every 30 seconds on a long-running Node or
   * Bun server, from a Worker's Cron Trigger, and from a scheduled event on
   * AWS Lambda. Another host calls it about once a minute. Calling it more
   * often, or twice at once, is safe: it only runs work that is already due.
   *
   * @experimental
   */
  tick(): Promise<void>;
  /**
   * Tells the app its server is stopping: aborts `ctx.signal` on every
   * request still running, then runs the work plugins asked to do at a stop
   * (`api.onStop`), such as the jobs plugin recording a job it cut off.
   * Resolves when that work is done; requests are not waited for. The Node
   * and Bun adapters call it on SIGTERM and SIGINT; call it yourself when
   * you mount the app in a server of your own. Calling it again does nothing.
   *
   * @experimental
   */
  stop(): Promise<void>;
}

/** Where agents read the site's tools: `/pexis/actions.json`. Every page names it in a `Link` header. */
export const TOOLS_PATH = '/pexis/actions.json';
/** Marks a request a plugin made through api.fetch, such as an approved action being run. */
const VIA_PLUGIN = Symbol('pexis.via-plugin');
const ACTION_PATH = /^\/actions\/([a-z][a-z0-9_]{0,63})$/;
/** The script that adds and removes a list field's rows in the page, added to pages that show one. */
const ROWS_PATH = '/pexis/rows.js';
// The function's own source, so it is a file of its own on every host, Workers included.
const ROWS_SCRIPT = `(${updateRows.toString()})(document);\n`;
/**
 * A short hash of a script's source (32-bit FNV-1a), for its address: an
 * upgrade gives the script a new address, so no browser keeps running an old
 * copy. Not a security measure. @pexis/client has the same for its scripts.
 */
function sourceVersion(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
const ROWS_VERSION = sourceVersion(ROWS_SCRIPT);
/** Whether rendered HTML holds a list field. User text cannot contain this: its quotes are escaped. */
const showsList = (markup: string): boolean => markup.includes(' px-list="');
const PLUGIN_NAME = /^[a-z0-9@][a-z0-9@/._-]*$/;

interface PluginRoute {
  method: string;
  compiled: CompiledPath;
  handler: RouteHandler;
  timeoutSeconds?: number | false;
}

type Outcome =
  | { kind: 'done'; result: ActionResult }
  | { kind: 'invalid'; message: string; errors: Record<string, string>; values: Record<string, unknown> }
  | { kind: 'forbidden' }
  | { kind: 'failed' };

const STATUS: Record<Outcome['kind'], number> = { done: 200, invalid: 422, forbidden: 403, failed: 500 };

/**
 * Why an agent with a token may not run this action, or null if it may: it
 * needs the person's approval, is for people only, or is outside the
 * granted scopes. The core applies it to every agent request.
 *
 * @experimental
 * @param agent Who the agent acts for, and what it was granted.
 * @param action The action it wants to run.
 */
export function agentRefusal(agent: AgentIdentity, action: Action): string | null {
  if (action.agents === false) return 'This action is for people only. Use the form on the page.';
  if (action.confirm) return 'This action needs the person’s approval first. Ask for it through approvals.';
  // actions:write includes actions:read.
  const needed = action.risk === 'read' ? ['actions:read', 'actions:write'] : ['actions:write'];
  if (!agent.scopes.some((scope) => needed.includes(scope))) return `The person did not allow this: it needs the ${needed.at(-1)} scope.`;
  return null;
}

const RISK_ORDER: Record<Action['risk'], number> = { read: 0, write: 1, irreversible: 2 };
/** Calls one request may make, so actions calling each other in a circle stop. */
const MAX_CALLS = 100;

/** The inputs whose form data carries a list: groups of checkboxes. */
/** How much more than the body limit an action's files may add. */
function fileBytes(action: Action): number {
  return Object.values(action.input).reduce((sum, f) => sum + (f.kind === 'file' ? f.maxBytes * (f.maxCount ?? 1) : 0), 0);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

/**
 * href resolved against base, when it is a page of base's site; otherwise
 * null. Checked after resolving: "/.//evil.example", "/a/..//evil.example",
 * "/%2e//evil.example" and a tab in "/\t/evil.example" all resolve to a path
 * starting "//", which a browser reads as another host.
 */
function onSite(href: string, base: URL | string): URL | null {
  if (href.startsWith('//') || href.includes('\\') || !URL.canParse(href, base)) return null;
  const url = new URL(href, base);
  return url.origin === new URL(base).origin && !url.pathname.startsWith('//') ? url : null;
}

/**
 * An action's external link as a URL, or null: a full http or https URL,
 * since a relative one would resolve against this site, and no user name or
 * password, which can make "https://bank.example@evil.example" read as the
 * wrong host.
 */
function offSite(href: string): URL | null {
  if (typeof href !== 'string' || !URL.canParse(href)) return null;
  const url = new URL(href);
  return (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password ? url : null;
}

/**
 * The result with its link kept only when it stays on this site: a path, or a
 * URL on the app's own origin, stored as a path, or a URL on another site the
 * action marked `external` (write actions only). Anything else (another site,
 * javascript:, a malformed URL, empty text) is a mistake in the action, so it
 * is dropped and logged rather than rendered.
 */
function withSafeLink(action: Action, result: ActionResult, ctx: Context): ActionResult {
  if (result.link === undefined) {
    if (result.redirect) console.error(`[pexis] Action "${action.name}" returned redirect: true with no link; the person stays on the result.`);
    return result;
  }
  const { link, ...rest } = result;
  const href = typeof link?.href === 'string' ? link.href : '';
  const text = typeof link?.text === 'string' ? link.text.trim() : '';
  if (link?.external === true) {
    const away = text && text.length <= 200 && action.method === 'POST' ? offSite(href) : null;
    if (away) return away.origin === ctx.url.origin ? { ...rest, link: { href: away.pathname + away.search + away.hash, text } } : { ...rest, link: { href: away.href, text, external: true } };
    console.error(`[pexis] Action "${action.name}" returned an external link that is not a full http or https URL without a user name, has no text, or comes from a read action (a GET anyone can link to); it was dropped${rest.redirect ? ', and the person stays on the result' : ''}.`);
    const { redirect: _, ...kept } = rest;
    return kept;
  }
  const url = text && text.length <= 200 ? onSite(href, ctx.url) : null;
  if (!url) {
    console.error(`[pexis] Action "${action.name}" returned a link that is not on this site, or has no text; it was dropped${rest.redirect ? ', and the person stays on the result' : ''}.`);
    const { redirect: _, ...kept } = rest;
    return kept;
  }
  return { ...rest, link: { href: url.pathname + url.search + url.hash, text } };
}

/** A result's link as an absolute URL, for agents and JSON. */
function absoluteLink(result: ActionResult, ctx: Context): { link: ResultLink } | Record<string, never> {
  return result.link ? { link: { href: new URL(result.link.href, ctx.url).href, text: result.link.text } } : {};
}

/**
 * What a request matched, for logs: the page's or route's pattern, never the
 * address itself, which can hold a secret (an approval link's token) or
 * what a visitor typed.
 */
function routeLabel(route: RouteMatch): string {
  switch (route.kind) {
    case 'page':
      return route.page.path;
    case 'route':
      return route.path;
    case 'action':
      return `/actions/${route.action.name}`;
    case 'builtin':
      return route.name === 'tools' ? TOOLS_PATH : ROWS_PATH;
    case 'none':
      return '(no page)';
  }
}

/** An error's name, for logs where its message could quote values. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function wantsJson(ctx: Context): boolean {
  return (ctx.request.headers.get('accept') ?? '').includes('application/json');
}

function hasJsonBody(ctx: Context): boolean {
  return (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase() === 'application/json';
}

/**
 * A script or an agent, not a person's page: it asks for JSON, or sends it.
 * An HTML form cannot send application/json, so a JSON body is never a
 * person's form, whatever the Accept header says or leaves out.
 */
function fromScript(ctx: Context): boolean {
  return wantsJson(ctx) || hasJsonBody(ctx);
}

/**
 * The in-place region a person's form asked to update (the Px-Target header,
 * sent by the in-place script), or null for a whole page. JSON wins, a token
 * agent always gets JSON, and an unusable id is ignored, so the full page goes
 * out instead of an error.
 */
function fragmentTarget(ctx: Context, action: Action): string | null {
  if (ctx.agent || action.agents === false || wantsJson(ctx)) return null;
  const id = ctx.request.headers.get('px-target');
  return id !== null && TARGET_ID.test(id) ? id : null;
}

/**
 * The other regions an in-place request asks to update with its own
 * (Px-Also): valid ids, never the target, each once, at most 8. Invalid ones
 * are dropped, as an invalid Px-Target is.
 */
function alsoIds(ctx: Context, target: string): string[] {
  const ids = new Set((ctx.request.headers.get('px-also') ?? '').split(' ').filter((id) => TARGET_ID.test(id) && id !== target));
  return [...ids].slice(0, 8);
}

/** A region rendered again for an in-place reply, and the other regions the request asked for that the page has. */
interface RenderedRegion {
  content: string;
  others: [id: string, content: string][];
  /** What the page's <head> says, for a reply to a GET of the page: the address bar changes, so the title does too. */
  head: { title: string; description: string; canonical: string; lang: string };
  /**
   * The scripts the whole page would load at the end of its body, for a
   * navigation, or null when one of them is not a module script from this
   * site, which only a page load can run.
   */
  scripts: string[] | null;
}

// A body-end script as the core and its plugins write it: a module from the site itself.
const MODULE_SCRIPT = /^<script type="module" src="(\/(?!\/)[^"<>]*)" nonce="[^"]*"><\/script>$/;

/** The sources of the module scripts in body-end contributions, or null when one is anything else. */
function moduleSources(ends: readonly string[]): string[] | null {
  const sources: string[] = [];
  for (const end of ends) {
    for (const tag of end.trim().split(/(?<=<\/script>)\s*(?=<)/)) {
      if (!tag) continue;
      const match = MODULE_SCRIPT.exec(tag);
      if (!match) return null;
      sources.push(match[1]!.replaceAll('&amp;', '&'));
    }
  }
  return sources;
}

/**
 * What a reply to a GET of a page in place says about the page, before the
 * region's content: its title, description, canonical address and language,
 * and for a navigation the scripts it loads, in an inert template the script
 * reads as data.
 */
function headTemplate(head: RenderedRegion['head'], scripts: readonly string[]): SafeHtml {
  const tags = scripts.map((src) => html`<script type="module" src="${src}"></script>`);
  return html`<template px-head lang="${head.lang}"><title>${head.title}</title><meta name="description" content="${head.description}"><link rel="canonical" href="${head.canonical}">${tags}</template>`;
}

/** A GET from the in-place script for a link to a page (Px-Navigate). */
function isNavigation(ctx: Context): boolean {
  return ctx.request.method === 'GET' && ctx.request.headers.get('px-navigate') === '1' && TARGET_ID.test(ctx.request.headers.get('px-target') ?? '');
}

/**
 * The reply to a navigation that cannot be made in place: empty and without
 * Px-Target, so the script loads the address as a page, which then runs once.
 */
function notInPlace(): Response {
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}

/**
 * The reply that replaces a region (Px-Swap: region): its content, then one
 * <template px-region> per other region, named in Px-Also in the same order,
 * so the script can tell them from the region's own content.
 */
function regionFragment(ctx: Context, target: string, status: number, content: SafeHtml, others: RenderedRegion['others']): Response {
  const templates = others.map(([id, body]) => html`<template px-region="${id}">${raw(body)}</template>`);
  const response = fragment(ctx, target, status, html`${content}${templates}`);
  response.headers.set('px-swap', 'region');
  if (others.length) response.headers.set('px-also', others.map(([id]) => id).join(' '));
  return response;
}

/**
 * An HTML fragment for an in-place region. It echoes Px-Target, which is how
 * the script knows the reply is meant for that region and not some other
 * page. Its own policy keeps it inert if it is ever opened as a document.
 */
function fragment(ctx: Context, target: string, status: number, body: SafeHtml): Response {
  // The rules for classes the page did not have at load (a list that was
  // empty) come first, for the script to move into the page's head.
  return new Response(fragmentStyles(ctx, body.value) + body.value, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
      'px-target': target,
    },
  });
}

/**
 * Text shown while an action runs (ctx.partial), for an in-place request
 * whose script reads streams (Px-Stream: 1). Nothing goes out until the
 * action shows text, so one that finishes first is answered as always. Then
 * the headers go at once, the text follows as server-sent events (only the
 * added part while it grows), and the action's fragment comes last, after
 * the whole request has run, middleware included.
 */
function partialStream() {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let closed = false;
  let sent = '';
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let begin!: () => void;
  const started = new Promise<void>((resolve) => (begin = resolve));
  const body = new ReadableStream<Uint8Array>({
    start: (c) => void (controller = c),
    // The person left: the action still finishes, and its later text is dropped.
    cancel: () => close(),
  });
  const write = (text: string): void => {
    if (closed) return;
    try {
      controller!.enqueue(encoder.encode(text));
    } catch {
      close();
    }
  };
  const event = (name: string, data: unknown): void => write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
  function close(): void {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    try {
      controller?.close();
    } catch {
      // already closed by the reader
    }
  }
  return {
    started,
    /** ctx.partial: the text so far. */
    push(text: string): void {
      if (typeof text !== 'string') throw new TypeError('ctx.partial(text): text must be a string.');
      if (closed || text === sent) return;
      // JSON keeps each event on one line, whatever the text holds.
      if (text.startsWith(sent)) event('append', text.slice(sent.length));
      else event('replace', text);
      sent = text;
      begin();
    },
    /** Once the action finishes first: nothing more goes out. */
    discard(): void {
      closed = true;
    },
    /**
     * The reply, sent now; the request's own response follows as the last
     * event: the fragment for an in-place form (target), or the action's JSON
     * result for a script (target null).
     */
    respond(work: Promise<Response>, target: string | null, action: string): Response {
      // A comment now and then, so a proxy does not close a quiet connection (a long web search).
      heartbeat = setInterval(() => write(': keep-alive\n\n'), 15_000);
      void work
        .then(async (final) => {
          if (final.headers.has('set-cookie')) {
            console.warn(`[pexis] Action "${action}" set a cookie after it began showing text, so the browser did not get it. Start a session before an action that streams.`);
          }
          if (target === null) {
            const result: unknown = (final.headers.get('content-type') ?? '').startsWith('application/json') ? await final.json().catch(() => null) : null;
            event('done', { status: final.status, result });
            return;
          }
          const html = final.headers.get('px-target') === target && (final.headers.get('content-type') ?? '').startsWith('text/html') ? await final.text() : null;
          event('done', { status: final.status, swap: final.headers.get('px-swap'), url: final.headers.get('px-url'), also: final.headers.get('px-also'), html });
        })
        .catch(() => event('done', target === null ? { status: 500, result: null } : { status: 500, swap: null, url: null, also: null, html: null }))
        .finally(close);
      return new Response(body, {
        status: 200,
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          'x-robots-tag': 'noindex',
          'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
          // Proxies that buffer replies (nginx) would hold the text back.
          'x-accel-buffering': 'no',
          ...(target === null ? {} : { 'px-target': target }),
        },
      });
    },
  };
}

/** A message alone, for refusals made before the input was read: the page keeps its form. */
function messageFragment(ctx: Context, target: string, status: number, message: string): Response {
  return fragment(ctx, target, status, html`<p class="px-result" data-kind="error" tabindex="-1">${message}</p>`);
}

/**
 * Serializes JSON-LD for a script block, adding the schema.org context, with
 * `<` escaped so the data cannot close the script.
 *
 * @category plugins
 * @param data schema.org data, without "@context".
 */
export function jsonLd(data: Record<string, unknown>): string {
  // Escaping "<" stops a value such as "</script>" from ending the block.
  return JSON.stringify({ '@context': 'https://schema.org', ...data }).replaceAll('<', '\\u003c');
}

function backLink(ctx: Context): string {
  const referer = ctx.request.headers.get('referer');
  if (referer && URL.canParse(referer) && new URL(referer).origin === ctx.url.origin) return referer;
  return '/';
}

// After a people-only action, the person goes back to the page they were on
// (Post/Redirect/Get) and sees the outcome there once. The message travels in
// a short-lived HttpOnly cookie, never the URL, since it can hold personal
// details. It is shown escaped, so even an edited cookie is only text.
const NOTICE_MAX = 1000;
// How much of a rate-limited form post is read to give it back: enough for
// an ordinary form, small enough that a flood of them stays cheap.
const REFILL_MAX_BYTES = 64 * 1024;
const SOME_VALUES = 'Some values need fixing.';

function noticeCookieName(origin: string): string {
  return origin.startsWith('https://') ? '__Host-pexis_notice' : 'pexis_notice';
}

function noticeCookie(origin: string, value: string, maxAge: number): string {
  return [`${noticeCookieName(origin)}=${value}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAge}`, origin.startsWith('https://') ? 'Secure' : ''].filter(Boolean).join('; ');
}

function readCookie(header: string | null, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

/** Paths where a visit has an effect or is private: never a page to go back to, and never reached through a rewrite. */
function isReserved(pathname: string): boolean {
  return pathname.startsWith('/actions/') || pathname.startsWith('/pexis/');
}

/**
 * The page a people-only form was sent from, when it is a page of this site.
 * routed gives the path an address is served from after rewrites (with a
 * language prefix removed), which must not be reserved either.
 */
function returnPage(ctx: Context, routed: (url: URL) => string): string | null {
  const referer = ctx.request.headers.get('referer');
  const url = referer ? onSite(referer, ctx.url) : null;
  if (!url || isReserved(url.pathname) || isReserved(routed(url))) return null;
  return url.pathname + url.search;
}

interface Notice {
  message: string;
  link?: ResultLink;
  /** Set when the action did not do what was asked. */
  error?: true;
  /** The id of the element to show it before, from the form's px-near field. */
  near?: string;
}

const NEAR = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;

/** The page's HTML with the notice before the element with this id, or null when there is none. */
async function placeBefore(body: Markup | null | undefined, id: string, notice: SafeHtml): Promise<SafeHtml | null> {
  const page = await renderToString(body);
  // The id is letters, digits, - and _ only (NEAR), so it is safe in a pattern.
  const at = new RegExp(`<[a-zA-Z][a-zA-Z0-9-]*\\s[^>]*?\\bid="${id}"`).exec(page);
  if (!at) return null;
  return raw(page.slice(0, at.index) + (await renderToString(notice)) + page.slice(at.index));
}

function encodeNotice(notice: Notice): string {
  const bytes = new TextEncoder().encode(JSON.stringify(notice));
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * Shows a message on the next page the person sees, once, as an action's
 * result is shown after a people-only form: for plugin routes that answer a
 * form themselves, such as an upload, and then redirect. Actions return their
 * message instead, so this throws anywhere but a plugin route. The message is
 * carried in a short-lived cookie, never the URL.
 *
 * @category plugins
 * @param ctx The plugin route's request context.
 * @param notice The message, an optional link on this site (stored as a path), and `error: true` when the request did not do what was asked.
 * @example
 * ```ts
 * api.route('POST', '/photos', async (ctx) => {
 *   // ...save the photos...
 *   setNotice(ctx, { message: `Added ${count} photos.` });
 *   return new Response(null, { status: 303, headers: { location: '/listing' } });
 * });
 * ```
 */
export function setNotice(
  ctx: Context,
  notice: {
    /** The message, shown escaped. */
    message: string;
    /** One link to show with it: a path or URL on this site, stored as a path. */
    link?: ResultLink;
    /** True when the request did not do what was asked: shown as an error. */
    error?: boolean;
  },
): void {
  if (ctx.route.kind !== 'route') throw new Error('setNotice() is for plugin routes. An action returns its message, and Pexis shows it.');
  const message = typeof notice.message === 'string' ? notice.message.trim() : '';
  if (!message) throw new Error('setNotice() needs a message.');
  let link: ResultLink | undefined;
  if (notice.link !== undefined) {
    const { href, text } = notice.link;
    const url = typeof href === 'string' ? onSite(href, ctx.url) : null;
    if (!url || typeof text !== 'string' || !text.trim()) throw new Error('setNotice(): a link must be a path or URL on this site, with text.');
    link = { href: url.pathname + url.search + url.hash, text: text.trim().slice(0, 200) };
  }
  const value = encodeNotice({ message: message.slice(0, NOTICE_MAX), ...(link ? { link } : {}), ...(notice.error ? { error: true as const } : {}) });
  ctx.response.headers.append('set-cookie', noticeCookie(ctx.app.origin, value, 60));
}

function decodeNotice(value: string | undefined, origin: string): Notice | null {
  if (!value || value.length > NOTICE_MAX * 2 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const binary = atob(value.replaceAll('-', '+').replaceAll('_', '/'));
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))) as Record<string, unknown>;
    if (typeof parsed.message !== 'string' || !parsed.message) return null;
    const link = parsed.link as Record<string, unknown> | undefined;
    // A link is rendered only as a path on this site, whatever the cookie
    // says: resolved as a browser would (dropping tabs and newlines), then
    // written back as a path.
    const url = link && typeof link.href === 'string' && typeof link.text === 'string' && link.href.startsWith('/') ? onSite(link.href, origin) : null;
    return {
      message: parsed.message.slice(0, NOTICE_MAX),
      ...(url ? { link: { href: url.pathname + url.search + url.hash, text: (link!.text as string).slice(0, 200) } } : {}),
      ...(parsed.error === true ? { error: true as const } : {}),
      ...(typeof parsed.near === 'string' && NEAR.test(parsed.near) ? { near: parsed.near } : {}),
    };
  } catch {
    return null;
  }
}

// The page body is already trusted markup, so it is joined, not read again
// through an html`` template, which would read the whole page to place it.
const inMain = (body: SafeHtml): SafeHtml => raw(`<main>${body.value}</main>`);
const defaultLayout: Layout = { kind: 'layout', render: ({ children }) => (isSafeHtml(children) ? inMain(children) : children.then(inMain)) };

/**
 * Builds the app: pages, actions, layout, plugins, and security and
 * navigation options. The result is one web-standard request handler,
 * `app.fetch(request)`, that an adapter serves on Node, Bun or Cloudflare
 * Workers, or another server mounts. Throws when the options are invalid,
 * such as two pages on one path or two actions with one name.
 *
 * @param options The app's origin, pages, actions, plugins and settings.
 * @example
 * ```ts
 * export default createApp({
 *   origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
 *   layout: site,
 *   pages,
 *   actions,
 *   plugins: [markdown(), openapi(), siteFiles()],
 * });
 * ```
 */
export function createApp(options: AppOptions): App {
  if (!/^https?:\/\//.test(options.origin) || !URL.canParse(options.origin)) {
    throw new Error(`createApp: origin "${options.origin}" must be an absolute http(s) URL, such as https://example.com.`);
  }
  const config: AppConfig = Object.freeze({
    origin: new URL(options.origin).origin,
    lang: options.lang ?? 'en',
    checks: options.checks ?? {},
  });
  const cors = options.security?.cors ? createCors(options.security.cors) : null;
  // Origins CORS lets write are trusted by the CSRF check only per request,
  // on the paths CORS covers (trustedFor below).
  const trusted = new Set([config.origin, ...(options.trustedOrigins ?? []).map((o) => new URL(o).origin)]);
  const appLayout = options.layout === undefined ? defaultLayout : options.layout;
  const globalStyles = options.styles ?? [];
  const cspExtra = options.security?.csp;
  const maxBodyBytes = options.security?.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const peopleWrites = options.security?.writes === 'people';
  if (options.security?.writes !== undefined && !peopleWrites) throw new Error("security.writes must be 'people', or left out.");
  const timeout = options.security?.timeoutSeconds ?? 30;
  if (timeout !== false && (!Number.isFinite(timeout) || timeout <= 0)) throw new Error('security.timeoutSeconds must be a number of seconds above 0, or false.');
  const limits = options.security?.rateLimit;
  // One store for the app's limits and its plugins', so each holds across servers.
  const sharedCounts = limits === false ? undefined : limits?.store;
  const rateStore: RateLimitStore = sharedCounts ?? memoryRateStore();
  const actionLimiter: RateLimiter | null = limits === false ? null : rateLimiter(limits?.actions ?? DEFAULT_ACTION_RATE_LIMIT, rateStore);
  const inMemory: string[] = [];
  const limitPlugins = new Set<string>();
  let settingUp: string | null = null;
  if (cspExtra !== false) contentSecurityPolicy('check', cspExtra ?? {}); // validate sources at startup

  const pages: Page[] = [...(options.pages ?? [])];
  const actions: Action[] = [...(options.actions ?? [])];
  const pluginRoutes: PluginRoute[] = [];
  // Paths where a visit has an effect or is private, never prefetched.
  const prefetchExclusions = new Set(['/actions/', '/pexis/']);
  const pluginMiddleware: Middleware[] = [];
  const answerers: ((url: URL, method: string) => boolean)[] = [];
  const heads: HeadContribution[] = [];
  const bodyEnds: HeadContribution[] = [];
  const listeners: ((event: ActionEvent) => void)[] = [];
  const renderListenerList: ((event: RenderEvent) => void)[] = [];
  let recorder: AgentWriteRecorder | undefined;
  // Requests in which an outer agent write is running, and whether it declares
  // an undo: it owns the record, so writes it calls are not recorded twice.
  const writeOwners = new WeakMap<Context, boolean>();
  const RULE_ID = /^[a-z][a-z0-9-]*\/[a-z0-9-]+$/;
  const RESERVED_RULE_PREFIXES = ['seo/', 'aeo/', 'geo/', 'accessibility/', 'agents/', 'performance/', 'site/'];
  const checkRules: CheckRuleLike[] = [];
  const addRule = (rule: CheckRuleLike): void => {
    if (!RULE_ID.test(rule.id)) throw new Error(`Check rule id "${rule.id}" must look like "plugin/rule-name".`);
    if (RESERVED_RULE_PREFIXES.some((p) => rule.id.startsWith(p))) throw new Error(`Check rule id "${rule.id}" uses a prefix reserved for built-in rules.`);
    if (checkRules.some((r) => r.id === rule.id)) throw new Error(`Two check rules are named "${rule.id}".`);
    checkRules.push(rule);
  };
  for (const rule of options.checks?.rules ?? []) addRule(rule);
  const adminPanels: AdminPanel[] = [];
  const ticks: (() => Promise<void>)[] = [];
  const stops: (() => void | Promise<void>)[] = [];
  // Aborted by app.stop(): every request's ctx.signal follows it.
  const stopping = new AbortController();
  const rewrites: Rewrite[] = [];
  const entryTransforms: ((paths: string[]) => string[] | Promise<string[]>)[] = [];
  const applyRewrites = (url: URL): { pathname: string; context: Record<string, unknown> } => {
    for (const rewrite of rewrites) {
      const result = rewrite(url);
      if (!result) continue;
      // Actions and /pexis/ answer at their own address only, where the rules
      // that protect them by prefix (CORS, prefetching, return pages, the
      // app's middleware) see them: "/fr/actions/x" is not found.
      if (result.pathname !== url.pathname && isReserved(result.pathname)) return { pathname: url.pathname, context: result.context ?? {} };
      return { pathname: result.pathname, context: result.context ?? {} };
    }
    return { pathname: url.pathname, context: {} };
  };
  let app: App | undefined;
  const seen = new Set<string>();

  const api: PluginApi = {
    config,
    use: (mw, useOptions) => {
      pluginMiddleware.push(mw);
      if (useOptions?.answers) answerers.push(useOptions.answers);
    },
    maxBodyBytes,
    noPrefetch: (prefix) => {
      if (!/^\/[A-Za-z0-9._~/-]*\/$/.test(prefix)) throw new Error(`noPrefetch("${prefix}"): give a path prefix that starts and ends with /, such as "/auth/".`);
      prefetchExclusions.add(prefix);
    },
    route: (method, path, handler, routeOptions = {}) => {
      checkPath(path, `Plugin route ${method}`);
      const limit = routeOptions.timeoutSeconds;
      if (limit !== undefined && limit !== false && (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0)) {
        throw new Error(`Plugin route ${method} ${path}: timeoutSeconds must be a number of seconds above 0, or false.`);
      }
      pluginRoutes.push({ method, compiled: compilePath(path), handler, ...(limit !== undefined ? { timeoutSeconds: limit } : {}) });
    },
    page: (page) => void pages.push(page),
    action: (action) => void actions.push(action),
    head: (fn) => void heads.push(fn),
    bodyEnd: (fn) => void bodyEnds.push(fn),
    onAction: (listener) => void listeners.push(listener),
    onRender: (listener) => void renderListenerList.push(listener),
    recordAgentWrites: (next) => {
      // Records carry values, so exactly one trusted place receives them.
      if (recorder) throw new Error('recordAgentWrites(): a recorder of agent writes is already installed; an app has one.');
      recorder = next;
    },
    pages: () => pages,
    actions: () => actions,
    hasPlugin: (name) => seen.has(name),
    rateLimiter: (rule) => {
      if (settingUp === null) throw new Error('api.rateLimiter(): call it in the plugin\'s setup().');
      limitPlugins.add(settingUp);
      // The plugin's name keeps its counts apart from an action's, or another plugin's, with the same scope.
      const prefix = `${settingUp}:`;
      return rateLimiter(rule, { hit: (key, windowMs) => rateStore.hit(prefix + key, windowMs), get: (key) => rateStore.get(prefix + key) });
    },
    memoryState: (what, fix) => {
      inMemory.push(`${what}: ${fix}`);
    },
    rewrite: (fn) => void rewrites.push(fn),
    transformEntries: (fn) => void entryTransforms.push(fn),
    rule: addRule,
    adminPanel: (panel) => {
      if (!/^[a-z0-9-]+$/.test(panel.path) || ['checks', 'actions', 'activity', 'audit'].includes(panel.path)) {
        throw new Error(`Admin panel path "${panel.path}" must be lowercase letters, digits and hyphens, and not checks, actions, activity or audit.`);
      }
      if (adminPanels.some((p) => p.path === panel.path)) throw new Error(`Two admin panels use the path "${panel.path}".`);
      adminPanels.push(panel);
    },
    checkRules: () => checkRules,
    adminPanels: () => adminPanels,
    trustOrigin: (origin) => {
      if (!/^https:\/\/[^/]+$/.test(origin) || !URL.canParse(origin)) throw new Error(`trustOrigin("${origin}"): give one https origin, without a path.`);
      trusted.add(new URL(origin).origin);
    },
    entries: () => entries(),
    fetch: (request, connection) => serve(request, connection ?? {}, connection?.external !== true, true),
    tick: (work) => {
      ticks.push(work);
    },
    onStop: (work) => {
      stops.push(work);
    },
  };

  for (const plugin of options.plugins ?? []) {
    if (!PLUGIN_NAME.test(plugin.name)) throw new Error(`Plugin name "${plugin.name}" is not valid.`);
    if (seen.has(plugin.name)) throw new Error(`The plugin "${plugin.name}" is listed twice.`);
    for (const required of plugin.requires ?? []) {
      if (!seen.has(required)) throw new Error(`The plugin "${plugin.name}" needs "${required}" listed before it.`);
    }
    settingUp = plugin.name;
    plugin.setup(api);
    seen.add(plugin.name);
  }
  settingUp = null;
  const counting = [...(limits === false ? [] : ['actions']), ...limitPlugins];
  if (!sharedCounts && counting.length) inMemory.unshift(`rate limits (${counting.join(', ')}): security: { rateLimit: { store: rateLimitStore(db) } }`);
  const memoryWarning = memoryStateWarning(inMemory, {
    production: fromEnv(() => process.env.NODE_ENV) === 'production',
    singleInstance: fromEnv(() => process.env.PEXIS_SINGLE_INSTANCE) === '1',
  });
  if (memoryWarning) console.warn(memoryWarning);

  // Validates names and catches duplicate actions.
  const registry = createRegistry(actions);
  const offersTools = registry.describe().length > 0;
  // Undo actions must be this app's own, and something must keep the records:
  // a declared undo with nowhere to record it would promise what cannot happen.
  const undoTargets = new Set<string>();
  for (const action of registry.list()) {
    if (!action.undo) continue;
    if (registry.get(action.undo.action.name) !== action.undo.action) {
      throw new Error(`Action "${action.name}" declares the undo "${action.undo.action.name}", which is not an action of this app. Register it too.`);
    }
    if (!recorder) throw new Error(`Action "${action.name}" declares an undo, but nothing records agent writes. Add approvals() from @pexis/approvals.`);
    undoTargets.add(action.undo.action.name);
  }
  const compiled = new Map<Page, CompiledPath>(pages.map((p) => [p, compilePath(p.path)]));
  const byPath = new Map<string, Page>();
  for (const page of pages) {
    const key = page.path.replace(/:[^/]+/g, ':');
    if (byPath.has(key)) throw new Error(`Two pages claim the path "${page.path}".`);
    byPath.set(key, page);
    if (page.hasParams && page.index && !page.entries) {
      console.warn(`[pexis] Page "${page.path}" has parameters but no entries(), so it is left out of the sitemap and the checks.`);
    }
  }
  // A route that would never be reached, or would hide a page, is a mistake.
  const routeKeys = new Map<string, string>();
  for (const route of pluginRoutes) {
    const key = `${route.method} ${route.compiled.path.replace(/:[^/]+/g, ':')}`;
    if (routeKeys.has(key)) throw new Error(`Two plugin routes claim ${route.method} ${route.compiled.path}.`);
    routeKeys.set(key, route.compiled.path);
    if (route.method === 'GET' && byPath.has(route.compiled.path.replace(/:[^/]+/g, ':'))) {
      throw new Error(`A plugin route claims GET ${route.compiled.path}, which is also a page. Rename one of them.`);
    }
  }
  const orderedPages = [...pages].sort((a, b) => compiled.get(b)!.score - compiled.get(a)!.score);
  pluginRoutes.sort((a, b) => b.compiled.score - a.compiled.score);
  for (const action of registry.list()) {
    if (action.risk !== 'read' && !action.permission && action.public !== true) {
      console.warn(`[pexis] Action "${action.name}" changes data but has no permission check. Add one, or declare public: true if anyone may call it.`);
    }
  }

  function matchPage(pathname: string): { page: Page; params: Record<string, string> } | null {
    for (const page of orderedPages) {
      const params = compiled.get(page)!.match(pathname);
      if (params) return { page, params };
    }
    return null;
  }

  function matchRoute(method: string, pathname: string): RouteMatch {
    if (pathname === TOOLS_PATH && method === 'GET') return { kind: 'builtin', name: 'tools' };
    if (pathname === ROWS_PATH && method === 'GET') return { kind: 'builtin', name: 'rows' };
    const actionMatch = ACTION_PATH.exec(pathname);
    if (actionMatch) {
      const action = registry.get(actionMatch[1]!);
      return action ? { kind: 'action', action } : { kind: 'none' };
    }
    for (const route of pluginRoutes) {
      if (route.method !== method) continue;
      const params = route.compiled.match(pathname);
      if (params) return { kind: 'route', method, path: route.compiled.path, params };
    }
    if (method === 'GET') {
      const found = matchPage(pathname);
      if (found) return { kind: 'page', page: found.page, params: found.params };
    }
    // The path exists under other methods: say which, rather than "not found".
    const allow = new Set<string>();
    if (pathname === TOOLS_PATH || pathname === ROWS_PATH || matchPage(pathname)) allow.add('GET').add('HEAD');
    for (const route of pluginRoutes) if (route.compiled.match(pathname)) allow.add(route.method).add(route.method === 'GET' ? 'HEAD' : route.method);
    if (allow.size > 0) return { kind: 'none', allow: [...allow] };
    return { kind: 'none' };
  }

  async function entries(options: { private?: boolean } = {}): Promise<string[]> {
    const out: string[] = [];
    const wanted = !options.private;
    for (const page of pages) {
      if (page.index !== wanted) continue;
      if (!page.hasParams) out.push(page.path);
      else if (page.entries) for (const params of await page.entries()) out.push(compiled.get(page)!.fill(params));
    }
    let result = out;
    for (const transform of entryTransforms) result = await transform(result);
    return result;
  }

  // --- Documents ---------------------------------------------------------------

  function rowsScriptTag(ctx: Context): string {
    return `<script type="module" src="${ROWS_PATH}?v=${ROWS_VERSION}" nonce="${escapeHtml(ctx.nonce)}"></script>`;
  }

  interface DocumentOptions {
    head: HeadData;
    body: Markup | null | undefined;
    layout: Layout | null;
    lang: string;
    index: boolean;
    status: number;
  }

  /** Everything inside <head>, with the given CSS. */
  async function headHtml(ctx: Context, doc: DocumentOptions, css: string, sheets: string): Promise<string> {
    const { head } = doc;
    const canonical = head.canonical ?? new URL(ctx.url.pathname, config.origin).href;
    const structured = head.structuredData === undefined ? [] : Array.isArray(head.structuredData) ? head.structuredData : [head.structuredData];
    const contributed = await Promise.all(heads.map((fn) => renderToString(fn(ctx))));
    const extra = await renderToString(head.extra);
    const prefetch = options.navigation?.prefetch;
    return [
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      `<title>${escapeHtml(head.title)}</title>`,
      `<meta name="description" content="${escapeHtml(head.description)}">`,
      `<link rel="canonical" href="${escapeHtml(canonical)}">`,
      doc.index ? '' : '<meta name="robots" content="noindex">',
      ...structured.map((data) => `<script type="application/ld+json">${jsonLd(data)}</script>`),
      // px-sheets names the css`` sheets in it, so the in-place and live
      // scripts can ask only for rules the page does not have.
      css ? `<style nonce="${ctx.nonce}"${sheets ? ` px-sheets="${sheets}"` : ''}>${css}</style>` : '',
      prefetch ? `<script type="speculationrules" nonce="${ctx.nonce}">${speculationRules(prefetch, [...prefetchExclusions])}</script>` : '',
      extra,
      ...contributed,
    ]
      .filter(Boolean)
      .join('\n');
  }

  function documentHeaders(ctx: Context, doc: DocumentOptions): Headers {
    const headers = new Headers({ 'content-type': 'text/html; charset=utf-8' });
    if (!doc.index) headers.set('x-robots-tag', 'noindex');
    // Agents find the site's actions from any page's headers, even with a HEAD request.
    if (offersTools) headers.append('link', `<${TOOLS_PATH}>; rel="service-desc"; type="application/json"`);
    documentSecurityHeaders(headers, config.origin, cspExtra === false ? null : contentSecurityPolicy(ctx.nonce, cspExtra ?? {}));
    return headers;
  }

  const MARKER = '\u0001pexis-stream\u0001';

  /**
   * Writes each <Later> section of the page as it becomes ready, until none
   * is left (a section may hold more of them).
   */
  async function drainLate(ctx: Context, write: (html: string) => void): Promise<void> {
    type Ready = { key: Promise<Ready>; html: string };
    const waiting = new Set<Promise<Ready>>();
    for (;;) {
      for (const part of takeLate(ctx)) {
        const key: Promise<Ready> = part.done.then((html) => ({ key, html: lateHtml({ id: part.id, html }, ctx.nonce) }));
        waiting.add(key);
      }
      if (!waiting.size) return;
      const next = await Promise.race(waiting);
      waiting.delete(next.key);
      write(next.html);
    }
  }

  /**
   * The same document, sent in two parts: the head and the layout up to the
   * page's content as soon as they are ready, then the content when its async
   * components finish. Styles first used by the content go just before it, so
   * nothing shows unstyled.
   */
  async function streamingResponse(ctx: Context, doc: DocumentOptions): Promise<Response> {
    const { head } = doc;
    if (!head.title?.trim() || !head.description?.trim()) {
      throw new Error(`The page ${routeLabel(ctx.route)} needs a non-empty head title and description.`);
    }
    const shell = doc.layout ? await renderToString(doc.layout.render({ children: raw(MARKER), ctx })) : MARKER;
    const at = shell.indexOf(MARKER);
    // A layout that does not show its children cannot be split: send it whole.
    if (at === -1 || shell.indexOf(MARKER, at + 1) !== -1) return documentResponse(ctx, doc);
    const sentStyles = new Set(usedStyles(ctx, hasContextStorage()));
    const css = [options.navigation?.viewTransitions ? VIEW_TRANSITIONS : '', ...globalStyles.map((s) => s.text), ...[...sentStyles].map((s) => s.text)].join('');
    const start = `<!doctype html>\n<html lang="${escapeHtml(doc.lang)}">\n<head>\n${await headHtml(ctx, doc, css, sheetNames([...sentStyles]))}\n</head>\n<body>\n${shell.slice(0, at)}`;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(encoder.encode(start));
        // The content in document order, each part as soon as it and what
        // comes before it is ready, so a slow section holds up only what
        // follows it (PEX-157). Styles a part first uses go just before it.
        let pending = '';
        let list = showsList(shell);
        const send = () => {
          if (!pending) return;
          const late = usedStyles(ctx, hasContextStorage()).filter((s) => !sentStyles.has(s));
          for (const sheet of late) sentStyles.add(sheet);
          const lateCss = late.length ? `<style nonce="${ctx.nonce}" px-sheets="${sheetNames(late)}">${late.map((s) => s.text).join('')}</style>` : '';
          controller.enqueue(encoder.encode(lateCss + pending));
          pending = '';
        };
        try {
          await streamMarkup(doc.body, (part) => {
            if (!list && showsList(part)) list = true;
            pending += part;
          }, send);
        } catch (error) {
          // The status has already gone out: say so in the page instead.
          console.error(`[pexis] Streaming ${routeLabel(ctx.route)} failed after it started:`, error);
          pending += '<p role="alert">Part of this page could not be shown. Please try again in a moment.</p>';
        }
        send();
        const ends = (await Promise.all(bodyEnds.map((fn) => renderToString(fn(ctx))))).filter(Boolean);
        if (list) ends.unshift(rowsScriptTag(ctx));
        controller.enqueue(encoder.encode(`${shell.slice(at + MARKER.length)}\n${ends.join('\n')}${ends.length ? '\n' : ''}`));
        // <Later> sections, each as soon as it is ready, after the rest of
        // the page, so the footer and the scripts are not held up by them.
        const listed = list;
        await drainLate(ctx, (part) => {
          if (!list && showsList(part)) list = true;
          pending += part;
          send();
        });
        const rows = list && !listed ? `${rowsScriptTag(ctx)}\n` : '';
        controller.enqueue(encoder.encode(`${rows}</body>\n</html>\n`));
        controller.close();
      },
    });
    return new Response(stream, { status: doc.status, headers: documentHeaders(ctx, doc) });
  }

  async function documentResponse(ctx: Context, doc: DocumentOptions): Promise<Response> {
    const { head } = doc;
    if (!head.title?.trim() || !head.description?.trim()) {
      throw new Error(`The page ${routeLabel(ctx.route)} needs a non-empty head title and description.`);
    }
    const body = await renderToString(doc.body);
    const inner = doc.layout ? await renderToString(doc.layout.render({ children: raw(body), ctx })) : body;
    // <Later> sections of a streamed page whose layout could not be split.
    let late = '';
    await drainLate(ctx, (part) => (late += part));
    const ends = await Promise.all(bodyEnds.map((fn) => renderToString(fn(ctx))));
    if (late) ends.unshift(late);
    if (showsList(inner + late)) ends.unshift(rowsScriptTag(ctx));
    // Only the CSS this page used, gathered while rendering it.
    const used = usedStyles(ctx, hasContextStorage());
    const css = [options.navigation?.viewTransitions ? VIEW_TRANSITIONS : '', ...globalStyles.map((s) => s.text), ...used.map((s) => s.text)].join('');
    const page = `<!doctype html>\n<html lang="${escapeHtml(doc.lang)}">\n<head>\n${await headHtml(ctx, doc, css, sheetNames(used))}\n</head>\n<body>\n${inner}\n${ends.filter(Boolean).join('\n')}${ends.some(Boolean) ? '\n' : ''}</body>\n</html>\n`;
    return new Response(page, { status: doc.status, headers: documentHeaders(ctx, doc) });
  }

  /** The page a form's result goes on to another site from (PEX-148). */
  function continuePage(ctx: Context, link: { href: string; text: string }): Promise<Response> {
    const host = new URL(link.href).host;
    const body = html`<h1>${link.text}</h1>
<p>Taking you to ${host}. If nothing happens, <a href="${link.href}" rel="noreferrer">continue to ${host}</a>.</p>`;
    return documentResponse(ctx, { head: { title: link.text, description: `Continues to ${host}.`, extra: html`<meta http-equiv="refresh" content="0; url=${link.href}">
<meta name="referrer" content="no-referrer">` }, body, layout: appLayout, lang: config.lang, index: false, status: 200 });
  }

  function simplePage(ctx: Context, status: number, title: string, description: string, body: SafeHtml): Promise<Response> {
    return documentResponse(ctx, { head: { title, description }, body, layout: appLayout, lang: config.lang, index: false, status });
  }

  function notFoundResponse(ctx: Context): Promise<Response> {
    const custom = options.errorPages?.notFound;
    if (custom) return documentResponse(ctx, { head: custom.head, body: custom.render({ ctx }), layout: appLayout, lang: ctx.lang ?? config.lang, index: false, status: 404 });
    return simplePage(ctx, 404, 'Not found', 'This page does not exist.', html`<h1>Not found</h1><p>There is no page at this address. <a href="/">Go to the home page</a>.</p>`);
  }

  // A path that exists, asked for with a method it does not answer.
  async function wrongMethod(ctx: Context, allow: string[]): Promise<Response> {
    const headers = { allow: allow.join(', ') };
    if (ctx.request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
    const response = (ctx.request.headers.get('accept') ?? '').includes('application/json')
      ? json({ ok: false, message: `Use ${allow.join(' or ')} for this address.` }, 405)
      : await simplePage(ctx, 405, 'Method not allowed', 'This address does not accept that kind of request.', html`<h1>Method not allowed</h1><p>This address does not accept that kind of request.</p>`);
    response.headers.set('allow', headers.allow);
    return response;
  }

  async function signalResponse(signal: Signal, ctx: Context): Promise<Response> {
    // The messages never quote the target: it may come from what a visitor sent, and errors are logged.
    if (signal.pexisSignal === 'not-found') return notFoundResponse(ctx);
    if (!URL.canParse(signal.location, ctx.url)) throw new Error('redirect(): the target is not a valid URL.');
    const target = new URL(signal.location, ctx.url);
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw new Error(`redirect(): only http and https targets are allowed.`);
    if (target.origin !== ctx.url.origin && !signal.external) {
      throw new Error('redirect(): the target is on another site. Pass { external: true } if that is intended and the URL is not from user input.');
    }
    return new Response(null, { status: signal.status, headers: { location: target.href } });
  }

  async function pageResponse(page: Page, ctx: Context): Promise<Response> {
    let data: unknown;
    if (page.load) {
      const listening = renderListeners(ctx);
      const start = listening ? performance.now() : 0;
      const loading = page.load(ctx);
      if (listening) timeRender(listening, 'load', page.path, start, Promise.resolve(loading));
      data = await loading;
      if (isSignal(data)) return signalResponse(data, ctx);
    }
    const head = typeof page.head === 'function' ? page.head(data, ctx) : page.head;
    // A browser's own navigation to a streamed page can take <Later>
    // sections at the end; every other reader gets them in place.
    if (page.stream && wantsLate(ctx)) allowLate(ctx);
    let body = page.render({ data, ctx, params: ctx.params });
    // The outcome of a people-only action, shown once at the top of the page
    // it was sent from. Focused on load, with no role: a screen reader reads a
    // focused element in full (a focused role="status" is read by NVDA only
    // as "status bar"), and the page works without script. A refusal is the
    // same, marked data-kind="error" for styling (a success is "ok"); role="alert" on a focused
    // element would be announced twice. It carries no styles: the site gives
    // it its look (the guide shows how; STANDARDS.md, "Deliberately not used").
    // Only a navigation shows it: when the in-place script's fetch follows a
    // redirect, the page it then loads must still have the notice.
    const mode = ctx.request.headers.get('sec-fetch-mode');
    const notice = ctx.request.method === 'GET' && (mode === null || mode === 'navigate') ? decodeNotice(readCookie(ctx.request.headers.get('cookie'), noticeCookieName(config.origin)), config.origin) : null;
    if (notice) {
      const link = notice.link ? html` <a href="${notice.link.href}">${notice.link.text}</a>` : '';
      const shown = html`<p class="px-notice" data-kind="${notice.error ? 'error' : 'ok'}" tabindex="-1" autofocus>${notice.message}${link}</p>`;
      // Near the element the form named (px-near), so a long page opens where
      // the person was: autofocus scrolls there. A #fragment would not do,
      // since browsers skip autofocus when the address has one.
      const near = notice.near ? await placeBefore(body, notice.near, shown) : null;
      body = near ?? jsx(Fragment, { children: [shown, body] });
      ctx.response.headers.append('set-cookie', noticeCookie(config.origin, '', 0));
      ctx.response.headers.set('cache-control', 'private, no-store');
    }
    const doc: DocumentOptions = {
      head,
      body,
      layout: page.layout === undefined ? appLayout : page.layout,
      lang: page.lang ?? ctx.lang ?? config.lang,
      index: page.index,
      status: 200,
    };
    return page.stream ? streamingResponse(ctx, doc) : documentResponse(ctx, doc);
  }

  /**
   * Renders the page at path again, as the same person, and returns the
   * content of its <Region id={region}> and of each region in also that it
   * has, or null when there is no such page or region, or the page or the
   * app's middleware sends the person elsewhere. The layout is rendered too
   * only when the page's own render lacks one of them: a count in the site's
   * header lives there. form carries the state of the form that was just
   * sent, so it comes back with its values and errors.
   *
   * After an action, the app's own middleware runs again for the page's
   * address (withMiddleware), so a page it protects is protected here too, as
   * a GET of that page would be. Plugin middleware has already run for this
   * request and set up what it provides (the session, the database); running
   * it again would read a session the action has not saved yet.
   */
  /** The layout of the page at a path on this site, or undefined when it is not a page. */
  function layoutAt(path: string | null, ctx: Context): Layout | null | undefined {
    const url = path?.startsWith('/') && path.length <= 2048 ? onSite(path, ctx.url) : null;
    const found = url ? matchPage(applyRewrites(url).pathname) : null;
    if (!found) return undefined;
    return found.page.layout === undefined ? appLayout : found.page.layout;
  }

  async function renderRegion(path: string, ctx: Context, region: string, form?: InPlaceRender['form'], withMiddleware = false, also: string[] = [], navigation = false): Promise<RenderedRegion | null> {
    // Only a path on this site: "//host" or "https://host" would resolve elsewhere.
    const url = path.startsWith('/') && path.length <= 2048 ? onSite(path, ctx.url) : null;
    if (!url) return null;
    const rewritten = applyRewrites(url);
    const found = matchPage(rewritten.pathname);
    if (!found) return null;
    const rendering: InPlaceRender = { region, ...(form ? { form } : {}), ...(also.length ? { also } : {}), ...(navigation ? { every: true } : {}) };
    // Its own response: what the page's load() sets (caching, a status, a
    // cookie) belongs to a page load, never to this reply, which must not be cached.
    const pageCtx = { ...ctx, ...rewritten.context, url, params: found.params, route: { kind: 'page', page: found.page, params: found.params }, response: { headers: new Headers() }, [IN_PLACE]: rendering } as Context;
    let captured: RenderedRegion | null = null;
    const render = async (): Promise<Response> => {
      const page = found.page;
      let data: unknown;
      if (page.load) {
        data = await page.load(pageCtx);
        if (isSignal(data)) return new Response(null, { status: 204 });
      }
      const body = await page.render({ data, ctx: pageCtx, params: pageCtx.params });
      const layout = page.layout === undefined ? appLayout : page.layout;
      const missing = navigation || rendering.captured === undefined || also.some((id) => !rendering.others?.has(id));
      // Only to find its regions: what the layout renders around them is dropped.
      if (missing && layout) await renderToString(layout.render({ children: body ?? raw(''), ctx: pageCtx }));
      if (rendering.captured === undefined) return new Response(null, { status: 204 });
      const content = (await rendering.captured).value;
      // A navigation brings every other region back, those asked for first;
      // one inside the region comes with it already (ids are unique on a page).
      const ids = navigation ? [...new Set([...also, ...(rendering.others?.keys() ?? [])])].filter((id) => id !== region && !content.includes(` id="${id}"`)) : also;
      const others: RenderedRegion['others'] = [];
      for (const id of ids) {
        const other = rendering.others?.get(id);
        if (other !== undefined) others.push([id, (await other).value]);
      }
      const head = typeof page.head === 'function' ? page.head(data, pageCtx) : page.head;
      let scripts: string[] | null = [];
      if (navigation) {
        // The page loaded at this address would end with these; run here, in
        // the page's own rendering, so they see the regions and lists it has.
        const ends = await Promise.all(bodyEnds.map((fn) => renderToString(fn(pageCtx))));
        if (showsList(content)) ends.unshift(rowsScriptTag(pageCtx));
        scripts = moduleSources(ends);
      }
      captured = {
        content,
        others,
        head: { title: head.title, description: head.description, canonical: head.canonical ?? new URL(url.pathname, config.origin).href, lang: page.lang ?? pageCtx.lang ?? config.lang },
        scripts,
      };
      return new Response(null, { status: 204 });
    };
    const appChain = withMiddleware ? (options.middleware ?? []) : [];
    const run = (i: number): Promise<Response> => (i < appChain.length ? appChain[i]!(pageCtx, () => run(i + 1)) : render());
    await runWithContext(pageCtx, () => run(0));
    return captured;
  }

  // --- Actions -----------------------------------------------------------------

  function emit(event: ActionEvent): void {
    for (const listener of listeners) {
      try {
        listener(event);
      } catch (error) {
        // A broken listener must not break the action.
        console.error('[pexis] onAction listener failed:', error);
      }
    }
  }

  async function runAction(action: Action, ctx: Context, input: Record<string, unknown>, strict: boolean): Promise<Outcome> {
    // The permission check and validation run inside the same guard as run():
    // a throwing check, or a custom field's parser, fails the call the way the
    // caller asked for (JSON or a page) and is recorded as an action event.
    try {
      const checked = validate(await loadOptions(action.input, ctx), input);
      const unknown = strict ? unknownKeys(action.input, input) : [];
      const valid = checked.ok && unknown.length === 0;
      // Before any field error is shown: someone who may not run the action
      // learns nothing about which values would pass.
      if (action.permission && !(await action.permission(ctx, valid ? checked.value : undefined))) return { kind: 'forbidden' };
      const contents = checked.ok ? await checkFileContents(action.input, checked.value as Record<string, unknown>) : {};
      if (!checked.ok || unknown.length > 0 || Object.keys(contents).length > 0) {
        // No prototype: an unknown key sent as "__proto__" is reported like any other.
        const errors: Record<string, string> = Object.assign(Object.create(null) as Record<string, string>, checked.ok ? contents : checked.errors);
        for (const key of unknown) errors[key] = 'Not a field of this action.';
        return { kind: 'invalid', message: SOME_VALUES, errors, values: input };
      }
      // Every write an agent makes is recorded, undoable or not, so the person
      // can see it. The outermost one stands for what it calls, except that a
      // write without an undo leaves the undoable writes inside it their own.
      const enclosing = writeOwners.get(ctx);
      const owns = Boolean(ctx.agent && action.risk !== 'read' && recorder && (enclosing === undefined || (enclosing === false && action.undo)));
      if (owns) writeOwners.set(ctx, Boolean(action.undo));
      let result: Awaited<ReturnType<Action['run']>>;
      try {
        result = await action.run(checked.value, ctx);
      } finally {
        if (owns) {
          if (enclosing === undefined) writeOwners.delete(ctx);
          else writeOwners.set(ctx, enclosing);
        }
      }
      if (!isInvalid(result)) {
        if (owns) await recordAgentWrite(action, ctx, checked.value as Record<string, unknown>, result);
        if (undoTargets.has(action.name)) await reconcileUndo(action, ctx, checked.value as Record<string, unknown>);
      }
      if (isInvalid(result)) {
        for (const key of Object.keys(result.errors)) {
          if (!isFieldKey(action.input, key)) throw new Error(`Action "${action.name}" returned invalid() for "${key}", which is not one of its fields, or a field in one row of a list (lines.0.quantity).`);
        }
        return { kind: 'invalid', message: result.message ?? SOME_VALUES, errors: { ...result.errors }, values: input };
      }
      return { kind: 'done', result: withSafeLink(action, result, ctx) };
    } catch (error) {
      console.error(`[pexis] Action "${action.name}" failed:`, withoutValues(error, input));
      return { kind: 'failed' };
    }
  }

  /** Hands an agent's write to the recorder, with its undo if it has one. Never fails the write. */
  async function recordAgentWrite(action: Action, ctx: Context, input: Record<string, unknown>, result: ActionResult): Promise<void> {
    const undo = action.undo;
    const agent = ctx.agent!;
    let undoInput: Record<string, unknown> | null = null;
    if (undo) {
      try {
        const raw = undo.input(input as never, result);
        // The write changed nothing: nothing to undo.
        if (raw === null) return;
        const checked = validate(undo.action.input, raw);
        const unknown = Object.keys(raw).filter((key) => !Object.hasOwn(undo.action.input, key));
        if (checked.ok && unknown.length === 0 && JSON.stringify(checked.value).length <= 1024) undoInput = checked.value as Record<string, unknown>;
      } catch {
        undoInput = null;
      }
    }
    // Recorded either way: an unusable undo shows as "cannot be undone", so an
    // agent cannot hide a write by making its undo input invalid.
    if (undo && undoInput === null) console.error(`[pexis] Action "${action.name}" could not build its undo input; recorded as not undoable.`);
    const at = Date.now();
    const write: AgentWrite = {
      action: action.name,
      actionTitle: action.title,
      undoAction: undo?.action.name ?? null,
      undoTitle: undo?.action.title ?? null,
      undoInput,
      userId: agent.user.id,
      clientId: agent.clientId,
      grantId: agent.grantId,
      at,
      expiresAt: at + (undo?.hours ?? 24) * 3_600_000,
      message: result.message,
    };
    try {
      await recorder!.record(write);
    } catch (error) {
      // The name only: a recorder's message can quote the values it was given.
      console.error(`[pexis] Could not record the agent write "${action.name}":`, errorName(error));
    }
  }

  /** An undo action succeeded, from any path: the recorder marks the matching writes undone. */
  async function reconcileUndo(action: Action, ctx: Context, input: Record<string, unknown>): Promise<void> {
    const userId = ctx.agent?.user.id ?? (ctx as Partial<{ user: { id?: unknown } | null }>).user?.id;
    if (typeof userId !== 'string' || !recorder) return;
    try {
      await recorder.undone({ userId, undoAction: action.name, undoInput: input });
    } catch (error) {
      console.error(`[pexis] Could not mark writes undone after "${action.name}":`, errorName(error));
    }
  }

  function noticeFor(action: Action, outcome: Outcome): Notice {
    switch (outcome.kind) {
      case 'done': {
        // The notice cookie only ever carries a path on this site (decodeNotice).
        const link = outcome.result.link;
        if (link?.external) console.error(`[pexis] Action "${action.name}" returned a link to another site without redirect: true; a people-only form's page shows only links on this site, so it was left out.`);
        return { message: outcome.result.message.slice(0, NOTICE_MAX), ...(link && !link.external ? { link } : {}) };
      }
      case 'invalid': {
        // The page's own form shows no errors from here, so each is named in the notice.
        const fields = Object.entries(outcome.errors).map(([name, problem]) => `${(Object.hasOwn(action.input, name) ? action.input[name]!.label : undefined) ?? name}: ${problem}`);
        return { message: [outcome.message, ...fields].join(' ').slice(0, NOTICE_MAX), error: true };
      }
      case 'forbidden':
        return { message: 'You are not allowed to do this.', error: true };
      case 'failed':
        return { message: 'Something went wrong. Nothing was changed. Please try again.', error: true };
    }
  }

  function actionJson(outcome: Outcome, ctx: Context): Response {
    switch (outcome.kind) {
      case 'done':
        return json({ ok: true, message: outcome.result.message, data: outcome.result.data, ...absoluteLink(outcome.result, ctx) }, 200);
      case 'invalid':
        return json({ ok: false, message: outcome.message, errors: outcome.errors }, 422);
      case 'forbidden':
        return json({ ok: false, message: 'You are not allowed to do this.' }, 403);
      case 'failed':
        return json({ ok: false, message: 'Something went wrong. Nothing was changed.' }, 500);
    }
  }

  async function actionHtml(action: Action, outcome: Outcome, ctx: Context): Promise<Response> {
    const back = backLink(ctx);
    const status = STATUS[outcome.kind];
    switch (outcome.kind) {
      case 'done':
        return simplePage(ctx, status, action.title, action.description, html`<h1>${action.title}</h1><p role="status">${outcome.result.message}</p>${outcome.result.link ? html`<p><a href="${outcome.result.link.href}">${outcome.result.link.text}</a></p>` : ''}<p><a href="${back}">Back</a></p>`);
      case 'invalid':
        return simplePage(ctx, status, action.title, action.description, html`<h1>${action.title}</h1><p role="alert">${outcome.message}</p>${renderForm({ ...action, input: await loadOptions(action.input, ctx) }, { values: outcome.values, errors: outcome.errors })}`);
      case 'forbidden':
        return simplePage(ctx, status, 'Not allowed', 'You are not allowed to do this.', html`<h1>Not allowed</h1><p>You are not allowed to do this.</p><p><a href="${back}">Back</a></p>`);
      case 'failed':
        return simplePage(ctx, status, 'Something went wrong', 'Nothing was changed.', html`<h1>Something went wrong</h1><p>Nothing was changed. Please try again.</p><p><a href="${back}">Back</a></p>`);
    }
  }

  /**
   * The result for an in-place region: the region as the page now renders it
   * (Px-Page names the page), with the outcome's message just before the form
   * that was sent (or on top when it is gone), so a list in it shows
   * the change. The form that was sent (Px-Form) comes back as the person left
   * it, with any errors; after success, a copy the page gives its own values
   * (a saved setting, a row's id) keeps them. When the page cannot be rendered again, the
   * message alone: the page keeps its form. Focus goes to the message, or to
   * the first field with an error.
   */
  async function actionFragment(action: Action, outcome: Outcome, ctx: Context, target: string, input: Record<string, unknown>): Promise<Response> {
    const status = STATUS[outcome.kind];
    // No role="status": the script moves focus to the message, and focus alone
    // is read everywhere. NVDA announces a focused status only as "status bar",
    // without its text (PEX-74, heard with real NVDA and VoiceOver in CI).
    const text = outcome.kind === 'done' ? outcome.result.message : outcome.kind === 'invalid' ? outcome.message : outcome.kind === 'forbidden' ? 'You are not allowed to do this.' : 'Something went wrong. Nothing was changed. Please try again.';
    // A link goes inside the message, so moving focus there reads both.
    const link = outcome.kind === 'done' && outcome.result.link ? html` <a href="${outcome.result.link.href}">${outcome.result.link.text}</a>` : '';
    // data-kind, as on the notice after a people-only action: for styling only.
    const message = html`<p class="px-result" data-kind="${outcome.kind === 'done' ? 'ok' : 'error'}" tabindex="-1">${text}${link}</p>`;
    const state: FormState = outcome.kind === 'invalid' ? { values: outcome.values, errors: outcome.errors } : { values: input };
    // Px-Form: which copy of this action's form in the region was sent, so only it shows the values.
    const index = Number(ctx.request.headers.get('px-form') ?? '0');
    // The message goes just before that copy, where the person is: on a long
    // grid of cards, in the card they used, so focusing it does not scroll
    // them back to the top. If that copy is gone, at the top of the region.
    // A copy is known by the record the page gave it (its page-supplied
    // fields), when the action has any: the place in page order moves when a
    // card before it changes, and would land the message, or the values, on
    // another card.
    // A once-only id differs in every copy, so it names no record (PEX-153).
    const hidden = Object.entries(action.input).filter(([, f]) => f.kind !== 'list' && f.hidden === true);
    const supplied = hidden.length ? Object.fromEntries(hidden.map(([name]) => [name, typeof input[name] === 'string' ? input[name] : ''])) : undefined;
    const form: NonNullable<InPlaceRender['form']> = { action: action.name, index: Number.isInteger(index) && index >= 0 && index < 1000 ? index : 0, ...(supplied ? { supplied } : {}), state, overrides: outcome.kind !== 'done', message };
    const page = ctx.request.headers.get('px-page');
    const region = page === null ? null : await renderRegion(page, ctx, target, form, true, alsoIds(ctx, target));
    if (region === null) return fragment(ctx, target, status, message);
    // Px-Swap: the reply replaces the whole region, even when it holds no form
    // (a list whose last row was just removed).
    return regionFragment(ctx, target, status, form.placed ? raw(region.content) : html`${message}${raw(region.content)}`, region.others);
  }

  async function tooManyRequests(ctx: Context, action: Action, retryAfter: number, target: string | null = null): Promise<Response> {
    const message = `Too many requests. Please wait ${retryAfter} second${retryAfter === 1 ? '' : 's'} and try again.`;
    // A person's form post comes back as its form, filled in as they left it,
    // when that costs little (refilledForm); otherwise, from a page of this
    // site, it goes back there with the wait in the notice. Nothing typed is
    // ever stored or carried in the notice.
    const mode = ctx.request.headers.get('sec-fetch-mode');
    const navigation = !target && !ctx.agent && !wantsJson(ctx) && action.method !== 'GET' && (mode === null || mode === 'navigate');
    const back = returnPage(ctx, (url) => applyRewrites(url).pathname);
    const refill = navigation && mode === 'navigate' ? await refilledForm(ctx, action, message, back) : null;
    const response = refill
      ? refill
      : navigation && back
      ? new Response(null, { status: 303, headers: { location: back, 'set-cookie': noticeCookie(config.origin, encodeNotice({ message, error: true }), 60), 'cache-control': 'no-store' } })
      : target
      ? messageFragment(ctx, target, 429, message)
      : wantsJson(ctx)
      ? json({ ok: false, message }, 429)
      : await simplePage(ctx, 429, 'Too many requests', 'Please wait a moment and try again.', html`<h1>Too many requests</h1><p role="alert">${message}</p><p><a href="${back ?? '/'}">Back</a></p>`);
    response.headers.set('retry-after', String(retryAfter));
    return response;
  }

  /**
   * A person's rate-limited form post, answered with its form as they left it,
   * so sending it again after the wait needs no retyping. The values go back
   * in this one answer and are kept nowhere. Only when it costs little, since
   * a flood is what gets here: a browser navigation (Fetch Metadata says so),
   * a small URL-encoded body (multipart may carry files and is not read), and
   * no options loaded per request, and not for a people-only action. Otherwise
   * null, and the caller sends the person back to the page.
   */
  async function refilledForm(ctx: Context, action: Action, message: string, back: string | null): Promise<Response | null> {
    // A people-only action's form is written by hand on one of the site's own
    // pages, which may hold what the generated form lacks (a captcha, whose
    // token works once): the person goes back there instead.
    if (action.agents === false) return null;
    const type = (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (type !== 'application/x-www-form-urlencoded' || hasRequestOptions(action.input)) return null;
    let values: Record<string, unknown>;
    try {
      values = await readActionInput(ctx.request, ctx.url, Math.min(maxBodyBytes, REFILL_MAX_BYTES), action.input, 0);
    } catch (error) {
      if (error instanceof BodyError) return null;
      throw error;
    }
    let form: SafeHtml;
    try {
      form = renderForm(action, { values });
    } catch {
      // A form the page must supply values for (a required hidden field) and
      // the post left them out: the page it came from has them.
      return null;
    }
    const response = await simplePage(ctx, 429, action.title, action.description, html`<h1>${action.title}</h1><p role="alert">${message}</p>${form}${back ? html`<p><a href="${back}">Back</a></p>` : ''}`);
    response.headers.set('cache-control', 'no-store');
    return response;
  }

  /** A call turned away before it ran, recorded so the admin sees floods and bad requests. */
  function refused(action: Action, ctx: Context, response: Response, status = response.status): Response {
    emit({
      action: action.name,
      at: new Date().toISOString(),
      via: (ctx.request.headers.get('accept') ?? '').includes('application/json') ? 'json' : 'form',
      outcome: 'refused',
      status,
      durationMs: 0,
      fields: [],
      userAgent: ctx.request.headers.get('user-agent'),
    });
    return response;
  }

  async function actionResponse(action: Action, ctx: Context): Promise<Response> {
    const method = ctx.request.method === 'HEAD' ? 'GET' : ctx.request.method;
    if (method !== action.method) {
      // As for any address: JSON for a caller that asks for it, naming the method to use.
      return refused(action, ctx, await wrongMethod(ctx, action.method === 'GET' ? ['GET', 'HEAD'] : ['POST']));
    }
    // Counted before the body is read, so a flood costs as little as possible.
    // Reads and writes count separately, so heavy searching never locks a client out of booking.
    // An agent with a token is counted per grant, so the people using one
    // hosted client do not share a single address's allowance.
    // Without an address, requests share one count, except the app's own
    // (api.fetch from a plugin or a job), which a limited request started.
    const limitKey = ctx.agent ? `grant-${ctx.agent.grantId}` : ctx.clientAddress;
    const target = fragmentTarget(ctx, action);
    const limited = limitKey === undefined && isInternalRequest(ctx) ? undefined : await actionLimiter?.hit(limitKey, action.risk === 'read' ? 'actions:read' : 'actions:write');
    // Recorded as 429 even when a person is sent back to the page, so the admin still sees the flood.
    if (limited && !limited.allowed) return refused(action, ctx, await tooManyRequests(ctx, action, limited.retryAfter, target), 429);
    if (ctx.agent) {
      // Whatever the Accept header says: the request is known to be an agent's.
      const why = agentRefusal(ctx.agent, action);
      if (why) return refused(action, ctx, json({ ok: false, message: why }, 403));
    }
    if (action.agents === false && fromScript(ctx)) {
      return refused(action, ctx, json({ ok: false, message: 'This action is for people only. Use the form on the page.' }, 403));
    }
    // A script in a signed-in person's browser sends their cookie, so it
    // could make a change with no click (PEX-160). With writes: 'people', only
    // the person's form makes one; an approved action runs through the
    // approvals plugin's api.fetch, so a plugin's request is let through.
    if (peopleWrites && action.risk !== 'read' && !ctx.agent && fromScript(ctx) && !(ctx as unknown as Record<symbol, unknown>)[VIA_PLUGIN]) {
      return refused(action, ctx, json({ ok: false, message: 'Changes here are made by people on the site’s pages. Use the form on the page.' }, 403));
    }
    let input: Record<string, unknown>;
    try {
      input = await readActionInput(ctx.request, ctx.url, maxBodyBytes, action.input, fileBytes(action));
    } catch (error) {
      if (error instanceof BodyError) return refused(action, ctx, target ? messageFragment(ctx, target, error.status, error.message) : json({ ok: false, message: error.message }, error.status));
      throw error;
    }
    // Add or Remove on a list, sent as a plain form because the page ran no
    // script: the form comes back with a row more or less, and nothing runs.
    // Agents send their rows as data and never press these buttons.
    const edited = !wantsJson(ctx) && !ctx.agent ? editRows(action, input) : null;
    if (edited) {
      const response = await simplePage(ctx, 200, action.title, action.description, html`<h1>${action.title}</h1>${renderForm({ ...action, input: await loadOptions(action.input, ctx) }, { values: edited })}`);
      response.headers.set('cache-control', 'no-store');
      return response;
    }
    const started = performance.now();
    // A JSON body is an agent or a script following the published schema, which
    // allows no other fields: a misspelled optional field is an error, not
    // silently dropped. Forms and query strings may carry extras (a button's
    // name, a tracking parameter), so they are not held to it.
    fillOnce(action.input, input);
    const outcome = await runAction(action, ctx, input, hasJsonBody(ctx));
    const viaJson = (ctx.request.headers.get('accept') ?? '').includes('application/json');
    emit({
      action: action.name,
      at: new Date().toISOString(),
      via: viaJson ? 'json' : 'form',
      outcome: outcome.kind,
      status: STATUS[outcome.kind],
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      fields: Object.keys(input).filter((key) => Object.hasOwn(action.input, key)),
      userAgent: ctx.request.headers.get('user-agent'),
    });
    // A people-only action's form is on one of the site's own pages: the
    // person goes back there and reads the result at the top. A refusal,
    // with field errors or only a message, shows the action's form again
    // with what they typed (PEX-156), unless the form is hand-written
    // (errorsGoBack), since a generated form may lack what it holds.
    const goesBack = outcome.kind !== 'invalid' || action.errorsGoBack === true;
    // A result with redirect: true sends a person to its link, with the
    // message shown there; agents and scripts get the link in the JSON. A
    // form sent in place asked to stay on the page: the link goes in the
    // message, so one action serves a card in a list and a form that moves on.
    const forward = !viaJson && !target && outcome.kind === 'done' && outcome.result.redirect === true && outcome.result.link ? outcome.result.link.href : null;
    const back = forward ?? (!viaJson && action.agents === false && goesBack ? returnPage(ctx, (url) => applyRewrites(url).pathname) : null);
    const near = typeof input['px-near'] === 'string' && NEAR.test(input['px-near']) ? input['px-near'] : null;
    // Another site cannot show the message, so none is left waiting on this one.
    const notice = forward && outcome.kind === 'done'
      ? outcome.result.link?.external ? '' : encodeNotice({ message: outcome.result.message.slice(0, NOTICE_MAX) })
      : back
        ? encodeNotice({ ...noticeFor(action, outcome), ...(near ? { near } : {}) })
        : '';
    // Browsers apply form-action to a form's redirects, so a 303 to another
    // site is blocked unless every host on the way is listed, and a person's
    // own sign-in or ticketing host cannot be known in advance (PEX-148). The
    // form's navigation ends on this short page of the site instead, which
    // goes on by itself (a refresh, which replaces it in history, so Back
    // skips it) and holds a plain link for when it does not.
    const awayTo = forward && outcome.kind === 'done' && outcome.result.link?.external ? outcome.result.link : null;
    const response = awayTo
      ? await continuePage(ctx, awayTo)
      : back && notice.length <= NOTICE_MAX * 2
      ? new Response(null, { status: 303, headers: { location: back, ...(notice ? { 'set-cookie': noticeCookie(config.origin, notice, 60) } : {}) } })
      : viaJson
        ? actionJson(outcome, ctx)
        : target
          ? await actionFragment(action, outcome, ctx, target, input)
          : await actionHtml(action, outcome, ctx);
    // Results can hold personal data (a booking reference, a name): never cached.
    response.headers.set('cache-control', 'no-store');
    return response;
  }

  /**
   * ctx.call: the action endpoint's path without HTTP. The checks below are
   * mistakes in code, so they throw; what the called action decides
   * (forbidden, invalid, failed) is returned, as an agent would get it.
   */
  async function callAction(ctx: Context, target: Action, input: Record<string, unknown>, count: () => number): Promise<CallResult> {
    if (registry.get(target.name) !== target) {
      throw new Error(`ctx.call: "${target.name}" is not an action of this app. Register it (in actions/ or a module) and import it from where it is defined.`);
    }
    if (count() > MAX_CALLS) throw new Error(`ctx.call: more than ${MAX_CALLS} calls in one request. Do actions call each other in a circle?`);
    // A call never carries more risk than the request it runs in. GET requests
    // skip the cross-site check and are prefetched, so they may only read.
    const caller = ctx.route.kind === 'action' ? ctx.route.action : null;
    const callerRisk = caller ? caller.risk : isSafeMethod(ctx.request.method) ? 'read' : 'write';
    const from = caller ? `action "${caller.name}"` : `a ${ctx.request.method} request`;
    if (RISK_ORDER[target.risk] > RISK_ORDER[callerRisk]) {
      throw new Error(`ctx.call: ${from} (risk "${callerRisk}") cannot call "${target.name}" (risk "${target.risk}"). Call it from an action with that risk or more.`);
    }
    if (target.confirm && !caller?.confirm) {
      throw new Error(`ctx.call: "${target.name}" needs approval before it runs, so it can be called only from an action that needs approval too (confirm: true).`);
    }
    const started = performance.now();
    const peopleOnly = target.agents === false && (fromScript(ctx) || ctx.agent !== undefined);
    const outcome: Outcome | { kind: 'refused' } = peopleOnly ? { kind: 'refused' } : await runAction(target, ctx, input, true);
    emit({
      action: target.name,
      at: new Date().toISOString(),
      via: 'call',
      outcome: outcome.kind,
      status: outcome.kind === 'refused' ? 403 : STATUS[outcome.kind],
      durationMs: Math.round((performance.now() - started) * 10) / 10,
      fields: Object.keys(input).filter((key) => Object.hasOwn(target.input, key)),
      userAgent: ctx.request.headers.get('user-agent'),
    });
    switch (outcome.kind) {
      case 'done':
        return { ok: true, message: outcome.result.message, data: outcome.result.data, ...absoluteLink(outcome.result, ctx) };
      case 'invalid':
        return { ok: false, outcome: 'invalid', message: outcome.message, errors: outcome.errors };
      case 'forbidden':
        return { ok: false, outcome: 'forbidden', message: 'You are not allowed to do this.' };
      case 'failed':
        return { ok: false, outcome: 'failed', message: 'Something went wrong. Nothing was changed.' };
      case 'refused':
        return { ok: false, outcome: 'refused', message: 'This action is for people only.' };
    }
  }

  // --- Dispatch ------------------------------------------------------------------

  async function handle(ctx: Context): Promise<Response> {
    const route = ctx.route;
    switch (route.kind) {
      case 'builtin':
        if (route.name === 'rows') {
          // The current version's address never changes, so it may be kept a
          // year; any other, such as one from a page cached before an upgrade,
          // is checked again every time.
          const current = ctx.url.searchParams.get('v') === ROWS_VERSION;
          return new Response(ROWS_SCRIPT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': current ? 'public, max-age=31536000, immutable' : 'no-cache', 'x-content-type-options': 'nosniff' } });
        }
      // Each tool says where to send it, so an agent can call it without the page.
      {
        // Only what this caller may run (PEX-161): signed out, a staff-only
        // app lists nothing, rather than mapping every staff action and its
        // fields for anyone. The check is the action's own permission, asked
        // about the caller alone, as it is for values that fail the checks.
        const agentActions = registry.list().filter((a) => a.agents !== false);
        const allowed = await Promise.all(agentActions.map(async (a) => !a.permission || (await Promise.resolve().then(() => a.permission!(ctx, undefined)).then(Boolean, () => false))));
        const offered = agentActions.filter((_, i) => allowed[i]);
        // Options loaded per request are listed for whoever asks, so the
        // descriptions match the forms they see (and are never shared by caches).
        const tools = await Promise.all(offered.map(async (a) => ({ ...describeAction({ ...a, input: await loadOptions(a.input, ctx) }), url: `/actions/${a.name}`, method: a.method })));
        const response = json({ tools });
        if (agentActions.some((a) => a.permission || hasRequestOptions(a.input))) response.headers.set('cache-control', 'private, no-store');
        return response;
      }
      case 'action':
        return actionResponse(route.action, ctx);
      case 'route':
        // A link the in-place script took for a page, such as a plugin's
        // sign-in address: loaded as a page instead, so it is visited once.
        if (isNavigation(ctx)) return notInPlace();
        return pluginRoutes.find((r) => r.method === route.method && r.compiled.path === route.path)!.handler(ctx);
      case 'page': {
        // A search or filter form that goes to a page, sent in place: the
        // region alone, as the page renders it for this address. Px-Url tells
        // the script which address the region now shows, for the address bar.
        const id = ctx.request.headers.get('px-target');
        if (id !== null && TARGET_ID.test(id) && ctx.request.method === 'GET' && !wantsJson(ctx)) {
          // A link to another page, loaded into the region the layout holds
          // pages in (Px-Navigate): only between pages with the same layout,
          // since the rest of the page stays as it is.
          const navigate = isNavigation(ctx);
          if (navigate && layoutAt(ctx.request.headers.get('px-page'), ctx) !== (route.page.layout === undefined ? appLayout : route.page.layout)) return notInPlace();
          const path = ctx.url.pathname + ctx.url.search;
          const region = await renderRegion(path, ctx, id, undefined, false, alsoIds(ctx, id), navigate);
          if (region !== null && region.scripts !== null) {
            const response = regionFragment(ctx, id, 200, html`${headTemplate(region.head, navigate ? region.scripts : [])}${raw(region.content)}`, region.others);
            response.headers.set('px-url', path);
            return response;
          }
          if (navigate) return notInPlace();
        }
        return pageResponse(route.page, ctx);
      }
      case 'none': {
        if (isNavigation(ctx)) return notInPlace();
        if (route.allow) return wrongMethod(ctx, route.allow);
        if (ctx.url.pathname.startsWith('/actions/')) return json({ ok: false, message: 'No such action.' }, 404);
        // "/menu/" goes to "/menu" when that is a page, so each page has one address.
        const method = ctx.request.method;
        if ((method === 'GET' || method === 'HEAD') && ctx.url.pathname.length > 1 && ctx.url.pathname.endsWith('/')) {
          const target = new URL(ctx.url.pathname.replace(/\/+$/, '') + ctx.url.search, ctx.url);
          if (matchRoute('GET', applyRewrites(target).pathname).kind !== 'none') {
            return new Response(null, { status: 308, headers: { location: target.pathname + target.search } });
          }
        }
        return notFoundResponse(ctx);
      }
    }
  }

  /**
   * The response, or 503 once the time limit passes. The slow work cannot be
   * stopped from outside, so ctx.signal is aborted for code that listens, and
   * the work's eventual result or error is dropped.
   */
  /** The time limit for this request: the action's or plugin route's own, or the app's. */
  function limitFor(ctx: Context): number | false {
    const route = ctx.route;
    if (route.kind === 'action') return route.action.timeoutSeconds ?? timeout;
    if (route.kind === 'route') return pluginRoutes.find((r) => r.method === route.method && r.compiled.path === route.path)?.timeoutSeconds ?? timeout;
    return timeout;
  }

  async function withinTime(ctx: Context, controller: AbortController, work: Promise<Response>): Promise<Response> {
    const timeout = limitFor(ctx);
    if (timeout === false) return work;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<'expired'>((resolve) => {
      timer = setTimeout(() => resolve('expired'), timeout * 1000);
    });
    work.catch(() => {});
    try {
      const result = await Promise.race([work, expired]);
      if (result !== 'expired') return result;
    } finally {
      clearTimeout(timer);
    }
    controller.abort(new Error(`The request took more than ${timeout} seconds.`));
    console.error(`[pexis] ${ctx.request.method} ${routeLabel(ctx.route)} took more than ${timeout} seconds; answered 503.`);
    const message = 'This took too long. Please try again in a moment.';
    const target = ctx.route.kind === 'action' ? fragmentTarget(ctx, ctx.route.action) : null;
    const response = target
      ? messageFragment(ctx, target, 503, message)
      : wantsJson(ctx)
      ? json({ ok: false, message }, 503)
      : await simplePage(ctx, 503, 'Took too long', 'The server took too long to answer.', html`<h1>This took too long</h1><p role="alert">${message}</p>`);
    response.headers.set('retry-after', '5');
    return response;
  }

  // Headers a page or action may not set through ctx.response.
  const PROTECTED_HEADERS = new Set(['content-security-policy', 'content-security-policy-report-only', 'x-content-type-options', 'strict-transport-security', 'x-frame-options', 'content-type']);

  /** Adds what load() or run() put on ctx.response. */
  function withContextResponse(ctx: Context, response: Response): Response {
    const { status, headers } = ctx.response;
    const names = [...new Set([...headers.keys()])];
    if (status === undefined && names.length === 0) return response;
    for (const name of names) {
      if (PROTECTED_HEADERS.has(name)) throw new Error(`ctx.response cannot set ${name}: Pexis sets it for security. Change the security options in createApp instead.`);
    }
    if (status !== undefined && (!Number.isInteger(status) || status < 200 || status > 599 || (status >= 300 && status < 400))) {
      throw new Error(`ctx.response.status ${String(status)} is not allowed: use 200 to 299 or 400 to 599, and redirect() for 3xx.`);
    }
    const merged = new Headers(response.headers);
    for (const name of names) {
      if (name === 'set-cookie') for (const cookie of headers.getSetCookie()) merged.append('set-cookie', cookie);
      else merged.set(name, headers.get(name)!);
    }
    // A page's own status applies to a normal page, not to a redirect or an error.
    const finalStatus = status !== undefined && response.status === 200 ? status : response.status;
    return new Response(response.body, { status: finalStatus, statusText: finalStatus === response.status ? response.statusText : '', headers: merged });
  }

  /**
   * An answer to a request that carried a cookie or credentials, or that sets
   * a cookie, may be one person's: a page showing who is signed in, say. With
   * no Cache-Control a browser may keep it, so Back after signing out shows
   * the last person's page (PEX-152). Such an answer is private and not
   * stored unless what made it set its own Cache-Control.
   */
  function withPersonalCaching(request: Request, response: Response): Response {
    if (response.headers.has('cache-control')) return response;
    const personal = request.headers.has('cookie') || request.headers.has('authorization') || response.headers.has('set-cookie');
    if (!personal) return response;
    const headers = new Headers(response.headers);
    headers.set('cache-control', 'private, no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  /** Headers every response gets, whatever made it: HTML pages already have the full set. */
  function withBaselineHeaders(response: Response): Response {
    const missing: [string, string][] = [];
    if (!response.headers.has('x-content-type-options')) missing.push(['x-content-type-options', 'nosniff']);
    if (!response.headers.has('referrer-policy')) missing.push(['referrer-policy', 'strict-origin-when-cross-origin']);
    if (config.origin.startsWith('https://') && !response.headers.has('strict-transport-security')) missing.push(['strict-transport-security', 'max-age=15552000']);
    if (missing.length === 0) return response;
    // Copied, because a response from fetch() has headers that cannot change.
    const headers = new Headers(response.headers);
    for (const [name, value] of missing) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }

  const chain = [...pluginMiddleware, ...(options.middleware ?? [])];

  /**
   * The origins the CSRF check trusts for this request. An origin CORS lets
   * write is trusted only on the API paths CORS covers, at the address sent
   * and the one routed to. Without credentials: true, only for a request
   * with no cookies, so a form on that origin (often a subdomain, which
   * shares SameSite=Lax cookies) cannot act as the person on this site.
   */
  function trustedFor(request: Request, url: URL, routed: string): ReadonlySet<string> {
    if (!cors || cors.writers.length === 0 || !cors.covers(url.pathname) || !cors.covers(routed)) return trusted;
    if (!cors.credentials && request.headers.has('cookie')) return trusted;
    return new Set([...trusted, ...cors.writers]);
  }

  function fetch(request: Request, connection: Connection = {}): Promise<Response> {
    return serve(request, connection, false);
  }

  /**
   * One request. internal is true for the app's own requests through
   * api.fetch (plugins calling the site, background jobs): without a client
   * address, those are not rate-limited, while other requests without one
   * share a single count.
   */
  async function serve(request: Request, connection: Connection, internal: boolean, viaPlugin = false): Promise<Response> {
    const url = new URL(request.url);
    // A path with an empty segment ("//evil.example/x") is read as a host by
    // anything that resolves it against the site (links, redirects, canonical
    // URLs), so it never reaches routing: it is sent to its collapsed form.
    if (url.pathname.includes('//')) {
      return new Response(null, { status: 308, headers: { location: url.pathname.replace(/\/{2,}/g, '/') + url.search } });
    }
    const preflight = cors?.preflight(request, url.pathname);
    if (preflight) return preflight;
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const rewritten = applyRewrites(url);
    // A prefix kept from prefetching (noPrefetch) is kept at every address
    // that leads there: the browser's rules see only the address, such as /fr/auth/.
    if (rewritten.pathname !== url.pathname && /\bprefetch\b/i.test(request.headers.get('sec-purpose') ?? '') && [...prefetchExclusions].some((prefix) => rewritten.pathname.startsWith(prefix))) {
      return new Response(null, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
    const route = matchRoute(method, rewritten.pathname);
    const controller = new AbortController();
    let calls = 0;
    const ctx: Context = {
      ...rewritten.context,
      request,
      url,
      params: 'params' in route ? route.params : {},
      route,
      app: config,
      nonce: createNonce(),
      response: { headers: new Headers() },
      signal: AbortSignal.any([controller.signal, stopping.signal]),
      // Copies of the context (a rewritten page's) share this request's count
      // but check against their own route.
      call(action, input) {
        return callAction(this ?? ctx, action as unknown as Action, input as Record<string, unknown>, () => ++calls);
      },
      partial: () => {},
      ...(connection.clientAddress ? { clientAddress: connection.clientAddress } : {}),
      ...(connection.waitUntil ? { waitUntil: connection.waitUntil } : {}),
      ...(connection.agent ? { agent: Object.freeze({ ...connection.agent, scopes: Object.freeze([...connection.agent.scopes]) }) } : {}),
      // Enumerable, so copies of the context (a rewritten page's) keep it.
      ...(internal ? { [INTERNAL_REQUEST]: true } : {}),
      ...(renderListenerList.length ? { [RENDER_LISTENERS]: renderListenerList } : {}),
      ...(viaPlugin ? { [VIA_PLUGIN]: true } : {}),
    };

    // Text shown while an action runs goes only to the in-place script that asked for it.
    const streams = route.kind === 'action' && request.headers.get('px-stream') === '1';
    const streamTarget = streams ? fragmentTarget(ctx, route.action) : null;
    // A script that asks for JSON gets the text too, then the JSON result (PEX-159).
    const streamJson = streams && streamTarget === null && wantsJson(ctx);
    const partial = streamTarget || streamJson ? partialStream() : null;
    if (partial) ctx.partial = partial.push;

    const work = runWithContext(ctx, async () => {
      try {
        if (!isSafeMethod(request.method)) {
          const refused = crossSiteRefusal(request, url, trustedFor(request, url, rewritten.pathname));
          if (refused) return refused;
        }
        const dispatch = (i: number): Promise<Response> => (i < chain.length ? chain[i]!(ctx, () => dispatch(i + 1)) : handle(ctx).then((r) => withContextResponse(ctx, r)));
        return await withinTime(ctx, controller, dispatch(0));
      } catch (error) {
        console.error(`[pexis] ${request.method} ${routeLabel(ctx.route)} failed:`, error);
        const custom = options.errorPages?.serverError;
        const fallback = { head: { title: 'Something went wrong', description: 'The server hit an error.' }, body: html`<h1>Something went wrong</h1><p>Please try again in a moment.</p>` };
        // Your error page in the site layout first; if that is what failed,
        // the built-in one, then without any layout.
        const attempts = [
          ...(custom ? [() => ({ head: custom.head, body: custom.render({ ctx }), layout: appLayout })] : []),
          () => ({ ...fallback, layout: appLayout }),
          () => ({ ...fallback, layout: null }),
        ];
        for (const attempt of attempts) {
          try {
            return await documentResponse(ctx, { ...attempt(), lang: config.lang, index: false, status: 500 });
          } catch {
            // try the next option
          }
        }
        return new Response('Something went wrong.', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
    });
    let response: Response;
    if (partial && route.kind === 'action') {
      const first = await Promise.race([work, partial.started.then(() => null)]);
      if (first) partial.discard();
      response = first ?? partial.respond(work, streamTarget, route.action.name);
    } else response = await work;
    response = withBaselineHeaders(withPersonalCaching(request, response));
    if (cors) response = cors.decorate(request, url.pathname, response);
    if (request.method === 'HEAD') response = new Response(null, { status: response.status, headers: response.headers });
    return response;
  }

  function matches(request: Request): boolean {
    const url = new URL(request.url);
    const method = request.method === 'HEAD' ? 'GET' : request.method;
    const { pathname } = applyRewrites(url);
    const route = matchRoute(method, pathname);
    if (route.kind !== 'none' || route.allow) return true;
    // Middleware sees the request as sent, before rewrites.
    if (answerers.some((answers) => answers(url, method))) return true;
    // "/menu/" is answered with a redirect to "/menu" when that is a page.
    return method === 'GET' && pathname.length > 1 && pathname.endsWith('/') && Boolean(matchPage(pathname.replace(/\/+$/, '')));
  }

  // One tick at a time in this process: a slow one is not joined by the next.
  let ticking: Promise<void> | undefined;
  const tick = (): Promise<void> =>
    (ticking ??= Promise.all(
      ticks.map((work) =>
        work().catch((error: unknown) => {
          console.error('[pexis] Work outside requests failed:', error instanceof Error ? error.message : error);
        }),
      ),
    ).then(() => {
      ticking = undefined;
    }));
  let stopped: Promise<void> | undefined;
  const stop = (): Promise<void> =>
    (stopped ??= (async () => {
      stopping.abort(new Error('The server is stopping.'));
      await Promise.all(
        stops.map(async (work) => {
          try {
            await work();
          } catch (error) {
            // The name only: a message can quote values.
            console.error('[pexis] Work at stop failed:', error instanceof Error ? error.name : 'Error');
          }
        }),
      );
    })());
  app = Object.freeze({ fetch, config, pages: orderedPages, actions: registry.list(), entries, checkRules, matches, tick, stop });
  return app;
}

/**
 * An error as text with the submitted values taken out. Errors often quote
 * the data they failed on (a database's "Key (email)=(…) already exists"), and
 * logs must never hold input values, so each one is replaced before logging.
 * The rest of the message and the stack stay, for debugging.
 */
function withoutValues(error: unknown, input: Record<string, unknown>): string {
  const values = [...new Set(leafValues(input).map((v) => String(v).trim()))].filter(Boolean).sort((a, b) => b.length - a.length);
  const removed = (text: string, short: boolean): string => {
    for (const value of values) {
      if (value.length >= 3) text = text.split(value).join('[value removed]');
      // A short value ("2", "no") goes only where it stands alone, so it
      // does not erase parts of words; never in stack frames, whose line
      // numbers it would erase.
      else if (short) text = text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'gu'), '[value removed]');
    }
    return text;
  };
  let text = '';
  for (let e: unknown = error, depth = 0; e !== undefined && depth < 5; depth++) {
    if (depth > 0) text += '\nCaused by: ';
    if (e instanceof Error) {
      const head = `${e.name}: ${e.message}`;
      const stack = e.stack ?? head;
      text += stack.startsWith(head) ? removed(head, true) + removed(stack.slice(head.length), false) : `${removed(head, true)}\n${removed(stack, true)}`;
    } else text += removed(String(e), true);
    e = e instanceof Error ? e.cause : undefined;
  }
  return text;
}

/**
 * The values with a row added to or removed from a list, when the form was
 * sent by its Add button (px-add=lines) or a row's Remove button
 * (px-remove=lines.2), within the list's limits; otherwise null.
 */
function editRows(action: Action, input: Record<string, unknown>): Record<string, unknown> | null {
  const add = input['px-add'];
  const remove = input['px-remove'];
  const name = typeof add === 'string' ? add : typeof remove === 'string' ? /^([a-z][a-z0-9_]{0,63})\.(?:0|[1-9][0-9]{0,3})$/.exec(remove)?.[1] : undefined;
  const f = name !== undefined && Object.hasOwn(action.input, name) ? action.input[name] : undefined;
  if (name === undefined || f?.kind !== 'list') return null;
  const { min, max } = listBounds(f);
  const rows = Array.isArray(input[name]) ? [...(input[name] as unknown[])] : [];
  if (typeof add === 'string') {
    if (rows.length < max) rows.push({});
  } else {
    const at = Number((remove as string).slice(name.length + 1));
    if (rows.length > min && at < rows.length) rows.splice(at, 1);
  }
  return { ...input, [name]: rows };
}

/** Every string and number in a value, however deep (a list's rows hold values too), and the names of files. */
function leafValues(value: unknown, depth = 0): (string | number)[] {
  if (typeof value === 'string' || typeof value === 'number') return [value];
  if (typeof File !== 'undefined' && value instanceof File) return [value.name];
  if (depth > 4 || typeof value !== 'object' || value === null) return [];
  return Object.values(value as Record<string, unknown>).flatMap((v) => leafValues(v, depth + 1));
}

/**
 * Declares a plugin: a name and a setup function that receives the plugin
 * API. Throws when the name is not valid.
 *
 * @param plugin Its name, the plugins it requires, and setup.
 * @example
 * ```ts
 * const stylesheet = (href: string) =>
 *   definePlugin({ name: 'stylesheet', setup: (api) => api.head(() => html`<link rel="stylesheet" href="${href}">`) });
 * ```
 */
export function definePlugin(plugin: Plugin): Plugin {
  if (!PLUGIN_NAME.test(plugin.name)) throw new Error(`Plugin name "${plugin.name}" is not valid.`);
  return plugin;
}
