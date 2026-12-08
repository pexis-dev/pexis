// Live regions: parts of a page that update from the server, HTML first.
//
// The page renders the region's current content, so it is complete with
// JavaScript off. A small script, sent only on pages that have a live region,
// fetches the region again every few seconds as HTML from the server and
// swaps it in when that HTML changed; it waits while the tab is hidden. The region is aria-live, so
// screen readers hear updates politely. No client state: the server renders
// every version.
// The region has role="status", which announces updates politely.
//
// A fresh copy that uses a css`` class the page did not render at load (a
// region that was empty) brings that class's rules, and the script moves them
// into the page's head with its nonce.

import { sourceVersion, versionedScriptHeaders } from './version.js';
import { definePlugin, escapeHtml, fragmentStyles, getContext, html, raw, renderToString, type Context, type Markup, type Plugin, type SafeHtml } from '@pexis/core';

/**
 * Where live() serves each region's fresh content: `/pexis/live/<name>`, with the region's params as the query.
 *
 * @category plugins
 * @experimental
 */
export const LIVE_PATH = '/pexis/live';
/**
 * The address of the script live() adds to pages that have a live region.
 *
 * @category plugins
 * @experimental
 */
export const LIVE_SCRIPT_PATH = '/pexis/live.js';

/**
 * What defineLive() takes: the region's name, how often it updates, and how it renders.
 *
 * @experimental
 */
export interface LiveDefinition {
  /** Names the region in its address: lowercase letters, digits and hyphens. */
  name: string;
  /** Seconds between updates. Default 30, at least 5. */
  every?: number;
  /**
   * The region's content now, or null to show nothing. params are the region's,
   * from the page; treat them as visitor input.
   */
  render(ctx: Context, params: Record<string, string>): Markup | Promise<SafeHtml | null | undefined> | null | undefined;
}

/**
 * A live region, from defineLive(): render its Region on a page, and pass it to the live() plugin.
 *
 * @experimental
 */
export interface Live extends Readonly<Required<Pick<LiveDefinition, 'name' | 'every'>>> {
  /** The region's render function, as defined. live() calls it for each fresh copy. */
  readonly render: LiveDefinition['render'];
  /** The region on a page: its current content, kept up to date. label names it for screen readers. */
  Region(props: { params?: Record<string, string>; label: string }): Markup;
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
// Pages that rendered a live region get the script; others stay script-free.
const usedOn = new WeakSet<Context>();

/**
 * Declares a live region.
 *
 * The page renders the region's current content, so it is complete with
 * JavaScript off. On pages that have one, a small script fetches it again
 * every `every` seconds and swaps it in, pausing while the tab is hidden. The
 * region has role="status", so screen readers hear updates politely. Throws
 * on a bad name, or `every` outside 5 to 3600.
 *
 * @experimental
 * @param def The region's name, how often it updates, and how it renders.
 * @example
 * ```tsx
 * const tables = defineLive({ name: 'free-tables', every: 60, render: () => <p>{freeTables()} tables free</p> });
 * // On a page:
 * <tables.Region label="Free tables" />
 * // In createApp:
 * plugins: [live([tables])]
 * ```
 */
export function defineLive(def: LiveDefinition): Live {
  if (!NAME.test(def.name)) throw new Error(`defineLive: "${def.name}" must be lowercase letters, digits and hyphens.`);
  const every = def.every ?? 30;
  if (!Number.isFinite(every) || every < 5 || every > 3600) throw new Error(`defineLive("${def.name}"): every must be from 5 to 3600 seconds.`);
  const live: Live = {
    name: def.name,
    every,
    render: def.render,
    async Region({ params = {}, label }) {
      const ctx = getContext();
      usedOn.add(ctx);
      const query = new URLSearchParams(params).toString();
      const inner = await renderToString(def.render(ctx, params));
      return html`<div px-live="${def.name}" px-live-every="${String(every)}"${query ? raw(` px-live-params="${escapeHtml(query)}"`) : ''} role="status" aria-label="${label}">${raw(inner)}</div>`;
    },
  };
  return live;
}

// The browser side: small, no dependencies, served as a file so the page's
// Content Security Policy needs no change.
const SCRIPT = `const attr = (el, n) => el.getAttribute('px-' + n) ?? el.getAttribute('data-px-' + n);
const SELECTOR = '[px-live],[data-px-live]';
// Each region is looked up again on every tick, by its name and parameters,
// never held on to: an in-place update replaces regions with new elements,
// and those must keep updating (PEX-81).
const keyOf = (el) => attr(el, 'live') + '?' + (attr(el, 'live-params') ?? '');
// css\`\` sheets the page holds, named by each <style>'s px-sheets.
const SHEET = /^px-[0-9a-z]{1,8}$/;
const held = () => new Set([...document.querySelectorAll('style[px-sheets]')].flatMap((el) => el.getAttribute('px-sheets').split(' ')).filter((n) => SHEET.test(n)));
// Rules for classes new to the page lead the reply, one <style> each. Each
// goes to the head with the page's nonce, unless the page has it: a second
// copy would reorder the cascade. Only the start counts, never a <style>
// further in.
const adopt = (content) => {
  const source = document.querySelector('script[nonce], style[nonce]');
  const nonce = source ? source.nonce || source.getAttribute('nonce') || '' : '';
  const have = held();
  for (let first = content.firstElementChild; first?.tagName === 'STYLE' && first.hasAttribute('px-sheets'); first = content.firstElementChild) {
    first.remove();
    const name = first.getAttribute('px-sheets');
    if (!SHEET.test(name) || have.has(name)) continue;
    have.add(name);
    const style = document.createElement('style');
    if (nonce) style.setAttribute('nonce', nonce);
    style.setAttribute('px-sheets', name);
    style.textContent = first.textContent;
    document.head.append(style);
  }
};
// The HTML each region last had from the server: what the page rendered, then
// each reply. Compared with that, not the region's HTML now, which the
// person changes by using it: an open <details> gains "open".
const last = new WeakMap();
// What the person had open or focused in a region, found again in its new
// content: by id, or else by position among its kind. Nothing more: no morphing.
const FOCUSABLE = 'a[href],button,input,select,textarea,summary,[tabindex]';
const keyIn = (root, el, selector) => el.id ? '#' + el.id : selector + ':' + [...root.querySelectorAll(selector)].indexOf(el);
const findIn = (root, key) => {
  if (key.startsWith('#')) return [...root.querySelectorAll('[id]')].find((e) => '#' + e.id === key) ?? null;
  const at = key.lastIndexOf(':');
  return root.querySelectorAll(key.slice(0, at))[Number(key.slice(at + 1))] ?? null;
};
const swap = (target, html) => {
  const opened = [...target.querySelectorAll('details[open]')].map((d) => keyIn(target, d, 'details'));
  const active = document.activeElement;
  const focused = active && active !== target && target.contains(active) ? keyIn(target, active, FOCUSABLE) : null;
  const t = document.createElement('template');
  t.innerHTML = html;
  for (const key of opened) {
    const d = findIn(t.content, key);
    if (d?.tagName === 'DETAILS') d.open = true;
  }
  target.replaceChildren(t.content);
  if (focused) findIn(target, focused)?.focus({ preventScroll: true });
};
const started = new Set();
const start = (el) => {
  if (!last.has(el)) last.set(el, el.innerHTML);
  const name = attr(el, 'live');
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(name ?? '')) return;
  const key = keyOf(el);
  if (started.has(key)) return;
  started.add(key);
  const every = Math.max(5, Number(attr(el, 'live-every')) || 30) * 1000;
  const params = attr(el, 'live-params');
  const url = '${LIVE_PATH}/' + name + (params ? '?' + params : '');
  let busy = false;
  const update = async () => {
    const current = [...document.querySelectorAll(SELECTOR)].filter((e) => keyOf(e) === key);
    if (document.hidden || busy || current.length === 0) return;
    busy = true;
    try {
      const headers = { accept: 'text/html' };
      // The sheets the page has, so the reply brings only rules it lacks.
      const sheets = [...held()].join(' ');
      if (sheets && sheets.length <= 4000) headers['px-sheets'] = sheets;
      const res = await fetch(url, { headers, credentials: 'same-origin' });
      if (res.ok) {
        const parsed = document.createElement('template');
        parsed.innerHTML = await res.text();
        adopt(parsed.content);
        const fresh = parsed.innerHTML;
        for (const target of current) {
          if (!target.isConnected || fresh === last.get(target)) continue;
          last.set(target, fresh);
          swap(target, fresh);
        }
      }
    } catch {}
    busy = false;
  };
  setInterval(update, every);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) update(); });
};
const scan = () => { for (const el of document.querySelectorAll(SELECTOR)) start(el); };
scan();
// Regions that arrive later, in a part of the page updated in place, start too.
new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
`;
const SCRIPT_VERSION = sourceVersion(SCRIPT);

/**
 * Serves live regions' fresh content and their script.
 *
 * The script is added only to pages that rendered a live region; others stay
 * script-free. Throws when two regions share a name.
 *
 * @experimental
 * @param regions Every live region the app uses, from defineLive().
 * @example
 * ```ts
 * createApp({ plugins: [live([tables])] });
 * ```
 */
export function live(regions: readonly Live[]): Plugin {
  const byName = new Map<string, Live>();
  for (const r of regions) {
    if (byName.has(r.name)) throw new Error(`live(): two regions are named "${r.name}".`);
    byName.set(r.name, r);
  }
  return definePlugin({
    name: 'live',
    setup(api) {
      api.route('GET', LIVE_SCRIPT_PATH, (ctx) => new Response(SCRIPT, { headers: versionedScriptHeaders(ctx.url, SCRIPT_VERSION) }));
      api.route('GET', `${LIVE_PATH}/:name`, async (ctx) => {
        const region = byName.get(ctx.params.name ?? '');
        if (!region) return new Response('No such live region.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        const params = Object.fromEntries(ctx.url.searchParams);
        const content = await renderToString(region.render(ctx, params));
        const body = fragmentStyles(ctx, content) + content;
        // A fragment for the page's script, not a page: never cached or
        // indexed. Its own policy keeps it inert if it is ever opened as a
        // document or framed, as the core's in-place fragments are.
        return new Response(body, {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'x-robots-tag': 'noindex',
            'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
            'x-frame-options': 'DENY',
          },
        });
      });
      api.bodyEnd((ctx) => (usedOn.has(ctx) ? raw(`<script type="module" src="${LIVE_SCRIPT_PATH}?v=${SCRIPT_VERSION}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}
