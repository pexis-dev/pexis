import { renderForm, type FormOptions, type FormState } from './form.js';
import type { Markup } from './html.js';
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
