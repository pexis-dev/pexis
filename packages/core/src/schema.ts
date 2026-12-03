// Field definitions for action input. Each kind maps one-to-one onto an HTML
// control and a JSON Schema property, so the form a person sees and the tool
// an agent sees can be derived from the same definition and checked for parity.

import type { SafeHtml } from './html.js';

export interface FieldBase {
  label: string;
  description?: string;
  optional?: boolean;
}

export interface TextField extends FieldBase {
  kind: 'text';
  min?: number;
  max?: number;
  format?: 'email' | 'url' | 'tel';
  /** HTML pattern semantics: must match the whole value. */
  pattern?: string;
  multiline?: boolean;
  /** Passed to the HTML autocomplete attribute. Not part of the schema. */
  autocomplete?: string;
}

export interface IntegerField extends FieldBase {
  kind: 'integer';
  min?: number;
  max?: number;
}

export interface NumberField extends FieldBase {
  kind: 'number';
  min?: number;
  max?: number;
}

export interface DateField extends FieldBase {
  kind: 'date';
  /** ISO date, YYYY-MM-DD. */
  min?: string;
  max?: string;
}

export interface ChoiceOption<V extends string = string> {
  value: V;
  label: string;
}

export interface ChoiceField<V extends string = string> extends FieldBase {
  kind: 'choice';
  options: readonly ChoiceOption<V>[];
}

/**
 * Any number of options, as a group of checkboxes sharing one name. Like a
 * single checkbox, none checked is a valid answer (an empty list), because
 * HTML cannot require "at least one" of a group without a script.
 */
export interface ChoicesField<V extends string = string> extends Omit<FieldBase, 'optional'> {
  kind: 'choices';
  options: readonly ChoiceOption<V>[];
}

// A boolean is a checkbox: absent means false, so it is never "required".
export interface BooleanField extends Omit<FieldBase, 'optional'> {
  kind: 'boolean';
}

/** What a custom field kind gets to render its control. */
export interface ControlProps {
  id: string;
  name: string;
  /** The value to show (after a failed submission, for example). */
  value: unknown;
  required: boolean;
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

export interface CustomField<O extends FieldBase = FieldBase, V = unknown> extends FieldBase {
  kind: 'custom';
  fieldKind: FieldKind<O, V>;
}

export type Field =
  | TextField
  | IntegerField
  | NumberField
  | DateField
  | ChoiceField
  | ChoicesField
  | BooleanField
  | CustomField<any, any>;

/** Defines a new field kind. Returns a function to use it in action inputs. */
export function defineFieldKind<O extends FieldBase, V>(kind: FieldKind<O, V>): <const P extends O>(options: P) => P & CustomField<O, V> {
  if (!/^[a-z][a-z0-9-]*$/.test(kind.name)) throw new Error(`defineFieldKind: "${kind.name}" must be lowercase letters, digits and hyphens.`);
  return (options) => ({ ...options, kind: 'custom', fieldKind: kind }) as never;
}

export type Fields = Record<string, Field>;

type ValueOf<F> = F extends CustomField<any, infer V>
  ? V
  : F extends TextField | DateField
  ? string
  : F extends IntegerField | NumberField
    ? number
    : F extends BooleanField
      ? boolean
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

export const field = {
  text<const O extends Without<TextField, 'kind'>>(options: O): O & { kind: 'text' } {
    return { ...options, kind: 'text' };
  },
  integer<const O extends Without<IntegerField, 'kind'>>(options: O): O & { kind: 'integer' } {
    return { ...options, kind: 'integer' };
  },
  number<const O extends Without<NumberField, 'kind'>>(options: O): O & { kind: 'number' } {
    return { ...options, kind: 'number' };
  },
  date<const O extends Without<DateField, 'kind'>>(options: O): O & { kind: 'date' } {
    return { ...options, kind: 'date' };
  },
  choice<const V extends string, const O extends Without<ChoiceField<V>, 'kind'>>(
    options: O & { options: readonly ChoiceOption<V>[] },
  ): O & { kind: 'choice'; options: readonly ChoiceOption<V>[] } {
    return { ...options, kind: 'choice' };
  },
  /** Any number of the options, as checkboxes. The value is a list, empty when none is checked. */
  choices<const V extends string, const O extends Without<ChoicesField<V>, 'kind'>>(
    options: O & { options: readonly ChoiceOption<V>[] },
  ): O & { kind: 'choices'; options: readonly ChoiceOption<V>[] } {
    // With one option the group would read as a single yes-or-no checkbox.
    if (options.options.length < 2) throw new Error(`field.choices "${options.label}" needs at least two options; use field.boolean for one.`);
    return { ...options, kind: 'choices' };
  },
  boolean<const O extends Without<BooleanField, 'kind'>>(options: O): O & { kind: 'boolean' } {
    return { ...options, kind: 'boolean' };
  },
};

export function isRequired(f: Field): boolean {
  return f.kind !== 'boolean' && f.kind !== 'choices' && !f.optional;
}

// --- JSON Schema -----------------------------------------------------------

export type JsonSchemaProperty = Record<string, unknown>;

export interface ObjectSchema {
  type: 'object';
  properties: Record<string, JsonSchemaProperty>;
  required: string[];
  additionalProperties: false;
}

function compact(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

export function fieldSchema(f: Field): JsonSchemaProperty {
  const base = { title: f.label, description: f.description };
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
    case 'choice':
      return compact({ ...base, type: 'string', enum: f.options.map((o) => o.value) });
    case 'choices':
      return compact({ ...base, type: 'array', items: { type: 'string', enum: f.options.map((o) => o.value) }, uniqueItems: true });
    case 'boolean':
      return compact({ ...base, type: 'boolean' });
    case 'custom':
      return compact({ ...base, ...f.fieldKind.schema(f) });
  }
}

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

function checkField(f: Field, raw: unknown): { value?: unknown; error?: string } {
  if (f.kind === 'boolean') {
    if (isMissing(raw) || raw === false || raw === 'false') return { value: false };
    if (raw === true || raw === 'on' || raw === 'true') return { value: true };
    return { error: `${f.label} must be true or false.` };
  }

  if (f.kind === 'choices') {
    // A form sends one value per checked box: none, one (a string) or several.
    const list = isMissing(raw) ? [] : typeof raw === 'string' ? [raw] : raw;
    const allowed = f.options.map((o) => o.value);
    if (!Array.isArray(list) || !list.every((v) => typeof v === 'string' && allowed.includes(v)))
      return { error: `${f.label} must be a list of: ${allowed.join(', ')}.` };
    if (new Set(list).size !== list.length) return { error: `${f.label} lists the same choice twice.` };
    return { value: list };
  }

  if (isMissing(raw)) {
    return f.optional ? {} : { error: `${f.label} is required.` };
  }

  switch (f.kind) {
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
      if (typeof raw !== 'string' || !f.options.some((o) => o.value === raw))
        // The values, which are what agents send; labels may themselves contain commas.
        return { error: `${f.label} must be one of: ${f.options.map((o) => o.value).join(', ')}.` };
      return { value: raw };
    }
    case 'custom': {
      const result = f.fieldKind.parse(raw, f);
      return 'error' in result ? { error: result.error } : { value: result.value };
    }
  }
}

/**
 * Validates and coerces raw input (from a form submission or JSON) against the
 * fields. Unknown keys are dropped, so hidden inputs such as CSRF tokens do not
 * leak into the action's input.
 */
function isWebUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return (protocol === 'https:' || protocol === 'http:') && hostname !== '';
}

export function validate<F extends Fields>(
  fields: F,
  input: Record<string, unknown>,
): ValidationResult<Infer<F>> {
  const value: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [name, f] of Object.entries(fields)) {
    // Own keys only: a field named "constructor" must not read Object.prototype.
    const result = checkField(f, Object.hasOwn(input, name) ? input[name] : undefined);
    if (result.error !== undefined) errors[name] = result.error;
    else if (result.value !== undefined) value[name] = result.value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: value as Infer<F> };
}
