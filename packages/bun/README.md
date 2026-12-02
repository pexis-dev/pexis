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

Bun speaks the Fetch API natively; this adds the same Host checking, client addresses and public files as `@pexis/node`. `pexis build --target bun` writes a server for you.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
