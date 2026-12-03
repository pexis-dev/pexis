// Sign-in providers. Each one is a few facts about the provider plus a way to
// turn its answer into a profile. OpenID Connect providers publish their
// endpoints at <issuer>/.well-known/openid-configuration.

import { signEs256, type Claims } from './jwt.js';

/**
 * What a provider's token endpoint answered, as OAuth names it.
 *
 * @category plugins
 */
export interface TokenResponse {
  /** The access token, for calling the provider's API. Never logged. */
  access_token?: string;
  /** The OpenID Connect ID token, verified before use. */
  id_token?: string;
  /** Usually "Bearer". */
  token_type?: string;
  /** Seconds until the access token expires. */
  expires_in?: number;
  /** The scopes granted, space-separated. */
  scope?: string;
  /** Any other fields the provider sent. */
  [key: string]: unknown;
}

/** What a provider tells us about the person. */
export interface Profile {
  /** The provider's stable ID for the person. */
  subject: string;
  /** Their email address, if the provider shared it. */
  email?: string;
  /** Whether the provider verified the email. Never link accounts by an unverified email. */
  emailVerified: boolean;
  /** Their display name. */
  name?: string;
  /** An https URL of their picture. */
  picture?: string;
}

export interface ProfileInput {
  claims?: Claims;
  tokens: TokenResponse;
  fetch: typeof fetch;
  /** Extra fields a form_post provider sent with the callback (Apple's "user"). Untrusted. */
  form?: Record<string, string>;
}

/**
 * A sign-in provider, from google(), microsoft(), github(), apple() or oidc():
 * a few facts about the provider and how to read its answer.
 *
 * @category plugins
 */
export interface Provider {
  /** The provider's id, in sign-in URLs: /auth/<id>. */
  id: string;
  /** Shown on the sign-in button: "Continue with <name>". */
  name: string;
  /** Your app's client id at the provider. */
  clientId: string;
  /** A fixed secret, or a function for providers whose secret is a short-lived token (Apple). */
  clientSecret?: string | (() => Promise<string>);
  /** The scopes asked for. */
  scopes: string[];
  /** OpenID Connect issuer. Set this, or the endpoints below. */
  issuer?: string;
  /** For providers whose issuer varies, such as Microsoft's multi-tenant endpoint. */
  issuerCheck?: (iss: string, claims: Claims) => boolean;
  /** Where people are sent to sign in, when there is no issuer to discover it from. */
  authorizationEndpoint?: string;
  /** Where the code is exchanged for tokens, when there is no issuer. */
  tokenEndpoint?: string;
  /** Where the provider's signing keys are, when there is no issuer. */
  jwksUri?: string;
  /** Whether the provider returns an ID token to verify. */
  oidc: boolean;
  /** Some providers post the callback as a form (Apple, when asking for name and email). */
  responseMode?: 'query' | 'form_post';
  /** Extra parameters for the authorization request, such as prompt. */
  authorizationParams?: Record<string, string>;
  /** How the client secret is sent to the token endpoint: in the body, or as HTTP Basic. */
  tokenAuth?: 'post' | 'basic';
  /** Reads the person's profile from the verified ID token, or from the provider's API. */
  profile(input: ProfileInput): Promise<Profile>;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const verified = (v: unknown): boolean => v === true || v === 'true';

function claimsProfile(claims: Claims | undefined): Profile {
  if (!claims?.sub) throw new Error('The provider returned no subject.');
  const profile: Profile = { subject: claims.sub, emailVerified: verified(claims.email_verified) };
  const email = str(claims.email);
  const name = str(claims.name);
  const picture = str(claims.picture);
  if (email) profile.email = email;
  if (name) profile.name = name;
  if (picture && /^https:\/\//.test(picture)) profile.picture = picture;
  return profile;
}

interface Credentials {
  clientId: string;
  clientSecret: string;
  /** Extra scopes beyond the defaults. */
  scopes?: string[];
  authorizationParams?: Record<string, string>;
}

/**
 * Sign in with Google (OpenID Connect).
 *
 * @param options Your client id and secret from the Google Cloud console, and extra scopes.
 * @example
 * ```ts
 * google({ clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! })
 * ```
 */
export function google(options: Credentials): Provider {
  return {
    id: 'google',
    name: 'Google',
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    scopes: ['openid', 'email', 'profile', ...(options.scopes ?? [])],
    issuer: 'https://accounts.google.com',
    // Google signs ID tokens with either spelling of its issuer.
    issuerCheck: (iss) => iss === 'https://accounts.google.com' || iss === 'accounts.google.com',
    oidc: true,
    authorizationParams: { prompt: 'select_account', ...options.authorizationParams },
    profile: async ({ claims }) => claimsProfile(claims),
  };
}

/**
 * Sign in with Microsoft: work, school and personal accounts (OpenID Connect).
 * Microsoft does not promise emails are verified, so they are never marked so.
 *
 * @param options Your client id and secret, and `tenant`: "common" (default), "organizations", "consumers" or a tenant id.
 */
export function microsoft(options: Credentials & { tenant?: string }): Provider {
  const tenant = (options.tenant ?? 'common').toLowerCase();
  const multi = ['common', 'organizations', 'consumers'].includes(tenant);
  // Tokens name their tenant by ID only, so a domain could never be checked.
  if (!multi && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tenant)) {
    throw new Error('microsoft(): tenant must be "common", "organizations", "consumers" or a tenant ID (a GUID, shown as "Directory (tenant) ID" in the Azure portal).');
  }
  return {
    id: 'microsoft',
    name: 'Microsoft',
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    scopes: ['openid', 'email', 'profile', ...(options.scopes ?? [])],
    issuer: `https://login.microsoftonline.com/${tenant}/v2.0`,
    // Multi-tenant tokens are issued by the user's own tenant.
    issuerCheck: (iss, claims) =>
      typeof claims.tid === 'string' && /^[0-9a-f-]{36}$/.test(claims.tid) && iss === `https://login.microsoftonline.com/${claims.tid}/v2.0` && (multi || claims.tid === tenant),
    oidc: true,
    ...(options.authorizationParams ? { authorizationParams: options.authorizationParams } : {}),
    profile: async ({ claims }) => {
      const profile = claimsProfile(claims);
      // Microsoft does not promise the email claim is verified.
      profile.emailVerified = false;
      const email = str(claims?.email) ?? str(claims?.preferred_username);
      if (email && email.includes('@')) profile.email = email;
      return profile;
    },
  };
}

/**
 * Sign in with GitHub (OAuth). The profile comes from GitHub's API, with the
 * primary verified email.
 *
 * @param options Your OAuth app's client id and secret, and extra scopes.
 */
export function github(options: Credentials): Provider {
  return {
    id: 'github',
    name: 'GitHub',
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    scopes: ['read:user', 'user:email', ...(options.scopes ?? [])],
    authorizationEndpoint: 'https://github.com/login/oauth/authorize',
    tokenEndpoint: 'https://github.com/login/oauth/access_token',
    oidc: false,
    ...(options.authorizationParams ? { authorizationParams: options.authorizationParams } : {}),
    async profile({ tokens, fetch }) {
      if (!tokens.access_token) throw new Error('GitHub returned no access token.');
      const headers = { authorization: `Bearer ${tokens.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'pexis-auth' };
      const userRes = await fetch('https://api.github.com/user', { headers });
      if (!userRes.ok) throw new Error(`GitHub user lookup failed (${userRes.status}).`);
      const user = (await userRes.json()) as { id?: number; name?: string; login?: string; avatar_url?: string };
      if (typeof user.id !== 'number') throw new Error('GitHub returned no user ID.');
      const profile: Profile = { subject: String(user.id), emailVerified: false };
      const name = str(user.name) ?? str(user.login);
      if (name) profile.name = name;
      if (str(user.avatar_url)?.startsWith('https://')) profile.picture = user.avatar_url!;
      const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
      if (emailsRes.ok) {
        const emails = (await emailsRes.json()) as { email: string; primary: boolean; verified: boolean }[];
        const primary = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) : undefined;
        if (primary) {
          profile.email = primary.email;
          profile.emailVerified = true;
        }
      }
      return profile;
    },
  };
}

/** What apple() takes, from the Apple Developer account. */
export interface AppleOptions {
  /** The Services ID. */
  clientId: string;
  /** Your Apple Developer team id. */
  teamId: string;
  /** The id of the Sign in with Apple key. */
  keyId: string;
  /** The .p8 private key, as PEM text. Read it from a secret, never commit it. */
  privateKey: string;
}

/**
 * Sign in with Apple (OpenID Connect). The client secret is a short-lived
 * token signed with your key, made for you. Apple posts the callback as a
 * form, which Pexis lets past CSRF from appleid.apple.com only.
 *
 * @param options Your Services ID, team id, key id and private key.
 */
export function apple(options: AppleOptions): Provider {
  let cached: { secret: string; until: number } | undefined;
  return {
    id: 'apple',
    name: 'Apple',
    clientId: options.clientId,
    // Apple's client secret is a short-lived ES256 token signed with your key.
    clientSecret: async () => {
      const now = Math.floor(Date.now() / 1000);
      if (cached && cached.until > now + 60) return cached.secret;
      const until = now + 30 * 60;
      const secret = await signEs256(
        { kid: options.keyId },
        { iss: options.teamId, iat: now, exp: until, aud: 'https://appleid.apple.com', sub: options.clientId },
        options.privateKey,
      );
      cached = { secret, until };
      return secret;
    },
    scopes: ['name', 'email'],
    issuer: 'https://appleid.apple.com',
    authorizationEndpoint: 'https://appleid.apple.com/auth/authorize',
    tokenEndpoint: 'https://appleid.apple.com/auth/token',
    jwksUri: 'https://appleid.apple.com/auth/keys',
    oidc: true,
    // Apple only returns name and email to a form-posted callback.
    responseMode: 'form_post',
    async profile({ claims, form }) {
      const profile = claimsProfile(claims);
      // Apple sends the name once, on first sign-in, as untrusted form data.
      try {
        const user = form?.user ? (JSON.parse(form.user) as { name?: { firstName?: string; lastName?: string } }) : undefined;
        const name = [user?.name?.firstName, user?.name?.lastName].filter((p) => typeof p === 'string' && p).join(' ').slice(0, 200);
        if (name) profile.name = name;
      } catch {
        // Ignore a malformed name; the ID token is what counts.
      }
      return profile;
    },
  };
}

/** What oidc() takes. */
export interface OidcOptions extends Credentials {
  /** The provider's id, in sign-in URLs: lowercase letters, digits and hyphens. */
  id: string;
  /** Shown on the sign-in button: "Continue with <name>". */
  name: string;
  /** The issuer URL; its endpoints are read from /.well-known/openid-configuration. */
  issuer: string;
  /** Default ["openid", "email", "profile"]. */
  scopes?: string[];
}

/**
 * Any OpenID Connect provider: Okta, Auth0, Keycloak, Entra ID, Cognito, GitLab and others.
 *
 * @param options Its id, name, issuer, and your client id and secret.
 * @example
 * ```ts
 * oidc({ id: 'okta', name: 'Okta', issuer: 'https://dev-123.okta.com', clientId: '...', clientSecret: process.env.OKTA_SECRET! })
 * ```
 */
export function oidc(options: OidcOptions): Provider {
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(options.id)) throw new Error('oidc(): id must be lowercase letters, digits and hyphens.');
  return {
    id: options.id,
    name: options.name,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    scopes: options.scopes ?? ['openid', 'email', 'profile'],
    // Kept exactly as given: some issuers end in "/" (Auth0), and the ID
    // token's iss claim must match it character for character.
    issuer: options.issuer,
    oidc: true,
    ...(options.authorizationParams ? { authorizationParams: options.authorizationParams } : {}),
    profile: async ({ claims }) => claimsProfile(claims),
  };
}
