// Field definitions for action input. Each kind maps one-to-one onto an HTML
// control and a JSON Schema property, so the form a person sees and the tool
// an agent sees can be derived from the same definition and checked for parity.

interface FieldBase {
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

// A boolean is a checkbox: absent means false, so it is never "required".
export interface BooleanField extends Omit<FieldBase, 'optional'> {
  kind: 'boolean';
}

export type Field =
  | TextField
  | IntegerField
  | NumberField
  | DateField
  | ChoiceField
  | BooleanField;

export type Fields = Record<string, Field>;

type ValueOf<F> = F extends TextField | DateField
  ? string
  : F extends IntegerField | NumberField
    ? number
    : F extends BooleanField
      ? boolean
      : F extends ChoiceField<infer V>
        ? V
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
  boolean<const O extends Without<BooleanField, 'kind'>>(options: O): O & { kind: 'boolean' } {
    return { ...options, kind: 'boolean' };
  },
};

export function isRequired(f: Field): boolean {
  return f.kind !== 'boolean' && !f.optional;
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
        pattern: f.pattern,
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
    case 'boolean':
      return compact({ ...base, type: 'boolean' });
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

  if (isMissing(raw)) {
    return f.optional ? {} : { error: `${f.label} is required.` };
  }

  switch (f.kind) {
    case 'text': {
      if (typeof raw !== 'string') return { error: `${f.label} must be text.` };
      if (f.min !== undefined && raw.length < f.min)
        return { error: `${f.label} must be at least ${f.min} characters.` };
      if (f.max !== undefined && raw.length > f.max)
        return { error: `${f.label} must be at most ${f.max} characters.` };
      if (f.format === 'email' && !EMAIL.test(raw))
        return { error: `${f.label} must be an email address.` };
      if (f.format === 'url' && !URL.canParse(raw))
        return { error: `${f.label} must be a full web address.` };
      if (f.pattern !== undefined && !new RegExp(`^(?:${f.pattern})$`, 'v').test(raw))
        return { error: `${f.label} is not in the expected format.` };
      return { value: raw };
    }
    case 'integer':
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
      if (!Number.isFinite(n)) return { error: `${f.label} must be a number.` };
      if (f.kind === 'integer' && !Number.isInteger(n))
        return { error: `${f.label} must be a whole number.` };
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
        return { error: `${f.label} must be one of: ${f.options.map((o) => o.label).join(', ')}.` };
      return { value: raw };
    }
  }
}

/**
 * Validates and coerces raw input (from a form submission or JSON) against the
 * fields. Unknown keys are dropped, so hidden inputs such as CSRF tokens do not
 * leak into the action's input.
 */
export function validate<F extends Fields>(
  fields: F,
  input: Record<string, unknown>,
): ValidationResult<Infer<F>> {
  const value: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const [name, f] of Object.entries(fields)) {
    const result = checkField(f, input[name]);
    if (result.error !== undefined) errors[name] = result.error;
    else if (result.value !== undefined) value[name] = result.value;
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: value as Infer<F> };
}
