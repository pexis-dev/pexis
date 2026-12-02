// Escaping by default: every interpolated value is escaped unless it is
// already SafeHtml. Model output and user input can only reach the page as text.

// At runtime, trusted HTML is marked with a registered symbol. JSON cannot
// create symbols, so parsed data (including model output) can never pass as
// trusted HTML. The type uses a plain brand property instead, so two copies of
// the package (source and build, or two versions) still agree on the type.
import { classNames, isStyleSheet } from './styles.js';
import { BLOCKED_URL, isScriptUrl, URL_ATTRIBUTES } from './urls.js';

const SAFE = Symbol.for('pexis.safe-html');

export interface SafeHtml {
  /** Type-level brand only; the runtime check uses a symbol. */
  readonly ' pexisSafeHtml': true;
  readonly value: string;
  toString(): string;
}

/**
 * What components and pages return. JSX output is synchronous SafeHtml unless
 * an async component is somewhere in the tree, in which case it is a promise.
 */
export type Markup = SafeHtml | Promise<SafeHtml>;

function safe(value: string): SafeHtml {
  return { [SAFE]: true, value, toString: () => value } as unknown as SafeHtml;
}

export function isSafeHtml(v: unknown): v is SafeHtml {
  return typeof v === 'object' && v !== null && SAFE in v;
}

export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** Marks a trusted string as HTML. Never pass user or model input to this. */
export function raw(value: string): SafeHtml {
  return safe(value);
}

function render(v: unknown): string {
  if (v === null || v === undefined || v === false || v === true) return '';
  if (isSafeHtml(v)) return v.value;
  // class="${card}" in a template: record the style and print its class name.
  if (isStyleSheet(v)) return classNames(v);
  if (Array.isArray(v)) return v.map(render).join('');
  if (v instanceof Promise) {
    throw new Error('An async value was passed to html``. Await it first, or write the markup in JSX, which waits for async components.');
  }
  return escapeHtml(String(v));
}

/**
 * The attribute a value starts, when the text before it ends by opening one:
 * href=" or src=' or action=. A scan from the end rather than a regular
 * expression, so long template text costs one pass.
 */
function attributeOpenedAtEnd(text: string): string | null {
  let i = text.length - 1;
  if (text[i] === '"' || text[i] === "'") i--;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  if (text[i] !== '=') return null;
  i--;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  const end = i + 1;
  while (i >= 0 && /[a-zA-Z:-]/.test(text[i]!)) i--;
  return end > i + 1 ? text.slice(i + 1, end).toLowerCase() : null;
}

/**
 * Tagged template for HTML, for code without a JSX build step. Always quote
 * attribute values: escaping protects quoted attributes and text, not
 * unquoted attribute positions. Synchronous JSX output can be interpolated.
 * Values at the start of a URL attribute (href, src, action and others) are
 * checked as JSX checks them: a javascript: URL is replaced, never rendered.
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  let out = strings[0] ?? '';
  // Text of the URL attribute so far, while it is still made only of values:
  // the scheme is decided there, so "${''}${'javascript:…'}" is caught too.
  let urlStart: string | null = null;
  for (let i = 0; i < values.length; i++) {
    const before = strings[i] ?? '';
    if (before !== '' || i === 0) {
      const opened = attributeOpenedAtEnd(before);
      urlStart = opened && URL_ATTRIBUTES.has(opened) ? '' : null;
    }
    const value = values[i];
    let rendered = render(value);
    if (urlStart !== null && !isSafeHtml(value)) {
      const text = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
      if (isScriptUrl(urlStart + text)) {
        console.warn('[pexis] Blocked a javascript: URL in an html`` template.');
        rendered = escapeHtml(BLOCKED_URL);
      }
      urlStart += text;
    }
    out += rendered + (strings[i + 1] ?? '');
  }
  return safe(out);
}

/** Waits for any async components and returns the final markup. */
export async function renderToString(markup: Markup | null | undefined): Promise<string> {
  if (markup === null || markup === undefined) return '';
  const value: unknown = await markup;
  // Plain text or a number, as a .jsx render might return: shown as escaped text.
  if (typeof value === 'string' || typeof value === 'number') return escapeHtml(String(value));
  if (!isSafeHtml(value)) throw new Error(`A render returned ${typeof value}, not markup. Return JSX, html\`...\`, text or null.`);
  return value.value;
}

export function htmlResponse(body: SafeHtml, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(`<!doctype html>\n${body.value}`, { ...init, headers });
}
