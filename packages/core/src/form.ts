import { html, raw, type SafeHtml } from './html.js';
import type { Action } from './registry.js';
import { defaultOf, isRequired, listBounds, optionsOf, type Field, type ListField } from './schema.js';

/**
 * What a form shows besides its fields: the values sent and the errors, after a failed submission.
 *
 * @category plugins
 */
export interface FormState {
  /** Values to show, for example after a failed submission. */
  values?: Record<string, unknown>;
  /** Error message per field name. */
  errors?: Record<string, string>;
}

/**
 * Where a form rendered with renderForm() submits, and how its ids are made.
 *
 * @category plugins
 */
export interface FormOptions {
  /** Where the form submits. Defaults to /actions/<name>. */
  url?: string;
  /** Prefix for element ids, so the same action can appear twice on a page. */
  idPrefix?: string;
  /**
   * The id of the element around the form that its result replaces with
   * JavaScript on (px-target). Field ids then start with it, unless idPrefix
   * is given.
   *
   * @experimental
   */
  target?: string;
  /**
   * The ids of other regions the same reply updates with JavaScript on
   * (px-also), such as a count in the site's header. Needs target.
   *
   * @experimental
   */
  also?: readonly string[];
  /**
   * The submit button's text, such as "Search again", instead of the
   * action's title. The form's name, and the tool agents see, keep the title.
   *
   * @experimental
   */
  submitLabel?: string;
}

/** What a px-target value must look like: an id that is safe to send as a header. */
export const TARGET_ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** Throws when also cannot name other regions for a form with this target. */
export function checkAlso(action: Action, target: string | undefined, also: readonly string[]): void {
  if (target === undefined) throw new Error(`"${action.name}" names other regions to update (also) without a target. Give it the id of the <Region> around the form as target.`);
  if (also.length > 8) throw new Error(`"${action.name}" names ${also.length} other regions to update (also); 8 at most.`);
  for (const id of also) {
    if (!TARGET_ID.test(id)) throw new Error(`The region "${id}" in also for "${action.name}" must start with a letter and use only letters, digits, hyphens and underscores (64 characters at most).`);
    if (id === target) throw new Error(`"${action.name}" names its own target "${id}" in also; also is for other regions.`);
  }
}

/** Throws when target cannot name an in-place region for this action. */
export function checkTarget(action: Action, target: string): void {
  if (!TARGET_ID.test(target)) {
    throw new Error(`The target "${target}" for "${action.name}" must start with a letter and use only letters, digits, hyphens and underscores (64 characters at most).`);
  }
  if (action.agents === false) {
    // Staff actions and approval decisions need a real navigation (Fetch
    // Metadata), which a fetch is not, so in place they would always refuse.
    throw new Error(`"${action.name}" is for people only (agents: false), and people-only actions are sent as a full page. Leave out target.`);
  }
}

function attr(name: string, value: string | number | undefined): SafeHtml | '' {
  return value === undefined ? '' : html` ${raw(name)}="${value}"`;
}

function flag(name: string, on: boolean): SafeHtml | '' {
  return on ? raw(` ${name}`) : '';
}

function inputType(f: Field): string {
  if (f.kind === 'text') return f.format ?? 'text';
  if (f.kind === 'integer' || f.kind === 'number') return 'number';
  if (f.kind === 'date') return 'date';
  return 'checkbox';
}

function control(name: string, f: Field, id: string, describedBy: string, value: unknown, invalid: boolean): SafeHtml {
  const common = html` id="${id}" name="${name}"${attr('px-description', f.description)}${attr('px-default', defaultOf(f))}${describedBy ? html` aria-describedby="${describedBy}"` : ''}${flag('aria-invalid="true"', invalid)}${flag('required', isRequired(f))}`;
  const text = value === undefined || value === null ? '' : String(value);

  switch (f.kind) {
    case 'text':
      // A secret is never written back into the page, whatever was sent.
      if (f.secret) return html`<input type="password"${common}${attr('minlength', f.min)}${attr('maxlength', f.max)}${attr('autocomplete', f.autocomplete ?? 'off')} value="">`;
      if (f.multiline) {
        return html`<textarea${common}${attr('minlength', f.min)}${attr('maxlength', f.max)}${attr('autocomplete', f.autocomplete)}${attr('placeholder', f.placeholder)}>${text}</textarea>`;
      }
      return html`<input type="${inputType(f)}"${common}${attr('minlength', f.min)}${attr('maxlength', f.max)}${attr('pattern', f.pattern)}${attr('autocomplete', f.autocomplete)}${attr('placeholder', f.placeholder)} value="${text}">`;
    case 'integer':
      // No step attribute: the HTML default step of 1 means whole numbers only.
      return html`<input type="number" inputmode="numeric"${common}${attr('min', f.min)}${attr('max', f.max)}${attr('placeholder', f.placeholder)} value="${text}">`;
    case 'number':
      return html`<input type="number" step="any" inputmode="decimal"${common}${attr('min', f.min)}${attr('max', f.max)}${attr('placeholder', f.placeholder)} value="${text}">`;
    case 'date':
      return html`<input type="date"${common}${attr('min', f.min)}${attr('max', f.max)} value="${text}">`;
    case 'choice': {
      const options = optionsOf(f);
      // A required choice already made has nothing to go back to: a blank
      // first option would only be a way to send the form with an error.
      const blank = isRequired(f) && options.some((o) => o.value === text) ? '' : html`<option value="">${f.emptyLabel ?? 'Choose…'}</option>`;
      return html`<select${common}>${blank}${options.map(
        (o) => html`<option value="${o.value}"${flag('selected', o.value === text)}>${o.label}</option>`,
      )}</select>`;
    }
    case 'choices': {
      // One checkbox per option, each with its own label; the fieldset's legend names the group.
      const checked = Array.isArray(value) ? value.map(String) : typeof value === 'string' ? [value] : [];
      return html`${optionsOf(f).map(
        (o, i) => html`<div class="px-choice"><input type="checkbox" id="${id}-${i}" name="${name}" value="${o.value}"${attr('px-description', f.description)}${flag('aria-invalid="true"', invalid)}${flag('checked', checked.includes(o.value))}> <label for="${id}-${i}">${o.label}</label></div>`,
      )}`;
    }
    case 'boolean':
      return html`<input type="checkbox" value="on"${common}${flag('checked', value === true || value === 'on')}>`;
    // Never refilled: browsers do not let a page choose a file for someone.
    case 'file':
      return html`<input type="file"${common}${flag('multiple', f.maxCount !== undefined)} accept="${f.accept.join(',')}">`;
    case 'custom':
      return f.fieldKind.control(f, { id, name, value, required: isRequired(f), invalid, attributes: common });
    // fieldBlock renders lists as a whole.
    case 'list':
      throw new Error('A list field is rendered by listBlock.');
  }
}

/**
 * One field with its label, hint and error. `name` is the control's name as
 * the form sends it, which for a field in a list's row is `lines.0.quantity`.
 */
function fieldBlock(name: string, f: Field, id: string, value: unknown, error: string | undefined): SafeHtml {
  const hintId = f.description ? `${id}-hint` : '';
  const errorId = error ? `${id}-error` : '';
  const describedBy = [hintId, errorId].filter(Boolean).join(' ');
  // A field with a default starts with it, until a value was sent.
  const input = control(name, f, id, describedBy, value === undefined ? defaultOf(f) : value, error !== undefined);
  // The "(optional)" marker sits outside the label so the label text, and so the
  // schema title, stays exactly f.label. Screen readers already announce
  // "required" on the other fields.
  const optional = f.kind !== 'boolean' && f.kind !== 'choices' && f.kind !== 'list' && f.optional ? html` <span class="px-optional" aria-hidden="true">(optional)</span>` : '';
  const label = html`<label for="${id}">${f.label}</label>${optional}`;
  const hint = f.description ? html`<p class="px-hint" id="${hintId}">${f.description}</p>` : '';
  const err = error ? html`<p class="px-error" id="${errorId}">${error}</p>` : '';

  if (f.kind === 'boolean') {
    return html`<div class="px-field px-field-checkbox">${input} ${label}${hint}${err}</div>`;
  }
  if (f.kind === 'choices' || (f.kind === 'custom' && f.fieldKind.group)) {
    return html`<fieldset class="px-field"${describedBy ? html` aria-describedby="${describedBy}"` : ''}><legend>${f.label}</legend>${optional}${hint}${input}${err}</fieldset>`;
  }
  return html`<div class="px-field">${label}${hint}${input}${err}</div>`;
}

/**
 * A field the page supplies: the whole block, label included, inside an
 * element with the hidden attribute, so the form still sends it and a reader
 * still describes it, while people never see it. An error for it (the record
 * is gone, say) is shown outside, where people can read it; the control is
 * not marked invalid, since focus cannot go to it.
 */
function hiddenBlock(name: string, f: Field, id: string, value: unknown, error: string | undefined): SafeHtml {
  // A once-only id is made here, for each rendering of the form.
  if (value === undefined && f.hidden === 'once') value = crypto.randomUUID();
  if (value === undefined && isRequired(f)) {
    throw new Error(`The field "${name}" is hidden, so the page must give its value: <ActionForm values={{ ${name}: … }}>.`);
  }
  const err = error ? html`
<p class="px-error" id="${id}-error">${error}</p>` : '';
  return html`<div hidden>${fieldBlock(name, f, id, value, undefined)}</div>${err}`;
}

/** "Item" as it reads after "Add": "item", but "SKU" stays "SKU". */
function inSentence(label: string): string {
  return label.length > 1 && label[1] === label[1]!.toUpperCase() && label[1] !== label[1]!.toLowerCase() ? label : label.charAt(0).toLowerCase() + label.slice(1);
}

/**
 * One row of a list: a fieldset named "Item 2", a hidden input that sends the
 * row even when its boxes are all unchecked, its fields, and a Remove button
 * named by the row's legend. The template row uses "#" for its number.
 */
function rowBlock(list: string, f: ListField, listId: string, index: number | '#', row: Record<string, unknown>, errors: Record<string, string> | undefined, removable: boolean, formaction: SafeHtml): SafeHtml {
  const rowId = `${listId}-${index}`;
  const fields = Object.entries(f.fields).map(([sub, sf]) => {
    const key = `${list}.${index}.${sub}`;
    return fieldBlock(key, sf, `${rowId}-${sub}`, Object.hasOwn(row, sub) ? row[sub] : undefined, errors?.[key]);
  });
  return html`<fieldset class="px-item" px-item>
<legend id="${rowId}-legend">${f.itemLabel} <span class="px-n">${index === '#' ? '#' : index + 1}</span></legend>
<input type="hidden" name="${list}.${index}" value="">
${fields}
<button type="submit" name="px-remove" value="${list}.${index}" formnovalidate${formaction} id="${rowId}-remove" aria-labelledby="${rowId}-remove ${rowId}-legend"${flag('hidden', !removable)}>Remove</button>
</fieldset>`;
}

/**
 * A list field: a fieldset whose legend is the label, a fieldset per row, an
 * inert template row for scripts and agents to copy, and an Add button.
 *
 * Without JavaScript, Add and Remove are submit buttons: the server sends the
 * form back with a row more or less (formnovalidate, since a half-filled form
 * is normal), and the address's fragment brings the person back to the list.
 * With it, the core's rows script does the same in the page.
 */
function listBlock(name: string, f: ListField, prefix: string, state: FormState, url: string): SafeHtml {
  const id = `${prefix}-${name}`;
  const { min, max } = listBounds(f);
  const sent = state.values?.[name];
  const rows = (Array.isArray(sent) ? sent : []).map((r): Record<string, unknown> => (typeof r === 'object' && r !== null && !Array.isArray(r) ? (r as Record<string, unknown>) : {}));
  while (rows.length < min) rows.push({});
  const error = state.errors?.[name];
  const hintId = f.description ? `${id}-hint` : '';
  const errorId = error ? `${id}-error` : '';
  const describedBy = [hintId, errorId].filter(Boolean).join(' ');
  const formaction = html` formaction="${url}#${id}"`;
  const hint = f.description ? html`<p class="px-hint" id="${hintId}">${f.description}</p>` : '';
  const err = error ? html`<p class="px-error" id="${errorId}">${error}</p>` : '';
  return html`<fieldset class="px-field px-list" id="${id}" px-list="${name}"${attr('px-description', f.description)}${min > 0 ? attr('px-min-items', min) : ''} px-max-items="${max}"${describedBy ? html` aria-describedby="${describedBy}"` : ''}>
<legend>${f.label}</legend>${hint}${err}
${rows.map((row, i) => rowBlock(name, f, id, i, row, state.errors, rows.length > min, formaction))}
<template>${rowBlock(name, f, id, '#', {}, undefined, true, formaction)}</template>
<button type="submit" name="px-add" value="${name}" formnovalidate${formaction}${flag('hidden', rows.length >= max)}>Add ${inSentence(f.itemLabel)}</button>
</fieldset>`;
}

/**
 * Renders the action as an accessible HTML form carrying the px- attributes
 * from the Pexis actions draft. A reader that parses this form derives the same
 * tool descriptor as describeAction() returns; the conformance tests check that.
 */
/**
 * The line people read before they confirm on the page, or undefined when the
 * action has no such step: every irreversible action has one, and a write
 * action has one when it sets confirm: { text }.
 */
function confirmStep(action: Action): string | undefined {
  if (action.risk === 'irreversible') return action.confirmText ?? 'This cannot be undone. Check the values above before you go on.';
  return action.risk === 'write' ? action.confirmText : undefined;
}

/**
 * The button that sends the form. An action that asks people first does so
 * with no script: the visible control is a <details> disclosure whose panel
 * holds the action's line and the real submit button. A disabled submit
 * button placed first is the form's default button, so pressing Enter in a
 * field sends nothing and cannot skip the step. Agents ask the person
 * themselves (px-confirm); the server checks everything either way.
 */
function submitControls(action: Action, prefix: string, guarded: boolean, label: string): SafeHtml {
  const text = confirmStep(action);
  if (text === undefined) return html`<button type="submit">${label}</button>`;
  const line = text ? html`<p id="${prefix}-confirm">${text}</p>
` : '';
  return html`${guarded ? '' : html`<button type="submit" disabled hidden>${label}</button>
`}<details class="px-confirm">
<summary>${label}</summary>
${line}<button type="submit"${text ? html` aria-describedby="${prefix}-confirm"` : ''}>Yes, ${label.charAt(0).toLowerCase()}${label.slice(1)}</button>
</details>`;
}

/**
 * The fields, rendered in order, with each run of fields that share a
 * section inside a fieldset whose legend names it. Order is kept, so the
 * schema a reader derives from the form lists the fields as the action does;
 * a section split in two is an error rather than a silent reorder.
 */
function sections(action: Action, render: (name: string, f: Field) => SafeHtml): SafeHtml[] {
  const out: SafeHtml[] = [];
  const done = new Set<string>();
  let current: { title: string; blocks: SafeHtml[] } | undefined;
  const close = () => {
    if (!current) return;
    out.push(html`<fieldset class="px-section"><legend>${current.title}</legend>
${current.blocks}
</fieldset>`);
    done.add(current.title);
    current = undefined;
  };
  for (const [name, f] of Object.entries(action.input)) {
    const title = f.section;
    if (title !== current?.title) close();
    if (title === undefined) {
      out.push(render(name, f));
      continue;
    }
    if (title.trim() === '') throw new Error(`The field "${name}" of "${action.name}" has an empty section.`);
    if (done.has(title)) throw new Error(`The fields of the section "${title}" in "${action.name}" must be next to each other; "${name}" comes after another section.`);
    current ??= { title, blocks: [] };
    current.blocks.push(render(name, f));
  }
  close();
  return out;
}

/**
 * Renders the action as an accessible HTML form carrying the px- attributes
 * of the actions spec, without JSX, for the `html` template path. A reader
 * that parses this form derives the same tool descriptor as describeAction()
 * returns; the conformance tests check that.
 *
 * @category plugins
 * @param action The action.
 * @param state Values and errors to show.
 * @param options Where it submits, and its id prefix.
 */
export function renderForm(action: Action, state: FormState = {}, options: FormOptions = {}): SafeHtml {
  if (options.target !== undefined) checkTarget(action, options.target);
  if (options.also?.length) checkAlso(action, options.target, options.also);
  const prefix = options.idPrefix ?? options.target ?? action.name;
  const url = options.url ?? `/actions/${action.name}`;
  if (options.submitLabel !== undefined && options.submitLabel.trim() === '') throw new Error(`The submit label for "${action.name}" is empty; leave it out to use the action's title.`);
  const label = options.submitLabel ?? action.title;
  const fields = sections(action, (name, f) =>
    f.kind === 'list' ? listBlock(name, f, prefix, state, url) : (f.hidden ? hiddenBlock : fieldBlock)(name, f, `${prefix}-${name}`, state.values?.[name], state.errors?.[name]),
  );
  // Pressing Enter in a field "clicks" the form's first submit button. A
  // list's Add and Remove buttons come before the real one, so a hidden copy
  // of the real one goes first; for an action people confirm, a disabled one,
  // so Enter sends nothing and cannot skip the confirmation.
  const hasList = Object.values(action.input).some((f) => f.kind === 'list');
  const guard = !hasList ? '' : confirmStep(action) !== undefined ? html`<button type="submit" disabled hidden>${label}</button>
` : html`<button type="submit" hidden>${label}</button>
`;
  const target = options.target === undefined ? '' : html` px-target="${options.target}"${options.also?.length ? html` px-also="${[...new Set(options.also)].join(' ')}"` : ''}`;
  if (action.agents === false) {
    // A people-only action: a plain form, marked so agent tooling leaves it alone.
    const files = Object.values(action.input).some((f) => f.kind === 'file') ? raw(' enctype="multipart/form-data"') : '';
    return html`<form method="${action.method.toLowerCase()}" action="${url}"${files} aria-label="${action.title}" px-agent="exclude">
${guard}${fields}
${submitControls(action, prefix, hasList, label)}
</form>`;
  }
  return html`<form method="${action.method.toLowerCase()}" action="${url}" aria-label="${action.title}" px-action="${action.name}" px-description="${action.description}" px-risk="${action.risk}"${flag('px-confirm', action.confirm)}${target}>
${guard}${fields}
${submitControls(action, prefix, hasList, label)}
</form>`;
}
