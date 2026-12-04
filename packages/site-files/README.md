<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/site-files

Pexis plugin: robots.txt with your AI-use preferences, and a sitemap built from the app's pages.

```bash
npm install @pexis/site-files
```

```ts
import { siteFiles } from '@pexis/site-files';
createApp({ plugins: [siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } })] });
```

`/sitemap.xml` lists every public page (pages with `index: false` are left out). `/robots.txt` names the sitemap, keeps crawlers away from action endpoints and `/pexis/`, and states your preferences for search, AI answers and AI training as a Content-Signal line.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/site-files
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
