// Live regions: parts of a page that update from the server, HTML first.
//
// The page renders the region's current content, so it is complete with
// JavaScript off. A small script, sent only on pages that have a live region,
// fetches the region again every few seconds as HTML from the server and
// swaps it in when that HTML changed; it waits while the tab is hidden. The
// region has role="status", which announces updates politely. No client
// state: the server renders every version.
//
// With push on, the server also tells open pages when a region changed, over
// server-sent events, and the page fetches it then instead of every few
// seconds. The stream carries only the region's name and parameters, never
// its content, so the server stays the truth and each person still gets the
// copy rendered for them. A page polls whenever it has no stream.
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
 * Where live() streams "this region changed" to open pages, when push is on.
 * A path of its own, so it never collides with a region's name.
 *
 * @category plugins
 * @experimental
 */
export const LIVE_EVENTS_PATH = '/pexis/live-events';

/**
 * What defineLive() takes: the region's name, how often it updates, and how it renders.
 *
 * @experimental
 */
export interface LiveDefinition {
  /** Names the region in its address: lowercase letters, digits and hyphens. */
  name: string;
  /** Seconds between updates. Default 30, at least 5. With push, how often a page polls while it has no stream. */
  every?: number;
  /**
   * Update open pages when `changed()` says the region changed, instead of
   * every `every` seconds. A page polls only while it has no stream: on hosts
   * that cannot hold one open, or while it reconnects. Leave it off for a
   * region that changes with time rather than with events, such as a clock.
   * Default false.
   */
  push?: boolean;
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
export interface Live extends Readonly<Required<Pick<LiveDefinition, 'name' | 'every' | 'push'>>> {
  /** The region's render function, as defined. live() calls it for each fresh copy. */
  readonly render: LiveDefinition['render'];
  /** The region on a page: its current content, kept up to date. label names it for screen readers. */
  Region(props: { params?: Record<string, string>; label: string }): Markup;
  /**
   * Tells open pages that the region changed, so they fetch it now. Only for
   * a region with `push`; for others it does nothing, and pages keep polling.
   * With params, only copies of the region with exactly those params; without,
   * every copy. Nothing about the change is sent but the region's name and
   * params: each page fetches its own copy, rendered for the person viewing it.
   */
  changed(params?: Record<string, string>): Promise<void>;
}

/**
 * Carries "this region changed" between server processes, for push with more
 * than one: every process publishes to it, and each delivers what it hears to
 * the pages connected to it. Without one, live() carries changes within its
 * own process.
 *
 * @experimental
 */
export interface LiveRelay {
  /** Sends a change to every process, this one included. A change is a region's name, then its params as a query: `stock?dish=soup`. */
  publish(change: string): void | Promise<void>;
  /** Calls deliver for each change any process publishes. Returns a function that stops it. */
  subscribe(deliver: (change: string) => void): () => void;
}

/**
 * What live() takes besides its regions.
 *
 * @experimental
 */
export interface LiveOptions {
  /**
   * How a pushed region's `changed()` reaches pages connected to other server
   * processes. Without one, it reaches only pages connected to the process
   * that called it, which is every page when the app runs as one process.
   */
  relay?: LiveRelay;
}

const NAME = /^[a-z][a-z0-9-]{0,63}$/;
// Pages that rendered a live region get the script; others stay script-free.
const usedOn = new WeakSet<Context>();
// Where each pushed region's changes go: the relay of each live() that lists
// it. A region no live() lists has none yet, and its changed() does nothing.
const relays = new WeakMap<Live, Set<LiveRelay>>();

/**
 * A change's name: the region's name, then its params sorted by name, so
 * `changed({ b, a })` matches a region rendered with `{ a, b }`.
 */
function changeKey(name: string, params: Record<string, string> | URLSearchParams): string {
  const entries = [...(params instanceof URLSearchParams ? params : Object.entries(params))].map(([k, v]) => [k, String(v)] as [string, string]);
  entries.sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0));
  const query = new URLSearchParams(entries).toString();
  return query ? `${name}?${query}` : name;
}

/**
 * Declares a live region.
 *
 * The page renders the region's current content, so it is complete with
 * JavaScript off. On pages that have one, a small script fetches it again
 * every `every` seconds and swaps it in, pausing while the tab is hidden; with
 * `push`, it fetches it when `changed()` says to instead. The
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
 * // Or, so open pages update as soon as it changes:
 * const orders = defineLive({ name: 'orders', push: true, render: () => <p>{openOrders()} open orders</p> });
 * // and in the action that changes it:
 * await orders.changed();
 * ```
 */
export function defineLive(def: LiveDefinition): Live {
  if (!NAME.test(def.name)) throw new Error(`defineLive: "${def.name}" must be lowercase letters, digits and hyphens.`);
  const every = def.every ?? 30;
  if (!Number.isFinite(every) || every < 5 || every > 3600) throw new Error(`defineLive("${def.name}"): every must be from 5 to 3600 seconds.`);
  if (def.push !== undefined && typeof def.push !== 'boolean') throw new Error(`defineLive("${def.name}"): push must be true or false.`);
  const push = def.push ?? false;
  const live: Live = {
    name: def.name,
    every,
    push,
    render: def.render,
    async Region({ params = {}, label }) {
      const ctx = getContext();
      usedOn.add(ctx);
      const query = new URLSearchParams(params).toString();
      const inner = await renderToString(def.render(ctx, params));
      return html`<div px-live="${def.name}" px-live-every="${String(every)}"${query ? raw(` px-live-params="${escapeHtml(query)}"`) : ''}${push ? raw(' px-live-push') : ''} role="status" aria-label="${label}">${raw(inner)}</div>`;
    },
    async changed(params) {
      const targets = relays.get(live);
      if (!push || !targets) return;
      const change = changeKey(def.name, params ?? {});
      await Promise.all([...targets].map((relay) => relay.publish(change)));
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
const NAME = /^[a-z][a-z0-9-]{0,63}$/;
// Each region the page has had, by key: how to fetch it, and whether its
// server pushes changes. Regions themselves are found again each time.
const regions = new Map();
const update = async (key) => {
  const region = regions.get(key);
  const current = [...document.querySelectorAll(SELECTOR)].filter((e) => keyOf(e) === key);
  if (!region || document.hidden || current.length === 0) return;
  // A change pushed while a fetch is out may have missed it: fetch once more after.
  if (region.busy) {
    region.again = true;
    return;
  }
  region.busy = true;
  try {
    const headers = { accept: 'text/html' };
    // The sheets the page has, so the reply brings only rules it lacks.
    const sheets = [...held()].join(' ');
    if (sheets && sheets.length <= 4000) headers['px-sheets'] = sheets;
    const res = await fetch(region.url, { headers, credentials: 'same-origin' });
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
  region.busy = false;
  if (region.again) {
    region.again = false;
    update(key);
  }
};
// The stream of changes, for regions whose server pushes them: one per tab,
// and none while the tab is hidden, so hidden tabs hold no connection.
let source = null;
let streamed = new Set();
let wanted = '';
let retryIn = 1000;
let retry;
const pushed = () => [...new Set([...document.querySelectorAll(SELECTOR)].filter((e) => attr(e, 'live-push') !== null && regions.has(keyOf(e))).map(keyOf))].sort();
const disconnect = () => {
  source?.close();
  source = null;
  streamed = new Set();
};
const connect = () => {
  const keys = document.hidden ? [] : pushed();
  const want = keys.join('\\n');
  if (want === wanted) return;
  clearTimeout(retry);
  disconnect();
  wanted = want;
  if (keys.length === 0) return;
  const stream = new EventSource('${LIVE_EVENTS_PATH}?' + new URLSearchParams(keys.map((k) => ['r', k])));
  source = stream;
  stream.onopen = () => {
    streamed = new Set(keys);
    retryIn = 1000;
    // Whatever changed while there was no stream.
    for (const key of keys) update(key);
  };
  stream.addEventListener('changed', (event) => {
    if (streamed.has(event.data)) update(event.data);
  });
  stream.onerror = () => {
    if (source !== stream) return;
    // Poll until the stream is back, trying again later and later.
    disconnect();
    retry = setTimeout(() => {
      wanted = '';
      connect();
    }, retryIn);
    retryIn = Math.min(retryIn * 2, 60000);
  };
};
const start = (el) => {
  if (!last.has(el)) last.set(el, el.innerHTML);
  const name = attr(el, 'live');
  if (!NAME.test(name ?? '')) return;
  const key = keyOf(el);
  if (regions.has(key)) return;
  const params = attr(el, 'live-params');
  regions.set(key, { url: '${LIVE_PATH}/' + name + (params ? '?' + params : ''), busy: false, again: false });
  const every = Math.max(5, Number(attr(el, 'live-every')) || 30) * 1000;
  // Polling, for regions the stream does not cover now.
  setInterval(() => {
    if (!streamed.has(key)) update(key);
  }, every);
};
let pending = false;
const scan = () => {
  for (const el of document.querySelectorAll(SELECTOR)) start(el);
  // Regions come and go with in-place updates: the stream follows, once per batch of changes.
  if (pending) return;
  pending = true;
  queueMicrotask(() => {
    pending = false;
    connect();
  });
};
document.addEventListener('visibilitychange', () => {
  connect();
  if (document.hidden) return;
  // Back in view: polled regions catch up now; streamed ones do when the stream opens.
  const coming = source ? wanted.split('\\n') : [];
  for (const key of regions.keys()) if (!streamed.has(key) && !coming.includes(key)) update(key);
});
scan();
// Regions that arrive later, in a part of the page updated in place, start too.
new MutationObserver(scan).observe(document.body, { childList: true, subtree: true });
`;
const SCRIPT_VERSION = sourceVersion(SCRIPT);

/** A relay inside this process: what `push: true` uses. */
function processRelay(): LiveRelay {
  const listeners = new Set<(change: string) => void>();
  return {
    publish(change) {
      for (const deliver of listeners) deliver(change);
    },
    subscribe(deliver) {
      listeners.add(deliver);
      return () => listeners.delete(deliver);
    },
  };
}

// Limits on held streams, so they cannot use up the server: past either, a
// page is told to poll instead (204, which EventSource does not retry).
const MAX_STREAMS = 10_000;
const MAX_STREAMS_PER_CLIENT = 100;
const MAX_KEYS = 64;
const MAX_KEY_LENGTH = 1000;
// A comment every 8 seconds keeps idle connections open, under Bun's default
// 10-second limit; each stream ends after 5 minutes and the page reconnects,
// so no connection is held forever and a lost one is noticed.
const PING_MS = 8_000;
const STREAM_MS = 5 * 60_000;

const FRAGMENT_HEADERS = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
};

/** A page's stream: the keys it asked for, by the change each matches. */
interface Stream {
  byChange: Map<string, string[]>;
  byName: Map<string, string[]>;
  send(text: string): void;
}

/**
 * Serves live regions' fresh content and their script, and for regions with
 * `push`, the stream that tells open pages when one changed.
 *
 * The script is added only to pages that rendered a live region; others stay
 * script-free. Throws when two regions share a name.
 *
 * @experimental
 * @param regions Every live region the app uses, from defineLive().
 * @param options `relay`: how pushed regions' changes reach pages connected to other server processes.
 * @example
 * ```ts
 * createApp({ plugins: [live([tables, orders])] });
 * ```
 */
export function live(regions: readonly Live[], options: LiveOptions = {}): Plugin {
  const byName = new Map<string, Live>();
  for (const r of regions) {
    if (byName.has(r.name)) throw new Error(`live(): two regions are named "${r.name}".`);
    byName.set(r.name, r);
  }
  const given = options.relay;
  if (given !== undefined && (typeof given?.publish !== 'function' || typeof given?.subscribe !== 'function')) throw new Error('live(): relay must have publish() and subscribe().');
  const pushed = regions.filter((r) => r.push);
  const relay = pushed.length === 0 ? null : (given ?? processRelay());
  if (relay) for (const r of pushed) relays.set(r, (relays.get(r) ?? new Set()).add(relay));

  // The pages connected to this process, and the relay subscription that
  // feeds them, held only while there are any.
  const streams = new Set<Stream>();
  const perClient = new Map<string, number>();
  let unsubscribe: (() => void) | null = null;
  const deliver = (change: string) => {
    const name = change.split('?', 1)[0]!;
    const whole = change === name;
    for (const stream of streams) {
      for (const key of (whole ? stream.byName.get(name) : stream.byChange.get(change)) ?? []) stream.send(`event: changed\ndata: ${key}\n\n`);
    }
  };

  return definePlugin({
    name: 'live',
    setup(api) {
      if (relay && !given) api.memoryState('live region changes (a pushed region reaches only pages on the server that changed it)', 'live([...], { relay: postgresRelay({ url }) }) from @pexis/data/postgres');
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
        return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', ...FRAGMENT_HEADERS } });
      });
      if (relay) {
        api.route('GET', LIVE_EVENTS_PATH, (ctx) => {
          // The keys the page asks for, each a region of this app that is pushed.
          const asked = ctx.url.searchParams.getAll('r');
          const byChange = new Map<string, string[]>();
          const named = new Map<string, string[]>();
          for (const key of asked.slice(0, MAX_KEYS)) {
            // A line break would end the event the key is sent back in.
            if (key.length > MAX_KEY_LENGTH || /[\r\n]/.test(key)) continue;
            const at = key.indexOf('?');
            const name = at === -1 ? key : key.slice(0, at);
            if (!byName.get(name)?.push) continue;
            const change = changeKey(name, new URLSearchParams(at === -1 ? '' : key.slice(at + 1)));
            byChange.set(change, [...(byChange.get(change) ?? []), key]);
            named.set(name, [...(named.get(name) ?? []), key]);
          }
          const client = ctx.clientAddress ?? '';
          const held = perClient.get(client) ?? 0;
          if (byChange.size === 0 || streams.size >= MAX_STREAMS || held >= MAX_STREAMS_PER_CLIENT) return new Response(null, { status: 204, headers: FRAGMENT_HEADERS });
          const encoder = new TextEncoder();
          let ping: ReturnType<typeof setInterval> | undefined;
          let end: ReturnType<typeof setTimeout> | undefined;
          let stream: Stream | null = null;
          const stop = () => {
            if (!stream) return;
            streams.delete(stream);
            stream = null;
            clearInterval(ping);
            clearTimeout(end);
            const left = (perClient.get(client) ?? 1) - 1;
            if (left > 0) perClient.set(client, left);
            else perClient.delete(client);
            if (streams.size === 0 && unsubscribe) {
              unsubscribe();
              unsubscribe = null;
            }
          };
          const body = new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (text: string) => {
                try {
                  controller.enqueue(encoder.encode(text));
                } catch {
                  stop();
                }
              };
              stream = { byChange, byName: named, send };
              streams.add(stream);
              perClient.set(client, held + 1);
              unsubscribe ??= relay.subscribe(deliver);
              send(': live\n\n');
              ping = setInterval(() => send(': \n\n'), PING_MS);
              end = setTimeout(() => {
                stop();
                try {
                  controller.close();
                } catch {}
              }, STREAM_MS);
            },
            cancel: stop,
          });
          return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', ...FRAGMENT_HEADERS, 'cache-control': 'no-store, no-transform' } });
        });
      }
      api.bodyEnd((ctx) => (usedOn.has(ctx) ? raw(`<script type="module" src="${LIVE_SCRIPT_PATH}?v=${SCRIPT_VERSION}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}
