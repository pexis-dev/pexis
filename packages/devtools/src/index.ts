// The development toolbar, wrapped around an app by the development server.
// `pexis dev` (and the demo's dev server) calls withDevtools(app), so an app
// never imports this package: it is a dev dependency, and a production install
// leaves it out. The wrapper serves the toolbar's modules, adds the toolbar to
// indexed pages as they stream out, and reloads every open page when the
// server restarts with new code. Node or Bun only (it reads built files from
// disk). Does nothing when NODE_ENV is "production".

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { escapeHtml } from '@pexis/core';
import { RELOAD_PATH } from './reload.js';

/**
 * Settings for `withDevtools`.
 *
 * @category plugins
 */
export interface DevtoolsOptions {
  /** Linked from the toolbar. Default: /pexis/admin when the app answers there. */
  adminPath?: string | null;
}

/**
 * What withDevtools needs from an app, and gives back: the shape serve() takes.
 *
 * @category plugins
 */
export interface DevtoolsApp {
  /** Answers a request, with the client's address from the adapter. */
  fetch(request: Request, connection?: { clientAddress?: string }): Response | Promise<Response>;
  /** The app's settings; only the origin is read. */
  config: {
    /** The app's public origin, such as `http://localhost:3000`. */
    origin: string;
  };
  /** Whether the app answers this request's path, so a server can pass other paths on. */
  matches(request: Request): boolean;
}

const PREFIX = '/pexis/dev/';

// A fixed list of files, so a request can never read anything else from disk.
function moduleFiles(): Map<string, string> {
  const checksDir = dirname(fileURLToPath(import.meta.resolve('@pexis/checks')));
  const here = dirname(fileURLToPath(import.meta.url));
  return new Map([
    [`${PREFIX}toolbar-entry.js`, join(here, 'toolbar-entry.js')],
    [`${PREFIX}toolbar.js`, join(here, 'toolbar.js')],
    [`${PREFIX}reload-entry.js`, join(here, 'reload-entry.js')],
    [`${PREFIX}reload.js`, join(here, 'reload.js')],
    [`${PREFIX}client.js`, fileURLToPath(import.meta.resolve('@pexis/client'))],
    [`${PREFIX}checks/engine.js`, join(checksDir, 'engine.js')],
    [`${PREFIX}checks/rules.js`, join(checksDir, 'rules.js')],
    [`${PREFIX}checks/dom.js`, join(checksDir, 'dom.js')],
    [`${PREFIX}checks/types.js`, join(checksDir, 'types.js')],
  ]);
}

/**
 * The import map, as JSON text, that the toolbar adds to each indexed page so
 * the toolbar's modules can import `@pexis/client` and `@pexis/checks/engine`
 * from the development server.
 *
 * @category plugins
 */
export const IMPORT_MAP = JSON.stringify({
  imports: {
    '@pexis/client': `${PREFIX}client.js`,
    '@pexis/checks/engine': `${PREFIX}checks/engine.js`,
  },
});

/** The stream of "this server run" events that tells open pages to reload. */
function reloadStream(run: string): Response {
  const encoder = new TextEncoder();
  let ping: ReturnType<typeof setInterval> | undefined;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(`retry: 500\n\nevent: boot\ndata: ${run}\n\n`));
      // A comment now and then keeps idle connections from being closed.
      ping = setInterval(() => controller.enqueue(encoder.encode(': ping\n\n')), 15_000);
    },
    cancel() {
      clearInterval(ping);
    },
  });
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' } });
}

/**
 * Puts `head` just before </head> and `body` just before </body> of a streamed
 * document, holding back only a few characters in case a tag is split between
 * chunks. Without a </body>, the scripts go at the end.
 */
function insertInto(stream: ReadableStream<Uint8Array>, head: string, body: string): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  const marks: [string, string][] = [['</head>', head], ['</body>', body]].filter(([, text]) => text) as [string, string][];
  let pending = '';
  const HOLD = 7; // the length of </head> and </body>
  return stream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        pending += decoder.decode(chunk, { stream: true });
        while (marks.length > 0) {
          const at = pending.toLowerCase().indexOf(marks[0]![0]);
          if (at === -1) break;
          controller.enqueue(encoder.encode(pending.slice(0, at) + marks[0]![1]));
          pending = pending.slice(at);
          marks.shift();
        }
        const keep = marks.length > 0 ? HOLD : 0;
        if (pending.length > keep) {
          controller.enqueue(encoder.encode(pending.slice(0, pending.length - keep)));
          pending = pending.slice(pending.length - keep);
        }
      },
      flush(controller) {
        pending += decoder.decode();
        controller.enqueue(encoder.encode(pending + marks.map(([, text]) => text).join('')));
      },
    }),
  );
}

/**
 * The app with the dev toolbar and reload on save. Development servers call
 * this; apps do not. In production it returns the app unchanged.
 *
 * Every open page reloads when the server restarts with new code. Pages that
 * are indexed also get the toolbar, which runs the checks in the browser;
 * pages marked noindex, such as error pages, only reload. Node or Bun only.
 *
 * @category plugins
 * @param app The app from `createApp()`.
 * @param options Where the toolbar links to the admin. Default: `{}`.
 * @returns A copy of the app that also serves the toolbar's files and the reload stream.
 * @example
 * ```ts
 * import { serve } from '@pexis/node';
 * import { withDevtools } from '@pexis/devtools';
 * import app from './app.js';
 *
 * serve(withDevtools(app), { port: 3000 });
 * ```
 */
export function withDevtools<A extends DevtoolsApp>(app: A, options: DevtoolsOptions = {}): A {
  if (process.env.NODE_ENV === 'production') return app;
  const files = moduleFiles();
  // Names this run of the server. Pages that saw another name reload.
  const run = crypto.randomUUID();
  const origin = new URL(app.config.origin).origin;
  const adminPath = options.adminPath === undefined ? (app.matches(new Request(`${origin}/pexis/admin`)) ? '/pexis/admin' : null) : options.adminPath;
  const ours = (pathname: string) => pathname === RELOAD_PATH || files.has(pathname);

  async function fetch(request: Request, connection?: { clientAddress?: string }): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === RELOAD_PATH) return reloadStream(run);
    const file = request.method === 'GET' ? files.get(url.pathname) : undefined;
    if (file) {
      return new Response(await readFile(file, 'utf8'), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
    }
    const response = await app.fetch(request, connection);
    // Pages only: not actions, built-in routes, in-place fragments, or the
    // toolbar's own fetch of the page (x-pexis-devtools: off).
    const page =
      request.method === 'GET' &&
      response.body !== null &&
      (response.headers.get('content-type') ?? '').startsWith('text/html') &&
      !url.pathname.startsWith('/actions/') &&
      !url.pathname.startsWith('/pexis/') &&
      !request.headers.has('px-target') &&
      request.headers.get('x-pexis-devtools') !== 'off';
    if (!page) return response;
    // Pages kept out of the index, such as error pages, reload but get no toolbar.
    const indexed = !(response.headers.get('x-robots-tag') ?? '').includes('noindex');
    // The page's own nonce, so the import map passes its Content Security Policy.
    const nonce = /'nonce-([^']+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];
    const nonceAttr = nonce ? ` nonce="${escapeHtml(nonce)}"` : '';
    const admin = adminPath ? ` data-admin="${escapeHtml(adminPath)}"` : '';
    // The import map must come before any module script, so it goes in <head>.
    const head = indexed ? `<script type="importmap"${nonceAttr}>${IMPORT_MAP}</script>\n` : '';
    const body =
      `<script type="module" src="${PREFIX}reload-entry.js"></script>` +
      (indexed ? `<script type="module" src="${PREFIX}toolbar-entry.js" data-pexis-toolbar${admin}></script>` : '') +
      '\n';
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(insertInto(response.body!, head, body), { status: response.status, statusText: response.statusText, headers });
  }

  return Object.freeze({
    ...app,
    fetch,
    matches: (request: Request) => ours(new URL(request.url).pathname) || app.matches(request),
  });
}
