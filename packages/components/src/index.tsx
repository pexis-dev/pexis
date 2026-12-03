// Common components on native HTML. Each one uses what the browser already
// does (dialog, popover, invoker commands, details, constraint validation), so
// none of them ship JavaScript, all of them work with the keyboard and screen
// readers, and agents read them as ordinary HTML.
//
// Styling: each component carries its own scoped CSS (css``), included only on
// pages that use it, and reads theme values from CSS custom properties. Set
// them once with theme() in createApp({ styles }).

import { css, getContext, globalCss, type Child, type GlobalStyle, type Markup, type StyleSheet } from '@pexis/core';

type ClassValue = string | StyleSheet | false | null | undefined | readonly ClassValue[];

// --- Theme ----------------------------------------------------------------------------

/**
 * The theme's colors, corner radius and font, each a plain CSS value. Every
 * component reads them as `--px-*` custom properties; set them with theme().
 */
export interface Theme {
  /** Text color. */
  text?: string;
  /** Page background. */
  background?: string;
  /** Surfaces such as cards and dialogs. */
  surface?: string;
  /** Primary actions and links. */
  accent?: string;
  /** Text on the accent color. */
  onAccent?: string;
  /** Borders and dividers, such as card edges and the line under tabs. */
  border?: string;
  /** Quieter text, such as tabs that are not the current one. */
  muted?: string;
  /** Danger buttons and the edge of error notices. */
  danger?: string;
  /** The edge of success notices. */
  success?: string;
  /** Corner radius of buttons, cards, dialogs and popovers, such as `10px`. */
  radius?: string;
  /** The font stack, such as `system-ui, sans-serif`. */
  font?: string;
}

const defaults: Required<Theme> = {
  text: '#1b2733',
  background: '#ffffff',
  surface: '#ffffff',
  accent: '#1b3a5c',
  onAccent: '#ffffff',
  border: '#d6d3cc',
  muted: '#5b6472',
  danger: '#a3261b',
  success: '#1d6b3a',
  radius: '10px',
  font: 'system-ui, sans-serif',
};

const TOKEN = /^[#\w\s().,%-]+$/;

/**
 * Sets the theme's custom properties on `:root`, as a global style for
 * `createApp({ styles })`. Values you leave out keep their defaults.
 *
 * Each value must be a simple CSS value (letters, digits, spaces, `#`, `(`,
 * `)`, `.`, `,`, `%` and `-`); anything else throws, so a theme can never
 * inject other CSS.
 *
 * @param overrides The values to change. Default: `{}`, the default theme.
 * @example
 * ```ts
 * createApp({ styles: [theme({ accent: '#7a2e8c', radius: '6px' })] });
 * ```
 */
export function theme(overrides: Theme = {}): GlobalStyle {
  const values = { ...defaults, ...overrides };
  const names: string[] = [];
  const tokens: string[] = [];
  for (const [key, value] of Object.entries(values)) {
    if (!TOKEN.test(value)) throw new Error(`theme(): "${key}" has a value that is not a simple CSS value.`);
    names.push(`--px-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    tokens.push(value);
  }
  // Each value goes through globalCss as its own interpolation, so the same
  // guard that protects every stylesheet checks it; only the fixed property
  // names are written as literal CSS.
  const strings = [':root { ', ...names.slice(1).map((n) => `; ${n}: `), '; }'];
  strings[0] += `${names[0]}: `;
  return globalCss(Object.assign(strings, { raw: strings }), ...tokens);
}

let ids = 0;
/** A unique id for this render, for connecting labels, controls and targets. */
function uid(prefix: string): string {
  ids = (ids + 1) % 1_000_000;
  return `${prefix}-${ids.toString(36)}`;
}

// --- Button ---------------------------------------------------------------------------

const buttonStyle = css`
  font: inherit;
  font-weight: 600;
  padding: 0.55rem 1rem;
  border-radius: var(--px-radius, 8px);
  border: 1px solid var(--px-accent, #1b3a5c);
  background: var(--px-accent, #1b3a5c);
  color: var(--px-on-accent, #fff);
  cursor: pointer;
  text-decoration: none;
  display: inline-block;
  &:focus-visible { outline: 3px solid var(--px-accent, #1b3a5c); outline-offset: 2px; }
  &[data-variant="secondary"] { background: transparent; color: var(--px-accent, #1b3a5c); }
  &[data-variant="danger"] { background: var(--px-danger, #a3261b); border-color: var(--px-danger, #a3261b); }
  &:disabled { opacity: 0.5; cursor: not-allowed; }
`;

/** The props of <Button>. */
export interface ButtonProps {
  /** The button's text, which is also its accessible name. */
  children?: Child;
  /**
   * How it looks: `primary` filled with the accent color, `secondary` outlined,
   * `danger` filled with the danger color.
   *
   * @default 'primary'
   */
  variant?: 'primary' | 'secondary' | 'danger';
  /**
   * The button's type. `button` does nothing in a form unless it has a
   * command; use `submit` for a form's send button.
   *
   * @default 'button'
   */
  type?: 'button' | 'submit' | 'reset';
  /** Renders a link styled as a button. Only `variant`, `class` and `aria-label` apply to the link. */
  href?: string;
  /** Turns the button off: it cannot be clicked or focused. */
  disabled?: boolean;
  /** Extra classes: a string, a css`` sheet, or a list of them. */
  class?: ClassValue;
  /** Invoker commands: open or close a dialog or popover with no JavaScript. The id of the element `command` acts on. */
  commandfor?: string;
  /** What the button does to the element named by `commandfor`, such as `show-modal` for a <dialog>. */
  command?: 'show-modal' | 'close' | 'request-close' | 'show-popover' | 'hide-popover' | 'toggle-popover';
  /** The id of a popover the button opens and closes, with no JavaScript. */
  popovertarget?: string;
  /** An accessible name, for a button whose text alone does not say what it does, such as an icon. */
  'aria-label'?: string;
}

/**
 * A button, or a link styled as one when it has `href`. It opens dialogs and
 * popovers through `command` and `popovertarget`, with no JavaScript.
 *
 * @param props The button's text, variant, type and attributes.
 * @example
 * ```tsx
 * <Button type="submit">Save</Button>
 * <Button href="/menu" variant="secondary">See the menu</Button>
 * ```
 */
export function Button({ children, variant = 'primary', type = 'button', href, class: extra, ...rest }: ButtonProps): Markup {
  if (href) {
    return (
      <a href={href} class={[buttonStyle, extra ?? null]} data-variant={variant} aria-label={rest['aria-label']}>
        {children}
      </a>
    );
  }
  return (
    <button type={type} class={[buttonStyle, extra ?? null]} data-variant={variant} {...rest}>
      {children}
    </button>
  );
}

// --- Card -----------------------------------------------------------------------------

const cardStyle = css`
  background: var(--px-surface, #fff);
  border: 1px solid var(--px-border, #d6d3cc);
  border-radius: var(--px-radius, 10px);
  padding: 1.25rem;
  > :first-child { margin-top: 0; }
  > :last-child { margin-bottom: 0; }
`;

/**
 * A bordered box for a group of content. With a title, the title is an <h2>
 * that also names the box for screen readers.
 *
 * @param props The title, the element to render and the content.
 * @example
 * ```tsx
 * <Card title="Opening hours">
 *   <p>Tuesday to Sunday, noon to 10pm.</p>
 * </Card>
 * ```
 */
export function Card({
  title,
  children,
  as = 'section',
}: {
  /** The card's heading, rendered as an <h2>. Leave it out for a card without one. */
  title?: string;
  /** The card's content. */
  children?: Child;
  /**
   * The element to render: `article` for content that stands on its own, such
   * as a post in a list, `div` for no landmark.
   *
   * @default 'section'
   */
  as?: 'section' | 'article' | 'div';
}): Markup {
  const headingId = title ? uid('card') : undefined;
  const Tag = as;
  return (
    <Tag class={cardStyle} aria-labelledby={headingId}>
      {title && headingId ? <h2 id={headingId}>{title}</h2> : null}
      {children}
    </Tag>
  );
}

// --- Dialog: native <dialog> with invoker commands --------------------------------

const dialogStyle = css`
  border: 1px solid var(--px-border, #d6d3cc);
  border-radius: var(--px-radius, 10px);
  padding: 1.25rem;
  max-width: min(32rem, calc(100vw - 2rem));
  color: var(--px-text, #1b2733);
  background: var(--px-surface, #fff);
  &::backdrop { background: rgb(0 0 0 / 0.45); }
  h2 { margin-top: 0; }
  .px-dialog-actions { display: flex; gap: 0.5rem; justify-content: flex-end; margin-top: 1rem; }
`;

/** The props of <Dialog>. */
export interface DialogProps {
  /** The dialog's heading, also its accessible name. */
  title: string;
  /** Text of the button that opens it. */
  trigger: Child;
  /** The dialog's content, below its heading. */
  children?: Child;
  /** Text of the close button. Default "Close". */
  closeLabel?: string;
  /** Extra buttons, such as a form's submit button, placed before Close. */
  actions?: Child;
}

/**
 * A modal dialog that opens and closes with invoker commands: no JavaScript.
 * Focus moves into it, Escape closes it, and the rest of the page is inert
 * while it is open, all handled by the browser. A click outside it closes it too.
 *
 * @param props The heading, the opening button's text, the content and the buttons.
 * @example
 * ```tsx
 * <Dialog title="Cancel booking" trigger="Cancel booking">
 *   <ActionForm action={cancelBooking} />
 * </Dialog>
 * ```
 */
export function Dialog({ title, trigger, children, closeLabel = 'Close', actions }: DialogProps): Markup {
  const id = uid('dialog');
  const headingId = `${id}-title`;
  return (
    <>
      <Button commandfor={id} command="show-modal">
        {trigger}
      </Button>
      <dialog id={id} class={dialogStyle} aria-labelledby={headingId} closedby="any">
        <h2 id={headingId}>{title}</h2>
        {children}
        <div class="px-dialog-actions">
          {actions}
          <Button variant="secondary" commandfor={id} command="close">
            {closeLabel}
          </Button>
        </div>
      </dialog>
    </>
  );
}

// --- Popover: menus, tips ---------------------------------------------------------------

const popoverStyle = css`
  margin: 0;
  padding: 0.5rem;
  border: 1px solid var(--px-border, #d6d3cc);
  border-radius: var(--px-radius, 10px);
  background: var(--px-surface, #fff);
  color: var(--px-text, #1b2733);
  ul { list-style: none; margin: 0; padding: 0; }
  li a { display: block; padding: 0.4rem 0.6rem; border-radius: 6px; color: inherit; }
  li a:hover, li a:focus-visible { background: var(--px-border, #d6d3cc); }
`;

/**
 * A light-dismiss popover opened by a button: menus, extra details. No JavaScript.
 * Escape or a click outside closes it.
 *
 * @param props The button's text, the content and a name for screen readers.
 * @example
 * ```tsx
 * <Popover trigger="Allergens" label="Allergens">
 *   <p>Contains nuts and dairy.</p>
 * </Popover>
 * ```
 */
export function Popover({
  trigger,
  children,
  label,
}: {
  /** Text of the button that opens it. */
  trigger: Child;
  /** What the popover shows. */
  children?: Child;
  /** A name for the popover, read by screen readers. */
  label?: string;
}): Markup {
  const id = uid('popover');
  return (
    <>
      <Button variant="secondary" popovertarget={id}>
        {trigger}
      </Button>
      <div id={id} popover="auto" class={popoverStyle} aria-label={label}>
        {children}
      </div>
    </>
  );
}

/**
 * A menu of links inside a popover.
 *
 * @param props The button's text, the links and a name for screen readers.
 * @example
 * ```tsx
 * <Menu trigger="Account" label="Account" items={[
 *   { href: '/bookings', label: 'My bookings' },
 *   { href: '/sign-out', label: 'Sign out' },
 * ]} />
 * ```
 */
export function Menu({
  trigger,
  items,
  label,
}: {
  /** Text of the button that opens the menu. */
  trigger: Child;
  /** The links, in order: each one's address and text. */
  items: { href: string; label: string }[];
  /** A name for the menu, read by screen readers. */
  label: string;
}): Markup {
  return (
    <Popover trigger={trigger} label={label}>
      <ul>
        {items.map((item) => (
          <li>
            <a href={item.href}>{item.label}</a>
          </li>
        ))}
      </ul>
    </Popover>
  );
}

// --- Accordion: exclusive <details> -------------------------------------------------

const accordionStyle = css`
  details { border-bottom: 1px solid var(--px-border, #d6d3cc); padding: 0.75rem 0; }
  summary { cursor: pointer; font-weight: 600; }
  summary:focus-visible { outline: 3px solid var(--px-accent, #1b3a5c); outline-offset: 2px; }
  details > :not(summary) { margin: 0.5rem 0 0; }
`;

/**
 * Questions and answers, or any sections where one is open at a time. Search engines and agents read every panel.
 * Built on <details> elements, so it needs no JavaScript.
 *
 * @param props The sections, and whether only one opens at a time.
 * @example
 * ```tsx
 * <Accordion items={[
 *   { title: 'Do you take bookings?', content: <p>Yes, online or by phone.</p> },
 *   { title: 'Is there parking?', content: <p>On the street after 6pm.</p> },
 * ]} />
 * ```
 */
export function Accordion({
  items,
  exclusive = true,
}: {
  /** The sections, in order: each one's title, its content, and `open: true` to show it open at first. */
  items: { title: string; content: Child; open?: boolean }[];
  /**
   * Whether opening one section closes the others. False lets several be open at once.
   *
   * @default true
   */
  exclusive?: boolean;
}): Markup {
  const group = exclusive ? uid('accordion') : undefined;
  return (
    <div class={accordionStyle}>
      {items.map((item) => (
        <details {...(group ? { name: group } : {})} open={item.open === true}>
          <summary>{item.title}</summary>
          <div>{item.content}</div>
        </details>
      ))}
    </div>
  );
}

// --- Tabs: links to real URLs -----------------------------------------------------------

const tabsStyle = css`
  ul { display: flex; gap: 0.25rem; list-style: none; padding: 0; margin: 0 0 1rem; border-bottom: 1px solid var(--px-border, #d6d3cc); }
  a { display: block; padding: 0.5rem 0.9rem; color: var(--px-muted, #5b6472); text-decoration: none; border-bottom: 3px solid transparent; }
  a[aria-current="page"] { color: var(--px-text, #1b2733); border-bottom-color: var(--px-accent, #1b3a5c); font-weight: 600; }
  a:focus-visible { outline: 3px solid var(--px-accent, #1b3a5c); outline-offset: 2px; }
`;

/**
 * Tabs as links to real URLs: each tab can be shared, bookmarked, indexed and
 * opened in a new tab, and needs no JavaScript. The current tab is marked from
 * the request URL, with `aria-current="page"`.
 *
 * @param props The tabs and a name for the navigation landmark.
 * @example
 * ```tsx
 * <Tabs label="Menu sections" tabs={[
 *   { href: '/menu/lunch', label: 'Lunch' },
 *   { href: '/menu/dinner', label: 'Dinner' },
 * ]} />
 * ```
 */
export function Tabs({
  tabs,
  label,
}: {
  /** The tabs, in order: each one's address and text. The tab whose address matches the current page is marked current. */
  tabs: { href: string; label: string }[];
  /** A name for the tabs' <nav> landmark, read by screen readers. */
  label: string;
}): Markup {
  const { url } = getContext();
  return (
    <nav aria-label={label} class={tabsStyle}>
      <ul>
        {tabs.map((tab) => (
          <li>
            <a href={tab.href} aria-current={new URL(tab.href, url).pathname === url.pathname ? 'page' : undefined}>
              {tab.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

// --- Notice ---------------------------------------------------------------------------

const noticeStyle = css`
  border-left: 4px solid var(--px-accent, #1b3a5c);
  background: var(--px-surface, #fff);
  padding: 0.75rem 1rem;
  border-radius: var(--px-radius, 8px);
  margin: 1rem 0;
  &[data-tone="success"] { border-left-color: var(--px-success, #1d6b3a); }
  &[data-tone="error"] { border-left-color: var(--px-danger, #a3261b); }
  > :first-child { margin-top: 0; }
  > :last-child { margin-bottom: 0; }
`;

/**
 * A message for the reader. Errors interrupt screen readers; other tones wait politely.
 *
 * @param props The tone and the message.
 * @example
 * ```tsx
 * <Notice tone="success"><p>Your table is booked.</p></Notice>
 * ```
 */
export function Notice({
  tone = 'info',
  children,
}: {
  /**
   * What kind of message it is. `error` has role="alert", so screen readers
   * read it at once; the others have role="status".
   *
   * @default 'info'
   */
  tone?: 'info' | 'success' | 'error';
  /** The message. */
  children?: Child;
}): Markup {
  return (
    <div class={noticeStyle} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

// --- Image ----------------------------------------------------------------------------

const imageStyle = css`
  max-width: 100%;
  height: auto;
`;

/** The props of <Image>. */
export interface ImageProps {
  /** The image's address. */
  src: string;
  /** Required. Describe the image, or "" if it is purely decorative. */
  alt: string;
  /** Required, to reserve space and avoid layout shift. */
  width: number;
  /** Required, with width: the image's height in pixels. It scales with the width, keeping its proportions. */
  height: number;
  /** Load straight away, for the main image at the top of a page. Default false (lazy). */
  priority?: boolean;
  /** Other sizes of the image for the browser to choose from, as in HTML's srcset: `menu-800.jpg 800w, menu-1600.jpg 1600w`. */
  srcset?: string;
  /** How wide the image shows at each screen width, as in HTML's sizes, so the browser picks from srcset: `(max-width: 40rem) 100vw, 40rem`. */
  sizes?: string;
}

/**
 * An image that never shifts the layout, lazy-loads below the fold, and always has alt text.
 * Throws when width or height is not a positive number.
 *
 * @param props The image's address, alt text, size and loading.
 * @example
 * ```tsx
 * <Image src="/dining-room.jpg" alt="The dining room at night" width={1200} height={800} priority />
 * ```
 */
export function Image({ priority = false, ...props }: ImageProps): Markup {
  if (!Number.isFinite(props.width) || !Number.isFinite(props.height) || props.width <= 0 || props.height <= 0) {
    throw new Error(`<Image src="${props.src}">: width and height must be positive numbers, to reserve its space.`);
  }
  return (
    <img
      class={imageStyle}
      src={props.src}
      alt={props.alt}
      width={props.width}
      height={props.height}
      {...(props.srcset ? { srcset: props.srcset } : {})}
      {...(props.sizes ? { sizes: props.sizes } : {})}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      fetchpriority={priority ? 'high' : 'auto'}
    />
  );
}

// --- More input kinds -------------------------------------------------------------------

/**
 * More kinds of form input, for an action's input beside the built-in
 * `field.*` kinds: `time`, `dateTime`, `color`, `range`, `amount` and
 * `radio`. Each renders a standard HTML control whose attributes state the
 * same rules agents are told, and the server checks them.
 *
 * @example
 * ```ts
 * input: { arrival: inputs.time({ label: 'Arrival time' }) }
 * ```
 */
export * as inputs from './inputs.js';
