# @pexis/auth

Pexis plugin: sign-in with Google, Microsoft, GitHub, Apple or any OpenID Connect provider.

```bash
npm install @pexis/auth
```

```tsx
import { auth, google, requireUser, SignInLink } from '@pexis/auth';
import { sessions } from '@pexis/sessions';

createApp({
  plugins: [sessions(), auth({ providers: [google({ clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! })] })],
});

// A page for signed-in people: load: (ctx) => requireUser(ctx) ?? loadAccount(ctx.user!)
// A link: <SignInLink provider="google">Sign in with Google</SignInLink>
```

Before something sensitive, `requireRecentSignIn(ctx, 300)` sends people whose sign-in is older than five minutes to sign in again; the provider is asked for credentials, and OpenID Connect providers must prove it with a recent `auth_time`. Guard the action itself with `signedInWithin` from `@pexis/sessions`.

`oauthServer()` from `@pexis/auth/server` (experimental) lets MCP clients sign in as a person through OAuth 2.1: only clients you list, consent on your site, PKCE, tokens checked only at `/pexis/mcp`, rotating refresh tokens, and a connected-apps page where people remove apps. Pass `loadUser` (checked again on every request) and `store: oauthStore(db)` from `@pexis/data` for several servers.

PKCE, single-use state bound to the browser, nonces, and verified ID tokens. Secrets come from environment variables. Sign-out is a POST, so other sites cannot sign people out.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.intelligant.ai/docs/packages/auth
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
