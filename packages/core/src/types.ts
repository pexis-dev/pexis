import type { Markup } from './html.js';
import type { Action } from './registry.js';
import type { Fields, Infer } from './schema.js';

// --- Context -----------------------------------------------------------------

export interface AppConfig {
  /** Public origin, for example https://example.com. Used for canonical URLs, the sitemap and the checks. */
  readonly origin: string;
  /** Default language of pages, for <html lang>. */
  readonly lang: string;
  /** Severity overrides and extra rules for the build checks. */
  readonly checks: { readonly overrides?: Readonly<Record<string, 'error' | 'warning' | 'off'>>; readonly rules?: readonly CheckRuleLike[] };
}

export type RouteMatch =
  | { kind: 'page'; page: Page; params: Record<string, string> }
  | { kind: 'action'; action: Action }
  | { kind: 'route'; method: string; path: string; params: Record<string, string> }
  | { kind: 'builtin'; name: 'tools' }
  /** No route. allow lists the methods the path does answer, when it exists under another method. */
  | { kind: 'none'; allow?: string[] };

/**
 * The request context every page, action, middleware and plugin hook receives.
 * Plugins add their own fields by declaration merging:
 *
 *   declare module '@pexis/core' { interface Context { db: Database } }
 */
export interface Context {
  readonly request: Request;
  readonly url: URL;
  params: Record<string, string>;
  route: RouteMatch;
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
   * cannot know it. Used for rate limiting; never read X-Forwarded-For yourself.
   */
  readonly clientAddress?: string;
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
  readonly response: { status?: number; readonly headers: Headers };
  /**
   * Aborted when the request runs out of time (security.timeoutSeconds).
   * Pass it on, so slow work stops with the request instead of running on:
   * fetch(url, { signal: ctx.signal }).
   */
  readonly signal: AbortSignal;
  /**
   * Set when an agent acts for a person with a token (see AgentIdentity),
   * so a permission can tell: permission: (ctx) => !ctx.agent && isStaff(ctx.user).
   * Experimental.
   */
  readonly agent?: AgentIdentity;
  /**
   * The result of checking an Authorization: Bearer token, set by an
   * authorization plugin (@pexis/auth/server) only on the routes it protects,
   * such as /pexis/mcp. Undefined when the request carried no bearer token.
   * Experimental.
   */
  bearer?: BearerCheck;
  /**
   * Runs another action of this app, the way a form or an agent would: its
   * permission check (as the person making this request, never with more
   * rights), validation and an action event, but no rate limit, since this
   * request was already counted. For one team's code to use another team's
   * action without reaching into its files. Experimental.
   *
   *   const found = await ctx.call(checkDish, { dish: 'soup' });
   *   if (!found.ok) return invalid({ dish: found.message });
   *
   * A call cannot carry more risk than the request it runs in: a page or a
   * GET request calls only read actions, an action calls only actions of
   * the same risk or lower, and an action that needs approval only from one
   * that needs it too. Breaking these throws, since it is a mistake in code.
   */
  call<F extends Fields>(action: Action<F>, input: Infer<F>): Promise<CallResult>;
}

/** A bearer token, checked. Experimental. */
export type BearerCheck = { readonly ok: true; readonly agent: AgentIdentity } | { readonly ok: false; readonly error: 'invalid_token' };

/**
 * A write an agent made for a person, with how to reverse it. Given only to
 * the one recorder an app installs (api.recordAgentWrites). Experimental.
 */
export interface AgentWrite {
  action: string;
  actionTitle: string;
  undoAction: string;
  undoTitle: string;
  /** The undo action's input, already validated; null when it could not be built, so this one cannot be undone. */
  undoInput: Record<string, unknown> | null;
  userId: string;
  clientId: string;
  grantId: string;
  /** ms since the epoch. */
  at: number;
  expiresAt: number;
  /** The write's own result message. Untrusted text. */
  message: string;
}

/** Keeps agent writes so the person can undo them; see @pexis/approvals. Experimental. */
export interface AgentWriteRecorder {
  record(write: AgentWrite): void | Promise<void>;
  /** An undo action succeeded for a person, from any path: matching writes are undone. */
  undone(match: { userId: string; undoAction: string; undoInput: Record<string, unknown> }): void | Promise<void>;
}

/** What ctx.call returns: the same answer an agent gets as JSON. Experimental. */
export type CallResult =
  | { readonly ok: true; readonly message: string; readonly data: unknown; readonly link?: { readonly href: string; readonly text: string } }
  | { readonly ok: false; readonly outcome: 'invalid'; readonly message: string; readonly errors: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly outcome: 'forbidden' | 'failed' | 'refused'; readonly message: string };

/** What the adapter knows about the connection a request came in on. */
export interface Connection {
  clientAddress?: string;
  /**
   * Set only by plugin code through api.fetch, never by an adapter: the
   * request is an agent acting for a person with a token it was granted
   * (such as an MCP client signed in through OAuth). Experimental.
   */
  agent?: AgentIdentity;
}

/**
 * An agent acting for a signed-in person. The core refuses agent requests to
 * actions that need the person's approval or are for people only, and to
 * actions outside the granted scopes. Experimental.
 */
export interface AgentIdentity {
  /** The person the agent acts for, as the app's sign-in knows them. */
  readonly user: { readonly id: string };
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
 */
export type Rewrite = (url: URL) => { pathname: string; context?: { lang?: string } & Record<string, unknown> } | null;

// --- Pages -------------------------------------------------------------------

type Segment<S extends string> = S extends `:${infer Name}` ? Name : S extends '*' ? '*' : never;
type Segments<P extends string> = P extends `${infer Head}/${infer Rest}` ? Segment<Head> | Segments<Rest> : Segment<P>;

/** The route parameters of a path: "/menu/:dish" gives { dish: string }. */
export type PathParams<P extends string> = { [K in Segments<P>]: string };

export interface HeadData {
  title: string;
  description: string;
  /** Absolute URL. Defaults to the app origin plus the request path. */
  canonical?: string;
  /** schema.org data; the "@context" is added for you. */
  structuredData?: Record<string, unknown> | Record<string, unknown>[];
  /** Extra markup for <head>. */
  extra?: Markup;
}

export type PageContext<P extends string> = Context & { params: PathParams<P> };

export interface NotFound {
  readonly pexisSignal: 'not-found';
}
export interface Redirect {
  readonly pexisSignal: 'redirect';
  readonly location: string;
  readonly status: 301 | 302 | 303 | 307 | 308;
  /** Allow a target on another site. Off by default, so user input cannot cause an open redirect. */
  readonly external: boolean;
}
export type Signal = NotFound | Redirect;

/** A page shown when no page matches (notFound) or a request fails (serverError). */
export interface ErrorPage {
  head: HeadData;
  /** Keep it simple: it is shown when something already went wrong, so it should not load data. */
  render: (props: { ctx: Context }) => Markup | null | undefined;
}

export interface Layout {
  readonly kind: 'layout';
  render(props: { children: Markup; ctx: Context }): Markup | null | undefined;
}

export interface PageDefinition<P extends string, D> {
  /** URLPattern pathname syntax: "/", "/menu", "/menu/:dish", "/docs/*". */
  path: P;
  /** Load data for the page. Return notFound() or redirect(url) to stop. */
  load?: (ctx: PageContext<P>) => D | Signal | Promise<D | Signal>;
  head: HeadData | ((data: D, ctx: PageContext<P>) => HeadData);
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
   * async components to benefit. Once streaming has started the status is
   * 200: an error after that is shown in the page and logged. Experimental.
   */
  stream?: boolean;
}

export interface Page {
  readonly kind: 'page';
  readonly path: string;
  readonly hasParams: boolean;
  readonly index: boolean;
  readonly lang: string | undefined;
  readonly layout: Layout | null | undefined;
  readonly entries: (() => Record<string, string>[] | Promise<Record<string, string>[]>) | undefined;
  readonly load: ((ctx: Context) => unknown) | undefined;
  readonly head: HeadData | ((data: unknown, ctx: Context) => HeadData);
  readonly render: (props: { data: unknown; ctx: Context; params: Record<string, string> }) => Markup | null | undefined;
  readonly stream: boolean;
}

// --- Middleware and plugins --------------------------------------------------

export type Middleware = (ctx: Context, next: () => Promise<Response>) => Promise<Response>;
export type RouteHandler = (ctx: Context) => Response | Promise<Response>;
export type HeadContribution = (ctx: Context) => Markup | null | undefined;

export interface ActionEvent {
  action: string;
  /** ISO timestamp. */
  at: string;
  /** "json" for scripts and agents asking for JSON, "form" for a plain form submission, "call" for ctx.call from code. */
  via: 'json' | 'form' | 'call';
  /** refused: turned away before running (rate limit, wrong method, a body too large or malformed, people only). */
  outcome: 'done' | 'invalid' | 'forbidden' | 'failed' | 'refused';
  status: number;
  durationMs: number;
  /** Names of the input fields that were sent. Values are never recorded. */
  fields: string[];
  userAgent: string | null;
}

/**
 * A build check rule, in the shape @pexis/checks runs. The core only stores
 * them; see @pexis/checks for the full type.
 */
export interface CheckRuleLike {
  id: string;
  scope: 'page' | 'site';
  category: string;
  severity: 'error' | 'warning';
  check: (ctx: never) => unknown;
}

/** A page in the admin, added by a plugin. Rendered without scripts. */
export interface AdminPanel {
  /** URL segment under the admin, such as "tables". */
  path: string;
  /** Shown in the admin's navigation and as the page heading. */
  title: string;
  render(ctx: Context): Markup | Promise<Markup>;
}

export interface PluginApi {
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
  /** Keeps browsers from prefetching paths under this prefix (with navigation.prefetch on), such as "/auth/", where a visit has an effect. */
  noPrefetch(prefix: string): void;
  /** Add a route outside the page model, such as /robots.txt. */
  route(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, handler: RouteHandler): void;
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
   * Installs the one recorder of agent writes that declare an undo. Only one
   * per app, since records carry values. Experimental.
   */
  recordAgentWrites(recorder: AgentWriteRecorder): void;
  pages(): readonly Page[];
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
   * Pass on the current request's connection (`{ clientAddress: ctx.clientAddress }`)
   * so the inner request is rate-limited as the same client.
   */
  fetch(request: Request, connection?: Connection): Promise<Response>;
  /** Render a page's HTML response directly, skipping middleware. Null if no page matches. */
  renderPage(path: string, ctx: Context): Promise<Response | null>;
}

export interface Plugin {
  readonly name: string;
  /** Names of plugins that must come before this one. */
  readonly requires?: readonly string[];
  setup(api: PluginApi): void;
}
