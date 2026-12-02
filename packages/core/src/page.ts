import type { Markup } from './html.js';
import type { Context, Layout, NotFound, Page, PageDefinition, Redirect, Signal } from './types.js';

const PATH = /^\/(?:[A-Za-z0-9._~-]+|:[a-zA-Z_][a-zA-Z0-9_]*|\*)?(?:\/(?:[A-Za-z0-9._~-]+|:[a-zA-Z_][a-zA-Z0-9_]*|\*))*\/?$/;

export function definePage<P extends string, D = undefined>(def: PageDefinition<P, D>): Page {
  if (!PATH.test(def.path)) {
    throw new Error(`Page path "${def.path}" is not valid. Use segments like /menu, /menu/:dish or /docs/*.`);
  }
  const segments = def.path.split('/').filter(Boolean);
  const star = segments.indexOf('*');
  if (star !== -1 && star !== segments.length - 1) throw new Error(`In "${def.path}", * must be the last segment.`);
  const names = segments.filter((s) => s.startsWith(':')).map((s) => s.slice(1));
  if (new Set(names).size !== names.length) throw new Error(`Page path "${def.path}" repeats a parameter name.`);
  const hasParams = names.length > 0 || star !== -1;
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
  };
}

export function defineLayout(render: (props: { children: Markup; ctx: Context }) => Markup | null | undefined): Layout {
  return { kind: 'layout', render };
}

export function notFound(): NotFound {
  return { pexisSignal: 'not-found' };
}

export function redirect(location: string, status: Redirect['status'] = 303): Redirect {
  return { pexisSignal: 'redirect', location, status };
}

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
          params['*'] = parts.slice(i).map(safeDecode).join('/');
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
        if (s === '*') return params['*'] ?? '';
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
