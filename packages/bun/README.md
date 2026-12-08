<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/bun

Pexis adapter for Bun.

```bash
npm install @pexis/bun
```

```ts
import { serve } from '@pexis/bun';
import app from './app.js';

serve(app, { port: 3000 });
```

Bun speaks the Fetch API natively; this adds the same Host checking, client addresses and public files as `@pexis/node`. On SIGTERM or SIGINT it stops the server and calls `app.stop()` (experimental), as `@pexis/node` does, unless `stopOnSignals` is false (experimental), for an app that handles the signals itself. It also runs the app's background work (`app.tick()`, such as due jobs) every 30 seconds, and lets work started by a request go on after its response (`ctx.waitUntil`, experimental), so a job starts at once. `pexis build --target bun` writes a server for you.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/bun
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
