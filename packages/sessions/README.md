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

`ctx.session.signedInAt` says when the person last proved who they are, and `signedInWithin(ctx, seconds)` is a permission check for sensitive actions. Only a fresh sign-in counts: code that signs people in passes `ctx.session.signIn(user, { fresh: false })` when the sign-in may have been remembered rather than proved (a provider that did not ask for credentials).

`endSessions(ctx, userId)` (experimental) signs a user out everywhere, from their next request on. Call it when you remove, ban or demote someone: `ctx.user` is a copy made at sign-in, so a change to the person reaches their sessions only when they sign in again. `{ keepCurrent: true }` keeps the session making the request, with a new id, when it is theirs. `@pexis/auth` calls it after a password reset or change and when two-factor sign-in changes, and `@pexis/auth/server` then removes the apps the person connected, through `whenSessionsEnd(ctx, listener)` (experimental), which any plugin can use from its middleware. It keeps one small mark per user in the same store, and costs one more store read per signed-in request.

`sessions({ idleWarning: { secondsBefore: 120 } })` (experimental) warns a signed-in person before their session ends for want of a visit, with a "Stay signed in" button, and counts typing and clicking as activity across their tabs; `idleSeconds` can be a function of the user for per-person limits. `sessions({ userFrom: (ctx) => ... })` (experimental) takes `ctx.user` from another system that owns accounts and sessions, asked once per request. `sessions({ signInPath: '/sign-in' })` (experimental) is where `requireUser`, `requireRecentSignIn` and the MCP consent page send people to sign in.

Cookies are `HttpOnly`, `SameSite=Lax` and `__Host-` prefixed on https. The store is keyed by a hash of the session ID, so a leaked store holds no usable IDs, and signing in replaces the ID. Memory store by default; `sessionStore(db)` from `@pexis/data` shares sessions across servers.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/sessions
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
