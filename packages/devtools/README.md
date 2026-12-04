<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/devtools

The Pexis development toolbar: page checks, agent actions and AI use on every page, and reload on save. Development only.

```bash
npm install --save-dev @pexis/devtools
```

`pexis dev` adds it for you; your app never imports it, so a production install (`npm ci --omit=dev`) leaves it out. A server of your own can add it the same way, outside production only:

```ts
import { serve } from '@pexis/node';
import app from './app.js';

const served = process.env.NODE_ENV === 'production' ? app : (await import('@pexis/devtools')).withDevtools(app);
serve(served, { port: 3000 });
```

`withDevtools(app)` returns the app unchanged when `NODE_ENV` is `production`. Otherwise it runs the same checks as the build against the HTML your server sent, lists the page's agent actions, shows its AI answers and token use, and reloads open pages when the server restarts.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/devtools
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
