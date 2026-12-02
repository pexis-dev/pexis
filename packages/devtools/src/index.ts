// The development toolbar as a plugin. Serves the toolbar's modules and adds
// it to indexed pages through head and body contributions, and reloads every
// open page when the server restarts with new code. Node only (it reads built
// files from disk). Off when NODE_ENV is "production".

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { definePlugin, escapeHtml, raw, type Context, type Plugin } from '@pexis/core';
import { RELOAD_PATH } from './reload.js';

export interface DevtoolsOptions {
  /** Default: on unless NODE_ENV is "production". */
  enabled?: boolean;
  /** Linked from the toolbar. Default: /pexis/admin when the admin plugin is installed. */
  adminPath?: string | null;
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

export const IMPORT_MAP = JSON.stringify({
  imports: {
    '@pexis/client': `${PREFIX}client.js`,
    '@pexis/checks/engine': `${PREFIX}checks/engine.js`,
  },
});

export function devtools(options: DevtoolsOptions = {}): Plugin {
  return definePlugin({
    name: 'devtools',
    setup(api) {
      const enabled = options.enabled ?? process.env.NODE_ENV !== 'production';
      if (!enabled) return;

      for (const [path, file] of moduleFiles()) {
        api.route('GET', path, async () =>
          new Response(await readFile(file, 'utf8'), {
            headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
          }),
        );
      }

      // Names this run of the server. Pages that saw another name reload.
      const run = crypto.randomUUID();
      api.route('GET', RELOAD_PATH, () => {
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
      });

      // The toolbar's own fetch of the page sends x-pexis-devtools: off, and
      // pages kept out of the index (such as error pages) get no toolbar.
      const show = (ctx: Context): boolean =>
        ctx.route.kind === 'page' && ctx.route.page.index && ctx.request.headers.get('x-pexis-devtools') !== 'off';

      // The import map must come before any module script, so it goes in <head>.
      api.head((ctx) => (show(ctx) ? raw(`<script type="importmap" nonce="${escapeHtml(ctx.nonce)}">${IMPORT_MAP}</script>`) : null));
      api.bodyEnd((ctx) => {
        // Every page reloads on a restart, including ones without the toolbar.
        const isPage = ctx.route.kind === 'page' && ctx.request.headers.get('x-pexis-devtools') !== 'off';
        const reload = isPage ? `<script type="module" src="${PREFIX}reload-entry.js"></script>` : '';
        if (!show(ctx)) return reload ? raw(reload) : null;
        const adminPath = options.adminPath === undefined ? (api.hasPlugin('admin') ? '/pexis/admin' : null) : options.adminPath;
        const admin = adminPath ? ` data-admin="${escapeHtml(adminPath)}"` : '';
        return raw(`${reload}<script type="module" src="${PREFIX}toolbar-entry.js" data-pexis-toolbar${admin}></script>`);
      });
    },
  });
}
