import { checkSite } from '@pexis/checks';
import { createApp, defineAction, definePage, type Middleware, type PluginApi, type Rewrite } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { siteFiles } from '@pexis/site-files';
import { describe, expect, it, vi } from 'vitest';
import { format, formatCurrency, formatDate, i18n, LanguageLinks, t } from '../src/index.js';

const origin = 'https://cafe.example';
const messages = {
  en: { menu: { title: 'Menu', intro: 'Hello, {name}.', dishes: '{count, plural, =0 {No dishes} one {# dish} other {# dishes}}' } },
  fr: { menu: { title: 'Carte', intro: 'Bonjour, {name}.', dishes: '{count, plural, =0 {Aucun plat} one {# plat} other {# plats}}' } },
  'pt-BR': { menu: { title: 'Cardápio' } },
};

const menu = definePage({
  path: '/menu',
  head: () => ({ title: t('menu.title'), description: t('menu.intro', { name: 'guest' }), structuredData: { '@type': 'Menu', name: t('menu.title') } }),
  render: () => (
    <>
      <h1>{t('menu.title')}</h1>
      <p>{t('menu.intro', { name: '<Ada>' })} {t('menu.dishes', { count: 1200 })} {formatCurrency(9.5, 'EUR')}</p>
      <p>{'A short paragraph so the page has enough text for the checks to treat it as a real page, not an empty shell. '.repeat(2)}</p>
      <LanguageLinks />
    </>
  ),
});

const makeApp = () =>
  createApp({ origin, pages: [menu], plugins: [i18n({ locales: ['en', 'fr', 'pt-BR'], defaultLocale: 'en', messages }), markdown(), siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } })] });
const get = (app: ReturnType<typeof makeApp>, path: string) => app.fetch(new Request(`${origin}${path}`));

describe('format', () => {
  it('fills placeholders and uses each language’s plural rules', () => {
    expect(format('Hi {name}', { name: 'Ada' })).toBe('Hi Ada');
    expect(format('{n, plural, =0 {none} one {# item} other {# items}}', { n: 0 })).toBe('none');
    expect(format('{n, plural, =0 {none} one {# item} other {# items}}', { n: 1 })).toBe('1 item');
    expect(format('{n, plural, one {# item} other {# items}}', { n: 2500 }, 'en')).toBe('2,500 items');
    // French puts 0 and 1 in "one", and groups thousands differently.
    expect(format('{n, plural, one {# plat} other {# plats}}', { n: 0 }, 'fr')).toBe('0 plat');
    expect(format('{n, plural, one {# plat} other {# plats}}', { n: 1200 }, 'fr')).toMatch(/^1\s200 plats$/);
    expect(format('Missing {x}', {})).toBe('Missing {x}');
  });
});

describe('i18n plugin', () => {
  it('serves each language at its own URL with the right lang, text and formatting', async () => {
    const app = makeApp();
    const en = await (await get(app, '/menu')).text();
    expect(en).toContain('<html lang="en">');
    expect(en).toContain('<h1>Menu</h1>');
    expect(en).toContain('Hello, &lt;Ada&gt;.');
    expect(en).toContain('1,200 dishes');
    expect(en).toContain('€9.50');
    const fr = await (await get(app, '/fr/menu')).text();
    expect(fr).toContain('<html lang="fr">');
    expect(fr).toContain('<h1>Carte</h1>');
    expect(fr).toMatch(/1\s200 plats/);
    expect(fr).toMatch(/9,50\s€/);
    expect(fr).toContain('<link rel="canonical" href="https://cafe.example/fr/menu">');
    // No prefix for the default language, and no duplicate under /en/.
    expect((await get(app, '/en/menu')).status).toBe(404);
  });

  it('falls back to the default language for missing messages, with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pt = await (await get(makeApp(), '/pt-br/menu')).text();
    expect(pt).toContain('<html lang="pt-BR">');
    expect(pt).toContain('<h1>Cardápio</h1>');
    expect(pt).toContain('Hello, &lt;Ada&gt;.');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('not translated into pt-BR'));
    warn.mockRestore();
  });

  it('links every language with hreflang and x-default, and in the language switcher', async () => {
    const fr = await (await get(makeApp(), '/fr/menu')).text();
    for (const [lang, href] of [['en', '/menu'], ['fr', '/fr/menu'], ['pt-BR', '/pt-br/menu'], ['x-default', '/menu']]) {
      expect(fr).toContain(`<link rel="alternate" hreflang="${lang}" href="https://cafe.example${href}">`);
    }
    expect(fr).toContain('<a href="/fr/menu" hreflang="fr" lang="fr" aria-current="true">français</a>');
    expect(fr).toContain('<a href="/menu" hreflang="en" lang="en">English</a>');
  });

  it('lists every language in the sitemap, serves Markdown per language, and passes the checks', async () => {
    const app = makeApp();
    const xml = await (await get(app, '/sitemap.xml')).text();
    expect([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1])).toEqual([`${origin}/menu`, `${origin}/fr/menu`, `${origin}/pt-br/menu`]);
    expect(await (await get(app, '/fr/menu.md')).text()).toContain('# Carte');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const report = await checkSite({ handler: (r) => app.fetch(r), origin, paths: await app.entries() });
    warn.mockRestore();
    expect(report.findings).toEqual([]);
  });

  it('formats dates in the request’s language', async () => {
    const page = definePage({ path: '/', head: { title: 'D', description: 'D.' }, render: () => <p>{formatDate('2026-12-24T12:00:00Z', { dateStyle: 'long', timeZone: 'UTC' })}</p> });
    const app = createApp({ origin, pages: [page], plugins: [i18n({ locales: ['en', 'de'], defaultLocale: 'en', messages: {} })] });
    expect(await (await get(app as never, '/de')).text()).toContain('<p>24. Dezember 2026</p>');
  });

  it('refuses invalid setups', () => {
    expect(() => i18n({ locales: ['en', 'not a tag!'], defaultLocale: 'en', messages: {} })).toThrow(/BCP 47/);
    expect(() => i18n({ locales: ['en'], defaultLocale: 'fr', messages: {} })).toThrow(/must be one of/);
  });
});

describe('language prefixes and the paths that have one address', () => {
  const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
  const account = definePage({ path: '/account', head: { title: 'Account', description: 'Your account.' }, render: () => <p>Private</p> });
  // Guards by what the request reaches, as the guide says, so /fr/account is guarded too.
  const guard: Middleware = async (ctx, next) => (ctx.route.kind === 'page' && ctx.route.page.path.startsWith('/account') ? new Response('Sign in first.', { status: 403 }) : next());
  const app = createApp({ origin, pages: [menu, account], actions: [ping], middleware: [guard], plugins: [i18n({ locales: ['en', 'fr'], defaultLocale: 'en', messages })] });
  const fetchPath = (path: string) => app.fetch(new Request(`${origin}${path}`));

  it('never rewrites into /actions/ or /pexis/: those are not found under a language', async () => {
    const rewrites: Rewrite[] = [];
    i18n({ locales: ['en', 'fr'], defaultLocale: 'en', messages }).setup({ rewrite: (fn: Rewrite) => void rewrites.push(fn), transformEntries: () => {}, head: () => {} } as unknown as PluginApi);
    for (const path of ['/fr/actions/ping', '/fr/actions', '/fr/pexis/actions.json', '/FR/pexis/admin']) expect(rewrites[0]!(new URL(path, origin)), path).toBeNull();
    expect(rewrites[0]!(new URL('/fr/menu', origin))?.pathname).toBe('/menu');

    const post = await app.fetch(new Request(`${origin}/fr/actions/ping`, { method: 'POST', body: '', headers: { origin, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(post.status).toBe(404);
    expect((await fetchPath('/fr/pexis/actions.json')).status).toBe(404);
  });

  it('lets middleware guard a page by ctx.route at every language\'s address', async () => {
    expect((await fetchPath('/account')).status).toBe(403);
    expect((await fetchPath('/fr/account')).status).toBe(403);
    expect((await fetchPath('/fr/menu')).status).toBe(200);
  });
});
