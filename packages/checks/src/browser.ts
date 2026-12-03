// Checks that need a real browser: Core Web Vitals measured in the lab, and
// color contrast from computed styles. The other checks read HTML; these
// load each page in a browser the caller brings (a Playwright or Puppeteer
// page), so this package depends on no browser.
//
// All are warnings at first. Contrast is a WCAG requirement, which would make
// it an error by the grading in RULES.md, but a computed check has blind spots
// (text over images and gradients, positioned overlays, hover states) and
// starts as a warning until its false positives are known.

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
 * Layout Shift, blocking time and color contrast. All are warnings for now.
 *
 * @experimental
 */
export const browserRules: readonly BrowserRule[] = [
  { id: 'performance/lcp', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Largest Contentful Paint is at most 2.5 seconds' },
  { id: 'performance/cls', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Cumulative Layout Shift during load is at most 0.1' },
  { id: 'performance/blocking-time', category: 'performance', evidence: 'platform', severity: 'warning', summary: 'Scripts block the main thread for at most 200 ms during load' },
  { id: 'accessibility/contrast', category: 'accessibility', evidence: 'standard', severity: 'warning', summary: 'Text contrasts with its background by at least 4.5:1, or 3:1 for large text (WCAG 1.4.3)' },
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
 * const findings = await checkInBrowser({ page: await browser.newPage(), baseUrl: 'http://127.0.0.1:3000', paths: ['/'] });
 * await browser.close();
 * ```
 */
export async function checkInBrowser(options: BrowserCheckOptions): Promise<Finding[]> {
  const findings: Finding[] = [];
  for (const path of options.paths) {
    const url = new URL(path, options.baseUrl);
    findings.push(...findingsFor(url.pathname, await measurePage(options.page, url.href, options.settleMs), options.overrides));
  }
  return findings;
}
