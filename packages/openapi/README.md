<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/openapi

Pexis plugin: an OpenAPI 3.1 description of the app's actions at `/pexis/openapi.json`.

```bash
npm install @pexis/openapi
```

```ts
import { openapi } from '@pexis/openapi';
createApp({ plugins: [openapi({ title: 'Aster', version: '1.0.0' })] });
```

Generated from the same action definitions as the forms and agent tools, so the three never disagree. People-only actions (`agents: false`) are left out. Each caller sees the public actions and those whose `permission` allows them, so a staff-only app describes its staff actions only to signed-in staff; such a document is sent `private, no-store`.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/openapi
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
