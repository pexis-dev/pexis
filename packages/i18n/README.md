<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/i18n

Pexis translations: one URL per language, hreflang, `t()` with plurals, and locale-aware formatting.

```bash
npm install @pexis/i18n
```

```tsx
import { i18n, LanguageLinks, t } from '@pexis/i18n';

createApp({
  plugins: [i18n({ locales: ['en', 'fr'], defaultLocale: 'en', messages: { en: { menu: { title: 'Menu' } }, fr: { menu: { title: 'Carte' } } } })],
});

// <h1>{t('menu.title')}</h1> and <LanguageLinks />
```

`/menu` and `/fr/menu`, with no redirects based on the browser's language (they hide pages from search engines). `pexis translate` fills missing messages with a configured model, into review files a person checks.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/i18n
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
