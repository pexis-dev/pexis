<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/auth

Pexis plugin: sign-in with an email and a password (with two-factor codes), or with Google, Microsoft, GitHub, Apple or any OpenID Connect provider.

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

With an email and a password instead, or as well:

```ts
import { auth } from '@pexis/auth';
import { accountStore } from '@pexis/data';

auth({ providers: [], passwords: { store: accountStore(db), twoFactor: { key: process.env.PEXIS_TWO_FACTOR_KEY! } } });
```

That adds sign-up, sign-in, password reset (emailed through `@pexis/mail` when it is installed, or by your own `sendResetLink`), an account page, and optional or required two-factor codes from an authenticator app, with recovery codes. Passwords are kept as scrypt hashes, two-factor secrets encrypted with AES-256-GCM, and reset tokens and recovery codes as SHA-256 hashes. Tries are rate-limited, per account and per address, right passwords included, and the answers never say whether an account exists. Setting or changing a password cancels every other reset link and signs the account out everywhere else; so does turning two-factor sign-in on or off. Replacing two-factor that is already on needs a sign-in in the last five minutes and a current code. Each code and recovery code works once, even for two requests at the same moment.

To invite someone without email, keep the plugin (`const signIn = auth({ … })`), create their account with an empty `passwordHash`, and hand them `await signIn.passwordLink(account.id)`: a one-time link to choose a password. An `AccountStore` over your own users table returns the stored account from `create`, with its own id if the table numbers its rows, changes an account in `updateIfUnchanged` only if nobody changed it since it was read (`sameAccount(stored, read)` is the comparison Pexis's own stores make), and deletes an account's reset links in `deleteResetTokens`; `passwordProblem` gives the password rules for your own pages.

Before something sensitive, `requireRecentSignIn(ctx, 300)` sends people whose sign-in is older than five minutes to sign in again; the provider is asked for credentials, and OpenID Connect providers must prove it with a recent `auth_time`. Only such a proved sign-in, or a password, counts as recent: an ordinary provider sign-in (the provider may have remembered the person) and any GitHub sign-in never do. Guard the action itself with `signedInWithin` from `@pexis/sessions`.

`oauthServer()` from `@pexis/auth/server` (experimental) lets MCP clients sign in as a person through OAuth 2.1: only clients you list, consent on your site, PKCE, tokens checked only at `/pexis/mcp`, rotating refresh tokens, and a connected-apps page where people remove apps. Pass `loadUser` (checked again on every request) and `store: oauthStore(db)` from `@pexis/data` for several servers. `clients: CLAUDE_CLIENTS` allows Claude (claude.ai, Desktop, mobile and Claude Code). `scopes: ['actions:read']` gives apps reading only, `freshSignInSeconds` sets how recent a sign-in must be before an app may make changes, `onEvent` tells your audit log each sign-in step, and `classes` gives the consent and connected-apps pages your look.

PKCE, single-use state bound to the browser, nonces, and verified ID tokens. Secrets come from environment variables. Sign-out is a POST, so other sites cannot sign people out.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/auth
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
