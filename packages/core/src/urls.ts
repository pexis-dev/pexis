// URLs the browser would run as script. Shared by the JSX runtime and the
// html`` template, so both ways of writing markup block the same things.

/** Attributes whose value is a URL the browser may navigate to or load (data: an <object>'s). */
export const URL_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'cite', 'background', 'ping', 'data']);

// SVG animation (<animate>, <set>) writes these values into the attribute its
// attributeName names, which can be href: they are checked for the scheme too.
const ANIMATION_VALUES = new Set(['to', 'from', 'by']);

/**
 * What a blocked URL is replaced with: harmless, and easy to find in the page.
 *
 * @category plugins
 */
export const BLOCKED_URL = 'about:blank#blocked';

/**
 * True for javascript: URLs, including disguised ones. Browsers ignore
 * leading spaces and control characters and remove tabs and newlines
 * anywhere in the scheme, so "java\tscript:" still runs; normalize first.
 *
 * @category plugins
 * @param value A URL, as written in an attribute.
 */
export function isScriptUrl(value: string): boolean {
  const normalized = value.replace(/^[\u0000-\u0020]+/, '').replace(/[\t\n\r]/g, '');
  return /^javascript:/i.test(normalized);
}

/**
 * True when this attribute's value would give the browser a javascript: URL:
 * a URL attribute, or an SVG animation value (to, from, by, or any entry of
 * values, a list split by semicolons).
 */
export function isScriptUrlAttribute(name: string, value: string): boolean {
  const n = name.toLowerCase();
  if (URL_ATTRIBUTES.has(n) || ANIMATION_VALUES.has(n)) return isScriptUrl(value);
  if (n === 'values') return value.split(';').some(isScriptUrl);
  return false;
}

/** Whether isScriptUrlAttribute checks this attribute's value. */
export function isUrlLikeAttribute(name: string): boolean {
  const n = name.toLowerCase();
  return URL_ATTRIBUTES.has(n) || ANIMATION_VALUES.has(n) || n === 'values';
}
