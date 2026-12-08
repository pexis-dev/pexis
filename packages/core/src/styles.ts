// Component styles. A component declares its CSS next to its markup:
//
//   const card = css`
//     padding: 1rem;
//     h2 { margin: 0 }
//   `;
//   const Card = ({ title }) => <section class={card}><h2>{title}</h2></section>;
//
// css`` gives the rules a unique class and wraps them with native CSS nesting,
// so they only apply inside that component. Each page inlines the CSS of the
// components it actually rendered, nothing else: no unused CSS, no extra
// request, no build step. globalCss`` is for site-wide rules.

import { peekContext } from './context.js';
import type { Context } from './types.js';

const STYLE = Symbol.for('pexis.style');
const USED = Symbol.for('pexis.used-styles');

/** Scoped styles from css``: used as a class, and sent only with pages that use them. */
export interface StyleSheet {
  /** Type-level brand only; the runtime check uses a symbol. */
  readonly ' pexisStyle': true;
  /** The generated class name, for example "px-1k9z0a". */
  readonly className: string;
  /** The scoped, minified CSS. */
  readonly text: string;
  /** The class name, so the sheet can be used where a class string is expected. */
  toString(): string;
}

/** Site-wide styles from globalCss``, for createApp({ styles }). */
export interface GlobalStyle {
  /** Type-level brand only. */
  readonly ' pexisGlobalStyle': true;
  /** The minified CSS. */
  readonly text: string;
}

// Every scoped sheet ever created, for hosts without request context storage:
// there, every page includes all of them rather than losing styles. Shared on
// globalThis so two copies of the core in one process still agree.
const REGISTRY = Symbol.for('pexis.style-registry');
const registry: Map<string, StyleSheet> = ((globalThis as { [REGISTRY]?: Map<string, StyleSheet> })[REGISTRY] ??= new Map());

/**
 * Whether a value is a scoped style sheet from css``.
 *
 * @category plugins
 * @param v Anything.
 */
export function isStyleSheet(v: unknown): v is StyleSheet {
  return typeof v === 'object' && v !== null && STYLE in v;
}

function hash(text: string): string {
  // FNV-1a, 32-bit: short, stable class names from the CSS itself.
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// What interpolate() refuses in a string, as far as a type can tell: a value
// known when the code is written, such as "[name='email']", fails the
// type-check instead of the server's start. The case-insensitive url( and any
// value only known at run time are still checked by interpolate().
type Unsafe = '"' | "'" | '\\' | 'url(' | 'URL(' | '{' | '}' | ';' | '<' | '>' | '/*';
type CssValues<V extends readonly unknown[]> = {
  [K in keyof V]: V[K] extends `${string}${Unsafe}${string}` ? 'A css value cannot hold a quote, a backslash, url(, a brace, a semicolon, < or > or /*: write those in the template itself' : V[K];
};

function interpolate(strings: TemplateStringsArray, values: readonly unknown[]): string {
  let out = strings[0] ?? '';
  values.forEach((value, i) => {
    if (typeof value === 'number') out += String(value);
    else if (typeof value === 'string') {
      // Values are for tokens such as colors and sizes, never structure.
      if (/[{};<>]|\/\*/.test(value)) throw new Error(`css\`\`: the value "${value.slice(0, 40)}" contains characters that could change the CSS structure.`);
      // Quotes and backslashes could end a string or escape its end, and url(
      // makes the browser fetch an address: none of them belong in a token.
      if (/["'\\]|url\(/i.test(value)) throw new Error(`css\`\`: the value "${value.slice(0, 40)}" contains a quote, a backslash or url(, which could end a string or load an address. Write strings and url() in the template itself; for an attribute selector, [name=email] needs no quotes.`);
      out += value;
    } else if (isStyleSheet(value)) out += `.${value.className}`;
    else throw new Error(`css\`\`: interpolate strings, numbers or other css\`\` classes, not ${typeof value}.`);
    out += strings[i + 1] ?? '';
  });
  return out;
}

/**
 * Removes comments and line indentation. Deliberately conservative: it never
 * touches spaces inside a line, so CSS strings such as content: "a; b" keep
 * their exact text. Compression on the wire does the rest.
 *
 * @category plugins
 * @param input CSS.
 */
export function minifyCss(input: string): string {
  return withoutComments(input)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' ')
    .trim();
}

// A scan rather than a regular expression, so an unclosed "/*" costs one pass
// instead of one pass per character.
function withoutComments(input: string): string {
  let out = '';
  let at = 0;
  for (;;) {
    const start = input.indexOf('/*', at);
    if (start === -1) return out + input.slice(at);
    out += input.slice(at, start);
    const end = input.indexOf('*/', start + 2);
    // An unclosed comment runs to the end, as in a browser.
    if (end === -1) return out;
    at = end + 2;
  }
}

// Keeps CSS from closing its <style> element.
const safeForStyleTag = (text: string): string => text.replace(/<\/(style)/gi, '<\\/$1');

/**
 * Scoped component styles. Use the result as a class: class={card} or
 * class={[card, other]}. Only pages that render it receive its CSS.
 *
 * @param strings The CSS's literal parts.
 * @param values Values placed into the CSS as text: tokens such as colors and sizes, or other `css` classes. A quote, a backslash, `url(`, a brace, a semicolon, `<`, `>` or a comment is refused: a value the code spells out fails the type-check, and any other throws.
 * @example
 * ```tsx
 * const card = css`padding: 1rem; border: 1px solid #ddd;`;
 * export const Card = ({ children }) => <div class={card}>{children}</div>;
 * ```
 */
export function css<const V extends readonly (string | number | StyleSheet)[]>(strings: TemplateStringsArray, ...values: CssValues<V>): StyleSheet {
  const body = minifyCss(interpolate(strings, values));
  const className = `px-${hash(body)}`;
  const existing = registry.get(className);
  if (existing) return existing;
  const text = safeForStyleTag(`.${className}{${body}}`);
  const sheet = { [STYLE]: true, className, text, toString: () => className } as unknown as StyleSheet;
  registry.set(className, sheet);
  return sheet;
}

/**
 * Site-wide styles, included on every page: pass to createApp({ styles }).
 *
 * @param strings The CSS's literal parts.
 * @param values Values placed into the CSS as text, refused as for `css`.
 * @example
 * ```ts
 * const base = globalCss`body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }`;
 * createApp({ origin, styles: [base] });
 * ```
 */
export function globalCss<const V extends readonly (string | number | StyleSheet)[]>(strings: TemplateStringsArray, ...values: CssValues<V>): GlobalStyle {
  return { text: safeForStyleTag(minifyCss(interpolate(strings, values))) } as GlobalStyle;
}

// --- Per-request tracking ---------------------------------------------------------

type Tracked = Context & { [USED]?: Map<string, StyleSheet> };

/** Records that a sheet was used while rendering the current request. */
export function trackStyle(sheet: StyleSheet): void {
  const ctx = peekContext() as Tracked | undefined;
  if (!ctx) return;
  (ctx[USED] ??= new Map()).set(sheet.className, sheet);
}

/** The sheets a request used, in first-use order. Falls back to all sheets when tracking is unavailable. */
export function usedStyles(ctx: Context, tracking: boolean): StyleSheet[] {
  if (!tracking) return [...registry.values()];
  return [...((ctx as Tracked)[USED]?.values() ?? [])];
}

/** Resolves a class attribute value: strings, sheets, arrays, and falsy values to skip. */
export function classNames(value: unknown): string {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (isStyleSheet(value)) {
    trackStyle(value);
    return value.className;
  }
  if (Array.isArray(value)) return value.map(classNames).filter(Boolean).join(' ');
  throw new Error(`class: expected text, css\`\` classes or an array of them, not ${typeof value}.`);
}
