// Opt-in Pexis plugins. agentTools() loads this library on every page, so
// in-page agents get the page's actions as window.pexis and through WebMCP
// where the browser supports it, with approval in an in-page dialog.
//
// Opt-in because it is JavaScript on every page, and Pexis is HTML first:
// agents that read the px- attributes need no script at all. This file needs
// @pexis/core (an optional peer, present in every Pexis app); the browser
// library itself, @pexis/client's main entry, still has no dependencies.
//
// Node and Bun serve the library from the installed package. Workers cannot
// read files, so `pexis build --target cloudflare` puts it in the static
// assets at the same address.

import { definePlugin, escapeHtml, hasInPlaceForms, raw, type Context, type Plugin } from '@pexis/core';
import { updateInPlace } from './in-place.js';

/**
 * The address agentTools() serves the browser library from.
 *
 * @category plugins
 */
export const CLIENT_PATH = '/pexis/client.js';
/**
 * The address of the small script agentTools() adds to every page, which calls exposeTools().
 *
 * @category plugins
 */
export const ENTRY_PATH = '/pexis/agent-tools.js';
/**
 * The address of the script inPlace() adds to pages with in-place forms.
 *
 * @category plugins
 * @experimental
 */
export const IN_PLACE_PATH = '/pexis/in-place.js';

// The page's script: a file, not inline, so it needs no change to the
// Content Security Policy. Its nonce attribute lets the approval dialog find
// the page's nonce for its own styles.
const ENTRY = `import { exposeTools } from '${CLIENT_PATH}';\nexposeTools();\n`;

const scriptHeaders = { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' };

let source: Promise<string | null> | undefined;

/** The built library, read once. Null where files cannot be read (Workers). */
function clientSource(): Promise<string | null> {
  source ??= (async () => {
    try {
      // A computed name, so bundlers for Workers leave it alone and it simply fails there.
      const fs = (await import(String('node:fs/promises'))) as { readFile(file: URL, encoding: 'utf8'): Promise<string> };
      return await fs.readFile(new URL('./index.js', import.meta.url), 'utf8');
    } catch {
      return null;
    }
  })();
  return source;
}

/**
 * Loads @pexis/client on every page, for in-page agents.
 *
 * Each page gets one module script, from the site itself, that calls
 * exposeTools(): the page's actions become window.pexis and, where the
 * browser supports it, WebMCP tools, with approval in an in-page dialog.
 * Off unless you add it, because it puts JavaScript on every page.
 *
 * @example
 * ```ts
 * import { agentTools } from '@pexis/client/plugin';
 * createApp({ plugins: [agentTools()] });
 * ```
 */
export function agentTools(): Plugin {
  return definePlugin({
    name: 'agent-tools',
    setup(api) {
      api.route('GET', ENTRY_PATH, () => new Response(ENTRY, { headers: scriptHeaders }));
      api.route('GET', CLIENT_PATH, async () => {
        const code = await clientSource();
        if (code === null) {
          return new Response('The browser library is not available here. On Cloudflare, build with pexis build --target cloudflare, which adds it to the static assets.', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        return new Response(code, { headers: scriptHeaders });
      });
      api.bodyEnd((ctx: Context) => (ctx.route.kind === 'page' ? raw(`<script type="module" src="${ENTRY_PATH}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}

// The function's own source, so the script is a small file of its own (no
// tool reader, no dialog) that works on every host, Workers included.
const IN_PLACE = `(${updateInPlace.toString()})(document);\n`;

/**
 * Updates in place: on pages with an <ActionForm target>, loads a small
 * script that sends those forms with fetch and swaps the server's HTML
 * fragment into their region. Pages without one stay script-free.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @example
 * ```ts
 * import { inPlace } from '@pexis/client/plugin';
 * createApp({ plugins: [inPlace()] });
 * ```
 */
export function inPlace(): Plugin {
  return definePlugin({
    name: 'in-place',
    setup(api) {
      api.route('GET', IN_PLACE_PATH, () => new Response(IN_PLACE, { headers: scriptHeaders }));
      api.bodyEnd((ctx: Context) => (hasInPlaceForms(ctx) ? raw(`<script type="module" src="${IN_PLACE_PATH}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}
