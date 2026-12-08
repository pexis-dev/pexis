// Checks that need a real browser: Core Web Vitals measured in the lab,
// color contrast from computed styles, and pages wider than a phone's screen. The other checks read HTML; these
// load each page in a browser the caller brings (a Playwright or Puppeteer
// page), so this package depends on no browser.
//
// All are warnings at first. Contrast is a WCAG requirement, which would make
// it an error by the grading in RULES.md, but a computed check has blind spots
// (text over images and gradients, positioned overlays, hover states) and
// starts as a warning until its false positives are known. So does reflow:
// WCAG exempts content that needs two dimensions (a data table, a map), which
// a computed check cannot tell apart.

import type { Category, Evidence, Finding, Overrides, Severity } from './types.js';

/**
 * The part of a Playwright or Puppeteer page these checks use.
 *
 * @experimental
 */
export interface BrowserPage {
  /** Opens a URL and waits for the page's load event. */
  goto(url: string, options?: { waitUntil?: 'load' }): Promise<unknown>;
  /** Runs a function inside the page with one argument and returns its result. */
  evaluate<R, A>(fn: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
}

/**
 * A check that needs a real browser. It has no `check` function: findings
 * come from `findingsFor`.
 *
 * @experimental
 */
export interface BrowserRule {
  /** The rule's name, `category/name`, as used in reports and overrides. */
  id: string;
  /** The area the rule belongs to. */
  category: Category;
  /** Why the rule exists. */
  evidence: Evidence;
  /** The severity a finding gets unless the project overrides it. All are warnings for now. */
  severity: Severity;
  /** What a passing page does, in one sentence. */
  summary: string;
}

/**
 * The checks that need a real browser: Largest Contentful Paint, Cumulative
 * Layout Shift, blocking time, color contrast and, with a phone-sized page,
 * reflow. All are warnings for now.
 *
 * @experimental
 */
export const browserRules: readonly BrowserRule[] = [
  { id: 'performance/lcp', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Largest Contentful Paint is at most 2.5 seconds' },
  { id: 'performance/cls', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Cumulative Layout Shift during load is at most 0.1' },
  { id: 'performance/blocking-time', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Scripts block the main thread for at most 200 ms during load' },
  { id: 'accessibility/contrast', category: 'accessibility', evidence: 'standard', severity: 'warning', summary: 'Text contrasts with its background by at least 4.5:1, or 3:1 for large text (WCAG 1.4.3)' },
  { id: 'accessibility/reflow', category: 'accessibility', evidence: 'standard', severity: 'warning', summary: 'On a phone 375 CSS pixels wide, the page is no wider than the screen, so it never scrolls sideways (WCAG 1.4.10)' },
];

/**
 * Settings for `checkInBrowser`.
 *
 * @experimental
 */
export interface BrowserCheckOptions {
  /** A browser page to load each path in, such as `await browser.newPage()` from Playwright. */
  page: BrowserPage;
  /** Where the browser reaches the site, for example http://127.0.0.1:4100. */
  baseUrl: string;
  /** Paths of the pages to check. */
  paths: string[];
  /** Severities by rule id, to raise, lower or turn off ("off") a rule for this project. */
  overrides?: Overrides;
  /** How long to watch each page after it loads, for late shifts and paints. Default 1000 ms. */
  settleMs?: number;
  /**
   * A second browser page with a phone's viewport, 375 CSS pixels wide, such
   * as `await browser.newPage({ viewport: { width: 375, height: 812 } })`
   * from Playwright. Each path is loaded there too, to find pages wider than
   * the screen. Without it, reflow is not checked.
   *
   * @experimental
   */
  phone?: BrowserPage;
}

/**
 * How wide a page is on a narrow screen, from `measureOverflow`.
 *
 * @experimental
 */
export interface Overflow {
  /** The width of the screen, in CSS pixels, without a scroll bar. */
  viewport: number;
  /** The width of the page's content, in CSS pixels: more than `viewport` when the page scrolls sideways. */
  width: number;
  /**
   * When the page is wider than the screen: the element that reaches farthest
   * past its edge, outside any box that scrolls or clips it (the outermost one
   * when several reach as far), described as in `div.cards > div`, and how
   * many CSS pixels past the edge it reaches.
   */
  farthest?: {
    /** A short description of the element, for example `div.cards > div`. */
    element: string;
    /** How far past the screen's edge it reaches, in CSS pixels. */
    past: number;
  };
}

/**
 * What `measurePage` found on one page.
 *
 * @experimental
 */
export interface Measurement {
  /** Largest Contentful Paint, in milliseconds; undefined where the browser does not report it. */
  lcp?: number;
  /** Cumulative Layout Shift: the largest burst of layout shifts not caused by input. Undefined where the browser does not report it. */
  cls?: number;
  /** Total time long tasks blocked the main thread beyond 50 ms each, in milliseconds. Undefined where the browser does not report it. */
  blockingTime?: number;
  /** Text elements whose contrast was computed. */
  textChecked: number;
  /**
   * Text elements with too little contrast, at most 20. Text over images or
   * gradients, hidden text and disabled controls are skipped.
   */
  contrast: {
    /** A short description of the element, for example `p#intro`. */
    element: string;
    /** The contrast ratio found, rounded to two decimals; 4.5 means 4.5:1. */
    ratio: number;
    /** The ratio WCAG requires for this text: 4.5, or 3 for large text. */
    needed: number;
    /** The start of the text, at most 40 characters. */
    text: string;
  }[];
  /** How wide the page is on a phone's screen, when it was loaded there too. */
  overflow?: Overflow;
}

/**
 * Runs in the page, so it must not use anything outside itself. Watches the
 * page's performance entries, then computes the contrast of every visible
 * text element against the backgrounds behind it.
 */
async function measureInPage(settleMs: number): Promise<Measurement> {
  const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] }).supportedEntryTypes ?? [];
  const vitals = await new Promise<{ lcp?: number; cls?: number; blockingTime?: number }>((resolve) => {
    let lcp = 0;
    let cls = 0;
    let blocking = 0;
    // CLS is the largest session window: shifts less than 1 s apart, at most 5 s long.
    let session = 0;
    let sessionStart = 0;
    let last = 0;
    const observers: PerformanceObserver[] = [];
    const watch = (type: string, each: (e: PerformanceEntry & Record<string, unknown>) => void) => {
      if (!supported.includes(type)) return;
      const o = new PerformanceObserver((list) => list.getEntries().forEach((e) => each(e as PerformanceEntry & Record<string, unknown>)));
      o.observe({ type, buffered: true });
      observers.push(o);
    };
    watch('largest-contentful-paint', (e) => (lcp = e.startTime));
    watch('layout-shift', (e) => {
      if (e.hadRecentInput) return;
      if (session && (e.startTime - last > 1000 || e.startTime - sessionStart > 5000)) session = 0;
      if (!session) sessionStart = e.startTime;
      session += e.value as number;
      last = e.startTime;
      cls = Math.max(cls, session);
    });
    watch('longtask', (e) => (blocking += Math.max(0, e.duration - 50)));
    setTimeout(() => {
      for (const o of observers) o.disconnect();
      resolve({
        ...(supported.includes('largest-contentful-paint') ? { lcp } : {}),
        ...(supported.includes('layout-shift') ? { cls } : {}),
        ...(supported.includes('longtask') ? { blockingTime: blocking } : {}),
      });
    }, settleMs);
  });

  // Any CSS color to sRGB: rgb() is read directly, other forms (oklch(),
  // color()) are painted on a one-pixel canvas and read back.
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = (color: string): [number, number, number, number] => {
    const m = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/.exec(color);
    if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    if (!paint) return [0, 0, 0, 1];
    paint.clearRect(0, 0, 1, 1);
    paint.fillStyle = '#000';
    paint.fillStyle = color;
    paint.fillRect(0, 0, 1, 1);
    const d = paint.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!, d[3]! / 255];
  };
  const over = (top: number[], bottom: number[]): [number, number, number, number] => {
    const a = top[3]! + bottom[3]! * (1 - top[3]!);
    if (!a) return [0, 0, 0, 0];
    const mix = (i: number) => (top[i]! * top[3]! + bottom[i]! * bottom[3]! * (1 - top[3]!)) / a;
    return [mix(0), mix(1), mix(2), a];
  };
  const luminance = (c: number[]) => {
    const f = (v: number) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
  };
  const describe = (el: Element) => {
    const id = el.id ? `#${el.id}` : '';
    const name = el.getAttribute('name');
    return `${el.tagName.toLowerCase()}${id}${name ? `[name="${name}"]` : ''}`;
  };

  const contrast: Measurement['contrast'] = [];
  let textChecked = 0;
  const seen = new Set<Element>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    if (!el || seen.has(el) || !node.textContent?.trim()) continue;
    seen.add(el);
    if (el.closest('script, style, noscript, template, [hidden], [aria-hidden="true"]')) continue;
    // Disabled controls are exempt from WCAG 1.4.3.
    if (el.closest(':disabled')) continue;
    const style = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    // Visually hidden text (the sr-only pattern) is 1px and clipped.
    if (style.visibility !== 'visible' || box.width < 2 || box.height < 2) continue;
    let opacity = 1;
    let layers: number[][] | null = [];
    for (let a: Element | null = el; a; a = a.parentElement) {
      const s = getComputedStyle(a);
      opacity *= Number(s.opacity);
      if (!layers) continue;
      // Text over an image or gradient: the background is not one color.
      if (s.backgroundImage !== 'none') {
        layers = null;
        continue;
      }
      const bg = rgba(s.backgroundColor);
      if (bg[3] > 0 && !layers.some((l) => l[3]! >= 1)) layers.push(bg);
    }
    if (!layers || opacity === 0) continue;
    let background: number[] = [255, 255, 255, 1];
    for (const layer of layers.reverse()) background = over(layer, background);
    const fg = rgba(style.color);
    const text = over([fg[0], fg[1], fg[2], fg[3] * opacity], background);
    const l1 = luminance(text);
    const l2 = luminance(background);
    const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    const size = parseFloat(style.fontSize);
    const bold = Number(style.fontWeight) >= 700 || style.fontWeight === 'bold';
    const needed = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
    textChecked++;
    if (ratio + 0.005 < needed && contrast.length < 20) {
      contrast.push({ element: describe(el), ratio: Math.round(ratio * 100) / 100, needed, text: node.textContent.trim().slice(0, 40) });
    }
  }
  return { ...vitals, textChecked, contrast };
}

/**
 * Runs in the page, so it must not use anything outside itself. Compares the
 * page's width with the screen's and, when it is wider, finds the element
 * that reaches farthest past the edge where the page scrolls.
 */
function overflowInPage(): Overflow {
  const root = document.documentElement;
  const viewport = root.clientWidth;
  const width = Math.max(root.scrollWidth, document.body?.scrollWidth ?? 0);
  if (width <= viewport || !document.body) return { viewport, width };
  // A right-to-left page scrolls sideways to the left.
  const rtl = getComputedStyle(root).direction === 'rtl';
  const beyond = (box: DOMRect) => (rtl ? -box.left : box.right - viewport);
  const one = (el: Element) => {
    const id = el.id ? `#${el.id}` : '';
    const classes = id ? '' : [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
    const name = el.getAttribute('name');
    return `${el.tagName.toLowerCase()}${id}${classes}${name ? `[name="${name}"]` : ''}`;
  };
  // A bare "div" says little, so up to two ancestors are named until one has an id or a class.
  const describe = (el: Element) => {
    let text = one(el);
    let at = el;
    for (let i = 0; i < 2 && !at.id && !at.classList.length && at.parentElement && at.parentElement !== document.body; i++) {
      at = at.parentElement;
      text = `${one(at)} > ${text}`;
    }
    return text;
  };
  let farthest: Overflow['farthest'];
  // Depth first from <body>. A box that scrolls or clips sideways keeps what
  // is inside it from widening the page, so only the box itself is measured.
  const stack: Element[] = [document.body];
  while (stack.length) {
    const el = stack.pop()!;
    const style = getComputedStyle(el);
    // A fixed element stays on the screen, and never makes the page scroll.
    if (style.position === 'fixed') continue;
    const past = beyond(el.getBoundingClientRect());
    // Strictly farther, so of an element and a child that reach as far, the outer one is named.
    if (past > 0.5 && (!farthest || past > farthest.past + 0.5)) farthest = { element: describe(el), past: Math.round(past) };
    if (style.overflowX !== 'visible') continue;
    for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]!);
  }
  return { viewport, width, ...(farthest ? { farthest } : {}) };
}

/**
 * Loads one page in a narrow browser page, such as a phone's 375 CSS pixels,
 * and measures how wide it is.
 *
 * @experimental
 * @param page A browser page with the narrow viewport.
 * @param url The page's full URL.
 */
export async function measureOverflow(page: BrowserPage, url: string): Promise<Overflow> {
  await page.goto(url, { waitUntil: 'load' });
  return page.evaluate(overflowInPage, undefined);
}

/**
 * Loads one page and measures it.
 *
 * @experimental
 * @param page The browser page to load it in.
 * @param url The page's full URL.
 * @param settleMs How long to keep watching after the page loads, in milliseconds. Default: 1000.
 */
export async function measurePage(page: BrowserPage, url: string, settleMs = 1000): Promise<Measurement> {
  await page.goto(url, { waitUntil: 'load' });
  return page.evaluate(measureInPage, settleMs);
}

/**
 * Findings for one page's measurement, after overrides.
 *
 * @experimental
 * @param path The page's path, reported on each finding.
 * @param m The page's measurement from `measurePage`.
 * @param overrides Severities by rule id; "off" skips the rule. Default: `{}`.
 */
export function findingsFor(path: string, m: Measurement, overrides: Overrides = {}): Finding[] {
  const out: Finding[] = [];
  const add = (id: string, message: string, element?: string) => {
    const rule = browserRules.find((r) => r.id === id)!;
    const severity = overrides[id] ?? rule.severity;
    if (severity === 'off') return;
    out.push({ rule: id, category: rule.category, evidence: rule.evidence, severity, path, message, ...(element ? { element } : {}) });
  };
  if (m.lcp !== undefined && m.lcp > 2500) add('performance/lcp', `Largest Contentful Paint took ${(m.lcp / 1000).toFixed(1)} s; aim for 2.5 s or less.`);
  if (m.cls !== undefined && m.cls > 0.1) add('performance/cls', `Layout shifted by ${m.cls.toFixed(2)} while loading; aim for 0.1 or less. Give images and embeds a width and height.`);
  if (m.blockingTime !== undefined && m.blockingTime > 200) add('performance/blocking-time', `Scripts blocked the main thread for ${Math.round(m.blockingTime)} ms while loading; aim for 200 ms or less.`);
  for (const c of m.contrast) add('accessibility/contrast', `"${c.text}" has a contrast of ${c.ratio}:1; it needs ${c.needed}:1.`, c.element);
  const o = m.overflow;
  if (o && o.width > o.viewport) {
    const part = o.farthest ? ` ${o.farthest.element} reaches ${o.farthest.past}px past its edge.` : '';
    add('accessibility/reflow', `The page is ${o.width}px wide on a screen ${o.viewport}px wide, so it scrolls sideways.${part} Let it wrap or shrink, or put content that must stay wide, such as a table, in a box with overflow-x: auto.`, o.farthest?.element);
  }
  return out;
}

/**
 * Loads each page in the browser and returns the findings.
 *
 * The site must be running, and the caller brings the browser, so this
 * package depends on none.
 *
 * @experimental
 * @param options The browser page, where the site runs, and which pages to check.
 * @example
 * ```ts
 * import { chromium } from 'playwright';
 * import { checkInBrowser } from '@pexis/checks/browser';
 *
 * const browser = await chromium.launch();
 * const findings = await checkInBrowser({
 *   page: await browser.newPage(),
 *   phone: await browser.newPage({ viewport: { width: 375, height: 812 } }),
 *   baseUrl: 'http://127.0.0.1:3000',
 *   paths: ['/'],
 * });
 * await browser.close();
 * ```
 */
export async function checkInBrowser(options: BrowserCheckOptions): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const path of options.paths) {
    const url = new URL(path, options.baseUrl);
    const m = await measurePage(options.page, url.href, options.settleMs);
    const overflow = options.phone && options.overrides?.['accessibility/reflow'] !== 'off' ? await measureOverflow(options.phone, url.href) : undefined;
    findings.push(...findingsFor(url.pathname, overflow ? { ...m, overflow } : m, options.overrides));
  }
  return findings;
}
