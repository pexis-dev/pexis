// oauthServer(): the site as its own OAuth 2.1 authorization server, so MCP
// clients sign in as a person (MCP authorization, revision 2026-07-28).
// The design and its independent review are summarized in ARCHITECTURE.md.
//
// The rules that matter most:
// - a token is checked only on the resource it was issued for (/pexis/mcp),
//   and identity reaches actions in process (Connection.agent), never as a
//   header another route could accept;
// - only clients the app lists may sign in;
// - nothing before the person presses a button redirects, so the authorize
//   URL is never an open redirector;
// - consent needs the person's session in a real browser navigation.

import {
  BodyError,
  defineAction,
  definePage,
  definePlugin,
  field,
  readBodyText,
  redirect,
  type AgentIdentity,
  type Context,
  type Plugin,
  type PluginApi,
} from '@pexis/core';
import { signedInWithin, signInTimeKnown, whenSessionsEnd, type User } from '@pexis/sessions';
import { requireRecentSignIn, requireUser } from '../index.js';
import { ClientError, clientIdUrl, clientLoader, isLoopback, redirectAllowed, webMetadataFetch, type ClientMetadata, type MetadataFetch } from './client.js';
import { hashSecret, memoryOAuthStore, newSecret, type OAuthGrant, type OAuthStore, type StoredSecret } from './store.js';

/**
 * The scopes a person can grant a client: "actions:read" to look things up,
 * "actions:write" to make changes (which includes reading).
 *
 * @experimental
 */
export const SCOPES = ['actions:read', 'actions:write'] as const;

/**
 * One of SCOPES.
 *
 * @experimental
 */
export type Scope = (typeof SCOPES)[number];

/**
 * Claude's published client ID metadata documents, for `clients`: the first
 * is used by claude.ai, Claude Desktop and the mobile apps (custom
 * connectors), the second by Claude Code, which signs in through a loopback
 * address on the person's computer.
 *
 * @experimental
 * @example
 * ```ts
 * oauthServer({ loadUser, clients: CLAUDE_CLIENTS, store: oauthStore(db) })
 * ```
 */
export const CLAUDE_CLIENTS: readonly string[] = Object.freeze([
  'https://claude.ai/oauth/mcp-oauth-client-metadata',
  'https://claude.ai/oauth/claude-code-client-metadata',
]);

/**
 * A step of an app's sign-in, for `oauthServer({ onEvent })`. It names the
 * app, the person and the grant by id, never a code, token or value typed.
 *
 * - `refused`: an authorization request was refused before consent (`reason` says why, in words).
 * - `narrowed`: the app asked to make changes, and it was offered reading only (`reason` says why).
 * - `shown`: the consent page was shown to a signed-in person.
 * - `allowed` and `denied`: the person's choice.
 * - `issued` and `refreshed`: tokens were issued for a code, or a refresh token was exchanged.
 * - `token_refused`: the token endpoint refused a code or refresh token (`reason` is its error code).
 * - `reused`: a code or refresh token was used twice, so the grant was revoked.
 * - `revoked`: the app revoked its own grant, the person removed it, or their sessions ended.
 * - `ended`: the person is gone (`loadUser` returned null), so the grant was revoked.
 *
 * @experimental
 */
export interface OAuthEvent {
  /** Which step it was (see above). */
  type: 'refused' | 'narrowed' | 'shown' | 'allowed' | 'denied' | 'issued' | 'refreshed' | 'token_refused' | 'reused' | 'revoked' | 'ended';
  /** When it happened, ms since the epoch. */
  at: number;
  /** The app's client_id URL, when known. */
  clientId?: string;
  /** The person's id, when known. */
  userId?: string;
  /** The grant's id, when there is one. */
  grantId?: string;
  /** The scopes asked for or granted. */
  scopes?: readonly string[];
  /** Why, in a few words, for refusals and narrowing. */
  reason?: string;
}

/**
 * Class names added to the consent and connected-apps pages, so they take
 * your site's look. Every element also carries a fixed `px-oauth-*` class to
 * style by (`px-oauth` on the section, `px-oauth-scopes`, `px-oauth-actions`,
 * `px-oauth-allow`, `px-oauth-deny`, `px-oauth-apps`, `px-oauth-app`,
 * `px-oauth-remove`).
 *
 * @experimental
 */
export interface OAuthPageClasses {
  /** The page's section, such as your card class. */
  card?: string;
  /** Allow. */
  primaryButton?: string;
  /** Deny. */
  button?: string;
  /** Remove, on the connected-apps page. */
  dangerButton?: string;
}
const SCOPE_TEXT: Record<string, string> = {
  'actions:read': 'Look things up on this site as you (searches and other actions that change nothing).',
  'actions:write': 'Make changes on this site as you. Anything that needs your approval still asks you first, on this site.',
};
const ACCESS_SECONDS = 15 * 60;
const CODE_SECONDS = 60;
const PENDING_SECONDS = 10 * 60;
const MAX_PENDING = 5;
const PENDING_KEY = 'pexis.oauth.pending';
const USER_CACHE_MS = 60_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * What oauthServer() takes.
 *
 * @experimental
 */
export interface OAuthServerOptions {
  /**
   * The person a grant acts for, looked up again on every request (cached for
   * a minute), so a banned, deleted or demoted account loses its agents at
   * once. Return null to revoke the grant.
   */
  loadUser: (id: string) => User | null | Promise<User | null>;
  /**
   * Which clients may sign in: exact client_id URLs, or host names. 'any'
   * allows every public https client_id, and needs fetchMetadata from
   * @pexis/node/public-fetch, which refuses private addresses.
   */
  clients: readonly string[] | 'any';
  /** How client metadata is fetched. Default: web fetch, allowed only with a list of clients. */
  fetchMetadata?: MetadataFetch;
  /** Where grants and tokens are kept. Default: memoryOAuthStore(), one server only; use oauthStore(db) from @pexis/data. */
  store?: OAuthStore;
  /** Days a grant lasts at most. Default 30; loopback clients (apps on the person's computer) get at most 7. */
  grantDays?: number;
  /** The connected-apps page. Default "/account/connected-apps". */
  connectedAppsPath?: string;
  /** The MCP endpoint the tokens are for. Default "/pexis/mcp". */
  resourcePath?: string;
  /**
   * The scopes apps may be granted. Default both. With `['actions:read']`,
   * an app that asks to make changes is offered reading only (OAuth lets the
   * site grant less than was asked), its token says so, and its tool list
   * holds only reads.
   *
   * @experimental
   */
  scopes?: readonly Scope[];
  /**
   * How recent the person's sign-in must be, in seconds, before they may let
   * an app make changes. Default 86400 (a day). `false` when your sign-in is
   * another system's and it already asks people to prove who they are often
   * enough. When the sign-in time cannot be known (`sessions({ userFrom })`
   * gave no `signedInAt`), the app is offered reading only, with a line on
   * the page saying why, rather than sending the person to sign in again.
   *
   * @experimental
   */
  freshSignInSeconds?: number | false;
  /**
   * Called for each step of an app's sign-in, for your audit log (see
   * OAuthEvent). Never given a code, token or secret. A throw or rejection
   * is logged by name and does not change the answer.
   *
   * @experimental
   */
  onEvent?: (event: OAuthEvent) => void | Promise<void>;
  /**
   * Class names for the consent and connected-apps pages.
   *
   * @experimental
   */
  classes?: OAuthPageClasses;
}

interface Pending {
  id: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scopes: string[];
  codeChallenge: string;
  state: string | null;
  resource: string;
  expiresAt: number;
  /** Bound when a signed-in person first sees the consent page. */
  userId: string | null;
  /** Why the app was offered fewer scopes than it asked for, if it was. */
  narrowed?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const noStore = { 'cache-control': 'no-store', pragma: 'no-cache' };
const tokenJson = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...noStore, ...extra } });
const oauthError = (error: string, description: string, status = 400) => tokenJson({ error, error_description: description }, status);

async function s256(verifier: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** Constant-time comparison of two short strings. */
function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * The Bearer token in an Authorization header, or null. Other schemes (Basic) are not ours.
 *
 * @experimental
 * @param request The request.
 */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  const match = header ? /^Bearer +([A-Za-z0-9._~+/-]+=*) *$/i.exec(header) : null;
  return match ? match[1]! : null;
}

/** Changes a directive of a Content-Security-Policy header. */
function withDirective(csp: string, directive: string, sources: string): string {
  const parts = csp
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${directive} `) && p !== directive);
  return [...parts, `${directive} ${sources}`].join('; ');
}

/**
 * Lets MCP clients sign in as a person with OAuth 2.1, so they can call
 * actions that need a permission. Needs sessions() and auth().
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param options How users are loaded, which clients may sign in, and where grants are kept.
 * @example
 * ```ts
 * oauthServer({ loadUser: (id) => findUser(db, id), clients: CLAUDE_CLIENTS, store: oauthStore(db) })
 * ```
 */
export function oauthServer(options: OAuthServerOptions): Plugin {
  if (typeof options.loadUser !== 'function') throw new Error('oauthServer(): loadUser is required, so a grant always acts for the account as it is now.');
  if (options.clients !== 'any' && !Array.isArray(options.clients)) throw new Error("oauthServer(): clients must list client_id URLs or hosts, or be 'any'.");
  if (options.clients === 'any' && !options.fetchMetadata) {
    throw new Error("oauthServer({ clients: 'any' }) needs fetchMetadata: publicFetch from @pexis/node/public-fetch, which refuses private addresses. Or list the clients you allow.");
  }
  const store = options.store ?? memoryOAuthStore();
  const loader = clientLoader({ fetch: options.fetchMetadata ?? webMetadataFetch });
  const grantMs = (options.grantDays ?? 30) * DAY_MS;
  if (!(grantMs > 0) || grantMs > 90 * DAY_MS) throw new Error('oauthServer({ grantDays }) must be more than 0 and at most 90.');
  const offeredScopes: readonly Scope[] = options.scopes ?? SCOPES;
  if (!Array.isArray(offeredScopes) || offeredScopes.length === 0 || !offeredScopes.every((s) => (SCOPES as readonly string[]).includes(s))) {
    throw new Error(`oauthServer({ scopes }) must list one or more of ${SCOPES.join(', ')}.`);
  }
  const writeOffered = offeredScopes.includes('actions:write');
  const fresh = options.freshSignInSeconds ?? DAY_MS / 1000;
  if (fresh !== false && !(typeof fresh === 'number' && fresh > 0)) throw new Error('oauthServer({ freshSignInSeconds }) must be a positive number of seconds, or false.');
  const classes = options.classes ?? {};
  const cls = (fixed: string, extra?: string) => (extra ? `${fixed} ${extra}` : fixed);
  const emit = async (event: Omit<OAuthEvent, 'at'>): Promise<void> => {
    if (!options.onEvent) return;
    try {
      await options.onEvent({ at: Date.now(), ...event });
    } catch (error) {
      console.error('[pexis] oauthServer({ onEvent }) failed:', error instanceof Error ? error.name : 'error');
    }
  };
  const connectedAppsPath = options.connectedAppsPath ?? '/account/connected-apps';
  const resourcePath = options.resourcePath ?? '/pexis/mcp';
  const allowed = (clientId: string): boolean => {
    if (options.clients === 'any') return true;
    let host: string;
    try {
      host = new URL(clientId).hostname;
    } catch {
      return false;
    }
    return options.clients.some((entry) => entry === clientId || (!entry.includes('/') && entry.toLowerCase() === host));
  };
  const users = new Map<string, { at: number; user: User | null }>();

  async function currentUser(id: string): Promise<User | null> {
    const cached = users.get(id);
    if (cached && Date.now() - cached.at < USER_CACHE_MS) return cached.user;
    const user = await options.loadUser(id);
    users.set(id, { at: Date.now(), user });
    if (users.size > 10_000) users.delete(users.keys().next().value!);
    return user;
  }

  return definePlugin({
    name: 'oauth-server',
    requires: ['sessions'],
    setup(api: PluginApi) {
      const tokenLimiter = api.rateLimiter({ limit: 30, windowSeconds: 60 });
      const authorizeLimiter = api.rateLimiter({ limit: 30, windowSeconds: 60 });
      if (!options.store) api.memoryState('MCP and OAuth sign-in grants', 'oauthServer({ store: oauthStore(db) })');
      const origin = new URL(api.config.origin).origin;
      const issuer = origin;
      const resource = `${origin}${resourcePath}`;
      const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource${resourcePath}`;
      api.noPrefetch('/oauth/');

      // --- Discovery ------------------------------------------------------------

      const protectedResource = () =>
        tokenJson({ resource, authorization_servers: [issuer], scopes_supported: [...offeredScopes], bearer_methods_supported: ['header'] }, 200, { 'cache-control': 'public, max-age=3600' });
      api.route('GET', `/.well-known/oauth-protected-resource${resourcePath}`, protectedResource);
      api.route('GET', '/.well-known/oauth-protected-resource', protectedResource);
      api.route('GET', '/.well-known/oauth-authorization-server', () =>
        tokenJson(
          {
            issuer,
            authorization_endpoint: `${origin}/oauth/authorize`,
            token_endpoint: `${origin}/oauth/token`,
            revocation_endpoint: `${origin}/oauth/revoke`,
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            revocation_endpoint_auth_methods_supported: ['none'],
            scopes_supported: [...offeredScopes],
            client_id_metadata_document_supported: true,
            authorization_response_iss_parameter_supported: true,
          },
          200,
          { 'cache-control': 'public, max-age=3600' },
        ),
      );

      // --- Checking tokens, on the resource only ------------------------------------

      async function check(token: string): Promise<AgentIdentity | null> {
        const now = Date.now();
        const access = await store.access(await hashSecret(token), now);
        if (!access) return null;
        const grant = await store.getGrant(access.grantId);
        if (!grant || grant.revokedAt !== null || grant.expiresAt <= now) return null;
        const user = await currentUser(grant.userId);
        if (!user || user.id !== grant.userId) {
          await store.revoke(grant.id, now);
          await emit({ type: 'ended', clientId: grant.clientId, userId: grant.userId, grantId: grant.id });
          return null;
        }
        await store.touch(grant.id, now);
        return { user, clientId: grant.clientId, scopes: [...grant.scopes], grantId: grant.id };
      }

      // A password change or reset, or turning two-factor on or off, ends the
      // person's sessions; the apps they connected before end with them, so an
      // app connected by someone who briefly held the session loses access too.
      api.use((ctx, next) => {
        whenSessionsEnd(ctx, async (userId, at) => {
          for (const grant of await store.grantsOf(userId, at)) {
            if (grant.createdAt <= at) {
              await store.revoke(grant.id, at);
              await emit({ type: 'revoked', clientId: grant.clientId, userId, grantId: grant.id, reason: 'their sessions ended' });
            }
          }
        });
        return next();
      });

      api.use(async (ctx, next) => {
        if (ctx.url.pathname !== resourcePath) return next();
        const token = bearerToken(ctx.request);
        if (token !== null) {
          const agent = await check(token);
          ctx.bearer = agent ? { ok: true, agent } : { ok: false, error: 'invalid_token' };
        }
        return next();
      });

      // --- The authorization request --------------------------------------------------

      type Problem = { problem: string };
      type ConsentData = { pending: Pending; client: { host: string; redirectHost: string; loopback: boolean } } | Problem;
      const shown = new WeakMap<Context, string>();

      function pendingList(ctx: Context): Pending[] {
        const now = Date.now();
        const list = ctx.session.get<Pending[]>(PENDING_KEY) ?? [];
        return Array.isArray(list) ? list.filter((p) => isObject(p) && p.expiresAt > now) : [];
      }

      /** The client_id a refused request named, only if it is a well-formed URL, for onEvent. */
      function clientOf(ctx: Context): string | null {
        const id = ctx.url.searchParams.get('client_id');
        if (!id || id.length > 500) return null;
        try {
          clientIdUrl(id);
          return id;
        } catch {
          return null;
        }
      }

      async function validate(ctx: Context): Promise<Pending | Problem> {
        const q = ctx.url.searchParams;
        const one = (name: string) => (q.getAll(name).length > 1 ? null : q.get(name));
        const clientId = one('client_id');
        if (!clientId) return { problem: 'The app did not say who it is (client_id).' };
        let client: ClientMetadata;
        try {
          clientIdUrl(clientId);
          if (!allowed(clientId)) return { problem: 'This app is not allowed to sign in to this site.' };
          client = await loader.load(clientId);
        } catch (error) {
          return { problem: error instanceof ClientError ? error.message : 'The app could not be checked.' };
        }
        const redirectUri = one('redirect_uri');
        if (!redirectUri || !redirectAllowed(client, redirectUri)) return { problem: 'The app asked to send you somewhere it did not register (redirect_uri).' };
        // From here the redirect URI is proven, but nothing redirects until the person chooses.
        if (one('response_type') !== 'code') return { problem: 'The app asked for an unsupported response_type; only "code" is supported.' };
        const challenge = one('code_challenge');
        if (one('code_challenge_method') !== 'S256' || !challenge || !/^[A-Za-z0-9._~-]{43,128}$/.test(challenge)) return { problem: 'The app must use PKCE with S256.' };
        const askedResource = one('resource');
        let resourceOk = false;
        try {
          const r = new URL(askedResource ?? '');
          resourceOk = !r.hash && `${r.protocol}//${r.host}${r.pathname.replace(/\/$/, '')}`.toLowerCase() === resource.toLowerCase();
        } catch {
          resourceOk = false;
        }
        if (!resourceOk) return { problem: `The app must ask for this site's MCP endpoint as the resource (${resource}).` };
        const scopeParam = one('scope');
        const asked = scopeParam === null || scopeParam.trim() === '' ? ['actions:read'] : [...new Set(scopeParam.trim().split(/ +/))];
        if (!asked.every((s) => (SCOPES as readonly string[]).includes(s))) return { problem: 'The app asked for permissions this site does not offer (scope).' };
        // Asking for more than this site gives apps gets what it does give
        // (actions:write includes reading), never a refusal.
        let scopes = asked.filter((s) => (offeredScopes as readonly string[]).includes(s));
        let narrowed: string | undefined;
        if (scopes.length < asked.length) {
          narrowed = 'This site lets apps look things up only.';
          if (scopes.length === 0) scopes = [offeredScopes.includes('actions:read') ? 'actions:read' : 'actions:write'];
        }
        const state = one('state');
        if (state !== null && state.length > 500) return { problem: 'The app sent a state that is too long.' };
        return {
          id: newSecret(),
          clientId,
          clientName: client.name,
          redirectUri,
          scopes,
          codeChallenge: challenge,
          state,
          resource,
          expiresAt: Date.now() + PENDING_SECONDS * 1000,
          userId: null,
          ...(narrowed ? { narrowed } : {}),
        };
      }

      const consentPage = definePage({
        path: '/oauth/authorize',
        index: false,
        async load(ctx): Promise<ConsentData | ReturnType<typeof redirect>> {
          const requestId = ctx.url.searchParams.get('request');
          if (requestId === null) {
            const limited = await authorizeLimiter.hit(ctx.clientAddress, 'oauth-authorize');
            if (!limited.allowed) return { problem: 'Too many sign-in requests. Please wait a minute and try again.' };
            const result = await validate(ctx);
            if ('problem' in result) {
              await emit({ type: 'refused', ...(clientOf(ctx) ? { clientId: clientOf(ctx)! } : {}), reason: result.problem });
              return result;
            }
            if (result.narrowed) await emit({ type: 'narrowed', clientId: result.clientId, scopes: result.scopes, reason: result.narrowed });
            // Stored on the server, so sign-in round trips carry a short URL and
            // the state and challenge never appear in sign-in links.
            ctx.session.set(PENDING_KEY, [...pendingList(ctx), result].slice(-MAX_PENDING));
            return redirect(`/oauth/authorize?request=${encodeURIComponent(result.id)}`);
          }
          const list = pendingList(ctx);
          const pending = list.find((p) => p.id === requestId);
          if (!pending) return { problem: 'This sign-in request has expired or was already used. Start again from the app.' };
          const needsUser = requireUser(ctx);
          if (needsUser) return needsUser;
          if (pending.userId !== null && pending.userId !== ctx.user!.id) {
            return { problem: 'This request was started by another account. Start again from the app.' };
          }
          // A change needs a recent sign-in (a day by default). When this site
          // cannot know when the person signed in, asking them to sign in again
          // would bring them straight back here, so the app is offered reading.
          if (fresh !== false && pending.scopes.includes('actions:write') && !signedInWithin(ctx, fresh)) {
            if (signInTimeKnown(ctx)) return requireRecentSignIn(ctx, fresh)!;
            pending.scopes = ['actions:read'];
            pending.narrowed = 'This site cannot tell when you last signed in, so apps may only look things up.';
            ctx.session.set(PENDING_KEY, list);
            await emit({ type: 'narrowed', clientId: pending.clientId, userId: ctx.user!.id, scopes: pending.scopes, reason: pending.narrowed });
          }
          const first = pending.userId === null;
          if (first) {
            pending.userId = ctx.user!.id;
            ctx.session.set(PENDING_KEY, list);
            await emit({ type: 'shown', clientId: pending.clientId, userId: ctx.user!.id, scopes: pending.scopes });
          }
          const redirectUrl = new URL(pending.redirectUri);
          shown.set(ctx, redirectUrl.origin);
          return { pending, client: { host: new URL(pending.clientId).hostname, redirectHost: redirectUrl.host, loopback: isLoopback(redirectUrl) } };
        },
        head: (data: ConsentData) => ({
          title: 'problem' in data ? 'Sign-in request refused' : 'Allow an app to act for you?',
          description: 'An app asked to use this site on your behalf.',
        }),
        render: ({ data, ctx }) => {
          if ('problem' in data) {
            ctx.response.status = 400;
            return (
              <section class={cls('px-oauth px-oauth-refused', classes.card)}>
                <h1>This sign-in request was refused</h1>
                <p role="alert">{data.problem}</p>
                <p>Nothing was shared with the app. You can close this page.</p>
              </section>
            );
          }
          const { pending, client } = data;
          return (
            <section class={cls('px-oauth px-oauth-consent', classes.card)}>
              <h1>Allow an app to act for you?</h1>
              <p>
                An app from <strong>{client.host}</strong> wants to use this site as you, {ctx.user?.email ?? ctx.user?.name ?? ctx.user?.id}.
              </p>
              <p>
                It calls itself “{pending.clientName}”. Anyone can choose that name, so trust the address above, not the name.
              </p>
              <p>
                After you choose, you go back to <strong>{client.redirectHost}</strong>.
                {client.loopback ? ' That is an app running on this computer: only allow it if you just started signing in from it.' : null}
                {client.redirectHost.split(':')[0] !== client.host && !client.loopback ? ' That is not the same address as the app; be sure you trust both.' : null}
              </p>
              <h2>It will be able to</h2>
              <ul class="px-oauth-scopes">
                {pending.scopes.map((s) => (
                  <li>{SCOPE_TEXT[s]}</li>
                ))}
              </ul>
              {pending.narrowed ? <p class="px-oauth-narrowed">It asked to make changes too. {pending.narrowed}</p> : null}
              <p>
                It cannot approve anything for you, and it cannot see or change your sign-in. You can remove it at any time from <a href={connectedAppsPath}>your connected apps</a>.
              </p>
              <form method="post" action="/oauth/authorize" class="px-oauth-actions">
                <input type="hidden" name="request" value={pending.id} />
                <button type="submit" name="decision" value="allow" class={cls('px-oauth-allow', classes.primaryButton)}>
                  Allow
                </button>{' '}
                <button type="submit" name="decision" value="deny" class={cls('px-oauth-deny', classes.button)}>
                  Deny
                </button>
              </form>
            </section>
          );
        },
      });
      api.page(consentPage);

      // --- The person's decision ---------------------------------------------------

      api.route('POST', '/oauth/authorize', async (ctx) => {
        const h = ctx.request.headers;
        const refuse = (message: string, status = 403) => new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', ...noStore } });
        // A person pressing a button on the page, in a browser, signed in.
        if (ctx.agent || h.has('authorization')) return refuse('An app cannot consent for itself.');
        if (h.get('sec-fetch-site') !== 'same-origin' || h.get('sec-fetch-mode') !== 'navigate' || h.get('sec-fetch-dest') !== 'document') return refuse('Choose on the page, in a web browser.');
        let form: URLSearchParams;
        try {
          form = new URLSearchParams(await readBodyText(ctx.request, 2048));
        } catch (error) {
          if (error instanceof BodyError) return refuse(error.message, error.status);
          throw error;
        }
        if (!ctx.user) return refuse('Sign in first.');
        const list = pendingList(ctx);
        const pending = list.find((p) => p.id === form.get('request'));
        if (!pending || pending.userId !== ctx.user.id) return refuse('This sign-in request has expired or belongs to another account. Start again from the app.', 400);
        // Single use.
        ctx.session.set(
          PENDING_KEY,
          list.filter((p) => p !== pending),
        );
        const back = new URL(pending.redirectUri);
        if (pending.state !== null) back.searchParams.set('state', pending.state);
        back.searchParams.set('iss', issuer);
        const decision = form.get('decision');
        if (decision === 'allow') {
          const now = Date.now();
          const loopback = isLoopback(new URL(pending.redirectUri));
          const grant: OAuthGrant = {
            id: newSecret(),
            userId: ctx.user.id,
            clientId: pending.clientId,
            clientName: pending.clientName,
            redirectHost: new URL(pending.redirectUri).host,
            scopes: pending.scopes,
            createdAt: now,
            expiresAt: now + Math.min(grantMs, loopback ? 7 * DAY_MS : grantMs),
            lastUsedAt: null,
            revokedAt: null,
          };
          const code = newSecret();
          await store.createGrant(grant, {
            hash: await hashSecret(code),
            grantId: grant.id,
            kind: 'code',
            expiresAt: now + CODE_SECONDS * 1000,
            usedAt: null,
            details: { redirectUri: pending.redirectUri, codeChallenge: pending.codeChallenge, resource: pending.resource },
          });
          back.searchParams.set('code', code);
          await emit({ type: 'allowed', clientId: grant.clientId, userId: grant.userId, grantId: grant.id, scopes: grant.scopes });
        } else {
          back.searchParams.set('error', 'access_denied');
          await emit({ type: 'denied', clientId: pending.clientId, userId: ctx.user.id, scopes: pending.scopes });
        }
        return new Response(null, { status: 303, headers: { location: back.href, 'referrer-policy': 'no-referrer', ...noStore } });
      });

      // Pages that must never be framed, and the consent page's one extra form target.
      api.use(async (ctx, next) => {
        const consent = ctx.route.kind === 'page' && ctx.route.page === consentPage;
        const apps = ctx.route.kind === 'page' && ctx.route.page === appsPage;
        if (!consent && !apps) return next();
        const response = await next();
        const headers = new Headers(response.headers);
        let csp = headers.get('content-security-policy') ?? "default-src 'self'; form-action 'self'";
        csp = withDirective(csp, 'frame-ancestors', "'none'");
        const target = shown.get(ctx);
        // Browsers apply form-action to the redirect after the post, so the
        // consent page alone may send its form on to this request's app.
        if (consent && target) csp = withDirective(csp, 'form-action', `'self' ${target}`);
        headers.set('content-security-policy', csp);
        headers.set('x-frame-options', 'DENY');
        headers.set('referrer-policy', 'no-referrer');
        headers.set('cache-control', 'no-store');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      });

      // --- Tokens ---------------------------------------------------------------------

      async function issue(grant: OAuthGrant): Promise<Response> {
        const now = Date.now();
        const access = newSecret();
        const refresh = newSecret();
        const secrets: StoredSecret[] = [
          { hash: await hashSecret(access), grantId: grant.id, kind: 'access', expiresAt: Math.min(now + ACCESS_SECONDS * 1000, grant.expiresAt), usedAt: null },
          { hash: await hashSecret(refresh), grantId: grant.id, kind: 'refresh', expiresAt: grant.expiresAt, usedAt: null },
        ];
        await store.issue(secrets);
        return tokenJson({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: grant.scopes.join(' ') });
      }

      async function liveGrant(id: string, clientId: string | null): Promise<OAuthGrant | null> {
        const now = Date.now();
        const grant = await store.getGrant(id);
        if (!grant || grant.revokedAt !== null || grant.expiresAt <= now || grant.clientId !== clientId) return null;
        const user = await currentUser(grant.userId);
        if (!user) {
          await store.revoke(grant.id, now);
          await emit({ type: 'ended', clientId: grant.clientId, userId: grant.userId, grantId: grant.id });
          return null;
        }
        return grant;
      }

      api.route('POST', '/oauth/token', async (ctx) => {
        const limited = await tokenLimiter.hit(ctx.clientAddress, 'oauth-token');
        if (!limited.allowed) return oauthError('slow_down', 'Too many requests.', 429);
        if (ctx.agent) return oauthError('invalid_request', 'Not for agents.');
        const type = (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        if (type !== 'application/x-www-form-urlencoded') return oauthError('invalid_request', 'Send the request as application/x-www-form-urlencoded.');
        let form: URLSearchParams;
        try {
          form = new URLSearchParams(await readBodyText(ctx.request, 8192));
        } catch (error) {
          if (error instanceof BodyError) return oauthError('invalid_request', error.message, error.status);
          throw error;
        }
        for (const name of new Set(form.keys())) if (form.getAll(name).length > 1) return oauthError('invalid_request', `${name} appears more than once.`);
        const now = Date.now();
        const clientId = form.get('client_id');
        const grantType = form.get('grant_type');

        if (grantType === 'authorization_code') {
          const code = form.get('code');
          const verifier = form.get('code_verifier');
          if (!code || !verifier || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return oauthError('invalid_request', 'Send code and a code_verifier of 43 to 128 characters.');
          const used = await store.use(await hashSecret(code), 'code', now);
          if (!used.ok) {
            // A code used twice was copied: everything issued from it goes.
            if (used.reason === 'reused') {
              await store.revoke(used.grantId, now);
              await emit({ type: 'reused', ...(clientId ? { clientId } : {}), grantId: used.grantId, reason: 'code' });
            } else await emit({ type: 'token_refused', ...(clientId ? { clientId } : {}), reason: 'invalid_grant' });
            return oauthError('invalid_grant', 'The code is not valid.');
          }
          const details = used.secret.details;
          const grant = await liveGrant(used.secret.grantId, clientId);
          const resourceOk = form.get('resource') === null || form.get('resource') === details?.resource;
          if (!grant || !details || form.get('redirect_uri') !== details.redirectUri || !resourceOk || !same(await s256(verifier), details.codeChallenge)) {
            // The code is spent either way; a grant with no tokens is no use to anyone.
            await store.revoke(used.secret.grantId, now);
            await emit({ type: 'token_refused', ...(clientId ? { clientId } : {}), grantId: used.secret.grantId, reason: 'invalid_grant' });
            return oauthError('invalid_grant', 'The code, client, redirect_uri, resource or code_verifier do not match.');
          }
          await emit({ type: 'issued', clientId: grant.clientId, userId: grant.userId, grantId: grant.id, scopes: grant.scopes });
          return issue(grant);
        }

        if (grantType === 'refresh_token') {
          const refresh = form.get('refresh_token');
          if (!refresh) return oauthError('invalid_request', 'Send refresh_token.');
          const used = await store.use(await hashSecret(refresh), 'refresh', now);
          if (!used.ok) {
            // Rotation: an old refresh token used again means it was copied.
            if (used.reason === 'reused') {
              await store.revoke(used.grantId, now);
              await emit({ type: 'reused', ...(clientId ? { clientId } : {}), grantId: used.grantId, reason: 'refresh token' });
            } else await emit({ type: 'token_refused', ...(clientId ? { clientId } : {}), reason: 'invalid_grant' });
            return oauthError('invalid_grant', 'The refresh token is not valid.');
          }
          const grant = await liveGrant(used.secret.grantId, clientId);
          if (!grant) {
            await emit({ type: 'token_refused', ...(clientId ? { clientId } : {}), grantId: used.secret.grantId, reason: 'invalid_grant' });
            return oauthError('invalid_grant', 'The grant has ended or belongs to another client.');
          }
          const scope = form.get('scope');
          if (scope !== null && scope.trim() !== '' && [...new Set(scope.trim().split(/ +/))].sort().join(' ') !== [...grant.scopes].sort().join(' ')) {
            return oauthError('invalid_scope', 'Refreshing keeps the scopes the person granted; ask the person again to change them.');
          }
          const askedResource = form.get('resource');
          if (askedResource !== null && askedResource !== resource) return oauthError('invalid_target', 'The resource is not this site’s MCP endpoint.');
          await emit({ type: 'refreshed', clientId: grant.clientId, userId: grant.userId, grantId: grant.id, scopes: grant.scopes });
          return issue(grant);
        }
        return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
      });

      api.route('POST', '/oauth/revoke', async (ctx) => {
        const limited = await tokenLimiter.hit(ctx.clientAddress, 'oauth-revoke');
        if (!limited.allowed) return oauthError('slow_down', 'Too many requests.', 429);
        let form: URLSearchParams;
        try {
          form = new URLSearchParams(await readBodyText(ctx.request, 8192));
        } catch (error) {
          if (error instanceof BodyError) return oauthError('invalid_request', error.message, error.status);
          throw error;
        }
        const token = form.get('token');
        if (token) {
          const found = await store.lookup(await hashSecret(token));
          const grant = found && found.kind !== 'code' ? await store.getGrant(found.grantId) : undefined;
          // Only the client that holds the grant can revoke it this way.
          if (grant && grant.clientId === form.get('client_id')) {
            await store.revoke(grant.id, Date.now());
            await emit({ type: 'revoked', clientId: grant.clientId, userId: grant.userId, grantId: grant.id, reason: 'the app revoked it' });
          }
        }
        // Always 200 (RFC 7009), so the answer says nothing about the token.
        return new Response(null, { status: 200, headers: noStore });
      });

      // --- Connected apps ---------------------------------------------------------------

      const revokeApp = defineAction({
        name: 'revoke_connected_app',
        title: 'Remove',
        description: 'Removes an app the signed-in person allowed to act for them.',
        risk: 'write',
        agents: false,
        permission: (ctx) => Boolean(ctx.user) && !ctx.agent,
        input: { grant: field.text({ label: 'App', max: 64 }) },
        async run({ grant: id }, ctx) {
          const grant = await store.getGrant(id);
          // Another person's grant is answered like one that does not exist.
          if (grant && grant.userId === ctx.user?.id) {
            await store.revoke(grant.id, Date.now());
            await emit({ type: 'revoked', clientId: grant.clientId, userId: grant.userId, grantId: grant.id, reason: 'the person removed it' });
          }
          return { message: 'The app was removed. It can no longer act for you.' };
        },
      });
      api.action(revokeApp);

      const appsPage = definePage({
        path: connectedAppsPath,
        index: false,
        async load(ctx) {
          const needsUser = requireUser(ctx);
          if (needsUser) return needsUser;
          return { grants: await store.grantsOf(ctx.user!.id, Date.now()), activity: api.hasPlugin('approvals') };
        },
        head: { title: 'Connected apps', description: 'Apps you allowed to act for you on this site.' },
        render: ({ data: { grants, activity } }) => (
          <section class={cls('px-oauth px-oauth-apps', classes.card)}>
            <h1>Connected apps</h1>
            {activity ? (
              <p>
                See <a href="/pexis/approvals/activity">what your apps did</a>, and reverse changes.
              </p>
            ) : null}
            {grants.length === 0 ? (
              <p>No apps can act for you.</p>
            ) : (
              <ul class="px-oauth-app-list">
                {grants.map((g) => (
                  <li class="px-oauth-app">
                    <strong>{new URL(g.clientId).hostname}</strong> (calls itself “{g.clientName}”), returning to {g.redirectHost}. Can {g.scopes.includes('actions:write') ? 'look things up and make changes' : 'look things up'}. Allowed{' '}
                    <time datetime={new Date(g.createdAt).toISOString()}>{new Date(g.createdAt).toISOString().slice(0, 10)}</time>
                    {g.lastUsedAt ? `, last used ${new Date(g.lastUsedAt).toISOString().slice(0, 10)}` : ', not used yet'}.
                    <form method="post" action="/actions/revoke_connected_app">
                      <input type="hidden" name="grant" value={g.id} />
                      <button type="submit" class={cls('px-oauth-remove', classes.dangerButton)}>
                        Remove {new URL(g.clientId).hostname}
                      </button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <p>Signing out does not remove these apps. Remove an app here to stop it at once.</p>
          </section>
        ),
      });
      api.page(appsPage);

      api.adminPanel({
        path: 'connected-apps',
        title: 'Connected apps',
        async render() {
          const grants = await store.recent(100, Date.now());
          return (
            <>
              <p>Apps people allowed to act for them (newest first). Read-only: people remove their own apps on {connectedAppsPath}.</p>
              <table>
                <thead>
                  <tr>
                    <th scope="col">App</th>
                    <th scope="col">Person</th>
                    <th scope="col">Can</th>
                    <th scope="col">Allowed</th>
                    <th scope="col">Last used</th>
                  </tr>
                </thead>
                <tbody>
                  {grants.map((g) => (
                    <tr>
                      <td>{new URL(g.clientId).hostname}</td>
                      <td>{g.userId}</td>
                      <td>{g.scopes.join(', ')}</td>
                      <td>{new Date(g.createdAt).toISOString()}</td>
                      <td>{g.lastUsedAt ? new Date(g.lastUsedAt).toISOString() : 'never'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          );
        },
      });
    },
  });
}
