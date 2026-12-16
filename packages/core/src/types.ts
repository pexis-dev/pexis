import type { Markup } from './html.js';
import type { RateLimiter, RateLimitRule } from './rate-limit.js';
import type { Action } from './registry.js';
import type { Fields, Infer } from './schema.js';

// --- Context -----------------------------------------------------------------

/** The app's settings that plugins and the checks read, from createApp(). */
export interface AppConfig {
  /** Public origin, for example https://example.com. Used for canonical URLs, the sitemap and the checks. */
  readonly origin: string;
  /** Default language of pages, for <html lang>. */
  readonly lang: string;
  /** Severity overrides and extra rules for the build checks. */
  readonly checks: {
    /** A severity per rule id, or "off". */
    readonly overrides?: Readonly<Record<string, 'error' | 'warning' | 'off'>>;
    /** The app's own check rules, run with the built-in ones. */
    readonly rules?: readonly CheckRuleLike[];
  };
}

/**
 * What `ctx.route` holds: the page, action or plugin route the request
 * matched, the built-in tool list, or nothing.
 */
export type RouteMatch =
  | { kind: 'page'; page: Page; params: Record<string, string> }
  | { kind: 'action'; action: Action }
  | { kind: 'route'; method: string; path: string; params: Record<string, string> }
  | { kind: 'builtin'; name: 'tools' | 'rows' }
  /** No route. allow lists the methods the path does answer, when it exists under another method. */
  | { kind: 'none'; allow?: string[] };

/**
 * The request context every page, action, middleware and plugin hook receives.
 * Plugins add their own fields by declaration merging:
 *
 *   declare module '@pexis/core' { interface Context { db: Database } }
 */
export interface Context {
  /** The incoming request. */
  readonly request: Request;
  /**
   * The request's URL, parsed, as sent: before rewrites such as a language
   * prefix (/fr/account). To decide what a request may reach, use `route`.
   */
  readonly url: URL;
  /** The route's parameters: for "/menu/:dish", `{ dish }`. */
  params: Record<string, string>;
  /**
   * What the request matched, after rewrites: the page (with its path
   * pattern), the action or the plugin route. Middleware that guards part
   * of the site checks this, not `url`, which /fr/account would step around.
   */
  route: RouteMatch;
  /** The app's settings: origin, language, checks. */
  readonly app: AppConfig;
  /**
   * Random per-request value for the Content Security Policy. Pexis adds it to
   * every <script> and <style> rendered with JSX; add it yourself to markup
   * written another way: <script nonce="${ctx.nonce}">.
   */
  readonly nonce: string;
  /** The page language for this request, when a plugin sets one (translations). Overrides the app's default. */
  lang?: string;
  /**
   * The client's network address, as the adapter saw it (the socket, or a
   * proxy header the adapter was told to trust). Undefined when the adapter
   * cannot know it; rate limits then count all such requests together. Used
   * for rate limiting; never read X-Forwarded-For yourself.
   */
  readonly clientAddress?: string;
  /**
   * Keeps work going after the response is sent, on hosts where the process
   * goes on running: a Node or Bun server. Undefined where the host may stop
   * once the response is sent (AWS Lambda, Workers), so check for it. For
   * plugins, such as @pexis/jobs starting a job at once; the work must catch
   * its own errors.
   *
   * @experimental
   */
  readonly waitUntil?: (work: Promise<unknown>) => void;
  /**
   * What a page or action adds to its response: headers (cookies, caching)
   * and, for a page, its status. Set them in load() or run():
   *
   *   ctx.response.headers.set('cache-control', 'public, max-age=300');
   *   ctx.response.headers.append('set-cookie', 'seen=1; Path=/; Secure; HttpOnly; SameSite=Lax');
   *   ctx.response.status = 410;
   *
   * Security headers (the CSP, nosniff, HSTS, frame options) and the content
   * type cannot be set here. Redirects use redirect(), not a 3xx status.
   */
  readonly response: {
    /** The page's status, such as 410. */
    status?: number;
    /** Headers added to the response. */
    readonly headers: Headers;
  };
  /**
   * Aborted when the request runs out of time (security.timeoutSeconds), or
   * when the server stops (`app.stop()`, which the Node and Bun adapters
   * call on SIGTERM and SIGINT, so also when `pexis dev` reloads). Pass it
   * on, so slow work stops with the request instead of running on:
   * fetch(url, { signal: ctx.signal }), spawn(cmd, args, { signal: ctx.signal }).
   */
  readonly signal: AbortSignal;
  /**
   * Set when an agent acts for a person with a token (see AgentIdentity),
   * so a permission can tell: permission: (ctx) => !ctx.agent && isStaff(ctx.user).
   *
   * @experimental
   */
  readonly agent?: AgentIdentity;
  /**
   * The result of checking an Authorization: Bearer token, set by an
   * authorization plugin (@pexis/auth/server) only on the routes it protects,
   * such as /pexis/mcp. Undefined when the request carried no bearer token.
   *
   * @experimental
   */
  bearer?: BearerCheck;
  /**
   * Runs another action of this app, the way a form or an agent would: its
   * permission check (as the person making this request, never with more
   * rights), validation and an action event, but no rate limit, since this
   * request was already counted. For one team's code to use another team's
   * action without reaching into its files.
   *
   * A call cannot carry more risk than the request it runs in: a page or a
   * GET request calls only read actions, an action calls only actions of
   * the same risk or lower, and an action that needs approval only from one
   * that needs it too. Breaking these throws, since it is a mistake in code.
   *
   * @experimental
   * @example
   * ```ts
   * const found = await ctx.call(checkDish, { dish: 'soup' });
   * if (!found.ok) return invalid({ dish: found.message });
   * ```
   */
  call<F extends Fields>(action: Action<F>, input: Infer<F>): Promise<CallResult>;
  /**
   * Shows text while an action is still running, in the region its form
   * updates in place: the text so far, each call replacing the last, such as
   * a model's answer as it is written (`onText: ctx.partial` on a question
   * for ctx.ai.answer). Shown as escaped text, marked as untrusted, until the
   * action's result replaces the region. Does nothing anywhere else (a page,
   * a form sent without JavaScript, a script, an agent), so an action that
   * calls it works the same everywhere.
   *
   * Once text has gone out, the reply's headers have too: a cookie set after
   * it, such as a new session, does not reach the browser.
   *
   * @experimental
   * @param text The text so far.
   */
  partial(text: string): void;
}

/**
 * A bearer token, checked.
 *
 * @experimental
 */
export type BearerCheck = { readonly ok: true; readonly agent: AgentIdentity } | { readonly ok: false; readonly error: 'invalid_token' };

/**
 * A write an agent made for a person, with how to reverse it when it can be. Given only to
 * the one recorder an app installs (api.recordAgentWrites).
 *
 * @experimental
 */
export interface AgentWrite {
  /** The action the agent ran. */
  action: string;
  /** That action's title, for people. */
  actionTitle: string;
  /** The action that reverses it; null when the action declares no undo. */
  undoAction: string | null;
  /** The undo action's title, for people; null when the action declares no undo. */
  undoTitle: string | null;
  /** The undo action's input, already validated; null when there is no undo or it could not be built, so this one cannot be undone. */
  undoInput: Record<string, unknown> | null;
  /** The person the agent acted for. */
  userId: string;
  /** The agent's OAuth client id. */
  clientId: string;
  /** The grant the agent's token came from. */
  grantId: string;
  /** ms since the epoch. */
  at: number;
  /** When the undo is no longer offered, in ms since the epoch. */
  expiresAt: number;
  /** The write's own result message. Untrusted text. */
  message: string;
}

/**
 * Keeps agent writes so the person can undo them; see @pexis/approvals.
 *
 * @experimental
 */
export interface AgentWriteRecorder {
  /** Keeps one write. */
  record(write: AgentWrite): void | Promise<void>;
  /** An undo action succeeded for a person, from any path: matching writes are undone. */
  undone(match: { userId: string; undoAction: string; undoInput: Record<string, unknown> }): void | Promise<void>;
}

/**
 * What ctx.call returns: the same answer an agent gets as JSON.
 *
 * @experimental
 */
export type CallResult =
  | { readonly ok: true; readonly message: string; readonly data: unknown; readonly link?: { readonly href: string; readonly text: string } }
  | { readonly ok: false; readonly outcome: 'invalid'; readonly message: string; readonly errors: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly outcome: 'forbidden' | 'failed' | 'refused'; readonly message: string };

/** What the adapter knows about the connection a request came in on. */
export interface Connection {
  /** The client's network address: the socket's, or from a proxy header the adapter was told to trust. */
  clientAddress?: string;
  /**
   * Set only by plugin code through api.fetch, never by an adapter: the
   * request is an agent acting for a person with a token it was granted
   * (such as an MCP client signed in through OAuth).
   *
   * @experimental
   */
  agent?: AgentIdentity;
  /**
   * Keeps work going after the response, as ctx.waitUntil: set by an
   * adapter whose host goes on running after a response (Node and Bun
   * servers), and left out where it may stop (Lambda, Workers).
   *
   * @experimental
   */
  waitUntil?: (work: Promise<unknown>) => void;
  /**
   * Set only by plugin code through api.fetch: the request is made for an
   * outside caller, such as an MCP client or a visitor asking for a page as
   * Markdown, not by the app itself. It is rate-limited like the caller's own
   * requests even without clientAddress, sharing the count of requests that
   * have none. Leave it out for the app's own work, such as a job.
   *
   * @experimental
   */
  external?: boolean;
}

/**
 * An agent acting for a signed-in person. The core refuses agent requests to
 * actions that need the person's approval or are for people only, and to
 * actions outside the granted scopes.
 *
 * @experimental
 */
export interface AgentIdentity {
  /** The person the agent acts for, as the app's sign-in knows them. */
  readonly user: {
    /** The person's user id. */
    readonly id: string;
  };
  /** Who the agent is, such as the client's metadata URL. */
  readonly clientId: string;
  /** What the person allowed: "actions:read", and "actions:write" for changes. */
  readonly scopes: readonly string[];
  /** The grant behind the token, for rate limits and revocation. */
  readonly grantId: string;
}

/**
 * Maps a request path to the path routing should use, plus context fields,
 * before routing. Return null to leave the request alone.
 *
 * @category plugins
 */
export type Rewrite = (url: URL) => { pathname: string; context?: { lang?: string } & Record<string, unknown> } | null;

// --- Pages -------------------------------------------------------------------

type Segment<S extends string> = S extends `:${infer Name}` ? Name : S extends '*' ? '*' : never;
type Segments<P extends string> = P extends `${infer Head}/${infer Rest}` ? Segment<Head> | Segments<Rest> : Segment<P>;

/** The route parameters of a path: "/menu/:dish" gives { dish: string }. */
export type PathParams<P extends string> = { [K in Segments<P>]: string };

/** A page's head: what search engines, link previews and agents read first. */
export interface HeadData {
  /** The page title, for `<title>`. Required and non-empty. */
  title: string;
  /** The meta description. Required and non-empty. */
  description: string;
  /** Absolute URL. Defaults to the app origin plus the request path. */
  canonical?: string;
  /** schema.org data; the "@context" is added for you. */
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
  /** Extra markup for <head>. */
  extra?: Markup;
}

/** The context a page's load, head and render receive, with its own route parameters typed. */
export type PageContext<P extends string> = Context & { params: PathParams<P> };

/** What notFound() returns: answer 404 with the not-found page. */
export interface NotFound {
  /** Marks the object as a signal. */
  readonly pexisSignal: 'not-found';
}
/** What redirect() returns: send the visitor elsewhere. */
export interface Redirect {
  /** Marks the object as a signal. */
  readonly pexisSignal: 'redirect';
  /** Where to send the visitor: a path on this site, or an absolute URL when `external`. */
  readonly location: string;
  /** The redirect status. */
  readonly status: 301 | 302 | 303 | 307 | 308;
  /** Allow a target on another site. Off by default, so user input cannot cause an open redirect. */
  readonly external: boolean;
}
/** What a page's load() may return to stop rendering: notFound() or redirect(). */
export type Signal = NotFound | Redirect;

/** A page shown when no page matches (notFound) or a request fails (serverError). */
export interface ErrorPage {
  /** The error page's head. */
  head: HeadData;
  /** Keep it simple: it is shown when something already went wrong, so it should not load data. */
  render: (props: { ctx: Context }) => Markup | null | undefined;
}

/** A layout from defineLayout(): wraps every page's body. */
export interface Layout {
  /** Marks the object as a layout. */
  readonly kind: 'layout';
  /** Renders the shell around a page; must include `<main>` with `children` inside it. */
  render(props: { children: Markup; ctx: Context }): Markup | null | undefined;
}

/** What definePage() takes. */
export interface PageDefinition<P extends string, D> {
  /** URLPattern pathname syntax: "/", "/menu", "/menu/:dish", "/docs/*". */
  path: P;
  /** Load data for the page. Return notFound() or redirect(url) to stop. */
  load?: (ctx: PageContext<P>) => D | Signal | Promise<D | Signal>;
  /** The page's title and description, fixed or built from the loaded data. */
  head: HeadData | ((data: D, ctx: PageContext<P>) => HeadData);
  /** Renders the page's body, inside the layout's `<main>`. */
  render: (props: { data: D; ctx: PageContext<P>; params: PathParams<P> }) => Markup | null | undefined;
  /** For paths with parameters: the parameter values of every public URL, for the sitemap and the checks. */
  entries?: () => PathParams<P>[] | Promise<PathParams<P>[]>;
  /** Overrides the app layout; null for none. */
  layout?: Layout | null;
  /** Default true. False adds noindex and leaves the page out of the sitemap and checks. */
  index?: boolean;
  /** Overrides the app language. */
  lang?: string;
  /**
   * Sends the head and the start of the layout as soon as load() finishes,
   * while async components in the page are still working. Put slow data in
   * async components to benefit. The content then goes out in document
   * order, each part as soon as it and everything before it is ready, so a
   * slow component holds up only what follows it. Once streaming has started
   * the status is 200: an error after that is shown in the page and logged.
   *
   * @experimental
   */
  stream?: boolean;
}

/** A page, as definePage() returns it. */
export interface Page {
  /** Marks the object as a page. */
  readonly kind: 'page';
  /** The page's path pattern. */
  readonly path: string;
  /** Whether the path has parameters (":name" or "*"). */
  readonly hasParams: boolean;
  /** Whether the page is indexed: in the sitemap and the checks. */
  readonly index: boolean;
  /** The page's own language, if it sets one. */
  readonly lang: string | undefined;
  /** The page's own layout: undefined for the app's, null for none. */
  readonly layout: Layout | null | undefined;
  /** The parameter values of every public URL, for paths with parameters. */
  readonly entries: (() => Record<string, string>[] | Promise<Record<string, string>[]>) | undefined;
  /** Loads the page's data. */
  readonly load: ((ctx: Context) => unknown) | undefined;
  /** The page's head. */
  readonly head: HeadData | ((data: unknown, ctx: Context) => HeadData);
  /** Renders the page's body. */
  readonly render: (props: { data: unknown; ctx: Context; params: Record<string, string> }) => Markup | null | undefined;
  /** Whether the page streams. */
  readonly stream: boolean;
}

// --- Middleware and plugins --------------------------------------------------

/**
 * Runs around every request: answer it yourself, or call `next()` for the
 * rest of the app and change what comes back. To guard part of the site,
 * check `ctx.route` (the page's path pattern, the action), which is what the
 * request reaches after rewrites; `ctx.url` is the address as sent.
 *
 * @category plugins
 * @example
 * ```ts
 * const membersOnly: Middleware = async (ctx, next) =>
 *   ctx.route.kind === 'page' && ctx.route.page.path.startsWith('/account') && !ctx.user
 *     ? new Response(null, { status: 303, headers: { location: '/sign-in' } })
 *     : next();
 * ```
 */
export type Middleware = (ctx: Context, next: () => Promise<Response>) => Promise<Response>;
/**
 * Options for a plugin route added with api.route().
 *
 * @category plugins
 */
export interface RouteOptions {
  /** How long the route may take before the visitor gets 503, in place of the app's limit. False for no limit. */
  timeoutSeconds?: number | false;
}

/**
 * Answers a plugin route added with api.route().
 *
 * @category plugins
 */
export type RouteHandler = (ctx: Context) => Response | Promise<Response>;
/**
 * Adds markup to a page's `<head>` or the end of its `<body>`, or nothing (null) for this request.
 *
 * @category plugins
 */
export type HeadContribution = (ctx: Context) => Markup | null | undefined;

/**
 * What api.onAction listeners receive for each action call: field names, never values.
 *
 * @category plugins
 */
export interface ActionEvent {
  /** The action's name. */
  action: string;
  /** ISO timestamp. */
  at: string;
  /** "json" for scripts and agents asking for JSON, "form" for a plain form submission, "call" for ctx.call from code. */
  via: 'json' | 'form' | 'call';
  /** refused: turned away before running (rate limit, wrong method, a body too large or malformed, people only). */
  outcome: 'done' | 'invalid' | 'forbidden' | 'failed' | 'refused';
  /** The HTTP status the call was answered with. */
  status: number;
  /** How long the call took, in milliseconds. */
  durationMs: number;
  /** Names of the input fields that were sent. Values are never recorded. */
  fields: string[];
  /** The caller's User-Agent header, if any. */
  userAgent: string | null;
}

/**
 * What api.onRender listeners receive: how long a page's load() or one of its
 * async components took. Names only, never data.
 *
 * @category plugins
 * @experimental
 */
export interface RenderEvent {
  /** "load" for a page's load(), "component" for an async component. */
  kind: 'load' | 'component';
  /** The page's path pattern for "load"; the component function's name for "component". */
  name: string;
  /** How long it took, in milliseconds. */
  durationMs: number;
  /** Whether it threw. */
  failed: boolean;
}

/**
 * A build check rule, in the shape @pexis/checks runs. The core only stores
 * them; see @pexis/checks for the full type.
 *
 * @category plugins
 */
export interface CheckRuleLike {
  /** The rule's id, such as "myplugin/rule-name". */
  id: string;
  /** Whether it checks each page or the site as a whole. */
  scope: 'page' | 'site';
  /** The rule's category, such as "a11y" or "seo". */
  category: string;
  /** How a finding is reported by default. */
  severity: 'error' | 'warning';
  /** The check itself; see @pexis/checks. */
  check: (ctx: never) => unknown;
}

/**
 * A page in the admin, added by a plugin. Rendered without scripts.
 *
 * @category plugins
 */
export interface AdminPanel {
  /** URL segment under the admin, such as "tables". */
  path: string;
  /** Shown in the admin's navigation and as the page heading. */
  title: string;
  /** Renders the panel's content, read-only and without scripts. */
  render(ctx: Context): Markup | Promise<Markup>;
}

/**
 * What a plugin's setup() receives: everything a plugin can add to the app
 * or read from it.
 *
 * @category plugins
 */
export interface PluginApi {
  /** The app's settings. */
  readonly config: AppConfig;
  /**
   * Add middleware. Plugin middleware runs before the app's, in plugin order.
   * Middleware that answers some paths itself, with no page or route behind
   * them (an admin under /pexis/admin, Markdown copies at /page.md), says which
   * with `answers`, so app.matches() hands those requests to the app when it
   * is mounted inside another server.
   */
  use(middleware: Middleware, options?: { answers?: (url: URL, method: string) => boolean }): void;
  /** The app's request body limit, in bytes, for plugin routes that read a body. */
  readonly maxBodyBytes: number;
  /**
   * A rate limiter that counts in the app's store (`security.rateLimit.store`),
   * so a limit holds across every server of the app; in this server's memory
   * when the app gave none. Use it instead of `rateLimiter()`, which counts in
   * one server's memory unless it is handed a store. Call it in setup(). Counts
   * are kept apart from other plugins' and from the app's action limits; give
   * hit() and check() a scope to tell this plugin's own limits apart.
   *
   * @experimental
   */
  rateLimiter(rule: RateLimitRule): RateLimiter;
  /** Keeps browsers from prefetching paths under this prefix (with navigation.prefetch on), such as "/auth/", where a visit has an effect. */
  noPrefetch(prefix: string): void;
  /**
   * Add a route outside the page model, such as /robots.txt. `timeoutSeconds`
   * replaces the app's `security.timeoutSeconds` for this route (false for no
   * limit), for slow work done inside the request. A streamed response is not
   * cut off once the handler has returned it.
   */
  route(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, handler: RouteHandler, options?: RouteOptions): void;
  /** Add a page. */
  page(page: Page): void;
  /** Add an action. */
  action(action: Action): void;
  /** Add markup to every page's <head>. Return null to add nothing for this request. */
  head(contribution: HeadContribution): void;
  /** Add markup at the end of every page's <body>. */
  bodyEnd(contribution: HeadContribution): void;
  /** Listen to action calls. Events carry field names, never values. */
  onAction(listener: (event: ActionEvent) => void): void;
  /**
   * Listen to how long each page's load() and async components take, for
   * tracing. Without a listener nothing is timed.
   *
   * @experimental
   */
  onRender(listener: (event: RenderEvent) => void): void;
  /**
   * Installs the one recorder of agent writes: every write or irreversible
   * action an agent ran, with how to undo it when the action declares an
   * undo. Only one per app, since records carry values.
   *
   * @experimental
   */
  recordAgentWrites(recorder: AgentWriteRecorder): void;
  /** The app's pages, plugins' included. */
  pages(): readonly Page[];
  /** The app's actions, plugins' included. */
  actions(): readonly Action[];
  /** Whether a plugin with this name is installed. Reliable at request time, when every plugin is set up. */
  hasPlugin(name: string): boolean;
  /**
   * Says this plugin keeps something in this server's memory, because the app
   * gave it no store, and how to give it one: `memoryState('sessions', 'sessions({ store: sessionStore(db) })')`.
   * In production the app warns once at startup with the whole list, since a
   * host with several or short-lived servers loses or splits that state.
   */
  memoryState(what: string, fix: string): void;
  /**
   * Lets one exact origin send form posts to this app past the CSRF check,
   * for a sign-in provider that posts its callback (Apple). Use sparingly.
   */
  trustOrigin(origin: string): void;
  /** Rewrites request paths before routing, such as removing a language prefix. */
  rewrite(rewrite: Rewrite): void;
  /** Adds to or changes the list of public pages, for the sitemap and checks (such as one copy per language). */
  transformEntries(transform: (paths: string[]) => string[] | Promise<string[]>): void;
  /** Adds a build check, run by pexis check, the admin and the dev toolbar. Ids look like "myplugin/rule-name". */
  rule(rule: CheckRuleLike): void;
  /** Adds a page to the admin. */
  adminPanel(panel: AdminPanel): void;
  /** Check rules added by plugins and the app. */
  checkRules(): readonly CheckRuleLike[];
  /** Admin pages added by plugins. */
  adminPanels(): readonly AdminPanel[];
  /** Every public page path, with route parameters filled in. */
  entries(): Promise<string[]>;
  /**
   * The whole app as a request handler, for plugins that call the site itself.
   * For a request made for the current caller, pass on their connection with
   * `external: true` (`{ clientAddress: ctx.clientAddress, external: true }`)
   * so the inner request is rate-limited as theirs, address or not. Without
   * an address or `external`, the inner request is the app's own (a job, a
   * tick) and is not rate-limited.
   */
  fetch(request: Request, connection?: Connection): Promise<Response>;
  /**
   * Adds work to do outside requests, run each time the host calls
   * `app.tick()`: about every 30 seconds, or a minute on serverless hosts.
   * It must only do work that is due, since a tick can come early, late or
   * twice at once. A tick that fails is logged and the next one runs as usual.
   *
   * @experimental
   */
  tick(work: () => Promise<void>): void;
  /**
   * Adds work to do when the server stops (`app.stop()`), after every
   * running request's `ctx.signal` is aborted: such as recording that a
   * background job was cut off, so it runs again at once instead of when its
   * lease ends. Keep it short: the adapters wait about two seconds in all
   * before the process exits. Work that fails is logged by its error's name.
   *
   * @experimental
   */
  onStop(work: () => void | Promise<void>): void;
}

/** A plugin, from definePlugin(): adds features to an app through the plugin API. */
export interface Plugin {
  /** A unique name: lowercase letters, digits and hyphens. */
  readonly name: string;
  /** Names of plugins that must come before this one. */
  readonly requires?: readonly string[];
  /** Runs once, when the app is created, in the order plugins are listed. */
  setup(api: PluginApi): void;
}
