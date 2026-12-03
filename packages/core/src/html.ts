// Escaping by default: every interpolated value is escaped unless it is
// already SafeHtml. Model output and user input can only reach the page as text.

// At runtime, trusted HTML is marked with a registered symbol. JSON cannot
// create symbols, so parsed data (including model output) can never pass as
// trusted HTML. The type uses a plain brand property instead, so two copies of
// the package (source and build, or two versions) still agree on the type.
import { classNames, isStyleSheet } from './styles.js';
import { BLOCKED_URL, isScriptUrl, URL_ATTRIBUTES } from './urls.js';

const SAFE = Symbol.for('pexis.safe-html');

/**
 * Markup Pexis trusts: made by JSX, the `html` template or raw(). Anything
 * else interpolated into a page is escaped as text.
 */
export interface SafeHtml {
  /** Type-level brand only; the runtime check uses a symbol. */
  readonly ' pexisSafeHtml': true;
  /** The HTML. */
  readonly value: string;
  /** The HTML, so it can be used where a string is expected. */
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

/**
 * Whether a value is trusted markup. JSON can never produce one, so parsed
 * data (model output included) never passes.
 *
 * @category plugins
 * @param v Anything.
 */
export function isSafeHtml(v: unknown): v is SafeHtml {
  return typeof v === 'object' && v !== null && SAFE in v;
}

/**
 * Escapes text for HTML: `&`, `<`, `>`, `"` and `'`.
 *
 * @param s The text.
 */
export function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Marks a trusted string as HTML. Never pass user or model input to this.
 *
 * @param value Markup you wrote yourself.
 */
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
 * Where a value lands in the markup written so far: in text, inside a tag but
 * outside any attribute value, in a quoted or unquoted attribute value (and
 * which attribute), or inside <script> or <style>. The template only sees
 * text, so it works this out the way a browser would read the markup, enough
 * to refuse the places where escaping does not make a value safe.
 */
type Place = { kind: 'text' } | { kind: 'raw-text'; tag: string } | { kind: 'tag' } | { kind: 'value'; attribute: string; quoted: boolean };

const RAW_TEXT_OPEN = /<(script|style)\b[^>]*>(?![\s\S]*<\/\1\s*>)/i;

function placeAtEnd(markup: string): Place {
  const rawText = RAW_TEXT_OPEN.exec(markup);
  if (rawText) return { kind: 'raw-text', tag: rawText[1]!.toLowerCase() };
  const open = markup.lastIndexOf('<');
  if (open === -1 || markup.lastIndexOf('>') > open || !/^<[a-zA-Z]/.test(markup.slice(open, open + 2))) return { kind: 'text' };
  // Inside a start tag: walk its attributes, minding quotes, to see where the end is.
  const tag = markup.slice(open + 1);
  let i = tag.search(/[\s/]|$/);
  let name = '';
  while (i < tag.length) {
    const c = tag[i]!;
    if (/[\s/]/.test(c)) {
      i++;
      continue;
    }
    const nameMatch = /^[^\s/>=]+/.exec(tag.slice(i));
    name = nameMatch ? nameMatch[0].toLowerCase() : '';
    i += nameMatch ? nameMatch[0].length : 1;
    while (i < tag.length && /\s/.test(tag[i]!)) i++;
    if (tag[i] !== '=') continue;
    i++;
    while (i < tag.length && /\s/.test(tag[i]!)) i++;
    if (i >= tag.length) return { kind: 'value', attribute: name, quoted: false };
    const quote = tag[i];
    if (quote === '"' || quote === "'") {
      const close = tag.indexOf(quote, i + 1);
      if (close === -1) return { kind: 'value', attribute: name, quoted: true };
      i = close + 1;
    } else {
      const end = tag.slice(i).search(/\s/);
      if (end === -1) return { kind: 'value', attribute: name, quoted: false };
      i += end;
    }
  }
  return { kind: 'tag' };
}

/** Throws when a value would land where escaping does not protect it. */
function checkPlace(markup: string, value: unknown): void {
  const empty = value === null || value === undefined || value === false || value === true || value === '';
  if (empty) return;
  const place = placeAtEnd(markup);
  const trusted = isSafeHtml(value) || isStyleSheet(value);
  if (place.kind === 'raw-text' && !trusted) {
    throw new Error(`html\`\`: a value inside <${place.tag}> is not escaped by the browser, so text there could end the element or run as code. Pass trusted markup with raw(), or build the ${place.tag} another way.`);
  }
  if (place.kind === 'tag' && !trusted) {
    throw new Error('html``: a value between attributes could add attributes of its own, such as an event handler. Put values inside quoted attribute values, or pass trusted markup such as html`checked`.');
  }
  if (place.kind === 'value') {
    if (/^on/.test(place.attribute)) {
      throw new Error(`html\`\`: ${place.attribute}="…" runs its value as code, so no value may go in an event handler attribute. Pexis renders HTML on the server: use an action, or a script file.`);
    }
    if (place.attribute === 'srcdoc' && !trusted) {
      throw new Error('html``: srcdoc is read as a whole HTML document, so escaping does not make text safe there. Pass trusted markup with raw().');
    }
    if (!place.quoted) {
      throw new Error(`html\`\`: the value of ${place.attribute}= is not in quotes, so a space in it could add attributes. Write ${place.attribute}="\${…}".`);
    }
  }
}

/**
 * Tagged template for HTML, for code without a JSX build step. Escaping
 * protects text and quoted attribute values, so a value anywhere else (an
 * event handler, an unquoted value, between attributes, inside script, style
 * or srcdoc) throws, as the JSX runtime refuses the same things. Synchronous JSX output can be interpolated.
 * Values at the start of a URL attribute (href, src, action and others) are
 * checked as JSX checks them: a javascript: URL is replaced, never rendered.
 *
 * @param strings The template's literal parts.
 * @param values The values, escaped unless they are trusted markup.
 * @example
 * ```ts
 * html`<p>Hello, ${name}.</p><a href="${url}">More</a>`
 * ```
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
    checkPlace(out, value);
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

/**
 * Waits for any async components and returns the final markup.
 *
 * @param markup What a component or page returned.
 */
export async function renderToString(markup: Markup | null | undefined): Promise<string> {
  if (markup === null || markup === undefined) return '';
  const value: unknown = await markup;
  // Plain text or a number, as a .jsx render might return: shown as escaped text.
  if (typeof value === 'string' || typeof value === 'number') return escapeHtml(String(value));
  if (!isSafeHtml(value)) throw new Error(`A render returned ${typeof value}, not markup. Return JSX, html\`...\`, text or null.`);
  return value.value;
}

/**
 * A `Response` from markup, with the doctype and an HTML content type.
 *
 * @category plugins
 * @param body The document.
 * @param init Status and headers.
 */
export function htmlResponse(body: SafeHtml, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  if (!headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8');
  return new Response(`<!doctype html>\n${body.value}`, { ...init, headers });
}
