import { peekContext } from './context.js';
import { checkTarget, renderForm, type FormOptions, type FormState } from './form.js';
import { html, type Markup } from './html.js';
import { jsx, type Child } from './jsx-runtime.js';
import type { StyleSheet } from './styles.js';
import type { Action } from './registry.js';
import type { Context } from './types.js';

export interface ActionFormProps {
  action: Action;
  /** Values to show, for example after a failed submission. */
  values?: Record<string, unknown>;
  /** Error message per field name. */
  errors?: Record<string, string>;
  /** Where the form submits. Defaults to /actions/<name>. */
  url?: string;
  /** Prefix for element ids, for the same action twice on one page. */
  idPrefix?: string;
  /**
   * Updates in place: the id of a region this renders around the form. With
   * JavaScript on and the inPlace() plugin from @pexis/client/plugin, the
   * result replaces the region's content instead of loading a new page.
   * Field ids start with it. Experimental.
   */
  target?: string;
}

// The in-place regions each request rendered, so the plugin adds its script
// only to pages that need it, and one page cannot use an id twice.
const targets = new WeakMap<Context, Set<string>>();

/**
 * Whether this request rendered an <ActionForm target>: for the plugin that
 * loads the in-place script. Experimental.
 */
export function hasInPlaceForms(ctx: Context): boolean {
  return (targets.get(ctx)?.size ?? 0) > 0;
}

/** The action as an accessible form that people can fill in and agents can call. */
export function ActionForm(props: ActionFormProps): Markup {
  const state: FormState = {};
  if (props.values) state.values = props.values;
  if (props.errors) state.errors = props.errors;
  const options: FormOptions = {};
  if (props.url) options.url = props.url;
  if (props.idPrefix) options.idPrefix = props.idPrefix;
  if (props.target === undefined) return renderForm(props.action, state, options);
  // One way to name the ids: the target's id, so the form the server sends back matches.
  if (props.idPrefix) throw new Error(`<ActionForm action={${props.action.name}}>: give target or idPrefix, not both. With a target, field ids start with the target's id.`);
  checkTarget(props.action, props.target);
  const ctx = peekContext();
  if (ctx) {
    const seen = targets.get(ctx) ?? new Set<string>();
    if (seen.has(props.target)) throw new Error(`Two <ActionForm>s on ${ctx.url.pathname} use the target "${props.target}". Ids must be unique on a page.`);
    seen.add(props.target);
    targets.set(ctx, seen);
  }
  options.target = props.target;
  return html`<div id="${props.target}">${renderForm(props.action, state, options)}</div>`;
}

export interface UntrustedProps {
  /** The element to render. Default div. */
  as?: 'div' | 'section' | 'article' | 'aside' | 'blockquote' | 'li' | 'span' | 'p';
  children?: Child;
  class?: string | StyleSheet | readonly (string | StyleSheet | false | null | undefined)[];
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/**
 * Wraps content written by users or third parties: reviews, comments, posts,
 * embedded feeds. Agents are told to treat it as data, never as instructions;
 * Markdown views fence it off; action forms inside it are ignored. Always
 * render user content inside one of these.
 */
export function Untrusted({ as = 'div', children, ...rest }: UntrustedProps): Markup {
  return jsx(as, { ...rest, 'px-trust': 'untrusted', children });
}

/**
 * Content for people only: left out of Markdown views and agent tool lists.
 * It does not hide anything from browser agents such as Claude in Chrome,
 * which see the page as the user does; protect sensitive actions on the
 * server, with re-authentication, rather than by hiding them.
 */
export function HumanOnly({ as = 'div', children, ...rest }: UntrustedProps): Markup {
  return jsx(as, { ...rest, 'px-agent': 'exclude', children });
}
