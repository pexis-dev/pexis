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
import { sourceVersion, versionedScriptHeaders } from './version.js';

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
// the page's nonce for its own styles. It imports the library at an address
// that changes with it, so an upgrade reaches browsers on their next page.
async function entry(): Promise<string> {
  const code = await clientSource();
  const from = code === null ? CLIENT_PATH : `${CLIENT_PATH}?v=${sourceVersion(code)}`;
  return `import { exposeTools } from '${from}';\nexposeTools();\n`;
}
let entryVersion: Promise<string> | undefined;
const versionOfEntry = (): Promise<string> => (entryVersion ??= entry().then(sourceVersion));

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
      // Read at setup, so pages name the versioned address as soon as it is
      // known; until then the plain one, which is never kept (no-cache).
      let entryUrl = ENTRY_PATH;
      void versionOfEntry().then((v) => (entryUrl = `${ENTRY_PATH}?v=${v}`));
      api.route('GET', ENTRY_PATH, async (ctx) => new Response(await entry(), { headers: versionedScriptHeaders(ctx.url, await versionOfEntry()) }));
      api.route('GET', CLIENT_PATH, async (ctx) => {
        const code = await clientSource();
        if (code === null) {
          return new Response('The browser library is not available here. On Cloudflare, build with pexis build --target cloudflare, which adds it to the static assets.', {
            status: 404,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        return new Response(code, { headers: versionedScriptHeaders(ctx.url, sourceVersion(code)) });
      });
      api.bodyEnd((ctx: Context) => (ctx.route.kind === 'page' ? raw(`<script type="module" src="${entryUrl}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}

// The function's own source, so the script is a small file of its own (no
// tool reader, no dialog) that works on every host, Workers included.
const IN_PLACE = `(${updateInPlace.toString()})(document);\n`;
const IN_PLACE_VERSION = sourceVersion(IN_PLACE);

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
      api.route('GET', IN_PLACE_PATH, (ctx) => new Response(IN_PLACE, { headers: versionedScriptHeaders(ctx.url, IN_PLACE_VERSION) }));
      api.bodyEnd((ctx: Context) => (hasInPlaceForms(ctx) ? raw(`<script type="module" src="${IN_PLACE_PATH}?v=${IN_PLACE_VERSION}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}
export { FragmentToken, fragmentTokens } from './fragment-token.js';
