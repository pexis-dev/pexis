// <Later>: a section of a streamed page that may come late (PEX-157). Its
// fallback goes out in its place at once; the content is sent at the end of
// the same response, when it is ready, and a small inline script moves it into
// place. Without script it stays at the end of the page, so nothing is lost.
//
// Only a browser's own navigation to a page with stream: true gets this. Every
// other reader (search engines, the Markdown copies, the checks, in-place
// updates) gets the content where it belongs, in one response.

import { peekContext } from './context.js';
import { escapeHtml, raw, renderToString, type SafeHtml } from './html.js';
import { Fragment, jsx, type Child } from './jsx-runtime.js';
import type { StyleSheet } from './styles.js';
import type { Context } from './types.js';

/** The props of <Later>. */
export interface LaterProps {
  /** What shows until the content is ready: a short message, or a link to where the content is. */
  fallback: Child;
  /** The content, usually an async component. */
  children?: Child;
  /** The element to render. Default div. */
  as?: 'div' | 'section' | 'article' | 'aside';
  /** Classes: a string, a css`` sheet, or a list of them. */
  class?: string | StyleSheet | readonly (string | StyleSheet | false | null | undefined)[];
  /** A name for the section, when it is a landmark. */
  'aria-label'?: string;
  /** The id of the element that names the section. */
  'aria-labelledby'?: string;
}

/** A late part of a page: its placeholder's id and its HTML once ready. */
export interface LatePart {
  id: string;
  done: Promise<string>;
}

interface LateState {
  next: number;
  parts: LatePart[];
}

const states = new WeakMap<Context, LateState>();

/** Lets <Later> send its content late on this request. Called before the page renders. */
export function allowLate(ctx: Context): void {
  states.set(ctx, { next: 0, parts: [] });
}

/** Whether a request is a browser's own navigation, which can take late parts. */
export function wantsLate(ctx: Context): boolean {
  return ctx.request.method === 'GET' && ctx.request.headers.get('sec-fetch-mode') === 'navigate' && ctx.request.headers.get('sec-fetch-dest') === 'document';
}

/** Takes the late parts registered so far, so each is sent once. */
export function takeLate(ctx: Context): LatePart[] {
  const state = states.get(ctx);
  if (!state) return [];
  return state.parts.splice(0);
}

// Moves the content into the placeholder, then removes itself. It reads the
// element just before it, so it needs no id of its own.
const MOVE = "(function(s){var d=s.previousElementSibling,p=document.getElementById(d.getAttribute('px-late-for'));if(p){p.replaceChildren.apply(p,Array.prototype.slice.call(d.childNodes));p.removeAttribute('aria-busy')}d.remove();s.remove()})(document.currentScript)";

const FAILED = '<p role="alert">This part of the page could not be shown. Please try again in a moment.</p>';

/** The HTML that brings a late part's content into its place. */
export function lateHtml(part: { id: string; html: string }, nonce: string): string {
  return `<div px-late-for="${escapeHtml(part.id)}">${part.html}</div><script nonce="${escapeHtml(nonce)}">${MOVE}</script>`;
}

/**
 * Waits for a late part. Never rejects: a part that fails is logged and
 * shows a short message instead.
 */
function settle(children: Child, ctx: Context): Promise<string> {
  return renderToString(jsx(Fragment, { children })).catch((error: unknown) => {
    console.error(`[pexis] A <Later> section of ${ctx.url.pathname} failed:`, error);
    return FAILED;
  });
}

/**
 * A section of a page with stream: true that may come late. Its fallback is
 * sent in its place at once, and the rest of the page goes on; the content
 * follows at the end of the same response and is moved into place. Without
 * JavaScript the content shows at the end of the page, so make the fallback
 * say where to find it, or link to a page with it.
 *
 * Search engines, the Markdown copies, agents and in-place updates get the
 * content in place, as if there were no <Later>. On a page without stream:
 * true it does nothing.
 *
 * @experimental
 * @param props The fallback, the content, and the element to render.
 * @example
 * ```tsx
 * <Later fallback={<p>Checking the status… <a href="/status">See the status page</a></p>}>
 *   <ServiceStatus />
 * </Later>
 * ```
 */
export function Later({ fallback, children, as = 'div', ...rest }: LaterProps): SafeHtml | Promise<SafeHtml> {
  const ctx = peekContext();
  const state = ctx ? states.get(ctx) : undefined;
  if (!ctx || !state) return jsx(as, { ...rest, children });
  const id = `px-later-${++state.next}`;
  state.parts.push({ id, done: settle(children, ctx) });
  return jsx(as, { ...rest, id, 'aria-busy': 'true', children: fallback ?? raw('') });
}
