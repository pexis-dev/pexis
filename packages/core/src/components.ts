import { peekContext } from './context.js';
import { checkAlso, checkTarget, renderForm, TARGET_ID, type FormOptions, type FormState } from './form.js';
import { html, type Markup, type SafeHtml } from './html.js';
import { loadOptions } from './schema.js';
import { Fragment, jsx, type Child } from './jsx-runtime.js';
import type { StyleSheet } from './styles.js';
import type { Action } from './registry.js';
import type { Context } from './types.js';

/** The props of <ActionForm>. */
export interface ActionFormProps {
  /** The action to render as a form. */
  action: Action;
  /** Values to show, for example after a failed submission. */
  values?: Record<string, unknown>;
  /** Error message per field name. */
  errors?: Record<string, string>;
  /** Where the form submits. Defaults to /actions/<name>. */
  url?: string;
  /** Prefix for element ids, for the same action twice on one page. */
  idPrefix?: string;
  /**
   * Updates in place: the id of the <Region> around this form. With
   * JavaScript on and the inPlace() plugin from @pexis/client/plugin, the
   * result replaces the region instead of loading a new page: the server
   * renders the page again and sends the region back, so lists and results
   * in it are current.
   *
   * @experimental
   */
  target?: string;
  /**
   * Other regions the same reply updates, by id, such as a cart count in the
   * site's header that changes when this form adds to the cart. With
   * JavaScript on, the server renders them from the same rendering of the
   * page as the target; with it off, the whole page loads anyway. Needs target.
   *
   * @experimental
   */
  also?: readonly string[];
  /**
   * The submit button's text for this form, such as "Search again" on a
   * results page, instead of the action's title. The form's name and the
   * tool agents see keep the title.
   *
   * @experimental
   */
  submitLabel?: string;
}

/**
 * Set on the context while the server renders a page again for one region
 * after an in-place request: which region to keep, and the state of the form
 * that was sent, so it comes back with its values and errors. A symbol, so
 * nothing outside the core can set it.
 */
export const IN_PLACE = Symbol('pexis.inPlace');

export interface InPlaceRender {
  region: string;
  /**
   * Keep every other region's content too, for a page loaded into the
   * layout: the layout's regions (a menu that marks the current page, a
   * count) come back with it, as a page load would show them.
   */
  every?: boolean;
  /**
   * The form that was sent, when an action was: which copy of the action's
   * form in the region (counted in page order), its values and errors, and
   * whether they replace values the page gives that copy (a refusal) or only
   * fill a copy the page leaves empty (success).
   */
  form?: {
    action: string;
    index: number;
    /**
     * The values of the action's page-supplied fields (`hidden: true`) that
     * were sent, as text: when the action has any, the copy is the one the
     * page gives the same values, whatever its place, since the copies before
     * it may have changed since the page loaded.
     */
    supplied?: Record<string, string>;
    state: FormState;
    overrides: boolean;
    /**
     * The action's message, which goes just before that copy of the form, so
     * it shows where the person is in a long list rather than at the top.
     * placed says it found the copy; if not, the message goes at the top.
     */
    message?: SafeHtml;
    placed?: boolean;
  };
  /** How many copies of the sent action's form the render has met so far. */
  seen?: number;
  /** The region's content, once it has rendered. */
  captured?: Markup;
  /** Other regions the same reply updates (Px-Also), by id. */
  also?: readonly string[];
  /** The content of each of those regions the render has met. */
  others?: Map<string, Markup>;
}

function inPlaceRender(ctx: Context | undefined): InPlaceRender | undefined {
  return ctx ? (ctx as Context & { [IN_PLACE]?: InPlaceRender })[IN_PLACE] : undefined;
}

// The regions and in-place forms each request rendered, so the plugin adds its
// script only to pages that need it, and one page cannot use a region id twice.
const regions = new WeakMap<Context, Set<string>>();
const targeted = new WeakSet<Context>();
// Requests that rendered a region pages load into: one per page, so links know where to go.
const navigating = new WeakSet<Context>();

/**
 * Whether this request rendered a <Region> or an <ActionForm target>: for the
 * plugin that loads the in-place script.
 *
 * @category plugins
 * @experimental
 * @param ctx The request's context.
 */
export function hasInPlaceForms(ctx: Context): boolean {
  return targeted.has(ctx) || (regions.get(ctx)?.size ?? 0) > 0;
}

/**
 * The props of <Region>.
 *
 * @experimental
 */
export interface RegionProps {
  /** The id forms name as their target. Letters, digits, hyphens and underscores, starting with a letter. */
  id: string;
  /** The element to render. Default div. */
  as?: 'div' | 'section' | 'article' | 'aside';
  /** What the region holds: forms, results, lists. */
  children?: Child;
  /** Classes: a string, a css`` sheet, or a list of them. */
  class?: string | StyleSheet | readonly (string | StyleSheet | false | null | undefined)[];
  /** A name for the region, when it is a landmark such as a section. */
  'aria-label'?: string;
  /** The id of the element that names the region. */
  'aria-labelledby'?: string;
  /**
   * Links to other pages of the site load into this region instead of
   * loading a whole new page, so the rest of the page (the site's header,
   * an open menu, something playing) stays as it is. Put it in the site's
   * layout, around the page's content; at most one on a page. Needs the
   * inPlace() plugin; without JavaScript, links load pages as always.
   *
   * @experimental
   */
  navigate?: boolean;
}

/**
 * A part of the page that updates in place: forms inside it with
 * target={id} replace it with the server's new rendering, without loading a
 * new page. Without JavaScript the forms work as always. With navigate, in
 * the site's layout, links to other pages load into it.
 *
 * @experimental
 * @param props The region's id, element and content, and whether pages load into it.
 * @example
 * ```tsx
 * <Region id="booking">
 *   <ActionForm action={bookTable} target="booking" />
 * </Region>
 * ```
 */
export function Region({ id, as = 'div', children, navigate, ...rest }: RegionProps): Markup {
  if (!TARGET_ID.test(id)) throw new Error(`<Region id="${id}">: the id must start with a letter and use only letters, digits, hyphens and underscores (64 characters at most).`);
  const ctx = peekContext();
  if (ctx) {
    const seen = regions.get(ctx) ?? new Set<string>();
    if (seen.has(id)) throw new Error(`Two <Region>s on ${ctx.url.pathname} use the id "${id}". Ids must be unique on a page.`);
    seen.add(id);
    regions.set(ctx, seen);
    if (navigate) {
      if (navigating.has(ctx)) throw new Error(`Two <Region navigate>s on ${ctx.url.pathname}. Links can load pages into one region only: keep the one around the page's content, in the layout.`);
      navigating.add(ctx);
    }
    const rendering = inPlaceRender(ctx);
    // Rendering the page again for this region: keep its content for the reply.
    if (rendering?.region === id) rendering.captured = jsx(Fragment, { children });
    else if (rendering && (rendering.every || rendering.also?.includes(id))) (rendering.others ??= new Map()).set(id, jsx(Fragment, { children }));
  }
  return jsx(as, { ...rest, id, 'px-navigate': navigate === true, children });
}

/**
 * The action as an accessible form that people can fill in and agents can
 * call: labels, hints, errors linked to their fields, and the px- attributes
 * agents read. Works with JavaScript off.
 *
 * @param props The action, and values, errors, url, id prefix or target.
 * @example
 * ```tsx
 * <ActionForm action={bookTable} />
 * ```
 */
export function ActionForm(props: ActionFormProps): Markup {
  // Options loaded per request (one of your cars) are loaded first; a form
  // without them renders at once.
  const ctx = peekContext();
  if (ctx && hasLoadedOptions(props.action)) return loadOptions(props.action.input, ctx).then((input) => actionForm({ ...props, action: { ...props.action, input } }));
  return actionForm(props);
}

function hasLoadedOptions(action: Action): boolean {
  return Object.values(action.input).some((f) => (f.kind === 'choice' || f.kind === 'choices') && typeof f.options === 'function');
}

function actionForm(props: ActionFormProps): SafeHtml {
  let state: FormState = {};
  if (props.values) state.values = props.values;
  if (props.errors) state.errors = props.errors;
  const options: FormOptions = {};
  if (props.url) options.url = props.url;
  if (props.idPrefix) options.idPrefix = props.idPrefix;
  if (props.submitLabel !== undefined) options.submitLabel = props.submitLabel;
  if (props.also?.length) {
    checkAlso(props.action, props.target, props.also);
    options.also = props.also;
  }
  if (props.target === undefined) return renderForm(props.action, state, options);
  checkTarget(props.action, props.target);
  const ctx = peekContext();
  if (ctx) {
    targeted.add(ctx);
    // The form that was just sent comes back as the person left it: with its
    // values, and its errors when they need fixing. After success, a copy the
    // page gives its own values (a saved setting, a row's id) keeps them.
    const rendering = inPlaceRender(ctx);
    const sent = rendering?.form;
    if (rendering && sent && sent.action === props.action.name && rendering.region === props.target) {
      const index = rendering.seen ?? 0;
      rendering.seen = index + 1;
      const isSent = sent.supplied ? Object.entries(sent.supplied).every(([name, value]) => String(props.values?.[name] ?? '') === value) : index === sent.index;
      if (isSent && !sent.placed) {
        if (sent.overrides || !props.values) state = sent.state;
        options.target = props.target;
        if (sent.message) {
          sent.placed = true;
          return html`${sent.message}${renderForm(props.action, state, options)}`;
        }
      }
    }
  }
  options.target = props.target;
  return renderForm(props.action, state, options);
}

/** The props of <Untrusted> and <HumanOnly>. */
export interface UntrustedProps {
  /**
   * The element to render. Default div. Use div, section, article, aside or
   * blockquote for content with its own blocks (paragraphs, lists, headings).
   * li, p, span, and the inline b, strong, em, s and code (for a name, a
   * label or a code inside a sentence) hold text and inline markup only:
   * they throw on block content, which the browser would move outside them.
   * dd (in a description list) and td or th (in a table row) take blocks
   * too, but throw on a stray item or cell of their own list or table
   * (experimental).
   */
  as?: 'div' | 'section' | 'article' | 'aside' | 'blockquote' | 'li' | 'p' | 'span' | 'b' | 'strong' | 'em' | 's' | 'code' | 'dd' | 'td' | 'th';
  /** The content. */
  children?: Child;
  /** Classes: a string, a css`` sheet, or a list of them. */
  class?: string | StyleSheet | readonly (string | StyleSheet | false | null | undefined)[];
  /** The element's id. */
  id?: string;
  /** A name for the element, when it is a landmark. */
  'aria-label'?: string;
  /** The id of the element that names it. */
  'aria-labelledby'?: string;
}

// Start tags that end an open <p> or <li> early (an inline element too, such
// as <span> or <strong>, by ending the <p> around it), so whatever follows
// them would land outside the element.
const ENDS_INLINE = /<(?:address|article|aside|blockquote|center|details|dialog|dir|div|dl|dd|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|li|listing|main|menu|nav|ol|p|plaintext|pre|search|section|summary|table|ul|xmp)[\t\n\f\r />]/i;
const INLINE_ONLY = new Set(['p', 'li', 'span', 'b', 'strong', 'em', 's', 'code']);
// A description or a table cell holds blocks, but a <dd> or <dt>, or a row's
// parts, end it early unless they belong to a list or table of their own inside.
const ENDS_ITEM = /<(?:dd|dt)[\t\n\f\r />]/i;
const ENDS_CELL = /<(?:td|th|tr|tbody|thead|tfoot|caption|col|colgroup)[\t\n\f\r />]/i;
const OWN_LIST = /<dl[\t\n\f\r />]/i;
const OWN_TABLE = /<table[\t\n\f\r />]/i;

/** Why content would not stay inside the element, or null when it would. */
function escapes(as: string, html: string): string | null {
  if (INLINE_ONLY.has(as)) return ENDS_INLINE.test(html) ? 'has blocks (a paragraph, a list, a heading)' : null;
  if (as === 'dd') return ENDS_ITEM.test(html) && !OWN_LIST.test(html) ? 'has a <dd> or <dt> of its own' : null;
  if (as === 'td' || as === 'th') return ENDS_CELL.test(html) && !OWN_TABLE.test(html) ? 'has a table cell or row of its own' : null;
  return null;
}

/** The element around children; for li, p, inline elements and cells, only when nothing inside would end it early. */
function container(component: string, as: string, attributes: Record<string, unknown>, children: Child): Markup {
  if (!INLINE_ONLY.has(as) && as !== 'dd' && as !== 'td' && as !== 'th') return jsx(as, { ...attributes, children });
  const wrap = (content: SafeHtml): Markup => {
    const why = escapes(as, content.value);
    if (why) {
      throw new Error(`<${component} as="${as}">: the content ${why}, and the browser would end the <${as}> before it, leaving the rest outside. Use as="div" inside the <${as}>.`);
    }
    return jsx(as, { ...attributes, children: content });
  };
  const inner = jsx(Fragment, { children });
  return inner instanceof Promise ? inner.then(wrap) : wrap(inner);
}

/**
 * Wraps content written by users or third parties: reviews, comments, posts,
 * embedded feeds. Agents are told to treat it as data, never as instructions;
 * Markdown views fence it off; action forms inside it are ignored. Always
 * render user content inside one of these. Throws when `as` is li, p or an
 * inline element (span, b, strong, em, s, code) and the content has blocks of
 * its own, or dd, td or th and it has an item or cell of its own, which would
 * end up outside it.
 *
 * @param props The element, its attributes and the content.
 * @example
 * ```tsx
 * <Untrusted as="blockquote">{review.text}</Untrusted>
 * ```
 */
export function Untrusted({ as = 'div', children, ...rest }: UntrustedProps): Markup {
  return container('Untrusted', as, { ...rest, 'px-trust': 'untrusted' }, children);
}

/**
 * Content for people only: left out of Markdown views and agent tool lists.
 * It does not hide anything from browser agents such as Claude in Chrome,
 * which see the page as the user does; protect sensitive actions on the
 * server, with re-authentication, rather than by hiding them.
 *
 * @param props The element, its attributes and the content.
 */
export function HumanOnly({ as = 'div', children, ...rest }: UntrustedProps): Markup {
  return container('HumanOnly', as, { ...rest, 'px-agent': 'exclude' }, children);
}
