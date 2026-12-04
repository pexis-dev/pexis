<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/sessions

Pexis plugin: secure cookie sessions with a server-side store, `ctx.session` and `ctx.user`.

```bash
npm install @pexis/sessions
```

```ts
import { sessions } from '@pexis/sessions';
createApp({ plugins: [sessions()] });

// In load() or run():
ctx.session.set('theme', 'dark');
if (ctx.user) { /* signed in */ }
```

`ctx.session.signedInAt` says when the person last actually signed in, and `signedInWithin(ctx, seconds)` is a permission check for sensitive actions.

Cookies are `HttpOnly`, `SameSite=Lax` and `__Host-` prefixed on https. The store is keyed by a hash of the session ID, so a leaked store holds no usable IDs, and signing in replaces the ID. Memory store by default; `sessionStore(db)` from `@pexis/data` shares sessions across servers.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/sessions
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
