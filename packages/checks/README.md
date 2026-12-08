<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/checks

Pexis build checks: search, answer engines, AI agents and accessibility, run against the HTML a site actually sends.

```bash
npm install @pexis/checks
```

Run by `pexis check`, the dev toolbar and the admin. Usable on its own against any app with a fetch handler.

```ts
import { appHandler, checkSite, formatReport, pagesOf } from '@pexis/checks';
import app from './dist/app.js';

// appHandler: the app, visited as someone on this machine (127.0.0.1).
// pagesOf: the public pages, those kept out of search, and those it cannot list.
const report = await checkSite({ handler: appHandler(app), origin: app.config.origin, ...(await pagesOf(app)) });
console.log(formatReport(report));
process.exit(report.errors > 0 ? 1 : 0);
```

Some checks need a real browser: Core Web Vitals in the lab, color contrast, and pages wider than a phone's screen. `pexis check --browser` runs them in Playwright's Chromium, which the app installs (`npm install --save-dev playwright`); this package carries no browser. On their own:

```ts
import { chromium } from 'playwright';
import { checkInBrowser } from '@pexis/checks/browser';

const browser = await chromium.launch();
const findings = await checkInBrowser({
  page: await browser.newPage(),
  // A phone's screen: each page is loaded here too, to find pages that scroll sideways.
  phone: await browser.newPage({ viewport: { width: 375, height: 812 } }),
  baseUrl: 'http://127.0.0.1:3000',
  paths: ['/', '/menu'],
});
await browser.close();
```

The rules, and why each exists: [`RULES.md`](https://github.com/pexis-dev/pexis/blob/main/packages/checks/RULES.md). Emerging practices are warnings, never errors by default.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/checks
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
