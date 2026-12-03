// URLs the browser would run as script. Shared by the JSX runtime and the
// html`` template, so both ways of writing markup block the same things.

/** Attributes whose value is a URL the browser may navigate to or load. */
export const URL_ATTRIBUTES = new Set(['href', 'src', 'action', 'formaction', 'xlink:href', 'poster', 'cite', 'background', 'ping']);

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
