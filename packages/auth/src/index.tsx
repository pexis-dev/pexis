// Sign-in with external providers, on top of @pexis/sessions.
//
// The flow is the OAuth 2.0 authorization code flow with PKCE, plus OpenID
// Connect where the provider supports it:
// 1. /auth/<provider>/start puts the state, the PKCE verifier and the nonce
//    in an HttpOnly cookie on this browser (not in server memory, so any
//    instance can finish the sign-in) and sends the person to the provider.
// 2. /auth/<provider>/callback checks the state against that cookie, exchanges
//    the code (with the PKCE verifier), verifies the ID token's signature and
//    claims, signs the person in (a new session ID), and sends them back to a
//    page on this site.

import {
  definePage,
  type Child,
  definePlugin,
  getContext,
  redirect,
  type Context,
  type Markup,
  type Plugin,
  type Redirect,
} from '@pexis/core';
import { parseCookies, randomToken, sha256, signedInWithin, signInPathOf, type User } from '@pexis/sessions';
import { base64urlDecode, base64urlEncode, KeySet, verifyJwt, type Claims } from './jwt.js';
import type { Profile, Provider, TokenResponse } from './providers.js';
import { ERRORS as PASSWORD_ERRORS, NOTICES as PASSWORD_NOTICES, PasswordSignIn, passwordRoutes, type PasswordLinks, type PasswordOptions } from './passwords.js';

export { apple, github, google, microsoft, oidc, type AppleOptions, type OidcOptions, type Profile, type Provider, type TokenResponse } from './providers.js';
export { decodeJwt, verifyJwt, KeySet, JwtError, signEs256, base64urlEncode, type Claims, type Jwk } from './jwt.js';
export { memoryAccountStore, sameAccount, type Account, type AccountStore, type TwoFactorState } from './accounts.js';
export { hashPassword, verifyPassword, passwordProblem, MIN_PASSWORD_LENGTH, MAX_PASSWORD_LENGTH } from './password.js';
export type { PasswordOptions, TwoFactorOptions } from './passwords.js';

/** What auth() takes. */
export interface AuthOptions {
  /** The sign-in providers offered, such as google() and github(). Empty when people sign in only with a password. */
  providers: Provider[];
  /**
   * Sign-in with an email address and a password, with optional or required
   * two-factor codes. Off when not given.
   *
   * @example
   * ```ts
   * auth({
   *   providers: [],
   *   passwords: {
   *     store: accountStore(db),
   *     sendResetLink: (account, link) => mail.send(account.email, 'Reset your password', link),
   *     twoFactor: { key: process.env.PEXIS_TWO_FACTOR_KEY!, required: (user) => isStaff(user) },
   *   },
   * })
   * ```
   */
  passwords?: PasswordOptions;
  /**
   * Turns a provider profile into your user, or returns null to refuse the
   * sign-in. Use it to find or create the user in your database. Default: a
   * user whose id is "<provider>:<subject>".
   */
  onSignIn?: (profile: Profile & { provider: string }, ctx: Context) => User | null | Promise<User | null>;
  /** Where the auth routes live. Default /auth. */
  basePath?: string;
  /** For tests: the fetch used to reach providers. */
  fetch?: typeof fetch;
}

/**
 * A sign-in in progress. It travels in the browser's own HttpOnly cookie, not
 * in this server's memory, so the callback can land on any instance of the
 * app (Lambda, Cloud Run, Workers). The state in the cookie must match the
 * state the provider sends back, which ties the callback to the browser that
 * started it (no login CSRF). The PKCE verifier never leaves that browser
 * and this server, and the provider accepts each code once.
 */
interface Flow {
  state: string;
  provider: string;
  verifier: string;
  nonce: string;
  returnTo: string;
  expiresAt: number;
  /** Signing in again before something sensitive: the provider must ask for credentials. */
  fresh: boolean;
  startedAt: number;
}

function encodeFlow(flow: Flow): string {
  return base64urlEncode(JSON.stringify(flow));
}

/** Reads the flow cookie, or null when it is missing or not one this code wrote. */
function decodeFlow(value: string | undefined): Flow | null {
  if (!value) return null;
  try {
    const f = JSON.parse(new TextDecoder().decode(base64urlDecode(value))) as Record<string, unknown>;
    const strings = ['state', 'provider', 'verifier', 'nonce', 'returnTo'] as const;
    if (!strings.every((k) => typeof f[k] === 'string' && f[k])) return null;
    if (typeof f.expiresAt !== 'number' || typeof f.startedAt !== 'number' || typeof f.fresh !== 'boolean') return null;
    return { ...(f as unknown as Flow), returnTo: safeReturnTo(f.returnTo as string) };
  } catch {
    return null;
  }
}

interface Discovered {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri?: string;
  keys?: KeySet;
}

const FLOW_TTL_MS = 10 * 60 * 1000;
// A provider's form_post callback carries a code, a state and perhaps an ID
// token and a user object: a few kilobytes.
const MAX_CALLBACK_BYTES = 64_000;
const START_LIMIT = { limit: 20, windowSeconds: 10 * 60 };

/** Reads a request body as text, or returns null once it passes max bytes, without reading the rest. */
async function readLimited(request: Request, max: number): Promise<string | null> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > max) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

/**
 * A path to return to after sign-in, only if it is on this site: never
 * another origin, never "//host". Anything else gives the fallback.
 *
 * @category plugins
 * @param value The requested path.
 * @param fallback Where to go instead. Default: "/".
 */
export function safeReturnTo(value: string | null | undefined, fallback = '/'): string {
  if (!value || value.length > 2000) return fallback;
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\\]/.test(value)) return fallback;
  return value;
}

const MESSAGES: Record<string, string> = {
  denied: 'Sign-in was canceled.',
  expired: 'That sign-in took too long or was already used. Please try again.',
  failed: 'Sign-in could not be completed. Please try again.',
  refused: 'This account cannot sign in here.',
  stale: 'The sign-in provider did not ask for your password again. Please try again.',
};

let base = '/auth';

/**
 * A link that starts signing in with a provider.
 *
 * @param props The provider, where to return, and the link's text.
 * @example
 * ```tsx
 * <SignInLink provider="google" returnTo="/account">Continue with Google</SignInLink>
 * ```
 */
export function SignInLink({ provider, returnTo, fresh, children }: {
  /** The provider's id, such as "google". */
  provider: string;
  /** A path on this site to come back to afterwards. */
  returnTo?: string;
  /** Ask the provider to make the person sign in again, even if they are signed in there. */
  fresh?: boolean;
  /** The link's text. Default: "Sign in". */
  children?: Child;
}): Markup {
  const params = new URLSearchParams();
  if (returnTo) params.set('returnTo', safeReturnTo(returnTo));
  if (fresh) params.set('fresh', '1');
  const query = params.size ? `?${params}` : '';
  return <a href={`${base}/${encodeURIComponent(provider)}/start${query}`}>{children ?? 'Sign in'}</a>;
}

/**
 * A sign-out button. Signing out is a POST, so other sites cannot sign people out.
 *
 * @param props The button's text.
 */
export function SignOutButton({ children }: {
  /** The button's text. Default: "Sign out". */
  children?: Child;
}): Markup {
  return (
    <form method="post" action={`${base}/sign-out`}>
      <button type="submit">{children ?? 'Sign out'}</button>
    </form>
  );
}

/**
 * For a page's load(): sends visitors who are not signed in to the sign-in
 * page, and back here afterwards. The page is `sessions({ signInPath })`
 * when set, else auth()'s (`/auth/sign-in`, or under its `basePath`).
 *
 * @param ctx The request's context. Default: the current request's.
 * @returns A redirect to sign in, or null when the visitor is signed in.
 * @example
 * ```ts
 * load: (ctx) => requireUser(ctx) ?? loadAccount(ctx.user!),
 * ```
 */
export function requireUser(ctx: Context = getContext()): Redirect | null {
  if (ctx.user) return null;
  return redirect(`${signInPage(ctx)}?returnTo=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}`);
}

/** sessions({ signInPath }) when set, else auth()'s own page. */
const signInPage = (ctx: Context): string => signInPathOf(ctx) ?? `${base}/sign-in`;

/**
 * For the page in front of something sensitive (changing an email, deleting
 * an account): sends people who signed in more than `seconds` ago (default
 * five minutes) to sign in again, and back here afterwards. The provider is
 * asked to make them enter their credentials again, and providers that speak
 * OpenID Connect must prove it. A sign-in that proves nothing (GitHub, or any
 * provider not asked to) never counts as recent, so people who sign in only
 * that way cannot pass it: offer a password or an OpenID Connect provider
 * where it matters. Guard the action itself too, with
 * permission: (ctx) => signedInWithin(ctx, 300) from @pexis/sessions.
 *
 * @param ctx The request's context. Default: the current request's.
 * @param seconds How recent the sign-in must be. Default: 300.
 * @returns A redirect to sign in again, or null when the sign-in is recent enough.
 * @example
 * ```ts
 * load: (ctx) => requireRecentSignIn(ctx) ?? loadSettings(ctx.user!),
 * ```
 */
export function requireRecentSignIn(ctx: Context = getContext(), seconds = 300): Redirect | null {
  const notSignedIn = requireUser(ctx);
  if (notSignedIn) return notSignedIn;
  if (signedInWithin(ctx, seconds)) return null;
  return redirect(`${signInPage(ctx)}?fresh=1&returnTo=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}`);
}

/**
 * Sign-in with Google, Microsoft, GitHub, Apple or any OpenID Connect
 * provider: a sign-in page at /auth/sign-in, the callback, and sign-out.
 * Needs sessions() listed before it.
 *
 * @param options The providers, and how a profile becomes your user.
 * @example
 * ```ts
 * plugins: [
 *   sessions({ store: sessionStore(db) }),
 *   auth({ providers: [google({ clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! })] }),
 * ]
 * ```
 */
export function auth(options: AuthOptions): AuthPlugin {
  const providers = new Map<string, Provider>();
  for (const p of options.providers) {
    if (providers.has(p.id)) throw new Error(`auth(): two providers are named "${p.id}".`);
    if (!p.clientId) throw new Error(`auth(): the ${p.name} provider needs a clientId.`);
    if (!p.issuer && (!p.authorizationEndpoint || !p.tokenEndpoint)) throw new Error(`auth(): ${p.name} needs an issuer, or authorization and token endpoints.`);
    providers.set(p.id, p);
  }
  if (options.passwords) {
    if (!options.passwords.store) throw new Error('auth({ passwords }): give a store, such as accountStore(db) from @pexis/data.');
    const key = options.passwords.twoFactor?.key;
    if (options.passwords.twoFactor && (typeof key !== 'string' || !/^[A-Za-z0-9+/_-]{43}=?$/.test(key.trim()))) {
      throw new Error('auth({ passwords: { twoFactor } }): key must be 32 random bytes in base64, read from the environment. Make one with: openssl rand -base64 32');
    }
  }
  const basePath = (options.basePath ?? '/auth').replace(/\/$/, '');
  if (!/^\/[a-z0-9/_-]*$/.test(basePath)) throw new Error('auth(): basePath must be a simple path such as /auth.');
  const doFetch = options.fetch ?? fetch;
  const discovered = new Map<string, Promise<Discovered>>();

  async function endpoints(p: Provider): Promise<Discovered> {
    let pending = discovered.get(p.id);
    if (!pending) {
      pending = (async () => {
        let found: Discovered;
        if (p.issuer && (!p.authorizationEndpoint || !p.tokenEndpoint || (p.oidc && !p.jwksUri))) {
          const res = await doFetch(`${p.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } });
          if (!res.ok) throw new Error(`${p.name}: discovery failed (${res.status}).`);
          const doc = (await res.json()) as { issuer?: string; authorization_endpoint?: string; token_endpoint?: string; jwks_uri?: string };
          // A fixed issuer must match exactly; multi-tenant providers check per token.
          if (!p.issuerCheck && doc.issuer !== p.issuer) throw new Error(`${p.name}: discovery issuer ${String(doc.issuer)} does not match ${p.issuer}.`);
          for (const url of [doc.authorization_endpoint, doc.token_endpoint, doc.jwks_uri]) {
            if (url !== undefined && !/^https:\/\//.test(url) && !p.issuer.startsWith('http://localhost')) throw new Error(`${p.name}: endpoints must use https.`);
          }
          found = {
            authorizationEndpoint: p.authorizationEndpoint ?? doc.authorization_endpoint ?? '',
            tokenEndpoint: p.tokenEndpoint ?? doc.token_endpoint ?? '',
            ...((p.jwksUri ?? doc.jwks_uri) ? { jwksUri: (p.jwksUri ?? doc.jwks_uri)! } : {}),
          };
        } else {
          found = { authorizationEndpoint: p.authorizationEndpoint!, tokenEndpoint: p.tokenEndpoint!, ...(p.jwksUri ? { jwksUri: p.jwksUri } : {}) };
        }
        if (!found.authorizationEndpoint || !found.tokenEndpoint) throw new Error(`${p.name}: missing endpoints.`);
        if (found.jwksUri) found.keys = new KeySet(found.jwksUri, doFetch);
        return found;
      })();
      // Do not cache a failure: try discovery again next time.
      pending.catch(() => discovered.delete(p.id));
      discovered.set(p.id, pending);
    }
    return pending;
  }

  let links: PasswordLinks | null = null;
  const plugin = definePlugin({
    name: 'auth',
    requires: ['sessions'],
    setup(api) {
      const startLimiter = api.rateLimiter(START_LIMIT);
      base = basePath;
      // Starting a sign-in has an effect, so browsers must not prefetch it.
      api.noPrefetch(`${basePath}/`);
      const origin = api.config.origin;
      const secure = origin.startsWith('https://');
      const bindingName = secure ? '__Host-pexis_auth' : 'pexis_auth';
      const callbackUrl = (p: Provider) => `${origin}${basePath}/${p.id}/callback`;

      // Apple posts its callback from its own origin; allow that one form post.
      if ([...providers.values()].some((p) => p.responseMode === 'form_post')) api.trustOrigin('https://appleid.apple.com');

      const bindingCookie = (value: string, maxAge: number, crossSitePost: boolean) =>
        [
          `${bindingName}=${value}`,
          'Path=/',
          'HttpOnly',
          // A form_post callback is a cross-site POST, which only carries SameSite=None cookies.
          crossSitePost && secure ? 'SameSite=None' : 'SameSite=Lax',
          `Max-Age=${maxAge}`,
          secure ? 'Secure' : '',
        ]
          .filter(Boolean)
          .join('; ');

      const failWith = (code: keyof typeof MESSAGES, returnTo = '/'): Response =>
        new Response(null, {
          status: 303,
          headers: { location: `${basePath}/sign-in?error=${code}&returnTo=${encodeURIComponent(returnTo)}`, 'cache-control': 'no-store' },
        });

      api.route('GET', `${basePath}/:provider/start`, async (ctx) => {
        const p = providers.get(ctx.params.provider ?? '');
        if (!p) return new Response('Unknown sign-in provider.', { status: 404 });
        // Each start sends this app's client to the provider; one visitor
        // should not be able to do that without limit.
        const limited = await startLimiter.hit(ctx.clientAddress, 'sign-in-start');
        if (!limited.allowed) return new Response('Too many sign-in attempts. Try again shortly.', { status: 429, headers: { 'retry-after': String(limited.retryAfter) } });
        const found = await endpoints(p);

        const state = randomToken();
        const verifier = randomToken(48);
        const nonce = randomToken();
        const returnTo = safeReturnTo(ctx.url.searchParams.get('returnTo'));
        const fresh = ctx.url.searchParams.get('fresh') === '1';
        const flow = encodeFlow({ state, provider: p.id, verifier, nonce, returnTo, expiresAt: Date.now() + FLOW_TTL_MS, fresh, startedAt: Date.now() });

        const challenge = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
        const url = new URL(found.authorizationEndpoint);
        const params: Record<string, string> = {
          response_type: 'code',
          client_id: p.clientId,
          redirect_uri: callbackUrl(p),
          scope: p.scopes.join(' '),
          state,
          code_challenge: btoa(String.fromCharCode(...challenge)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, ''),
          code_challenge_method: 'S256',
          ...(p.oidc ? { nonce } : {}),
          ...(p.responseMode === 'form_post' ? { response_mode: 'form_post' } : {}),
          ...p.authorizationParams,
          // Signing in again: ask the provider for credentials, not a remembered session.
          ...(fresh ? { prompt: 'login', ...(p.oidc ? { max_age: '0' } : {}) } : {}),
        };
        for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
        return new Response(null, {
          status: 303,
          headers: { location: url.href, 'set-cookie': bindingCookie(flow, FLOW_TTL_MS / 1000, p.responseMode === 'form_post'), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' },
        });
      });

      const callback = async (ctx: Context): Promise<Response> => {
        const p = providers.get(ctx.params.provider ?? '');
        if (!p) return new Response('Unknown sign-in provider.', { status: 404 });
        let fields: Record<string, string>;
        if (ctx.request.method === 'POST') {
          const text = await readLimited(ctx.request, MAX_CALLBACK_BYTES);
          if (text === null) return new Response('Request body too large.', { status: 413 });
          fields = Object.fromEntries(new URLSearchParams(text));
        } else {
          fields = Object.fromEntries(ctx.url.searchParams);
        }
        const state = fields.state ?? '';
        // Cleared whatever happens next, so the browser holds a flow only once.
        const clear = bindingCookie('', 0, p.responseMode === 'form_post');
        const done = (res: Response): Response => {
          res.headers.append('set-cookie', clear);
          return res;
        };

        const flow = decodeFlow(parseCookies(ctx.request.headers.get('cookie'))[bindingName]);
        // The state must come back to the same browser that started it.
        if (!flow || !state || (await sha256(flow.state)) !== (await sha256(state))) return done(failWith('expired', flow?.returnTo));
        if (flow.expiresAt < Date.now() || flow.provider !== p.id) return done(failWith('expired', flow.returnTo));
        if (fields.error) return done(failWith(fields.error === 'access_denied' ? 'denied' : 'failed', flow.returnTo));
        if (!fields.code) return done(failWith('failed', flow.returnTo));

        try {
          const found = await endpoints(p);
          const secret = typeof p.clientSecret === 'function' ? await p.clientSecret() : p.clientSecret;
          const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code: fields.code,
            redirect_uri: callbackUrl(p),
            client_id: p.clientId,
            code_verifier: flow.verifier,
          });
          const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
          if (secret && p.tokenAuth === 'basic') headers.authorization = `Basic ${btoa(`${encodeURIComponent(p.clientId)}:${encodeURIComponent(secret)}`)}`;
          else if (secret) body.set('client_secret', secret);
          const res = await doFetch(found.tokenEndpoint, { method: 'POST', headers, body });
          if (!res.ok) throw new Error(`${p.name} token request failed (${res.status}).`);
          const tokens = (await res.json()) as TokenResponse;

          let claims: Claims | undefined;
          // Whether this sign-in proved the person entered their credentials
          // just now. Only an OpenID Connect provider asked to (max_age=0,
          // prompt=login) that reports an auth_time after the start can; a
          // provider may otherwise have remembered them, and a browser left
          // signed in there must not pass signedInWithin() here.
          let fresh = false;
          if (p.oidc) {
            if (!tokens.id_token || !found.keys) throw new Error(`${p.name} returned no ID token.`);
            claims = await verifyJwt(tokens.id_token, found.keys, { issuer: p.issuerCheck ?? p.issuer!, audience: p.clientId, nonce: flow.nonce });
            if (flow.fresh) {
              const authTime = typeof claims.auth_time === 'number' ? claims.auth_time * 1000 : 0;
              if (authTime < flow.startedAt - 60_000) return done(failWith('stale', flow.returnTo));
              fresh = true;
            }
          }
          const profile = await p.profile({ ...(claims ? { claims } : {}), tokens, fetch: doFetch, form: fields });
          const user = options.onSignIn
            ? await options.onSignIn({ ...profile, provider: p.id }, ctx)
            : ({
                id: `${p.id}:${profile.subject}`,
                provider: p.id,
                emailVerified: profile.emailVerified,
                ...(profile.email ? { email: profile.email } : {}),
                ...(profile.name ? { name: profile.name } : {}),
                ...(profile.picture ? { picture: profile.picture } : {}),
              } satisfies User);
          if (!user) return done(failWith('refused', flow.returnTo));
          ctx.session.signIn(user, { fresh });
          return done(new Response(null, { status: 303, headers: { location: flow.returnTo, 'cache-control': 'no-store' } }));
        } catch (error) {
          // Details stay in the server log; the person sees a plain message.
          console.error(`[pexis] ${p.name} sign-in failed:`, error);
          return done(failWith('failed', flow.returnTo));
        }
      };
      api.route('GET', `${basePath}/:provider/callback`, callback);
      api.route('POST', `${basePath}/:provider/callback`, callback);

      if (options.passwords) links = passwordRoutes(api, options.passwords, basePath, (value) => safeReturnTo(value));

      api.route('POST', `${basePath}/sign-out`, (ctx) => {
        ctx.session.signOut();
        return new Response(null, { status: 303, headers: { location: '/', 'cache-control': 'no-store' } });
      });

      api.page(
        definePage({
          path: `${basePath}/sign-in`,
          index: false,
          load: (ctx) => ({
            returnTo: safeReturnTo(ctx.url.searchParams.get('returnTo')),
            error: MESSAGES[ctx.url.searchParams.get('error') ?? ''] ?? PASSWORD_ERRORS[ctx.url.searchParams.get('error') ?? ''] ?? null,
            notice: PASSWORD_NOTICES[ctx.url.searchParams.get('notice') ?? ''] ?? null,
            user: ctx.user,
            fresh: ctx.url.searchParams.get('fresh') === '1',
            // A reset needs a way to send the link: the app's own, or @pexis/mail.
            forgot: Boolean(options.passwords?.sendResetLink || (ctx as { mail?: unknown }).mail),
          }),
          head: { title: 'Sign in', description: 'Sign in to continue.' },
          render: ({ data }) => (
            <>
              <h1>Sign in</h1>
              {data.error ? <p role="alert">{data.error}</p> : null}
              {data.notice ? <p role="status">{data.notice}</p> : null}
              {data.fresh ? <p>For your security, sign in again to continue.</p> : null}
              {data.user && !data.fresh ? (
                <>
                  <p>You are signed in{data.user.name ? ` as ${data.user.name}` : ''}.</p>
                  <SignOutButton />
                </>
              ) : (
                <>
                  {providers.size > 0 ? (
                    <ul>
                      {[...providers.values()].map((p) => (
                        <li>
                          <SignInLink provider={p.id} returnTo={data.returnTo} fresh={data.fresh}>
                            Continue with {p.name}
                          </SignInLink>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {options.passwords ? (
                    <PasswordSignIn basePath={basePath} returnTo={data.returnTo} signUp={options.passwords.signUp !== false} forgot={data.forgot} />
                  ) : null}
                </>
              )}
            </>
          ),
        }),
      );
    },
  });
  return Object.assign(plugin, {
    async passwordLink(accountId: string, linkOptions?: { hours?: number }) {
      if (!options.passwords) throw new Error('passwordLink(): turn on auth({ passwords }) first.');
      if (!links) throw new Error('passwordLink(): add this plugin to createApp() first.');
      return links.passwordLink(accountId, linkOptions);
    },
  });
}

/** What auth() returns: the plugin, and links the app can hand to people. */
export interface AuthPlugin extends Plugin {
  /**
   * A one-time link for a password account to choose its password: for
   * inviting someone whose account staff made, or helping someone locked out,
   * without email. Show it to staff or send it yourself; anyone who has it
   * can set the password, so never log it. It works once, and expires after
   * `hours` (default 72, at most 168). Using it does not mark the email
   * verified, since handing over a link proves nothing about the address.
   *
   * Make the account first with an empty `passwordHash`: such an account
   * cannot sign in until its password is set.
   *
   * @param accountId The account's id in the store.
   * @param options How long the link works.
   * @example
   * ```ts
   * const signIn = auth({ providers: [], passwords: { store } });
   * // In a staff action, after store.create({ ..., passwordHash: '' }):
   * const link = await signIn.passwordLink(account.id);
   * return { message: 'Invited. Give them this link to choose a password:', link: { href: link, text: 'Set-password link' } };
   * ```
   */
  passwordLink(accountId: string, options?: { hours?: number }): Promise<string>;
}
