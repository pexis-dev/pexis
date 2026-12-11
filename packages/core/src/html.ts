// Escaping by default: every interpolated value is escaped unless it is
// already SafeHtml. Model output and user input can only reach the page as text.

// At runtime, trusted HTML is marked with a registered symbol. JSON cannot
// create symbols, so parsed data (including model output) can never pass as
// trusted HTML. The type uses a plain brand property instead, so two copies of
// the package (source and build, or two versions) still agree on the type.
import { classNames, isStyleSheet } from './styles.js';
import { BLOCKED_URL, isScriptUrlAttribute, isUrlLikeAttribute } from './urls.js';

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
 * Where a value lands in the markup written so far: in text, in a tag's name,
 * inside a tag but outside any attribute value, in a quoted or unquoted
 * attribute value (and which attribute), or inside <script> or <style>. The
 * template only sees text, so it works this out the way a browser would read
 * the markup, enough to refuse the places where escaping does not make a
 * value safe.
 */
type Place =
  | { kind: 'text' }
  | { kind: 'raw-text'; tag: string }
  | { kind: 'tag-name' }
  | { kind: 'tag' }
  | { kind: 'value'; attribute: string; quoted: boolean };

type State =
  | 'text'
  | 'tag-open'
  | 'end-tag-open'
  | 'end-tag'
  | 'markup'
  | 'markup-dash'
  | 'comment'
  | 'declaration'
  | 'tag-name'
  | 'before-name'
  | 'name'
  | 'after-name'
  | 'before-value'
  | 'quoted'
  | 'unquoted'
  | 'raw-text';

const RAW_TEXT_TAGS = new Set(['script', 'style']);
// Character tests by code rather than by regular expression: the reader runs
// them on every character of a tag, on every page.
function isSpace(c: string): boolean {
  return c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';
}

function isLetter(c: string): boolean {
  const code = c.charCodeAt(0) | 0x20;
  return code >= 0x61 && code <= 0x7a;
}

/** Where a tag or attribute name that starts at `from` ends: at a space, "/", ">", or `alsoEnds`. */
function nameEnd(text: string, from: number, alsoEnds: string): number {
  let i = from;
  while (i < text.length) {
    const c = text[i]!;
    if (isSpace(c) || c === '/' || c === '>' || c === alsoEnds) return i;
    i++;
  }
  return i;
}

// The character references that could spell a scheme or hide one, decoded
// before the javascript: check as the browser decodes attribute values.
const NAMED_REFERENCES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", colon: ':', tab: '\t', newline: '\n', sol: '/', lpar: '(', rpar: ')' };

function decodeReferences(text: string): string {
  return text.replace(/&(?:#(\d{1,8})|#x([0-9a-f]{1,8})|([a-z]{2,8}));?/gi, (whole, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
    if (dec !== undefined || hex !== undefined) {
      const code = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '�';
    }
    return NAMED_REFERENCES[name!.toLowerCase()] ?? whole;
  });
}

/**
 * One html`` template's markup as it is built, read as a browser's
 * tokenizer reads it, one character at a time and once only: quotes are
 * followed, so a ">" inside an earlier quoted value does not end the tag. A
 * URL attribute's whole value (its literal text and every value in it) is
 * checked for a javascript: URL once its closing quote is read.
 */
class Template {
  out = '';
  private at = 0;
  private state: State = 'text';
  private tag = '';
  private attribute = '';
  private quote = '';
  /** The URL attribute being read: where its value starts in out, its text so far, and whether a value from outside the template is in it. */
  private url: { start: number; text: string; untrusted: boolean } | null = null;

  /** Adds the template's own text. */
  literal(text: string): void {
    this.out += text;
    this.read();
  }

  /** Adds a value, after checking that escaping protects it where it lands. */
  value(value: unknown): void {
    const place = this.place();
    checkPlace(place, value);
    const rendered = render(value);
    if (place.kind === 'value' && this.url && rendered !== '' && !isSafeHtml(value) && !isStyleSheet(value)) this.url.untrusted = true;
    this.out += rendered;
    this.read();
  }

  /** The markup, with a URL attribute left open at the end checked too. */
  finish(): string {
    if (this.state === 'quoted') this.closeValue(this.out.length);
    return this.out;
  }

  private place(): Place {
    switch (this.state) {
      case 'tag-open':
      case 'end-tag-open':
      case 'end-tag':
        return { kind: 'tag-name' };
      case 'tag-name':
      case 'before-name':
      case 'name':
      case 'after-name':
        return { kind: 'tag' };
      case 'before-value':
      case 'unquoted':
        return { kind: 'value', attribute: this.attribute, quoted: false };
      case 'quoted':
        return { kind: 'value', attribute: this.attribute, quoted: true };
      case 'raw-text':
        return { kind: 'raw-text', tag: this.tag };
      default:
        return { kind: 'text' };
    }
  }

  /** The end of a start tag: <script> and <style> hold raw text until their end tag. */
  private endStartTag(): void {
    this.state = RAW_TEXT_TAGS.has(this.tag) ? 'raw-text' : 'text';
  }

  /**
   * Checks a URL attribute's value, which ends at `end` in out, and replaces
   * it when it would run as script. Returns where the value now ends.
   */
  private closeValue(end: number): number {
    const url = this.url;
    this.url = null;
    if (!url || !url.untrusted || !isScriptUrlAttribute(this.attribute, decodeReferences(url.text))) return end;
    console.warn('[pexis] Blocked a javascript: URL in an html`` template.');
    const blocked = escapeHtml(BLOCKED_URL);
    this.out = this.out.slice(0, url.start) + blocked + this.out.slice(end);
    return url.start + blocked.length;
  }

  private read(): void {
    let i = this.at;
    while (i < this.out.length) {
      const c = this.out[i]!;
      switch (this.state) {
        case 'text': {
          // Most of a page is text: jump to the next "<" instead of reading
          // every character, so wrapping a large body in a layout stays fast.
          if (c !== '<') {
            const next = this.out.indexOf('<', i);
            if (next === -1) {
              i = this.out.length;
              continue;
            }
            i = next;
          }
          this.state = 'tag-open';
          break;
        }
        case 'tag-open':
          if (isLetter(c)) {
            this.state = 'tag-name';
            this.tag = c.toLowerCase();
          } else if (c === '/') this.state = 'end-tag-open';
          else if (c === '!') this.state = 'markup';
          else if (c === '?') this.state = 'declaration';
          else {
            // Not a tag: the "<" was text, and this character is read again as text.
            this.state = 'text';
            continue;
          }
          break;
        case 'end-tag-open':
          if (isLetter(c)) this.state = 'end-tag';
          else if (c === '>') this.state = 'text';
          else this.state = 'declaration';
          break;
        case 'end-tag':
          if (c === '>') this.state = 'text';
          break;
        case 'markup':
          if (c === '-') {
            this.state = 'markup-dash';
            break;
          }
          this.state = 'declaration';
          continue;
        case 'markup-dash':
          if (c === '-') {
            this.state = 'comment';
            break;
          }
          this.state = 'declaration';
          continue;
        case 'comment':
          if (c === '>' && (this.out.slice(i - 2, i) === '--' || this.out.slice(i - 3, i) === '--!')) this.state = 'text';
          break;
        case 'declaration':
          if (c === '>') this.state = 'text';
          break;
        case 'tag-name':
          if (isSpace(c) || c === '/') this.state = 'before-name';
          else if (c === '>') this.endStartTag();
          else {
            // Take the rest of the name in one step.
            const end = nameEnd(this.out, i, '');
            this.tag += this.out.slice(i, end).toLowerCase();
            i = end;
            continue;
          }
          break;
        case 'before-name':
          if (isSpace(c) || c === '/') break;
          if (c === '>') this.endStartTag();
          else {
            this.state = 'name';
            this.attribute = c.toLowerCase();
          }
          break;
        case 'name':
          if (isSpace(c)) this.state = 'after-name';
          else if (c === '/') this.state = 'before-name';
          else if (c === '=') this.state = 'before-value';
          else if (c === '>') this.endStartTag();
          else {
            const end = nameEnd(this.out, i, '=');
            this.attribute += this.out.slice(i, end).toLowerCase();
            i = end;
            continue;
          }
          break;
        case 'after-name':
          if (isSpace(c)) break;
          if (c === '/') this.state = 'before-name';
          else if (c === '=') this.state = 'before-value';
          else if (c === '>') this.endStartTag();
          else {
            this.state = 'name';
            this.attribute = c.toLowerCase();
          }
          break;
        case 'before-value':
          if (isSpace(c)) break;
          if (c === '"' || c === "'") {
            this.state = 'quoted';
            this.quote = c;
            this.url = isUrlLikeAttribute(this.attribute) ? { start: i + 1, text: '', untrusted: false } : null;
          } else if (c === '>') this.endStartTag();
          else {
            this.state = 'unquoted';
            continue;
          }
          break;
        case 'quoted': {
          // The value runs to the matching quote: take it in one step.
          const close = this.out.indexOf(this.quote, i);
          const end = close === -1 ? this.out.length : close;
          if (this.url) this.url.text += this.out.slice(i, end);
          if (close === -1) {
            i = end;
            continue;
          }
          i = this.closeValue(close);
          this.state = 'before-name';
          break;
        }
        case 'unquoted':
          if (isSpace(c)) this.state = 'before-name';
          else if (c === '>') this.endStartTag();
          break;
        case 'raw-text': {
          if (c !== '<') break;
          // Only "</script" followed by a space, "/" or ">" ends it; wait for more text when it is cut off.
          const end = this.out.slice(i, i + this.tag.length + 3);
          if (end.length < this.tag.length + 3) {
            this.at = i;
            return;
          }
          if (end.slice(0, 2) === '</' && end.slice(2, 2 + this.tag.length).toLowerCase() === this.tag && /[\t\n\f\r />]/.test(end.at(-1)!)) {
            this.state = 'end-tag';
            i += 2 + this.tag.length;
            continue;
          }
          break;
        }
      }
      i++;
    }
    this.at = i;
  }
}

/** Throws when a value would land where escaping does not protect it. */
function checkPlace(place: Place, value: unknown): void {
  const empty = value === null || value === undefined || value === false || value === true || value === '';
  if (empty) return;
  const trusted = isSafeHtml(value) || isStyleSheet(value);
  if (place.kind === 'raw-text' && !trusted) {
    throw new Error(`html\`\`: a value inside <${place.tag}> is not escaped by the browser, so text there could end the element or run as code. Pass trusted markup with raw(), or build the ${place.tag} another way.`);
  }
  if (place.kind === 'tag-name' && !trusted) {
    throw new Error('html``: a value right after "<" or "</" would be read as the name of an element, such as script. Write element names in the template itself.');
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
 * element's name, an event handler, an unquoted value, between attributes,
 * inside script, style or srcdoc) throws, as the JSX runtime refuses the same
 * things. Synchronous JSX output can be interpolated. A URL attribute (href,
 * src, action and others) holding a value is checked as JSX checks it, whole,
 * once its closing quote is read: a javascript: URL is replaced, never rendered.
 *
 * @param strings The template's literal parts.
 * @param values The values, escaped unless they are trusted markup.
 * @example
 * ```ts
 * html`<p>Hello, ${name}.</p><a href="${url}">More</a>`
 * ```
 */
export function html(strings: TemplateStringsArray, ...values: unknown[]): SafeHtml {
  const template = new Template();
  template.literal(strings[0] ?? '');
  for (let i = 0; i < values.length; i++) {
    template.value(values[i]);
    template.literal(strings[i + 1] ?? '');
  }
  return safe(template.finish());
}

/**
 * Waits for any async components and returns the final markup.
 *
 * @param markup What a component or page returned.
 */
export async function renderToString(markup: Markup | Promise<SafeHtml | null | undefined> | null | undefined): Promise<string> {
  if (markup === null || markup === undefined) return '';
  const value: unknown = await markup;
  // An async render that has nothing to show resolves to null.
  if (value === null || value === undefined) return '';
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
