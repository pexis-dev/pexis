import { renderForm, type FormOptions, type FormState } from './form.js';
import type { Markup } from './html.js';
import { jsx, type Child } from './jsx-runtime.js';
import type { StyleSheet } from './styles.js';
import type { Action } from './registry.js';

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
}

/** The action as an accessible form that people can fill in and agents can call. */
export function ActionForm(props: ActionFormProps): Markup {
  const state: FormState = {};
  if (props.values) state.values = props.values;
  if (props.errors) state.errors = props.errors;
  const options: FormOptions = {};
  if (props.url) options.url = props.url;
  if (props.idPrefix) options.idPrefix = props.idPrefix;
  return renderForm(props.action, state, options);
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
