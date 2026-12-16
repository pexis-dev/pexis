// Links whose one-time token is in the fragment (#token=...), as verify,
// reset and invite emails often send them so the token never reaches a server
// log, a proxy or a Referer header (PEX-150). The page cannot read a fragment
// on the server, so a small script moves the token into a people-only form,
// takes it out of the address bar and history, and sends the form.

import { ActionForm, definePlugin, escapeHtml, getContext, html, raw, renderToString, type Action, type Child, type Context, type Markup, type Plugin } from '@pexis/core';
import { sourceVersion, versionedScriptHeaders } from './version.js';

const PATH = '/pexis/fragment-token.js';
const usedOn = new WeakSet<Context>();

/** Runs in the browser, as the script's whole source. */
function sendFragmentTokens(doc: Document): void {
  for (const box of doc.querySelectorAll<HTMLElement>('[data-fragment-token]')) {
    const name = box.dataset.fragmentToken ?? '';
    const params = new URLSearchParams(location.hash.slice(1));
    const value = params.get(name);
    const form = box.querySelector('form');
    const input = form?.elements.namedItem(name);
    if (!value || !form || !(input instanceof HTMLInputElement)) continue;
    // Out of the address bar and the history entry before the form goes.
    params.delete(name);
    const rest = params.toString();
    history.replaceState(history.state, '', location.pathname + location.search + (rest ? `#${rest}` : ''));
    input.value = value;
    box.querySelector('[data-fragment-message]')?.setAttribute('hidden', '');
    form.requestSubmit();
  }
}

const SCRIPT = `(${sendFragmentTokens.toString()})(document);\n`;
const VERSION = sourceVersion(SCRIPT);

/**
 * Sends a token from the page address's fragment (`#token=…`) to a
 * people-only action, then takes it out of the address bar and history.
 * `field` names a hidden text field of the action (`hidden: true`); the
 * action checks the token and sends the person on with `redirect`. The
 * children are shown when the token cannot be sent: with JavaScript off, or
 * when the address has none. Needs `fragmentTokens()` in the app's plugins.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param props The action, the field that takes the token, and the message.
 * @example
 * ```tsx
 * <FragmentToken action={verifyEmail} field="token">
 *   <p>This link finishes in your browser, so its code never reaches our logs. Turn on JavaScript and open it again.</p>
 * </FragmentToken>
 * ```
 */
export function FragmentToken(props: {
  /** The people-only action that checks the token. */
  action: Action;
  /** The action's hidden text field that takes the token, and the name in the fragment. */
  field: string;
  /** Shown when the token cannot be sent. */
  children?: Child;
}): Markup {
  const { action, field } = props;
  const f = Object.hasOwn(action.input, field) ? action.input[field] : undefined;
  if (!f || f.kind !== 'text' || f.hidden !== true) {
    throw new Error(`<FragmentToken field="${field}">: action "${action.name}" needs a hidden text field named "${field}" (field.text({ label, hidden: true })) to take the token.`);
  }
  if (action.agents !== false || action.risk === 'read') {
    throw new Error(`<FragmentToken>: action "${action.name}" must be a people-only write action (agents: false, risk write or irreversible), so the token is posted, never put in an address or handed to agents.`);
  }
  const ctx = getContext();
  usedOn.add(ctx);
  const message = html`${props.children ?? html`<p>This link finishes in your browser. Turn on JavaScript and open it again.</p>`}`;
  return renderToString(ActionForm({ action, values: { [field]: '' } })).then((form) => raw(`<div data-fragment-token="${escapeHtml(field)}"><div data-fragment-message>${message.value}</div><div hidden>${form}</div></div>`));
}

/**
 * Serves the small script `<FragmentToken>` needs, only on pages that use it.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @example
 * ```ts
 * import { fragmentTokens } from '@pexis/client/plugin';
 * createApp({ plugins: [fragmentTokens()] });
 * ```
 */
export function fragmentTokens(): Plugin {
  return definePlugin({
    name: 'fragment-tokens',
    setup(api) {
      api.route('GET', PATH, (ctx) => new Response(SCRIPT, { headers: versionedScriptHeaders(ctx.url, VERSION) }));
      api.bodyEnd((ctx: Context) => (usedOn.has(ctx) ? raw(`<script type="module" src="${PATH}?v=${VERSION}" nonce="${escapeHtml(ctx.nonce)}"></script>`) : null));
    },
  });
}
