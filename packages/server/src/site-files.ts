// Generators for the site-level files that the build checks look for.

import { escapeHtml } from './html.js';

export interface ContentSignals {
  /** Building a search index and showing links and short excerpts. */
  search?: boolean;
  /** Using content as input to an AI answer, such as grounding or retrieval. */
  aiInput?: boolean;
  /** Training or fine-tuning AI models. */
  aiTrain?: boolean;
}

export interface RobotsOptions {
  /** Absolute URL of the sitemap. */
  sitemap?: string;
  disallow?: string[];
  /**
   * Preferences for AI use, written as a Content-Signal line. This is an
   * emerging convention (Cloudflare's Content Signals Policy), not a standard,
   * and crawlers are not obliged to honour it.
   */
  contentSignals?: ContentSignals;
}

const yesNo = (v: boolean): string => (v ? 'yes' : 'no');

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

export interface SitemapEntry {
  url: string;
  /** ISO date of the last meaningful change. */
  lastModified?: string;
}

export function sitemapXml(entries: readonly (string | SitemapEntry)[]): string {
  const urls = entries.map((e) => {
    const entry = typeof e === 'string' ? { url: e } : e;
    const lastmod = entry.lastModified ? `<lastmod>${escapeHtml(entry.lastModified)}</lastmod>` : '';
    return `  <url><loc>${escapeHtml(entry.url)}</loc>${lastmod}</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`;
}

export function textResponse(body: string, contentType: string, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set('content-type', contentType);
  return new Response(body, { ...init, headers });
}

/** Serialises JSON-LD for a <script type="application/ld+json"> block, safely. */
export function jsonLd(data: Record<string, unknown>): string {
  // Escaping "<" stops a value such as "</script>" from ending the block early.
  return JSON.stringify({ '@context': 'https://schema.org', ...data }).replaceAll('<', '\\u003c');
}
