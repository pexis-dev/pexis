// Field definitions for action input. Each kind maps one-to-one onto an HTML
// control and a JSON Schema property, so the form a person sees and the tool
// an agent sees can be derived from the same definition and checked for parity.

import type { SafeHtml } from './html.js';
import type { Context } from './types.js';

/** What every field kind takes. */
export interface FieldBase {
  /** The control's label, shown to people and used as the input's title for agents. */
  label: string;
  /** Hint text shown under the label, and the input's description for agents. */
  description?: string;
  /** The field may be left empty. Fields are required unless this is true. */
  optional?: boolean;
  /**
   * Supplied by the page, not typed by people, such as the id of the record
   * a form acts on: the form carries the control, with its label, inside an
   * element with the `hidden` attribute, so people never see it, and sends
   * the value the page gives in `values`. Agents still see it in the tool
   * description and send it, so check in `permission` that the person may
   * act on the record it names. Not for files or lists.
   *
   * `'once'`, on a text field, is for a once-only value such as a request id
   * passed on as an `Idempotency-Key`: the form fills it with a new random
   * id, a refused form keeps the id it sent, so sending it again is the same
   * request, and the value is not used to tell copies of a form in a region
   * apart. A caller that sends none (a script, an agent) gets one, so the
   * action always has a value.
   *
   * @experimental
   */
  hidden?: boolean | 'once';
  /**
   * A heading to group the field under, for a long form: fields next to
   * each other with the same section are rendered in one fieldset, whose
   * legend is this text. Fields of one section must be next to each other in
   * `input`. Not part of the schema; not for the fields of a list's rows.
   *
   * @experimental
   */
  section?: string;
}

/** A text input, or a textarea with `multiline`. The value is a string. */
export interface TextField extends FieldBase {
  /** Set by field.text(). */
  kind: 'text';
  /** The fewest characters (minlength). Counted as people count them, so an emoji is one. */
  min?: number;
  /** The most characters (maxlength). */
  max?: number;
  /** An email address, a full http(s) web address, or a telephone number. Sets the input's type. A URL must start with http:// or https://. */
  format?: 'email' | 'url' | 'tel';
  /** HTML pattern semantics: must match the whole value. */
  pattern?: string;
  /**
   * The value used when none is sent: shown in the form, applied to a JSON
   * call that leaves the field out, and listed as `default` in the schema.
   * The field is then never required.
   *
   * @experimental
   */
  default?: string;
  /** A textarea instead of a one-line input. */
  multiline?: boolean;
  /** Passed to the HTML autocomplete attribute. Not part of the schema. */
  autocomplete?: string;
  /**
   * A secret the person types, such as a client secret, an API token or a
   * password for another system: a password input whose value is never sent
   * back. A refused form comes back with it empty, and it is never put in a
   * notice, a log or an address. Only people-only write actions
   * (`agents: false`, risk `write` or `irreversible`) may take one, so agents,
   * `/pexis/actions.json`, OpenAPI and MCP never see it. Not with
   * `multiline`, `default`, `hidden` or `format`, and not in a list's rows.
   * Sign people in to this site with @pexis/auth, not with a secret field.
   *
   * @experimental
   */
  secret?: boolean;
  /**
   * An example value shown in the empty field, such as `name@example.com`.
   * It disappears as soon as someone types, so it never replaces the label or
   * the description. Not part of the schema.
   */
  placeholder?: string;
}

/** A whole number, as a number input. The value is a number. */
export interface IntegerField extends FieldBase {
  /** Set by field.integer(). */
  kind: 'integer';
  /** The smallest value allowed. */
  min?: number;
  /** The largest value allowed. */
  max?: number;
  /**
   * The value used when none is sent, such as 10 results: shown in the form,
   * applied to a JSON call that leaves the field out, and listed as `default`
   * in the schema. The field is then never required.
   *
   * @experimental
   */
  default?: number;
  /**
   * An example value shown in the empty field, such as `350000`. It disappears
   * as soon as someone types, so it never replaces the label or the
   * description. Not part of the schema.
   *
   * @experimental
   */
  placeholder?: string;
}

/** Any number, decimals included, as a number input. The value is a number. */
export interface NumberField extends FieldBase {
  /** Set by field.number(). */
  kind: 'number';
  /** The smallest value allowed. */
  min?: number;
  /** The largest value allowed. */
  max?: number;
  /**
   * The value used when none is sent, such as 10 results: shown in the form,
   * applied to a JSON call that leaves the field out, and listed as `default`
   * in the schema. The field is then never required.
   *
   * @experimental
   */
  default?: number;
  /**
   * An example value shown in the empty field, such as `6.5`. It disappears
   * as soon as someone types, so it never replaces the label or the
   * description. Not part of the schema.
   *
   * @experimental
   */
  placeholder?: string;
}

/** A date input. The value is an ISO date string, YYYY-MM-DD. */
export interface DateField extends FieldBase {
  /** Set by field.date(). */
  kind: 'date';
  /** ISO date, YYYY-MM-DD. */
  min?: string;
  /** The latest date allowed, YYYY-MM-DD. */
  max?: string;
  /**
   * The date used when none is sent, YYYY-MM-DD: shown in the form, applied
   * to a JSON call that leaves the field out, and listed as `default` in the
   * schema. The field is then never required.
   *
   * @experimental
   */
  default?: string;
}

/** One option of a choice or choices field. */
export interface ChoiceOption<V extends string = string> {
  /** What is sent and what agents choose: the value `run` receives. */
  value: V;
  /** What people see. */
  label: string;
}

/**
 * Options that depend on the request, such as "one of your cars": loaded
 * before the form is shown and again before the values are checked, so a
 * value is accepted only if it is offered to this person now. Tool
 * descriptions list them for whoever asks; OpenAPI, which has no request,
 * lists none.
 */
export type LoadOptions = (ctx: Context) => readonly ChoiceOption[] | Promise<readonly ChoiceOption[]>;

/** One of a list of options, as a select. The value is the chosen option's value. */
export interface ChoiceField<V extends string = string> extends FieldBase {
  /** Set by field.choice(). */
  kind: 'choice';
  /** The options, in order, or a function that loads them for each request. */
  options: readonly ChoiceOption<V>[] | LoadOptions;
  /**
   * The option's value used when none is chosen: selected in the form,
   * applied to a JSON call that leaves the field out, and listed as `default`
   * in the schema. The field is then never required.
   *
   * @experimental
   */
  default?: V;
  /**
   * The text of the empty first option, which sends no value: "Not checked"
   * for an optional field whose empty answer means something. Default
   * "Choose…". A required field shows it only until a choice is made. Agents
   * see no difference: an empty option is never one of the values.
   *
   * @experimental
   */
  emptyLabel?: string;
}

/**
 * Any number of options, as a group of checkboxes sharing one name. Like a
 * single checkbox, none checked is a valid answer (an empty list), because
 * HTML cannot require "at least one" of a group without a script.
 */
export interface ChoicesField<V extends string = string> extends Omit<FieldBase, 'optional'> {
  /** Set by field.choices(). */
  kind: 'choices';
  /** The options, in order (at least two when fixed), or a function that loads them for each request. */
  options: readonly ChoiceOption<V>[] | LoadOptions;
}

/**
 * A file, as a file input: only in people-only actions (`agents: false`),
 * because agents are never handed files. The value is a web-standard File.
 * Its type is checked against `accept`, and for common image types and PDF,
 * its first bytes too, since the type a browser sends is only a claim.
 */
export interface FileField extends FieldBase {
  /** Set by field.file(). */
  kind: 'file';
  /** The media types allowed, such as image/jpeg; `image/*` allows any image type. */
  accept: readonly string[];
  /** The largest file allowed, in bytes: at most 50 MB. The request may be this much larger than the app's body limit (times maxCount). */
  maxBytes: number;
  /**
   * Takes several files, up to this many (2 to 20): the value is then a list
   * of Files, empty when none is chosen and the field is optional.
   */
  maxCount?: number;
}

/** The most files one file field may take. */
const MAX_FILE_COUNT = 20;

// A boolean is a checkbox: absent means false, so it is never "required".
/** A checkbox. The value is true when checked and false otherwise, so it is never required. */
export interface BooleanField extends Omit<FieldBase, 'optional'> {
  /** Set by field.boolean(). */
  kind: 'boolean';
}

/**
 * Rows of the same fields, such as the lines of an order: a fieldset with one
 * group per row and buttons to add and remove rows. They work without
 * JavaScript, through the server, and add and remove rows in the page when it
 * runs. The value is a list with one object per row.
 */
export interface ListField<F extends Fields = Fields> extends Omit<FieldBase, 'optional'> {
  /** Set by field.list(). */
  kind: 'list';
  /** What one row is called, such as "Item": it names each row ("Item 2") and the add button ("Add item"). */
  itemLabel: string;
  /** The fields of one row, by name: any kind but files and lists. */
  fields: F;
  /** The fewest rows. Default 0: the list may be left empty, like a group of checkboxes. */
  min?: number;
  /** The most rows. Default 50, at most 500. */
  max?: number;
}

/** The most rows a list field may allow, and the most it allows unless it says. */
const MAX_LIST_ROWS = 500;
const DEFAULT_LIST_ROWS = 50;

/** A list field's fewest and most rows, with the defaults filled in. */
export function listBounds(f: ListField): { min: number; max: number } {
  return { min: f.min ?? 0, max: f.max ?? DEFAULT_LIST_ROWS };
}

/** What a custom field kind gets to render its control. */
export interface ControlProps {
  /** The control's id, which the label points at. */
  id: string;
  /** The control's name: the field's name, sent with the form. */
  name: string;
  /** The value to show (after a failed submission, for example). */
  value: unknown;
  /** Whether the field is required. */
  required: boolean;
  /** Whether the last submission had an error for this field. */
  invalid: boolean;
  /**
   * id, name, px-description, aria-describedby, aria-invalid and required,
   * ready to place inside the control's tag. Always include it, so the form a
   * person sees and the tool an agent reads describe the same input.
   */
  attributes: SafeHtml;
}

/**
 * A new kind of input, for apps and plugins. It must render a standard HTML
 * control (input, select or textarea) whose constraint attributes say what
 * schema() says, so browsers enforce for people what agents are told. The
 * agents/action-matches-server check catches any difference. A pattern
 * attribute matches the whole value, so schema() writes it as
 * `^(?:${pattern})$`, as JSON Schema patterns match anywhere.
 */
export interface FieldKind<O extends FieldBase = FieldBase, V = unknown> {
  /** A short name, shown in the admin. */
  name: string;
  /** JSON Schema for the value, without title and description (added for you). */
  schema(field: O): JsonSchemaProperty;
  /** Renders the control: a standard input, select or textarea carrying `props.attributes`. */
  control(field: O, props: ControlProps): SafeHtml;
  /** Turns raw input into a value. Only called with a non-empty value. */
  parse(raw: unknown, field: O): { value: V } | { error: string };
  /** A short description of what it accepts, for the admin. */
  describe?(field: O): string;
  /**
   * The control is a group of inputs, such as radio buttons. The form wraps it
   * in a fieldset whose legend is the label, instead of a label element,
   * because a label can only name one input.
   */
  group?: boolean;
}

/** A field of a kind made with defineFieldKind(). */
export interface CustomField<O extends FieldBase = FieldBase, V = unknown> extends FieldBase {
  /** Set by the function defineFieldKind() returns. */
  kind: 'custom';
  /** The kind: how it renders, its schema and how it parses. */
  fieldKind: FieldKind<O, V>;
}

/** Any field: one of the built-in kinds, or a custom one. */
export type Field =
  | TextField
  | IntegerField
  | NumberField
  | DateField
  | ChoiceField
  | ChoicesField
  | BooleanField
  | FileField
  | ListField<any>
  | CustomField<any, any>;

/**
 * Defines a new field kind. Returns a function to use it in action inputs,
 * like the built-in `field.*` ones.
 *
 * @param kind Its name, schema, control and parser.
 * @example
 * ```ts
 * const postcode = defineFieldKind<FieldBase, string>({
 *   name: 'postcode',
 *   schema: () => ({ type: 'string', pattern: '^(?:[0-9]{5})$' }),
 *   control: (f, p) => html`<input type="text" inputmode="numeric" pattern="[0-9]{5}"${p.attributes} value="${String(p.value ?? '')}">`,
 *   parse: (raw) => (typeof raw === 'string' && /^[0-9]{5}$/.test(raw) ? { value: raw } : { error: 'Enter five digits.' }),
 * });
 * ```
 */
export function defineFieldKind<O extends FieldBase, V>(kind: FieldKind<O, V>): <const P extends O>(options: P) => P & CustomField<O, V> {
  if (!/^[a-z][a-z0-9-]*$/.test(kind.name)) throw new Error(`defineFieldKind: "${kind.name}" must be lowercase letters, digits and hyphens.`);
  return (options) => ({ ...options, kind: 'custom', fieldKind: kind }) as never;
}

/** An action's input: fields by name. */
export type Fields = Record<string, Field>;

type ValueOf<F> = F extends CustomField<any, infer V>
  ? V
  : F extends ListField<infer G>
  ? Infer<G>[]
  : F extends TextField | DateField
  ? string
  : F extends IntegerField | NumberField
    ? number
    : F extends BooleanField
      ? boolean
      : F extends FileField
      ? F extends { maxCount: number }
        ? File[]
        : File
      : F extends ChoiceField<infer V>
        ? V
        : F extends ChoicesField<infer V>
          ? V[]
          : never;

type OptionalKeys<F extends Fields> = {
  [K in keyof F]: F[K] extends { optional: true } ? K : never;
}[keyof F];

type Simplify<T> = { [K in keyof T]: T[K] } & {};

/** The validated input type for a set of fields. */
export type Infer<F extends Fields> = Simplify<
  { [K in Exclude<keyof F, OptionalKeys<F>>]: ValueOf<F[K]> } & {
    [K in OptionalKeys<F>]?: ValueOf<F[K]>;
  }
>;

type Without<T, K extends PropertyKey> = Omit<T, K>;

/**
 * The built-in field kinds, for an action's `input`. Each maps to one standard
 * HTML control and one JSON Schema type, so people and agents see the same
 * input with the same constraints.
 *
 * @example
 * ```ts
 * input: {
 *   name: field.text({ label: 'Name', max: 80 }),
 *   email: field.text({ label: 'Email', format: 'email' }),
 *   guests: field.integer({ label: 'Guests', min: 1, max: 12 }),
 *   date: field.date({ label: 'Date', min: '2026-12-01' }),
 *   seating: field.choice({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] }),
 *   notes: field.text({ label: 'Notes', multiline: true, optional: true }),
 *   newsletter: field.boolean({ label: 'Send me news' }),
 * }
 * ```
 */
export const field = {
  /** Text: a one-line input, or a textarea with `multiline`. Formats: email, url, tel. */
  text<const O extends Without<TextField, 'kind'>>(options: O): O & { kind: 'text' } {
    return withDefault({ ...options, kind: 'text' });
  },
  /** A whole number. */
  integer<const O extends Without<IntegerField, 'kind'>>(options: O): O & { kind: 'integer' } {
    return withDefault({ ...options, kind: 'integer' });
  },
  /** Any number, decimals included. */
  number<const O extends Without<NumberField, 'kind'>>(options: O): O & { kind: 'number' } {
    return withDefault({ ...options, kind: 'number' });
  },
  /** A date, YYYY-MM-DD. */
  date<const O extends Without<DateField, 'kind'>>(options: O): O & { kind: 'date' } {
    return withDefault({ ...options, kind: 'date' });
  },
  /**
   * One of the options, as a select. Agents send the option's value. Give
   * `options` as a function of the request to load them per person.
   */
  choice<const V extends string, const O extends Without<ChoiceField<V>, 'kind'>>(
    options: O & { options: readonly ChoiceOption<V>[] | LoadOptions },
  ): O & { kind: 'choice' } {
    // An option with no text has no accessible name.
    if (options.emptyLabel !== undefined && !options.emptyLabel.trim()) throw new Error(`field.choice "${options.label}" has an empty emptyLabel; leave it out for "Choose…".`);
    return withDefault({ ...options, kind: 'choice' });
  },
  /**
   * Any number of the options, as checkboxes. The value is a list, empty when
   * none is checked. Give `options` as a function of the request to load them per person.
   */
  choices<const V extends string, const O extends Without<ChoicesField<V>, 'kind'>>(
    options: O & { options: readonly ChoiceOption<V>[] | LoadOptions },
  ): O & { kind: 'choices' } {
    // With one option the group would read as a single yes-or-no checkbox.
    if (Array.isArray(options.options) && options.options.length < 2) throw new Error(`field.choices "${options.label}" needs at least two options; use field.boolean for one.`);
    return { ...options, kind: 'choices' };
  },
  /**
   * A file, for people-only actions (`agents: false`) only. The form is sent
   * as multipart/form-data. With `maxCount`, several files, as a list.
   *
   * @example
   * ```ts
   * photo: field.file({ label: 'Photo', accept: ['image/jpeg', 'image/png'], maxBytes: 5_000_000 }),
   * photos: field.file({ label: 'Photos', accept: ['image/jpeg'], maxBytes: 5_000_000, maxCount: 10 }),
   * ```
   */
  file<const O extends Without<FileField, 'kind'>>(options: O): O & { kind: 'file' } {
    if (options.hidden) throw new Error(`field.file "${options.label}" cannot be hidden: a page cannot choose a file for someone.`);
    if (!Array.isArray(options.accept) || options.accept.length === 0 || !options.accept.every((t) => /^[a-z]+\/([a-z0-9.+-]+|\*)$/.test(t))) {
      throw new Error(`field.file "${options.label}": accept must list media types, such as ['image/jpeg', 'image/png'].`);
    }
    if (!Number.isInteger(options.maxBytes) || options.maxBytes < 1 || options.maxBytes > MAX_FILE_BYTES) {
      throw new Error(`field.file "${options.label}": maxBytes must be a whole number of bytes from 1 to ${MAX_FILE_BYTES} (50 MB).`);
    }
    if (options.maxCount !== undefined && (!Number.isInteger(options.maxCount) || options.maxCount < 2 || options.maxCount > MAX_FILE_COUNT)) {
      throw new Error(`field.file "${options.label}": maxCount must be a whole number from 2 to ${MAX_FILE_COUNT}; leave it out for one file.`);
    }
    return { ...options, kind: 'file' };
  },
  /** A checkbox: true when checked, false when not, never missing. */
  boolean<const O extends Without<BooleanField, 'kind'>>(options: O): O & { kind: 'boolean' } {
    return { ...options, kind: 'boolean' };
  },
  /**
   * Rows of the same fields, such as the lines of an order. The value is a
   * list with one object per row; `min` rows are shown to start with.
   *
   * @example
   * ```ts
   * lines: field.list({
   *   label: 'Order lines',
   *   itemLabel: 'Line',
   *   min: 1,
   *   max: 20,
   *   fields: {
   *     product: field.choice({ label: 'Product', options: products }),
   *     quantity: field.integer({ label: 'Quantity', min: 1, max: 99 }),
   *   },
   * }),
   * ```
   */
  list<const F extends Fields, const O extends Without<ListField<F>, 'kind'>>(options: O & { fields: F }): O & { kind: 'list' } {
    const where = `field.list "${options.label}"`;
    if (options.hidden) throw new Error(`${where} cannot be hidden: people add and remove its rows.`);
    if (typeof options.itemLabel !== 'string' || options.itemLabel.trim() === '') throw new Error(`${where} needs an itemLabel, what one row is called, such as "Item".`);
    const names = Object.keys(options.fields ?? {});
    if (names.length === 0) throw new Error(`${where} needs at least one field in each row.`);
    for (const name of names) {
      if (!FIELD_NAME.test(name)) throw new Error(`${where}: the row field "${name}" must start with a lowercase letter and use only lowercase letters, digits and underscores.`);
      const kind = options.fields[name]!.kind;
      // A file cannot be refilled when a row is added without JavaScript, and
      // agents are never handed files; a list in a list has no form for people.
      if (kind === 'file' || kind === 'list') throw new Error(`${where}: the row field "${name}" is a ${kind}, which rows cannot hold.`);
      if (options.fields[name]!.section !== undefined) throw new Error(`${where}: the row field "${name}" has a section; sections group an action's own fields, and each row is already a group.`);
      if (options.fields[name]!.hidden) throw new Error(`${where}: the row field "${name}" is hidden, which rows cannot be: a row the page adds has no value for it.`);
    }
    const min = options.min ?? 0;
    const max = options.max ?? DEFAULT_LIST_ROWS;
    if (!Number.isInteger(max) || max < 1 || max > MAX_LIST_ROWS) throw new Error(`${where}: max must be a whole number from 1 to ${MAX_LIST_ROWS}.`);
    if (!Number.isInteger(min) || min < 0 || min > max) throw new Error(`${where}: min must be a whole number from 0 to max (${max}).`);
    return { ...options, kind: 'list' };
  },
};

/**
 * Checks a field's default when it is made, so a default that its own field
 * would refuse fails at startup rather than on the first call. Options loaded
 * per request are checked with the value, on each call.
 */
function withDefault<F extends TextField | IntegerField | NumberField | DateField | ChoiceField>(f: F): F {
  if (f.default === undefined) return f;
  const where = `field.${f.kind} "${f.label}"`;
  if (f.optional) throw new Error(`${where} has a default, so it is never empty: leave out optional.`);
  if (f.kind === 'choice' && typeof f.options === 'function') return f;
  const checked = checkField(f, f.default);
  if (checked.error !== undefined) throw new Error(`${where}: the default ${JSON.stringify(f.default)} is refused: ${checked.error}`);
  return f;
}

/** A field's default, for the kinds that take one. */
export function defaultOf(f: Field): string | number | undefined {
  return f.kind === 'text' || f.kind === 'integer' || f.kind === 'number' || f.kind === 'date' || f.kind === 'choice' ? f.default : undefined;
}

/** What a field name, and the name of a field in a list's rows, must look like. */
const FIELD_NAME = /^[a-z][a-z0-9_]{0,63}$/;

export function isRequired(f: Field): boolean {
  if (f.kind === 'list') return listBounds(f).min > 0;
  return f.kind !== 'boolean' && f.kind !== 'choices' && !f.optional && f.hidden !== 'once' && defaultOf(f) === undefined;
}

/** Fills each once-only field (`hidden: 'once'`) the caller left out with a new random id. */
export function fillOnce(fields: Fields, input: Record<string, unknown>): void {
  for (const [name, f] of Object.entries(fields)) {
    if (f.hidden === 'once' && (typeof input[name] !== 'string' || input[name] === '')) input[name] = crypto.randomUUID();
  }
}

// --- JSON Schema -----------------------------------------------------------

export type JsonSchemaProperty = Record<string, unknown>;

/**
 * An action's input as a JSON Schema object, as agents and OpenAPI see it.
 *
 * @category plugins
 */
export interface ObjectSchema {
  /** Always "object". */
  type: 'object';
  /** One JSON Schema per field, by name, in order. */
  properties: Record<string, JsonSchemaProperty>;
  /** The names of required fields. */
  required: string[];
  /** Always false: no other properties are accepted. */
  additionalProperties: false;
}

function compact(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

/**
 * One field as JSON Schema, with its label as `title` and its hint as `description`.
 *
 * @category plugins
 * @param f The field.
 */
export function fieldSchema(f: Field): JsonSchemaProperty {
  const base = { title: f.label, description: f.description, default: defaultOf(f) };
  switch (f.kind) {
    case 'text':
      return compact({
        ...base,
        type: 'string',
        format: f.format === 'email' ? 'email' : f.format === 'url' ? 'uri' : undefined,
        minLength: f.min,
        maxLength: f.max,
        // JSON Schema patterns match anywhere in the value; HTML's match all of it.
        pattern: f.pattern === undefined ? undefined : `^(?:${f.pattern})$`,
      });
    case 'integer':
      return compact({ ...base, type: 'integer', minimum: f.min, maximum: f.max });
    case 'number':
      return compact({ ...base, type: 'number', minimum: f.min, maximum: f.max });
    case 'date':
      return compact({
        ...base,
        type: 'string',
        format: 'date',
        formatMinimum: f.min,
        formatMaximum: f.max,
      });
    // Options loaded per request are listed only once loaded (loadOptions()).
    case 'choice':
      return compact({ ...base, type: 'string', enum: typeof f.options === 'function' ? undefined : f.options.map((o) => o.value) });
    case 'choices':
      return compact({ ...base, type: 'array', items: compact({ type: 'string', enum: typeof f.options === 'function' ? undefined : f.options.map((o) => o.value) }), uniqueItems: true });
    case 'boolean':
      return compact({ ...base, type: 'boolean' });
    // Never offered to agents; described for completeness, as OpenAPI would.
    case 'file':
      return f.maxCount ? compact({ ...base, type: 'array', items: { type: 'string', format: 'binary' }, maxItems: f.maxCount }) : compact({ ...base, type: 'string', format: 'binary' });
    case 'list': {
      const { min, max } = listBounds(f);
      return compact({ ...base, type: 'array', items: toJsonSchema(f.fields), minItems: min > 0 ? min : undefined, maxItems: max });
    }
    case 'custom':
      return compact({ ...base, ...f.fieldKind.schema(f) });
  }
}

/**
 * An action's fields as a JSON Schema object: what agents and OpenAPI see as its input.
 *
 * @category plugins
 * @param fields The action's input fields.
 */
export function toJsonSchema(fields: Fields): ObjectSchema {
  const properties: Record<string, JsonSchemaProperty> = {};
  const required: string[] = [];
  for (const [name, f] of Object.entries(fields)) {
    properties[name] = fieldSchema(f);
    if (isRequired(f)) required.push(name);
  }
  return { type: 'object', properties, required, additionalProperties: false };
}

// --- Validation ------------------------------------------------------------

/** What validate() returns: the typed value, or an error message per field name. */
export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: Record<string, string> };

// The WHATWG HTML definition of a valid email address, so the server accepts
// exactly what the browser's type="email" accepts.
const EMAIL =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

// The HTML definition of a valid floating-point number, which is what a
// browser's number input sends. Number() alone would also take "", " ",
// "0x10" and "Infinity".
const DECIMAL = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;

function isValidDate(s: string): boolean {
  const m = ISO_DATE.exec(s);
  if (!m) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
}

function isMissing(v: unknown): boolean {
  return v === undefined || v === null || v === '';
}

// A file input left empty still sends a part: a file with no name and no bytes.
function isEmptyFilePart(v: unknown): boolean {
  return v instanceof Blob && v.size === 0 && !(v as File).name;
}

/** Why a sent file does not fit its field, or null. */
function checkFile(f: FileField, raw: unknown): string | null {
  if (!(raw instanceof File)) return `${f.label} must be a file sent with the form.`;
  // Named, since a person may have sent several.
  const which = f.maxCount ? `${f.label}: ${raw.name}` : f.label;
  if (raw.size > f.maxBytes) return `${which} must be at most ${readableBytes(f.maxBytes)}.`;
  const type = raw.type.toLowerCase();
  if (!f.accept.some((t) => t === type || (t.endsWith('/*') && type.startsWith(t.slice(0, -1))))) return `${which} must be one of: ${f.accept.join(', ')}.`;
  return null;
}

function isRow(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * A list's rows, each checked against the row's fields. Errors are keyed by
 * the name a form gives the control (`lines.1.quantity`) and say which row,
 * so a message read on its own still makes sense.
 */
function checkList(name: string, f: ListField, raw: unknown): { value: Record<string, unknown>[] } | { errors: Record<string, string> } {
  const { min, max } = listBounds(f);
  if (!isMissing(raw) && !Array.isArray(raw)) return { errors: { [name]: `${f.label} must be a list of ${f.itemLabel.toLowerCase()} rows.` } };
  const rows = isMissing(raw) ? [] : (raw as unknown[]);
  const errors: Record<string, string> = {};
  if (rows.length < min) errors[name] = `Add at least ${min} to ${f.label}.`;
  else if (rows.length > max) errors[name] = `${f.label} takes at most ${max}.`;
  const value: Record<string, unknown>[] = [];
  // Past the limit, rows are not read: the count is already the error.
  rows.slice(0, max).forEach((row, i) => {
    const which = `${f.itemLabel} ${i + 1}`;
    if (!isRow(row)) {
      errors[`${name}.${i}`] = `${which} must be an object with its fields.`;
      return;
    }
    const checked = validate(f.fields, row);
    if (checked.ok) value.push(checked.value);
    else for (const [key, message] of Object.entries(checked.errors)) errors[`${name}.${i}.${key}`] = `${which}: ${message}`;
  });
  return Object.keys(errors).length > 0 ? { errors } : { value };
}

/**
 * Keys a JSON call sent that are not fields, as error keys: unknown fields by
 * name, unknown fields in a list's rows as `lines.0.colour`. A published
 * schema allows no others, so a misspelling is an error rather than dropped.
 */
export function unknownKeys(fields: Fields, input: Record<string, unknown>): string[] {
  const unknown: string[] = [];
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(fields, key)) {
      unknown.push(key);
      continue;
    }
    const f = fields[key]!;
    const rows = input[key];
    if (f.kind !== 'list' || !Array.isArray(rows)) continue;
    rows.forEach((row, i) => {
      if (isRow(row)) for (const sub of Object.keys(row)) if (!Object.hasOwn(f.fields, sub)) unknown.push(`${key}.${i}.${sub}`);
    });
  }
  return unknown;
}

/**
 * Whether `key` names a field, or a field in one row of a list field
 * (`lines.1.quantity`): the keys an action's errors may use.
 */
export function isFieldKey(fields: Fields, key: string): boolean {
  if (Object.hasOwn(fields, key)) return true;
  const m = /^([a-z][a-z0-9_]{0,63})\.(0|[1-9][0-9]{0,3})\.([a-z][a-z0-9_]{0,63})$/.exec(key);
  if (!m) return false;
  const f = Object.hasOwn(fields, m[1]!) ? fields[m[1]!] : undefined;
  return f?.kind === 'list' && Object.hasOwn(f.fields, m[3]!) && Number(m[2]) < listBounds(f).max;
}

/** Fields that take several values from a form: a group of checkboxes, several files. */
function takesMany(f: Field): boolean {
  return f.kind === 'choices' || (f.kind === 'file' && f.maxCount !== undefined);
}

/** A row's number in a control's name: no leading zeros, so two names cannot mean one row. */
const ROW_INDEX = /^(?:0|[1-9][0-9]{0,3})$/;

/**
 * A form's values (URL-encoded, multipart or a query string) as action input.
 * A field that takes several values gets every value sent, any other its
 * first. A list field's rows come from names like `lines.0.product`, in the
 * order of their numbers, which need not be consecutive; a row's hidden
 * `lines.0` input sends a row whose boxes are all unchecked. Names that are
 * not fields (a button's) are kept, first value only.
 */
export function fromForm(entries: Iterable<[string, FormDataEntryValue]>, fields: Fields): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const lists = new Map<string, Map<number, Record<string, unknown>>>();
  for (const [key, value] of entries) {
    const dot = key.indexOf('.');
    const head = dot === -1 ? key : key.slice(0, dot);
    const f = Object.hasOwn(fields, head) ? fields[head]! : undefined;
    if (f?.kind === 'list') {
      // A list is sent only as rows; a bare "lines" means nothing.
      if (dot === -1) continue;
      const rest = key.slice(dot + 1);
      const end = rest.indexOf('.');
      const index = end === -1 ? rest : rest.slice(0, end);
      if (!ROW_INDEX.test(index)) continue;
      let rows = lists.get(head);
      if (!rows) lists.set(head, (rows = new Map()));
      let row = rows.get(Number(index));
      if (!row) rows.set(Number(index), (row = {}));
      if (end === -1) continue;
      const sub = rest.slice(end + 1);
      const sf = Object.hasOwn(f.fields, sub) ? f.fields[sub]! : undefined;
      if (!sf) continue;
      if (takesMany(sf)) ((row[sub] ??= []) as unknown[]).push(value);
      else if (!Object.hasOwn(row, sub)) row[sub] = value;
      continue;
    }
    if (f && takesMany(f)) ((out[key] ??= []) as unknown[]).push(value);
    // Defined, not assigned: assigning "__proto__" would replace the object's
    // prototype with the sent value (a file, in a multipart body). Defined, it
    // is an own key like any other, as JSON.parse makes it.
    else if (!Object.hasOwn(out, key)) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  }
  for (const [name, rows] of lists) out[name] = [...rows.keys()].sort((a, b) => a - b).map((i) => rows.get(i)!);
  return out;
}

function checkField(f: Field, raw: unknown): { value?: unknown; error?: string } {
  // validate() checks lists row by row.
  if (f.kind === 'list') throw new Error('A list field is checked by checkList.');
  // Left out or left empty: the default, checked like a value sent.
  if (isMissing(raw)) raw = defaultOf(f);
  if (f.kind === 'boolean') {
    if (isMissing(raw) || raw === false || raw === 'false') return { value: false };
    // "1" is the value most hand-written checkboxes send.
    if (raw === true || raw === 'on' || raw === 'true' || raw === '1') return { value: true };
    return { error: `${f.label} must be true or false.` };
  }

  if (f.kind === 'choices') {
    // A form sends one value per checked box: none, one (a string) or several.
    const list = isMissing(raw) ? [] : typeof raw === 'string' ? [raw] : raw;
    const allowed = optionsOf(f).map((o) => o.value);
    if (!Array.isArray(list) || !list.every((v) => typeof v === 'string' && allowed.includes(v)))
      return { error: `${f.label} must be a list of: ${allowed.join(', ')}.` };
    if (new Set(list).size !== list.length) return { error: `${f.label} lists the same choice twice.` };
    return { value: list };
  }

  if (f.kind === 'file' && f.maxCount) {
    const sent = isMissing(raw) ? [] : Array.isArray(raw) ? raw : [raw];
    const files = sent.filter((v) => !isMissing(v) && !isEmptyFilePart(v));
    if (files.length === 0) return f.optional ? { value: [] } : { error: `${f.label} is required.` };
    if (files.length > f.maxCount) return { error: `${f.label} takes at most ${f.maxCount} files.` };
    for (const file of files) {
      const one = checkFile(f, file);
      if (one) return { error: one };
    }
    return { value: files };
  }

  if (isMissing(raw) || (f.kind === 'file' && isEmptyFilePart(raw))) {
    return f.optional ? {} : { error: `${f.label} is required.` };
  }

  switch (f.kind) {
    case 'file': {
      const error = checkFile(f, raw);
      return error ? { error } : { value: raw };
    }
    case 'text': {
      if (typeof raw !== 'string') return { error: `${f.label} must be text.` };
      // Counted in characters as people and JSON Schema count them, so an
      // emoji is one character, not two.
      const length = [...raw].length;
      if (f.min !== undefined && length < f.min)
        return { error: `${f.label} must be at least ${f.min} characters.` };
      if (f.max !== undefined && length > f.max)
        return { error: `${f.label} must be at most ${f.max} characters.` };
      if (f.format === 'email' && !EMAIL.test(raw))
        return { error: `${f.label} must be an email address.` };
      // Web addresses only: javascript:, data: and other schemes are refused,
      // because a validated URL is likely to end up in a link or an image.
      if (f.format === 'url' && !isWebUrl(raw))
        return { error: `${f.label} must be a full web address starting with http:// or https://.` };
      if (f.pattern !== undefined && !new RegExp(`^(?:${f.pattern})$`, 'v').test(raw))
        return { error: `${f.label} is not in the expected format.` };
      return { value: raw };
    }
    case 'integer':
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && DECIMAL.test(raw) ? Number(raw) : NaN;
      if (!Number.isFinite(n)) return { error: `${f.label} must be a number.` };
      if (f.kind === 'integer' && !Number.isInteger(n))
        return { error: `${f.label} must be a whole number.` };
      // Beyond this, JavaScript numbers lose whole-number precision.
      if (f.kind === 'integer' && !Number.isSafeInteger(n))
        return { error: `${f.label} is too large.` };
      if (f.min !== undefined && n < f.min) return { error: `${f.label} must be at least ${f.min}.` };
      if (f.max !== undefined && n > f.max) return { error: `${f.label} must be at most ${f.max}.` };
      return { value: n };
    }
    case 'date': {
      if (typeof raw !== 'string' || !isValidDate(raw))
        return { error: `${f.label} must be a date in the form YYYY-MM-DD.` };
      if (f.min !== undefined && raw < f.min) return { error: `${f.label} must be on or after ${f.min}.` };
      if (f.max !== undefined && raw > f.max) return { error: `${f.label} must be on or before ${f.max}.` };
      return { value: raw };
    }
    case 'choice': {
      const options = optionsOf(f);
      if (typeof raw !== 'string' || !options.some((o) => o.value === raw))
        // The values, which are what agents send; labels may themselves contain commas.
        return { error: `${f.label} must be one of: ${options.map((o) => o.value).join(', ')}.` };
      return { value: raw };
    }
    case 'custom': {
      const result = f.fieldKind.parse(raw, f);
      return 'error' in result ? { error: result.error } : { value: result.value };
    }
  }
}

function isWebUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return (protocol === 'https:' || protocol === 'http:') && hostname !== '';
}

/**
 * Validates and coerces raw input (from a form submission or JSON) against the
 * fields, as the server does on every call. Unknown keys are dropped, so
 * hidden inputs such as CSRF tokens do not leak into the action's input.
 *
 * @param fields The fields to check against.
 * @param input Raw values: strings from a form, or JSON values.
 * @returns The typed values, or an error message per field.
 */
export function validate<F extends Fields>(
  fields: F,
  input: Record<string, unknown>,
): ValidationResult<Infer<F>> {
  const value: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [name, f] of Object.entries(fields)) {
    // Own keys only: a field named "constructor" must not read Object.prototype.
    const raw = Object.hasOwn(input, name) ? input[name] : undefined;
    if (f.kind === 'list') {
      const result = checkList(name, f, raw);
      if ('errors' in result) Object.assign(errors, result.errors);
      else value[name] = result.value;
      continue;
    }
    const result = checkField(f, raw);
    if (result.error !== undefined) errors[name] = result.error;
    else if (result.value !== undefined) value[name] = result.value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: value as Infer<F> };
}

/**
 * A choice field's options, which must already be loaded: the core loads
 * options given as a function before it renders a form or checks values.
 *
 * @category plugins
 * @param f A choice or choices field.
 */
export function optionsOf(f: ChoiceField | ChoicesField): readonly ChoiceOption[] {
  if (typeof f.options === 'function') throw new Error(`The options of "${f.label}" are loaded per request: pass the fields through loadOptions(fields, ctx) first.`);
  return f.options;
}

/**
 * The fields with any options given as a function loaded for this request,
 * the others unchanged. Returns the same object when there is nothing to load.
 *
 * @category plugins
 * @param fields An action's input fields.
 * @param ctx The request.
 */
export async function loadOptions<F extends Fields>(fields: F, ctx: Context): Promise<F> {
  if (!hasRequestOptions(fields)) return fields;
  const loading = Object.entries(fields).filter(([, f]) => (f.kind === 'choice' || f.kind === 'choices') && typeof f.options === 'function');
  const loaded: Record<string, Field> = { ...fields };
  // A list's rows may have options of their own to load.
  for (const [name, f] of Object.entries(fields)) {
    if (f.kind === 'list' && hasRequestOptions(f.fields)) loaded[name] = { ...f, fields: await loadOptions(f.fields, ctx) };
  }
  for (const [name, f] of loading) {
    const options = await (f as { options: LoadOptions }).options(ctx);
    if (!Array.isArray(options) || !options.every((o) => o && typeof o.value === 'string' && typeof o.label === 'string')) {
      throw new Error(`The options loaded for "${f.label}" must be a list of { value, label } strings.`);
    }
    loaded[name] = { ...f, options } as Field;
  }
  return loaded as F;
}

/** Whether any field, or any field in a list's rows, has options loaded per request. */
export function hasRequestOptions(fields: Fields): boolean {
  return Object.values(fields).some((f) => ((f.kind === 'choice' || f.kind === 'choices') && typeof f.options === 'function') || (f.kind === 'list' && hasRequestOptions(f.fields)));
}

/** The largest file a file field may allow. */
export const MAX_FILE_BYTES = 50_000_000;

function readableBytes(n: number): string {
  return n >= 1_000_000 ? `${Math.floor(n / 100_000) / 10} MB` : n >= 1000 ? `${Math.floor(n / 100) / 10} KB` : `${n} bytes`;
}

// The first bytes of common types, so a file claiming to be one is checked.
const SIGNATURES: Record<string, (b: Uint8Array) => boolean> = {
  'image/jpeg': (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/png': (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x),
  'image/gif': (b) => String.fromCharCode(...b.slice(0, 6)) === 'GIF87a' || String.fromCharCode(...b.slice(0, 6)) === 'GIF89a',
  'image/webp': (b) => String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP',
  'application/pdf': (b) => String.fromCharCode(...b.slice(0, 5)) === '%PDF-',
};

/**
 * Errors for files whose first bytes do not match the type they claim, for
 * the types Pexis knows (JPEG, PNG, GIF, WebP, PDF), by field name. Run after
 * validate(); it reads at most 16 bytes of each file.
 *
 * @category plugins
 * @param fields The action's fields.
 * @param values The values validate() returned.
 */
export async function checkFileContents(fields: Fields, values: Record<string, unknown>): Promise<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const [name, f] of Object.entries(fields)) {
    if (f.kind !== 'file') continue;
    const value = values[name];
    for (const file of Array.isArray(value) ? value : [value]) {
      if (!(file instanceof File)) continue;
      const check = SIGNATURES[file.type.toLowerCase()];
      if (check && !check(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) {
        errors[name] = `${f.maxCount ? `${f.label}: ${file.name}` : f.label} is not a ${file.type.split('/')[1]!.toUpperCase()} file.`;
        break;
      }
    }
  }
  return errors;
}
