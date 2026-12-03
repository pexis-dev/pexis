// Generators for the site-level files that the build checks look for.

import { escapeHtml } from '@pexis/core';

/**
 * Your preferences for how crawlers use the site's content, written to
 * robots.txt as a Content-Signal line. An emerging convention, not a standard.
 */
export interface ContentSignals {
  /** Building a search index and showing links and short excerpts. */
  search?: boolean;
  /** Using content as input to an AI answer, such as grounding or retrieval. */
  aiInput?: boolean;
  /** Training or fine-tuning AI models. */
  aiTrain?: boolean;
}

/** What robotsTxt() takes. */
export interface RobotsOptions {
  /** Absolute URL of the sitemap. */
  sitemap?: string;
  /** Paths crawlers should not fetch. With none, everything is allowed. */
  disallow?: string[];
  /**
   * Preferences for AI use, written as a Content-Signal line. This is an
   * emerging convention (Cloudflare's Content Signals Policy), not a standard,
   * and crawlers are not obliged to honor it.
   */
  contentSignals?: ContentSignals;
}

const yesNo = (v: boolean): string => (v ? 'yes' : 'no');

/**
 * The text of a robots.txt file.
 *
 * @param options The sitemap, disallowed paths and content signals.
 */
export function robotsTxt(options: RobotsOptions = {}): string {
  const lines = ['User-agent: *'];
  const signals = options.contentSignals;
  if (signals) {
    const parts: string[] = [];
    if (signals.search !== undefined) parts.push(`search=${yesNo(signals.search)}`);
    if (signals.aiInput !== undefined) parts.push(`ai-input=${yesNo(signals.aiInput)}`);
    if (signals.aiTrain !== undefined) parts.push(`ai-train=${yesNo(signals.aiTrain)}`);
    if (parts.length > 0) lines.push(`Content-Signal: ${parts.join(', ')}`);
  }
  const disallow = options.disallow ?? [];
  if (disallow.length === 0) lines.push('Allow: /');
  for (const path of disallow) lines.push(`Disallow: ${path}`);
  if (options.sitemap) lines.push('', `Sitemap: ${options.sitemap}`);
  return `${lines.join('\n')}\n`;
}

/** One URL in a sitemap. */
export interface SitemapEntry {
  /** The page's absolute URL. */
  url: string;
  /** ISO date of the last meaningful change. */
  lastModified?: string;
}

/**
 * The text of a sitemap.xml file, with every URL escaped.
 *
 * @param entries Absolute URLs, or entries with a last-modified date.
 */
export function sitemapXml(entries: readonly (string | SitemapEntry)[]): string {
  const urls = entries.map((e) => {
    const entry = typeof e === 'string' ? { url: e } : e;
    const lastmod = entry.lastModified ? `<lastmod>${escapeHtml(entry.lastModified)}</lastmod>` : '';
    return `  <url><loc>${escapeHtml(entry.url)}</loc>${lastmod}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

/**
 * A text response with the given content type.
 *
 * @category plugins
 * @param body The text.
 * @param contentType The Content-Type header, such as "text/plain; charset=utf-8".
 * @param init Status and other headers.
 */
export function textResponse(body: string, contentType: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', contentType);
  return new Response(body, { ...init, headers });
}
