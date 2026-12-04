<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/core

The Pexis core: app, pages, layouts, routing, actions, fields, context, the JSX runtime, and the security defaults.

```bash
npm install @pexis/core
```

Every app installs this, with `@pexis/node` (or another adapter) to serve it and one package per plugin. The guide, `AGENTS.md`, ships in this package.

```tsx
import { ActionForm, createApp, defineAction, definePage, field } from '@pexis/core';

const subscribe = defineAction({
  name: 'subscribe',
  title: 'Subscribe',
  description: 'Adds an email address to the newsletter.',
  risk: 'write',
  public: true,
  input: { email: field.text({ label: 'Email', format: 'email' }) },
  run: (input) => ({ message: `Subscribed ${input.email}.` }),
});

const home = definePage({
  path: '/',
  head: { title: 'News', description: 'Our newsletter.' },
  render: () => <ActionForm action={subscribe} />,
});

export default createApp({ origin: 'https://example.com', pages: [home], actions: [subscribe] });
```

Uses only web-standard APIs (`Request`, `Response`, `fetch`, streams), so it runs on Node, Bun and Cloudflare Workers. On by default: escaping, a nonce-based Content Security Policy, CSRF protection with Fetch Metadata, body limits, rate limits on actions, request time limits, and blocked `javascript:` URLs.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/core
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
