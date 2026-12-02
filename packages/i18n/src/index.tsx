// Translations.
//
// - One URL per language: the default language has no prefix (/menu), others
//   do (/fr/menu). No redirects based on the browser's language, which hide
//   pages from search engines; visitors choose with <LanguageLinks />.
// - <html lang> is set per request, and every indexed page links its other
//   languages with hreflang, including x-default.
// - The sitemap lists every language's URLs.
// - t('key', { name, count }) with {placeholders} and ICU-style plurals,
//   using the language's own plural rules from Intl.PluralRules.
// - formatNumber, formatCurrency and formatDate use the request's language.

import { definePlugin, getContext, type Context, type Markup, type Plugin } from '@pexis/core';
import { flatten, OPTION, PLURAL, type Messages } from './messages.js';

export type { Messages } from './messages.js';

export interface I18nOptions {
  /** BCP 47 language tags, such as ["en", "fr", "pt-BR"]. */
  locales: string[];
  defaultLocale: string;
  /** Messages per language. Nested objects become dotted keys: { menu: { title } } is "menu.title". */
  messages: Record<string, Messages>;
}

interface State {
  locales: string[];
  defaultLocale: string;
  catalogs: Map<string, Map<string, string>>;
  warned: Set<string>;
}

// Each request carries its own app's translations, so several apps can share
// one process.
const KEY = 'pexisI18n';

function state(ctx: Context = getContext()): State {
  const s = (ctx as unknown as Record<string, State | undefined>)[KEY];
  if (!s) throw new Error('Translations are not set up. Add i18n({...}) to the app plugins.');
  return s;
}

/** The current request's language. */
export function locale(ctx: Context = getContext()): string {
  return ctx.lang ?? state(ctx).defaultLocale;
}


/** Fills {name} placeholders and {count, plural, one {# dish} other {# dishes}} forms. */
export function format(template: string, params: Record<string, unknown> = {}, lang = 'en'): string {
  const withPlurals = template.replace(PLURAL, (whole, name: string, body: string) => {
    const n = Number(params[name]);
    if (!Number.isFinite(n)) return whole;
    const options = new Map<string, string>();
    for (const m of body.matchAll(OPTION)) options.set(m[1]!, m[2]!);
    const chosen = options.get(`=${n}`) ?? options.get(new Intl.PluralRules(lang).select(n)) ?? options.get('other') ?? '';
    return chosen.replaceAll('#', new Intl.NumberFormat(lang).format(n));
  });
  return withPlurals.replace(/\{(\w+)\}/g, (whole, name: string) => (Object.hasOwn(params, name) ? String(params[name]) : whole));
}

/**
 * The message for a key in the current language, falling back to the default
 * language, then to the key itself. Returns plain text, which JSX escapes.
 */
export function t(key: string, params?: Record<string, unknown>): string {
  const s = state();
  const lang = locale();
  const template = s.catalogs.get(lang)?.get(key) ?? s.catalogs.get(s.defaultLocale)?.get(key);
  if (template === undefined) {
    if (!s.warned.has(key)) {
      s.warned.add(key);
      console.warn(`[pexis] No translation for "${key}".`);
    }
    return key;
  }
  if (!s.catalogs.get(lang)?.has(key) && !s.warned.has(`${lang}:${key}`)) {
    s.warned.add(`${lang}:${key}`);
    console.warn(`[pexis] "${key}" is not translated into ${lang}; using ${s.defaultLocale}.`);
  }
  return format(template, params, lang);
}

export const formatNumber = (n: number, options?: Intl.NumberFormatOptions): string => new Intl.NumberFormat(locale(), options).format(n);
export const formatCurrency = (n: number, currency: string): string => new Intl.NumberFormat(locale(), { style: 'currency', currency }).format(n);
export const formatDate = (d: Date | string | number, options: Intl.DateTimeFormatOptions = { dateStyle: 'long' }): string =>
  new Intl.DateTimeFormat(locale(), options).format(new Date(d));

/** The path without its language prefix: /fr/menu gives /menu. */
export function basePath(pathname: string, ctx: Context = getContext()): string {
  const s = state(ctx);
  const lang = locale(ctx);
  if (lang === s.defaultLocale) return pathname;
  const prefix = `/${lang.toLowerCase()}`;
  const lower = pathname.toLowerCase();
  if (lower === prefix || lower === `${prefix}/`) return '/';
  return lower.startsWith(`${prefix}/`) ? pathname.slice(prefix.length) : pathname;
}

/** The URL path of a page in a language: localePath('/menu', 'fr') is /fr/menu. */
export function localePath(path: string, lang: string, ctx: Context = getContext()): string {
  const s = state(ctx);
  if (lang === s.defaultLocale) return path;
  return `/${lang.toLowerCase()}${path === '/' ? '' : path}`;
}

function nameOf(lang: string): string {
  try {
    // Each language named in itself: "Français", "Deutsch".
    return new Intl.DisplayNames([lang], { type: 'language' }).of(lang) ?? lang;
  } catch {
    return lang;
  }
}

/** Links to the current page in every language, each named in its own language. */
export function LanguageLinks({ label = 'Language' }: { label?: string }): Markup {
  const ctx = getContext();
  const s = state(ctx);
  const current = locale(ctx);
  const base = basePath(ctx.url.pathname, ctx);
  return (
    <nav aria-label={label}>
      <ul>
        {s.locales.map((lang) => (
          <li>
            <a href={localePath(base, lang, ctx)} hreflang={lang} lang={lang} aria-current={lang === current ? 'true' : undefined}>
              {nameOf(lang)}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function i18n(options: I18nOptions): Plugin {
  let canonical: string[];
  try {
    canonical = Intl.getCanonicalLocales(options.locales);
  } catch {
    throw new Error(`i18n(): ${JSON.stringify(options.locales)} contains a tag that is not a valid BCP 47 language tag.`);
  }
  const defaultLocale = Intl.getCanonicalLocales(options.defaultLocale)[0]!;
  if (!canonical.includes(defaultLocale)) throw new Error(`i18n(): defaultLocale "${defaultLocale}" must be one of the locales.`);
  const catalogs = new Map<string, Map<string, string>>();
  for (const lang of canonical) {
    const found = Object.entries(options.messages).find(([k]) => Intl.getCanonicalLocales(k)[0] === lang);
    catalogs.set(lang, flatten(found?.[1] ?? {}));
  }
  const byPrefix = new Map(canonical.filter((l) => l !== defaultLocale).map((l) => [l.toLowerCase(), l]));
  const own: State = { locales: canonical, defaultLocale, catalogs, warned: new Set() };
  const prefixed = (path: string, lang: string) => (lang === defaultLocale ? path : `/${lang.toLowerCase()}${path === '/' ? '' : path}`);

  return definePlugin({
    name: 'i18n',
    setup(api) {
      api.rewrite((url) => {
        const first = url.pathname.split('/')[1]?.toLowerCase() ?? '';
        const lang = byPrefix.get(first);
        if (!lang) return { pathname: url.pathname, context: { lang: defaultLocale, [KEY]: own } };
        const rest = url.pathname.slice(first.length + 1);
        return { pathname: rest === '' ? '/' : rest, context: { lang, [KEY]: own } };
      });

      api.transformEntries((paths) => [...paths, ...[...byPrefix.values()].flatMap((lang) => paths.map((p) => prefixed(p, lang)))]);

      // hreflang alternates on every indexed page, including x-default.
      api.head((ctx) => {
        if (ctx.route.kind !== 'page' || !ctx.route.page.index) return null;
        const base = basePath(ctx.url.pathname, ctx);
        const href = (lang: string) => new URL(prefixed(base, lang), api.config.origin).href;
        return (
          <>
            {canonical.map((lang) => (
              <link rel="alternate" hreflang={lang} href={href(lang)} />
            ))}
            <link rel="alternate" hreflang="x-default" href={href(defaultLocale)} />
          </>
        );
      });
    },
  });
}
