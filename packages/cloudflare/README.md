<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/cloudflare

Pexis adapter for Cloudflare Workers.

```bash
npm install @pexis/cloudflare
```

```ts
// worker.ts
import { worker } from '@pexis/cloudflare';
import app from './app.js';

export default worker(app);
```

Needs the `nodejs_compat` flag (for `AsyncLocalStorage`). Add the `cloudflare()` plugin to read bindings as `ctx.cloudflare.env`. `pexis build --target cloudflare` bundles everything into one file and prints the `wrangler.toml` lines, including `public/` as Workers static assets. D1 works through `@pexis/data/d1`. The app's background work (`app.tick()`, such as due jobs) runs on a Cron Trigger: add `[triggers] crons = ["* * * * *"]`.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/cloudflare
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
