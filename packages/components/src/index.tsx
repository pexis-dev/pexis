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

export interface Theme {
  /** Text colour. */
  text?: string;
  /** Page background. */
  background?: string;
  /** Surfaces such as cards and dialogs. */
  surface?: string;
  /** Primary actions and links. */
  accent?: string;
  /** Text on the accent colour. */
  onAccent?: string;
  border?: string;
  muted?: string;
  danger?: string;
  success?: string;
  radius?: string;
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

/** Sets the theme's custom properties. Pass to createApp({ styles: [theme({ accent: '#7a2e8c' })] }). */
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

export interface ButtonProps {
  children?: Child;
  variant?: 'primary' | 'secondary' | 'danger';
  type?: 'button' | 'submit' | 'reset';
  /** Renders a link styled as a button. */
  href?: string;
  disabled?: boolean;
  class?: ClassValue;
  /** Invoker commands: open or close a dialog or popover with no JavaScript. */
  commandfor?: string;
  command?: 'show-modal' | 'close' | 'request-close' | 'show-popover' | 'hide-popover' | 'toggle-popover';
  popovertarget?: string;
  'aria-label'?: string;
}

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

export function Card({ title, children, as = 'section' }: { title?: string; children?: Child; as?: 'section' | 'article' | 'div' }): Markup {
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

export interface DialogProps {
  /** The dialog's heading, also its accessible name. */
  title: string;
  /** Text of the button that opens it. */
  trigger: Child;
  children?: Child;
  /** Text of the close button. Default "Close". */
  closeLabel?: string;
  /** Extra buttons, such as a form's submit button, placed before Close. */
  actions?: Child;
}

/**
 * A modal dialog that opens and closes with invoker commands: no JavaScript.
 * Focus moves into it, Escape closes it, and the rest of the page is inert
 * while it is open, all handled by the browser.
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

/** A light-dismiss popover opened by a button: menus, extra details. No JavaScript. */
export function Popover({ trigger, children, label }: { trigger: Child; children?: Child; label?: string }): Markup {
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

/** A menu of links inside a popover. */
export function Menu({ trigger, items, label }: { trigger: Child; items: { href: string; label: string }[]; label: string }): Markup {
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

/** Questions and answers, or any sections where one is open at a time. Search engines and agents read every panel. */
export function Accordion({ items, exclusive = true }: { items: { title: string; content: Child; open?: boolean }[]; exclusive?: boolean }): Markup {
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
 * the request URL.
 */
export function Tabs({ tabs, label }: { tabs: { href: string; label: string }[]; label: string }): Markup {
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

/** A message for the reader. Errors interrupt screen readers; other tones wait politely. */
export function Notice({ tone = 'info', children }: { tone?: 'info' | 'success' | 'error'; children?: Child }): Markup {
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

export interface ImageProps {
  src: string;
  /** Required. Describe the image, or "" if it is purely decorative. */
  alt: string;
  /** Required, to reserve space and avoid layout shift. */
  width: number;
  height: number;
  /** Load straight away, for the main image at the top of a page. Default false (lazy). */
  priority?: boolean;
  srcset?: string;
  sizes?: string;
}

/** An image that never shifts the layout, lazy-loads below the fold, and always has alt text. */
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

export * as inputs from './inputs.js';
