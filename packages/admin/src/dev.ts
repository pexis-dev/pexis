// Development-only wrapper: serves the dev toolbar's modules and injects the
// toolbar into HTML pages. Node only (it reads built files from disk).

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export type FetchHandler = (request: Request) => Response | Promise<Response>;

export interface DevToolbarOptions {
  /** Default: on unless NODE_ENV is "production". */
  enabled?: boolean;
  /** Linked from the toolbar. Default /pexis/admin; null for no link. */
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
    [`${PREFIX}client.js`, fileURLToPath(import.meta.resolve('@pexis/client'))],
    [`${PREFIX}checks/engine.js`, join(checksDir, 'engine.js')],
    [`${PREFIX}checks/rules.js`, join(checksDir, 'rules.js')],
    [`${PREFIX}checks/dom.js`, join(checksDir, 'dom.js')],
    [`${PREFIX}checks/types.js`, join(checksDir, 'types.js')],
  ]);
}

const IMPORT_MAP = JSON.stringify({
  imports: {
    '@pexis/client': `${PREFIX}client.js`,
    '@pexis/checks/engine': `${PREFIX}checks/engine.js`,
  },
});

function escapeAttr(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

export function injectToolbar(body: string, adminPath: string | null): string {
  if (body.includes('data-pexis-toolbar')) return body;
  const importMap = `<script type="importmap">${IMPORT_MAP}</script>`;
  const script = `<script type="module" src="${PREFIX}toolbar-entry.js" data-pexis-toolbar${adminPath ? ` data-admin="${escapeAttr(adminPath)}"` : ''}></script>`;
  // The import map must come before any module script, so it goes first in <head>.
  let out = /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (m) => `${m}\n${importMap}`) : `${importMap}\n${body}`;
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>/i, `${script}\n</body>`) : `${out}\n${script}`;
  return out;
}

export function withDevToolbar(handler: FetchHandler, options: DevToolbarOptions = {}): FetchHandler {
  const enabled = options.enabled ?? process.env.NODE_ENV !== 'production';
  if (!enabled) return handler;
  const adminPath = options.adminPath === undefined ? '/pexis/admin' : options.adminPath;
  const files = moduleFiles();

  return async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith(PREFIX)) {
      const file = request.method === 'GET' ? files.get(pathname) : undefined;
      if (!file) return new Response('Not found', { status: 404 });
      return new Response(await readFile(file, 'utf8'), {
        headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    const response = await handler(request);
    const type = response.headers.get('content-type') ?? '';
    const skip =
      request.method !== 'GET' ||
      response.status !== 200 ||
      !type.includes('text/html') ||
      // The toolbar's own fetch of the page, and pages that opt out of indexing
      // (such as the admin), get no toolbar.
      request.headers.get('x-pexis-devtools') === 'off' ||
      /noindex/i.test(response.headers.get('x-robots-tag') ?? '');
    if (skip) return response;

    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(injectToolbar(await response.text(), adminPath), { status: response.status, headers });
  };
}
