# @pexis/kit

The Pexis web framework: what apps install. The core, the default plugins and the Node server, all at one version. (npm refused the bare name `pexis` as too similar to existing packages, so every Pexis package is under `@pexis/`.)

```bash
npm install @pexis/kit
```

Pexis renders HTML on the server. You define each page and each action once, and Pexis produces the page a person uses, the tool an AI agent calls, the head tags and structured data search engines read, and a Markdown copy for AI readers. Build checks fail when one of those would come out wrong.

```bash
npx @pexis/cli new my-site
```

```tsx
// app.tsx
import { createApp } from '@pexis/kit';
import { devtools, markdown, openapi, siteFiles } from '@pexis/kit/plugins';
import { actions, pages } from './pexis.gen.js'; // generated from pages/ and actions/

export default createApp({
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  pages,
  actions,
  plugins: [markdown(), openapi(), siteFiles(), devtools()],
});
```

- `@pexis/kit`: the core API (`createApp`, `definePage`, `defineAction`, `field`, `ActionForm`, `css`, ...).
- `@pexis/kit/plugins`: `markdown`, `siteFiles`, `openapi`, `sessions`, `devtools`.
- `@pexis/kit/node`: `serve(app)`.
- `"jsxImportSource": "@pexis/kit"` for TSX.

**Start with the guide:** `node_modules/@pexis/kit/AGENTS.md`. It matches your installed version and is written for people and coding agents alike.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
