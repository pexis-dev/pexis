// Pexis's server-only JSX runtime. Components are plain functions of props that
// return markup: no hooks, no state, no virtual DOM. Elements render straight
// to escaped HTML strings. An async component makes its ancestors async too;
// the page renderer awaits the result.
//
// Use with: { "jsx": "react-jsx", "jsxImportSource": "@pexis/core" }

import { escapeHtml, isSafeHtml, raw, type Markup, type SafeHtml } from './html.js';
import { peekContext } from './context.js';
import { renderListeners, timeRender } from './render-events.js';
import { classNames, type StyleSheet } from './styles.js';
import { BLOCKED_URL, isScriptUrl, isScriptUrlAttribute } from './urls.js';

export { BLOCKED_URL, isScriptUrl };

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW_TEXT = new Set(['script', 'style']);
const TAG = /^[a-z][a-z0-9-]*$/;
const ATTRIBUTE = /^[a-zA-Z_:][-a-zA-Z0-9_:.]*$/;
// Attributes whose values are the words "true" and "false", not presence.
const STRING_BOOLEANS = new Set(['draggable', 'spellcheck', 'contenteditable']);

/**
 * What JSX children can be: markup, text and numbers (escaped), lists of
 * them, and nothing (null, undefined, booleans).
 */
export type Child = Markup | string | number | bigint | boolean | null | undefined | readonly Child[];

type Props = Record<string, unknown> & { children?: unknown };
type Component = (props: never) => Markup | null | undefined;

/**
 * Marks a promise as handled without changing it: whoever awaits it still sees
 * its error. JSX runs components while it builds arguments, so an async
 * component's promise can exist before anything awaits it; if a sibling then
 * throws, the render fails and nothing ever would. Unhandled, that rejection
 * would stop the whole Node process, not just fail one page.
 */
function handled<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}

/**
 * The parts of async markup in document order: HTML text and the promises
 * between it. A streamed page sends each part as soon as it and everything
 * before it is ready, so one slow component holds up only what follows it
 * (PEX-157).
 */
const PARTS = Symbol.for('pexis.markup-parts');
type Part = string | Promise<unknown>;

function withParts<T>(promise: Promise<T>, parts: readonly Part[]): Promise<T> {
  Object.defineProperty(promise, PARTS, { value: parts });
  return promise;
}

function collect(child: unknown, out: (string | Promise<string>)[]): void {
  if (child === null || child === undefined || child === false || child === true) return;
  if (Array.isArray(child)) {
    for (const c of child) collect(c, out);
    return;
  }
  if (isSafeHtml(child)) {
    out.push(child.value);
    return;
  }
  if (child instanceof Promise) {
    handled(child);
    out.push(withParts(handled(child.then((value) => join(value))), [child]));
    return;
  }
  if (typeof child === 'object' || typeof child === 'function') {
    throw new Error(`A ${typeof child} cannot be rendered as a child. Render it to text or markup first.`);
  }
  out.push(escapeHtml(String(child)));
}

async function join(children: unknown): Promise<string> {
  const parts: (string | Promise<string>)[] = [];
  collect(children, parts);
  return (await Promise.all(parts)).join('');
}

function renderChildren(children: unknown): Markup {
  const parts: (string | Promise<string>)[] = [];
  collect(children, parts);
  if (parts.every((p): p is string => typeof p === 'string')) return raw(parts.join(''));
  return withParts(handled(Promise.all(parts).then((p) => raw(p.join('')))), parts);
}

function attributes(tag: string, props: Props): string {
  let out = '';
  for (const [name, value] of Object.entries(props)) {
    if (name === 'children' || name === 'key') continue;
    // HTML attribute names are case-insensitive, so ONCLICK is onclick.
    if (/^on[a-z]/i.test(name)) {
      throw new Error(
        `<${tag} ${name}>: Pexis renders HTML on the server, so there are no event handler props. Use an action for things that change data, or a plain <script> for behavior in the browser.`,
      );
    }
    if (name === 'className' || name === 'htmlFor') {
      throw new Error(`<${tag} ${name}>: write "${name === 'className' ? 'class' : 'for'}", as in HTML.`);
    }
    if (name === 'dangerouslySetInnerHTML') {
      throw new Error(`<${tag} dangerouslySetInnerHTML>: pass raw(html) as the child instead, so trusted HTML is easy to find.`);
    }
    if (!ATTRIBUTE.test(name)) throw new Error(`<${tag}>: "${name}" is not a valid attribute name.`);
    if (name === 'class') {
      // Accepts text, css`` classes and arrays of them; records the styles used.
      const resolved = classNames(value);
      if (resolved) out += ` class="${escapeHtml(resolved)}"`;
      continue;
    }
    if (name.toLowerCase() === 'srcdoc') {
      // The browser parses srcdoc as a whole HTML document, so escaping does
      // not make text safe here: only markup marked trusted with raw() may go in.
      if (value === null || value === undefined || value === false) continue;
      if (!isSafeHtml(value)) throw new Error(`<${tag} srcdoc>: srcdoc is parsed as HTML, so pass raw(...) to show the markup is trusted. Never put user or model content here.`);
      out += ` srcdoc="${escapeHtml(value.value)}"`;
      continue;
    }
    if (typeof value === 'boolean') {
      // ARIA and these attributes take the words "true" and "false": a bare
      // aria-hidden is not "true", and a missing aria-expanded is not "false".
      if (name.startsWith('aria-') || STRING_BOOLEANS.has(name)) {
        out += ` ${name}="${value}"`;
        continue;
      }
      if (name === 'translate') {
        out += ` translate="${value ? 'yes' : 'no'}"`;
        continue;
      }
    }
    if (value === false || value === null || value === undefined) continue;
    if (value === true) {
      out += ` ${name}`;
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
      throw new Error(`<${tag} ${name}>: attribute values must be text, numbers or booleans, not ${typeof value}.`);
    }
    let text = String(value);
    if (isScriptUrlAttribute(name, text)) {
      // Never let data become a script URL. Render a harmless address instead.
      console.warn(`[pexis] Blocked a javascript: URL in <${tag} ${name}>.`);
      text = BLOCKED_URL;
    }
    out += ` ${name}="${escapeHtml(text)}"`;
  }
  return out;
}

function element(tag: string, props: Props): Markup {
  if (!TAG.test(tag)) throw new Error(`"${tag}" is not a valid element name.`);
  // Scripts and styles rendered during a request get its CSP nonce automatically.
  if ((tag === 'script' || tag === 'style') && props.nonce === undefined) {
    const nonce = peekContext()?.nonce;
    if (nonce) props = { ...props, nonce };
  }
  const open = `<${tag}${attributes(tag, props)}>`;
  if (VOID.has(tag)) {
    if (props.children !== undefined && props.children !== null) throw new Error(`<${tag}> cannot have children.`);
    return raw(open);
  }
  if (RAW_TEXT.has(tag)) {
    const { children } = props;
    if (children !== undefined && children !== null && !isSafeHtml(children)) {
      throw new Error(`<${tag}> content is not escaped by browsers, so it must be passed as raw(...) to show it is trusted.`);
    }
    return raw(`${open}${children ? (children as SafeHtml).value : ''}</${tag}>`);
  }
  const inner = renderChildren(props.children);
  return isSafeHtml(inner) ? raw(`${open}${inner.value}</${tag}>`) : withParts(handled(inner.then((c) => raw(`${open}${c.value}</${tag}>`))), [open, inner, `</${tag}>`]);
}

/**
 * Groups children without an element around them: `<>...</>`.
 *
 * @param props The children.
 */
export function Fragment(props: {
  /** What the fragment holds. */
  children?: Child;
}): Markup {
  return renderChildren(props.children);
}

/**
 * The JSX runtime's element function, which the compiler calls for every
 * element: renders an HTML element with escaped attributes and children, or
 * calls a component. Apps never call it directly; set `jsxImportSource` to
 * "@pexis/core". `jsxs` and `jsxDEV` are the same function.
 *
 * @category plugins
 * @param type A tag name or a component.
 * @param props Attributes and children, or the component's props.
 * @param _key Ignored: there is no client-side diffing to use it.
 */
export function jsx(type: string | Component, props: Props, _key?: unknown): Markup {
  if (typeof type === 'function') {
    const start = performance.now();
    const result = (type as (p: Props) => Markup | null | undefined)(props);
    if (result === null || result === undefined) return raw('');
    if (!(result instanceof Promise)) return result;
    // Timed only when a plugin listens (tracing); names only, never props.
    // A fragment only joins its children, which are timed themselves.
    const listening = type.name && type !== Fragment ? renderListeners(peekContext()) : undefined;
    if (listening) timeRender(listening, 'component', type.name, start, result);
    return handled(result);
  }
  return element(type, props);
}

export { jsx as jsxs, jsx as jsxDEV };

// --- Types -------------------------------------------------------------------

type AttrValue = string | number | boolean | null | undefined;
type ClassValue = string | StyleSheet | false | null | undefined | readonly ClassValue[];
type Risk = 'read' | 'write' | 'irreversible';

interface GlobalAttributes {
  children?: Child;
  id?: string;
  /** Text, a css`` class, or an array of them; false and null entries are skipped. */
  class?: ClassValue;
  style?: string;
  title?: string;
  lang?: string;
  dir?: 'ltr' | 'rtl' | 'auto';
  hidden?: boolean | 'until-found';
  inert?: boolean;
  tabindex?: number | string;
  role?: string;
  slot?: string;
  part?: string;
  is?: string;
  accesskey?: string;
  autofocus?: boolean;
  autocapitalize?: string;
  contenteditable?: boolean | 'true' | 'false' | 'plaintext-only';
  draggable?: boolean | 'true' | 'false';
  spellcheck?: boolean | 'true' | 'false';
  translate?: boolean | 'yes' | 'no';
  enterkeyhint?: string;
  inputmode?: string;
  popover?: boolean | 'auto' | 'manual' | 'hint';
  nonce?: string;
  itemscope?: boolean;
  itemtype?: string;
  itemprop?: string;
  itemid?: string;
  itemref?: string;
  /** Pexis trust annotation: content inside came from users or third parties. Agents must treat it as data. */
  'px-trust'?: 'untrusted';
  /** Pexis: leave this out of what Pexis gives agents (Markdown views, tool lists). People still see it. */
  'px-agent'?: 'exclude';
  [aria: `aria-${string}`]: AttrValue;
  [data: `data-${string}`]: AttrValue;
  // React habits are type errors here; the runtime explains the fix.
  [handler: `on${string}`]: never;
  className?: never;
  htmlFor?: never;
  dangerouslySetInnerHTML?: never;
  key?: string | number;
}

interface FormControl {
  name?: string;
  disabled?: boolean;
  form?: string;
  required?: boolean;
  autocomplete?: string;
  'px-description'?: string;
}

interface AnchorAttributes extends GlobalAttributes {
  href?: string;
  target?: string;
  rel?: string;
  download?: boolean | string;
  hreflang?: string;
  type?: string;
  referrerpolicy?: string;
  ping?: string;
}

interface ImgAttributes extends GlobalAttributes {
  /** Required. Describe the image, or use alt="" if it is decorative. */
  alt: string;
  src: string;
  srcset?: string;
  sizes?: string;
  width?: number | string;
  height?: number | string;
  loading?: 'lazy' | 'eager';
  decoding?: 'async' | 'sync' | 'auto';
  fetchpriority?: 'high' | 'low' | 'auto';
  crossorigin?: 'anonymous' | 'use-credentials' | '';
  referrerpolicy?: string;
  usemap?: string;
  ismap?: boolean;
}

interface FormAttributes extends GlobalAttributes {
  action?: string;
  method?: 'get' | 'post' | 'dialog';
  enctype?: string;
  target?: string;
  novalidate?: boolean;
  autocomplete?: 'on' | 'off';
  name?: string;
  'accept-charset'?: string;
  /** Pexis actions draft: the tool name. */
  'px-action'?: string;
  'px-description'?: string;
  'px-risk'?: Risk;
  'px-confirm'?: boolean;
}

interface InputAttributes extends GlobalAttributes, FormControl {
  type?:
    | 'text' | 'search' | 'email' | 'url' | 'tel' | 'password' | 'number' | 'range' | 'date' | 'time'
    | 'datetime-local' | 'month' | 'week' | 'color' | 'checkbox' | 'radio' | 'file' | 'hidden'
    | 'submit' | 'reset' | 'button' | 'image';
  value?: string | number;
  checked?: boolean;
  placeholder?: string;
  min?: string | number;
  max?: string | number;
  step?: string | number;
  minlength?: number;
  maxlength?: number;
  pattern?: string;
  readonly?: boolean;
  multiple?: boolean;
  accept?: string;
  list?: string;
  size?: number;
  src?: string;
  alt?: string;
  width?: number | string;
  height?: number | string;
  dirname?: string;
  capture?: string;
  formaction?: string;
  formmethod?: string;
  formnovalidate?: boolean;
  popovertarget?: string;
  popovertargetaction?: 'show' | 'hide' | 'toggle';
}

interface ButtonAttributes extends GlobalAttributes, Omit<FormControl, 'required' | 'autocomplete' | 'px-description'> {
  type?: 'submit' | 'reset' | 'button';
  value?: string;
  formaction?: string;
  formmethod?: string;
  formnovalidate?: boolean;
  command?: string;
  commandfor?: string;
  popovertarget?: string;
  popovertargetaction?: 'show' | 'hide' | 'toggle';
}

interface SelectAttributes extends GlobalAttributes, FormControl {
  multiple?: boolean;
  size?: number;
}

interface OptionAttributes extends GlobalAttributes {
  value?: string;
  selected?: boolean;
  disabled?: boolean;
  label?: string;
}

interface TextareaAttributes extends GlobalAttributes, FormControl {
  rows?: number;
  cols?: number;
  minlength?: number;
  maxlength?: number;
  placeholder?: string;
  readonly?: boolean;
  wrap?: 'soft' | 'hard';
  dirname?: string;
}

interface LabelAttributes extends GlobalAttributes {
  for?: string;
}

interface MetaAttributes extends GlobalAttributes {
  name?: string;
  content?: string;
  property?: string;
  charset?: string;
  'http-equiv'?: string;
  media?: string;
}

interface LinkAttributes extends GlobalAttributes {
  rel: string;
  href: string;
  type?: string;
  media?: string;
  hreflang?: string;
  sizes?: string;
  as?: string;
  crossorigin?: 'anonymous' | 'use-credentials' | '';
  integrity?: string;
  fetchpriority?: 'high' | 'low' | 'auto';
  referrerpolicy?: string;
  blocking?: string;
}

interface ScriptAttributes extends GlobalAttributes {
  src?: string;
  type?: string;
  async?: boolean;
  defer?: boolean;
  nomodule?: boolean;
  crossorigin?: 'anonymous' | 'use-credentials' | '';
  integrity?: string;
  referrerpolicy?: string;
  blocking?: string;
  /** Script content must be raw(...), because browsers do not unescape it. */
  children?: SafeHtml;
}

interface StyleAttributes extends GlobalAttributes {
  media?: string;
  blocking?: string;
  children?: SafeHtml;
}

interface CellAttributes extends GlobalAttributes {
  colspan?: number;
  rowspan?: number;
  headers?: string;
  scope?: 'row' | 'col' | 'rowgroup' | 'colgroup';
  abbr?: string;
}

interface MediaAttributes extends GlobalAttributes {
  src?: string;
  controls?: boolean;
  autoplay?: boolean;
  loop?: boolean;
  muted?: boolean;
  preload?: 'none' | 'metadata' | 'auto';
  crossorigin?: 'anonymous' | 'use-credentials' | '';
}

interface IframeAttributes extends GlobalAttributes {
  src?: string;
  /** Parsed as a whole HTML document: only raw(...) markup you trust. */
  srcdoc?: SafeHtml;
  /** Required for accessibility: what the frame contains. */
  title: string;
  width?: number | string;
  height?: number | string;
  loading?: 'lazy' | 'eager';
  sandbox?: string;
  allow?: string;
  referrerpolicy?: string;
  name?: string;
}

type Plain = GlobalAttributes;

type Length = number | string;

// SVG drawn inline, such as charts rendered on the server. One set of
// attributes for every shape keeps this short; the browser ignores the ones
// an element does not use. Event handlers stay type errors, as in HTML.
interface SvgAttributes extends GlobalAttributes {
  xmlns?: string;
  viewBox?: string;
  preserveAspectRatio?: string;
  width?: Length;
  height?: Length;
  x?: Length;
  y?: Length;
  x1?: Length;
  y1?: Length;
  x2?: Length;
  y2?: Length;
  cx?: Length;
  cy?: Length;
  r?: Length;
  rx?: Length;
  ry?: Length;
  dx?: Length;
  dy?: Length;
  d?: string;
  points?: string;
  pathLength?: number;
  href?: string;
  transform?: string;
  fill?: string;
  'fill-opacity'?: number | string;
  'fill-rule'?: 'nonzero' | 'evenodd';
  stroke?: string;
  'stroke-width'?: Length;
  'stroke-opacity'?: number | string;
  'stroke-linecap'?: 'butt' | 'round' | 'square';
  'stroke-linejoin'?: 'miter' | 'round' | 'bevel' | 'arcs' | 'miter-clip';
  'stroke-dasharray'?: string;
  'stroke-dashoffset'?: Length;
  'vector-effect'?: string;
  opacity?: number | string;
  color?: string;
  'font-family'?: string;
  'font-size'?: Length;
  'font-weight'?: number | string;
  'font-style'?: string;
  'text-anchor'?: 'start' | 'middle' | 'end';
  'dominant-baseline'?: string;
  'alignment-baseline'?: string;
  'letter-spacing'?: Length;
  textLength?: Length;
  lengthAdjust?: 'spacing' | 'spacingAndGlyphs';
  'clip-path'?: string;
  mask?: string;
  'shape-rendering'?: string;
  focusable?: boolean | 'true' | 'false';
}

interface Elements {
  a: AnchorAttributes;
  abbr: Plain;
  address: Plain;
  area: GlobalAttributes & { alt: string; href?: string; shape?: string; coords?: string };
  article: Plain;
  aside: Plain;
  audio: MediaAttributes;
  b: Plain;
  bdi: Plain;
  bdo: Plain;
  blockquote: GlobalAttributes & { cite?: string };
  br: Plain;
  button: ButtonAttributes;
  canvas: GlobalAttributes & { width?: number | string; height?: number | string };
  caption: Plain;
  cite: Plain;
  code: Plain;
  col: GlobalAttributes & { span?: number };
  colgroup: GlobalAttributes & { span?: number };
  data: GlobalAttributes & { value: string };
  datalist: Plain;
  dd: Plain;
  del: GlobalAttributes & { cite?: string; datetime?: string };
  details: GlobalAttributes & { open?: boolean; name?: string };
  dfn: Plain;
  dialog: GlobalAttributes & { open?: boolean; closedby?: string };
  div: Plain;
  dl: Plain;
  dt: Plain;
  em: Plain;
  embed: GlobalAttributes & { src: string; type?: string; width?: number | string; height?: number | string };
  fieldset: GlobalAttributes & { disabled?: boolean; name?: string; form?: string };
  figcaption: Plain;
  figure: Plain;
  footer: Plain;
  form: FormAttributes;
  h1: Plain;
  h2: Plain;
  h3: Plain;
  h4: Plain;
  h5: Plain;
  h6: Plain;
  header: Plain;
  hgroup: Plain;
  hr: Plain;
  i: Plain;
  iframe: IframeAttributes;
  img: ImgAttributes;
  input: InputAttributes;
  ins: GlobalAttributes & { cite?: string; datetime?: string };
  kbd: Plain;
  label: LabelAttributes;
  legend: Plain;
  li: GlobalAttributes & { value?: number };
  link: LinkAttributes;
  main: Plain;
  map: GlobalAttributes & { name: string };
  mark: Plain;
  menu: Plain;
  meta: MetaAttributes;
  meter: GlobalAttributes & { value: number; min?: number; max?: number; low?: number; high?: number; optimum?: number };
  nav: Plain;
  noscript: Plain;
  object: GlobalAttributes & { data?: string; type?: string; name?: string; width?: number | string; height?: number | string };
  ol: GlobalAttributes & { start?: number; reversed?: boolean; type?: '1' | 'a' | 'A' | 'i' | 'I' };
  optgroup: GlobalAttributes & { label: string; disabled?: boolean };
  option: OptionAttributes;
  output: GlobalAttributes & { for?: string; name?: string; form?: string };
  p: Plain;
  picture: Plain;
  pre: Plain;
  progress: GlobalAttributes & { value?: number; max?: number };
  q: GlobalAttributes & { cite?: string };
  rp: Plain;
  rt: Plain;
  ruby: Plain;
  s: Plain;
  samp: Plain;
  script: ScriptAttributes;
  search: Plain;
  section: Plain;
  select: SelectAttributes;
  slot: GlobalAttributes & { name?: string };
  small: Plain;
  source: GlobalAttributes & { src?: string; srcset?: string; sizes?: string; type?: string; media?: string; width?: number; height?: number };
  span: Plain;
  strong: Plain;
  style: StyleAttributes;
  sub: Plain;
  summary: Plain;
  sup: Plain;
  svg: SvgAttributes;
  table: Plain;
  tbody: Plain;
  td: CellAttributes;
  template: GlobalAttributes & { shadowrootmode?: 'open' | 'closed'; shadowrootdelegatesfocus?: boolean; shadowrootclonable?: boolean; shadowrootserializable?: boolean; for?: string };
  textarea: TextareaAttributes;
  tfoot: Plain;
  th: CellAttributes;
  thead: Plain;
  time: GlobalAttributes & { datetime?: string };
  tr: Plain;
  track: GlobalAttributes & { src: string; kind?: string; srclang?: string; label?: string; default?: boolean };
  u: Plain;
  ul: Plain;
  var: Plain;
  video: MediaAttributes & { poster?: string; playsinline?: boolean; width?: number | string; height?: number | string };
  wbr: Plain;
  // SVG elements other than <svg> itself. <title> and <desc> name a drawing
  // for assistive technology: <svg role="img"><title>…</title>…</svg>.
  circle: SvgAttributes;
  defs: SvgAttributes;
  desc: SvgAttributes;
  ellipse: SvgAttributes;
  g: SvgAttributes;
  line: SvgAttributes;
  path: SvgAttributes;
  polygon: SvgAttributes;
  polyline: SvgAttributes;
  rect: SvgAttributes;
  symbol: SvgAttributes;
  text: SvgAttributes;
  title: SvgAttributes;
  tspan: SvgAttributes;
  use: SvgAttributes;
}

/**
 * The JSX types TypeScript checks markup against: HTML elements with their
 * own attributes, where attribute typos are errors, and custom elements.
 *
 * @category plugins
 */
export declare namespace JSX {
  /** What an element expression produces: markup. */
  type Element = Markup;
  /** What may be used as an element: a known tag, or a component. */
  type ElementType = keyof IntrinsicElements | ((props: any) => Markup | null | undefined);
  /** Tells TypeScript that children are passed as the `children` prop. */
  interface ElementChildrenAttribute {
    children: unknown;
  }
  /** Attributes every element accepts. */
  interface IntrinsicAttributes {
    key?: string | number;
  }
  /**
   * Every HTML element and its attributes, the common SVG elements, and
   * custom elements with a hyphen in their name. An interface, so an app can
   * add an element it needs:
   *
   * ```ts
   * declare module '@pexis/core/jsx-runtime' {
   *   namespace JSX {
   *     interface IntrinsicElements {
   *       marker: { id: string; viewBox?: string; children?: unknown };
   *     }
   *   }
   * }
   * ```
   */
  interface IntrinsicElements extends Elements {
    // Custom elements (names with a hyphen) accept global attributes plus
    // anything else. Listed elements stay strict, so attribute typos are errors.
    [tag: `${string}-${string}`]: GlobalAttributes & Record<string, unknown>;
  }
}
