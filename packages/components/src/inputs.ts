// More kinds of form input, built on defineFieldKind. Each renders a standard
// HTML control whose attributes state the same rules as its JSON Schema, so the
// browser checks for people exactly what agents are told, and the server checks
// both. Use them in an action's input like the built-in fields:
//
//   input: { time: inputs.time({ label: 'Arrival time' }) }

import { defineFieldKind, html, raw, type FieldBase, type SafeHtml } from '@pexis/core';

const TIME = '([01][0-9]|2[0-3]):[0-5][0-9]';
const DATE_TIME = '[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]';
const COLOR = '#[0-9a-fA-F]{6}';

function text(value: unknown): string {
  return value === undefined || value === null ? '' : String(value);
}

function matches(pattern: string, raw: unknown): raw is string {
  return typeof raw === 'string' && new RegExp(`^(?:${pattern})$`).test(raw);
}

// The pattern attribute does nothing on time, datetime-local and color inputs
// (the browser's own picker already limits the value), but it tells agents
// reading the form the exact format, and keeps the form and the schema equal.

/** A time of day, HH:MM, 24-hour. The browser shows a time picker in the visitor's own format. */
export const time = defineFieldKind<FieldBase, string>({
  name: 'time',
  schema: () => ({ type: 'string', pattern: `^(?:${TIME})$` }),
  control: (_f, p) => html`<input type="time"${p.attributes} pattern="${TIME}" value="${text(p.value)}">`,
  parse: (value, f) => (matches(TIME, value) ? { value } : { error: `${f.label} must be a time in the form HH:MM.` }),
  describe: () => 'time of day, HH:MM',
});

/** A local date and time, YYYY-MM-DDTHH:MM, with no time zone. Store the zone separately if it matters. */
export const dateTime = defineFieldKind<FieldBase, string>({
  name: 'date-time',
  schema: () => ({ type: 'string', pattern: `^(?:${DATE_TIME})$` }),
  control: (_f, p) => html`<input type="datetime-local"${p.attributes} pattern="${DATE_TIME}" value="${text(p.value)}">`,
  parse: (value, f) => {
    if (!matches(DATE_TIME, value)) return { error: `${f.label} must be a date and time in the form YYYY-MM-DDTHH:MM.` };
    // Rejects dates that do not exist, such as 31 February.
    const day = value.slice(0, 10);
    return new Date(`${day}T00:00:00Z`).toISOString().startsWith(day) ? { value } : { error: `${f.label} is not a real date.` };
  },
  describe: () => 'local date and time',
});

/** A color, as #rrggbb. */
export const color = defineFieldKind<FieldBase, string>({
  name: 'color',
  schema: () => ({ type: 'string', pattern: `^(?:${COLOR})$` }),
  control: (_f, p) => html`<input type="color"${p.attributes} pattern="${COLOR}" value="${text(p.value) || '#000000'}">`,
  parse: (value, f) => (matches(COLOR, value) ? { value: value.toLowerCase() } : { error: `${f.label} must be a color such as #1b3a5c.` }),
  describe: () => 'color, #rrggbb',
});

/** The options of inputs.range(): the field's label and the like, and its limits. */
export interface RangeOptions extends FieldBase {
  /** The lowest value, a whole number below max. Shown at the slider's start. */
  min: number;
  /** The highest value, a whole number above min. Shown at the slider's end. */
  max: number;
}

/** A whole number picked on a slider, with its limits shown beside it. */
export const range = defineFieldKind<RangeOptions, number>({
  name: 'range',
  schema: (f) => ({ type: 'integer', minimum: f.min, maximum: f.max }),
  control: (f, p) => {
    if (!Number.isInteger(f.min) || !Number.isInteger(f.max) || f.min >= f.max) throw new Error(`range "${f.label}": min and max must be whole numbers, min below max.`);
    const value = p.value === undefined || p.value === '' ? Math.round((f.min + f.max) / 2) : text(p.value);
    // The limits sit outside the input, as plain text, so screen readers read
    // them with the slider and agents get them from min and max.
    return html`<span class="px-range"><span aria-hidden="true">${f.min}</span> <input type="range"${p.attributes} min="${f.min}" max="${f.max}" value="${value}"> <span aria-hidden="true">${f.max}</span></span>`;
  },
  parse: (value, f) => {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(n)) return { error: `${f.label} must be a whole number.` };
    if (n < f.min || n > f.max) return { error: `${f.label} must be between ${f.min} and ${f.max}.` };
    return { value: n };
  },
  describe: (f) => `whole number, ${f.min} to ${f.max}, on a slider`,
});

/** The options of inputs.amount(): the field's label and the like, its currency and its limits. */
export interface AmountOptions extends FieldBase {
  /** ISO 4217 code, such as "USD" or "EUR". Shown beside the input. */
  currency: string;
  /**
   * The smallest amount allowed, in the currency's main unit.
   *
   * @default 0
   */
  min?: number;
  /** The largest amount allowed, in the currency's main unit. No limit when left out. */
  max?: number;
}

/**
 * An amount of money, in the currency's main unit (dollars, not cents), with
 * at most two decimal places. Store it as cents: Math.round(amount * 100).
 */
export const amount = defineFieldKind<AmountOptions, number>({
  name: 'amount',
  schema: (f) => {
    const s: Record<string, unknown> = { type: 'number' };
    s.minimum = f.min ?? 0;
    if (f.max !== undefined) s.maximum = f.max;
    return s;
  },
  control: (f, p) => {
    if (!/^[A-Z]{3}$/.test(f.currency)) throw new Error(`amount "${f.label}": currency must be a three-letter code such as "USD".`);
    const max = f.max === undefined ? '' : html` max="${f.max}"`;
    return html`<span class="px-amount"><abbr title="${f.currency}">${f.currency}</abbr> <input type="number" step="0.01" inputmode="decimal"${p.attributes} min="${f.min ?? 0}"${max} value="${text(p.value)}"></span>`;
  },
  parse: (value, f) => {
    const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
    if (!Number.isFinite(n)) return { error: `${f.label} must be an amount.` };
    // Compare in cents so 0.1 + 0.2 style rounding never rejects a valid amount.
    if (Math.abs(n * 100 - Math.round(n * 100)) > 1e-6) return { error: `${f.label} can have at most two decimal places.` };
    if (n < (f.min ?? 0)) return { error: `${f.label} must be at least ${f.min ?? 0}.` };
    if (f.max !== undefined && n > f.max) return { error: `${f.label} must be at most ${f.max}.` };
    return { value: Math.round(n * 100) / 100 };
  },
  describe: (f) => `amount in ${f.currency}`,
});

/** The options of inputs.radio(): the field's label and the like, and its choices. */
export interface RadioOptions<V extends string = string> extends FieldBase {
  /** The choices, in order: the value sent for each and the label people see. */
  options: readonly { value: V; label: string }[];
}

/** One choice from a few options, all visible at once. Use field.choice for a long list. */
export const radio = defineFieldKind<RadioOptions, string>({
  name: 'radio',
  group: true,
  schema: (f) => ({ type: 'string', enum: f.options.map((o) => o.value) }),
  control: (f, p) => {
    const items: SafeHtml[] = f.options.map((o, i) => {
      const id = `${p.id}-${i}`;
      const description = f.description ? html` px-description="${f.description}"` : '';
      return html`<div class="px-radio"><input type="radio" id="${id}" name="${p.name}" value="${o.value}"${description}${p.required ? raw(' required') : ''}${p.invalid ? raw(' aria-invalid="true"') : ''}${o.value === text(p.value) ? raw(' checked') : ''}> <label for="${id}">${o.label}</label></div>`;
    });
    return html`${items}`;
  },
  parse: (value, f) =>
    typeof value === 'string' && f.options.some((o) => o.value === value)
      ? { value }
      : { error: `${f.label} must be one of: ${f.options.map((o) => o.label).join(', ')}.` },
  describe: (f) => `one of ${f.options.length} options`,
});
