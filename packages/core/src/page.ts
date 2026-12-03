import type { Markup } from './html.js';
import type { Context, Layout, NotFound, Page, PageDefinition, Redirect, Signal } from './types.js';

const PATH = /^\/(?:[A-Za-z0-9._~-]+|:[a-zA-Z_][a-zA-Z0-9_]*|\*)?(?:\/(?:[A-Za-z0-9._~-]+|:[a-zA-Z_][a-zA-Z0-9_]*|\*))*\/?$/;

/** A page defined in its own file under pages/, whose path comes from the file name. */
export interface UnroutedPage {
  /** Marks the object as a page without a path yet. */
  readonly kind: 'unrouted-page';
  /** The page's definition, without its path. */
  readonly definition: Omit<PageDefinition<string, unknown>, 'path'>;
}

/**
 * Declares a page: its path, the data it loads, its head and how it renders.
 * In a file under pages/, leave out `path`: it comes from the file name
 * (pages/menu/[dish].tsx is "/menu/:dish"). Throws when the path is not valid
 * or a fixed head has no title or description.
 *
 * @param def The page: path, load, head, render, and options.
 * @example
 * A page with a parameter
 * ```tsx
 * export default definePage({
 *   load: async ({ params }) => (await findDish(params.dish)) ?? notFound(),
 *   head: (dish) => ({ title: dish.name, description: dish.summary }),
 *   render: ({ data: dish }) => <h1>{dish.name}</h1>,
 * });
 * ```
 */
export function definePage<P extends string, D = undefined>(def: PageDefinition<P, D>): Page;
/**
 * Declares a page in a file under pages/, whose path comes from the file name.
 *
 * @param def The page, without its path.
 */
export function definePage<D = undefined>(def: Omit<PageDefinition<string, D>, 'path'>): UnroutedPage;
export function definePage(def: PageDefinition<string, unknown> | Omit<PageDefinition<string, unknown>, 'path'>): Page | UnroutedPage {
  if (!('path' in def) || def.path === undefined) {
    return { kind: 'unrouted-page', definition: def };
  }
  return routedPage(def as PageDefinition<string, unknown>);
}

/**
 * Gives a page from a pages/ file its path. Used by the generated route list.
 *
 * @category plugins
 * @param path The path the file's name gives.
 * @param page The file's default export.
 */
export function atPath(path: string, page: UnroutedPage | Page): Page {
  if (page?.kind === 'page') throw new Error(`The page file for "${path}" sets its own path ("${page.path}"). Remove path; it comes from the file name.`);
  if (page?.kind !== 'unrouted-page') throw new Error(`The page file for "${path}" must default-export definePage({...}).`);
  return routedPage({ ...page.definition, path } as PageDefinition<string, unknown>);
}

/**
 * Checks a page or route path: segments like /menu, /menu/:dish or /docs/*,
 * a * only last, no parameter twice. Returns whether it has parameters.
 */
export function checkPath(path: string, what: string): boolean {
  if (!PATH.test(path)) throw new Error(`${what} "${path}" is not valid. Use segments like /menu, /menu/:dish or /docs/*.`);
  const segments = path.split('/').filter(Boolean);
  const star = segments.indexOf('*');
  if (star !== -1 && star !== segments.length - 1) throw new Error(`In "${path}", * must be the last segment.`);
  const names = segments.filter((s) => s.startsWith(':')).map((s) => s.slice(1));
  if (new Set(names).size !== names.length) throw new Error(`${what} "${path}" repeats a parameter name.`);
  return names.length > 0 || star !== -1;
}

function routedPage<P extends string, D>(def: PageDefinition<P, D>): Page {
  const hasParams = checkPath(def.path, 'Page path');
  if (typeof def.head === 'object' && (!def.head.title?.trim() || !def.head.description?.trim())) {
    throw new Error(`Page "${def.path}" needs a non-empty head title and description.`);
  }
  return {
    kind: 'page',
    path: def.path,
    hasParams,
    index: def.index ?? true,
    lang: def.lang,
    layout: def.layout,
    entries: def.entries as Page['entries'],
    load: def.load as Page['load'],
    head: def.head as Page['head'],
    render: def.render as Page['render'],
    stream: def.stream === true,
  };
}

/**
 * Declares a layout: the shell around every page's body, with its header,
 * navigation and footer. It must include `<main>` with `children` inside it.
 *
 * @param render Renders the shell around `children`.
 * @example
 * ```tsx
 * export const site = defineLayout(({ children }) => (
 *   <>
 *     <header><a href="/">Home</a></header>
 *     <main>{children}</main>
 *   </>
 * ));
 * ```
 */
export function defineLayout(render: (props: { children: Markup; ctx: Context }) => Markup | null | undefined): Layout {
  return { kind: 'layout', render };
}

/**
 * Return it from a page's load() to answer 404 with the not-found page.
 *
 * @example
 * ```ts
 * load: async ({ params }) => (await findDish(params.dish)) ?? notFound(),
 * ```
 */
export function notFound(): NotFound {
  return { pexisSignal: 'not-found' };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Return it from a page's load() to send the visitor elsewhere. Targets on
 * other sites are refused unless you pass `{ external: true }`, so a URL taken
 * from user input cannot turn your site into an open redirect.
 *
 * @param location A path on this site, or a full URL with `external`.
 * @param status The redirect status. Default: 303.
 * @param options `external: true` allows another site.
 * @example
 * ```ts
 * load: (ctx) => (ctx.user ? undefined : redirect('/sign-in')),
 * ```
 */
export function redirect(location: string, status: Redirect['status'] = 303, options: {
  /** Allow a target on another site. */
  external?: boolean;
} = {}): Redirect {
  // Checked here too, for JavaScript callers the types cannot help.
  if (!REDIRECT_STATUSES.has(status)) throw new Error(`redirect(): ${String(status)} is not a redirect status. Use 301, 302, 303, 307 or 308.`);
  return { pexisSignal: 'redirect', location, status, external: options.external === true };
}

/**
 * Whether a value is what notFound() or redirect() returns.
 *
 * @category plugins
 * @param value Anything, such as what a page's load() returned.
 */
export function isSignal(value: unknown): value is Signal {
  return typeof value === 'object' && value !== null && 'pexisSignal' in value;
}

// --- Matching ----------------------------------------------------------------

export interface CompiledPath {
  path: string;
  match(pathname: string): Record<string, string> | null;
  /** Higher is more specific: static beats parameter beats wildcard. */
  score: number;
  fill(params: Record<string, string>): string;
}

export function compilePath(path: string): CompiledPath {
  const segments = path.split('/').filter(Boolean);
  const trailing = path.length > 1 && path.endsWith('/');
  let score = 0;
  for (const s of segments) score = score * 4 + (s === '*' ? 1 : s.startsWith(':') ? 2 : 3);

  return {
    path,
    score: score * 2 + (trailing ? 1 : 0),
    match(pathname) {
      const parts = pathname.split('/').filter(Boolean);
      const params: Record<string, string> = {};
      for (let i = 0; i < segments.length; i++) {
        const s = segments[i]!;
        if (s === '*') {
          // A catch-all needs at least one segment, as [...rest] does elsewhere:
          // otherwise "/*" would also answer "/" and hide the home page.
          const rest = parts.slice(i);
          if (rest.length === 0) return null;
          // An encoded slash stays encoded, so "a%2F..%2Fb" cannot become a
          // path with ".." in it for code that maps the value to files.
          params['*'] = rest.map((part) => (/%2f/i.test(part) ? part : safeDecode(part))).join('/');
          return params;
        }
        const part = parts[i];
        if (part === undefined) return null;
        if (s.startsWith(':')) params[s.slice(1)] = safeDecode(part);
        else if (s !== part) return null;
      }
      if (parts.length !== segments.length) return null;
      // "/menu" and "/menu/" are different pages only if one is declared with a slash.
      if (trailing !== (pathname.length > 1 && pathname.endsWith('/'))) return null;
      return params;
    },
    fill(params) {
      const filled = segments.map((s) => {
        if (s === '*') {
          const value = params['*'];
          if (!value) throw new Error(`Missing value for * in ${path}.`);
          // Each segment is encoded, so sitemap URLs never hold raw spaces or other characters.
          return value.split('/').map(encodeURIComponent).join('/');
        }
        if (s.startsWith(':')) {
          const value = params[s.slice(1)];
          if (value === undefined || value === '') throw new Error(`Missing value for :${s.slice(1)} in ${path}.`);
          return encodeURIComponent(value);
        }
        return s;
      });
      if (filled.length === 0) return '/';
      return `/${filled.join('/')}${trailing ? '/' : ''}`;
    },
  };
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
