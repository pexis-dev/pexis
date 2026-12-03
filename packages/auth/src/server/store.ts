// Storage for the OAuth server: grants (a person allowed a client), and the
// codes and tokens issued under them, kept only as SHA-256 hashes.
//
// Two operations must be atomic even with several servers on one database:
// using a code, and using a refresh token. Each succeeds for exactly one
// caller; every other caller learns it was already used, which means the
// secret was copied, so the grant is revoked.

/**
 * A person allowed a client to act for them.
 *
 * @experimental
 */
export interface OAuthGrant {
  /** The grant's id. */
  id: string;
  /** The person who allowed it. */
  userId: string;
  /** The client's metadata URL. */
  clientId: string;
  /** What the client calls itself, as it said at consent. Untrusted text. */
  clientName: string;
  /** Where the code was sent, shown on the connected-apps page. */
  redirectHost: string;
  /** What the person allowed: "actions:read", and "actions:write" for changes. */
  scopes: string[];
  /** When the person allowed it, in ms since the epoch. */
  createdAt: number;
  /** The grant ends then, however often it is refreshed. */
  expiresAt: number;
  /** When a token from it was last used, or null. */
  lastUsedAt: number | null;
  /** When the person or the server revoked it, or null. */
  revokedAt: number | null;
}

/**
 * What a code was issued for, checked again at the token endpoint.
 *
 * @experimental
 */
export interface CodeDetails {
  /** The redirect URI the code was sent to; the token request must name the same one. */
  redirectUri: string;
  /** The PKCE challenge the token request's verifier must match. */
  codeChallenge: string;
  /** The resource (the MCP endpoint's URL) the token is for. */
  resource: string;
}

/**
 * Which kind of secret: an authorization code, an access token or a refresh token.
 *
 * @experimental
 */
export type SecretKind = 'code' | 'access' | 'refresh';

/**
 * A code or token as stored: only its hash, never the secret itself.
 *
 * @experimental
 */
export interface StoredSecret {
  /** The secret's SHA-256 hash, as hex. */
  hash: string;
  /** The grant it belongs to. */
  grantId: string;
  /** What kind of secret it is. */
  kind: SecretKind;
  /** It may be used until then. */
  expiresAt: number;
  /** When a code or refresh token was used, or null; each is used once. */
  usedAt: number | null;
  /** For codes. */
  details?: CodeDetails;
}

/**
 * The result of using a code or refresh token.
 *
 * @experimental
 */
export type Use = { ok: true; secret: StoredSecret } | { ok: false; reason: 'unknown' | 'expired' } | { ok: false; reason: 'reused'; grantId: string };

/**
 * Where the OAuth server keeps grants, codes and tokens. memoryOAuthStore()
 * is for one server; oauthStore(db) from @pexis/data shares them.
 *
 * @experimental
 */
export interface OAuthStore {
  /** A new grant and its code, at consent. */
  createGrant(grant: OAuthGrant, code: StoredSecret): Promise<void>;
  /** The grant with this id, or undefined. */
  getGrant(id: string): Promise<OAuthGrant | undefined>;
  /** Uses a code or refresh token once. Atomic: of two callers, one gets ok. */
  use(hash: string, kind: 'code' | 'refresh', now: number): Promise<Use>;
  /** Marks a code as used without issuing anything, after a wrong code_verifier. */
  burn(hash: string, now: number): Promise<void>;
  /** New access and refresh tokens for a grant. */
  issue(secrets: StoredSecret[]): Promise<void>;
  /** Any code or token by hash, used or not, for revocation. */
  lookup(hash: string): Promise<StoredSecret | undefined>;
  /** An access token, if it exists and has not expired; its grant must still be checked. */
  access(hash: string, now: number): Promise<StoredSecret | undefined>;
  /** Ends a grant and deletes its tokens. Codes stay, so a reused code is still recognized. */
  revoke(grantId: string, now: number): Promise<void>;
  /** Records when the grant was last used, at most once a minute. */
  touch(grantId: string, now: number): Promise<void>;
  /** A person's live grants, newest first, for the connected-apps page. */
  grantsOf(userId: string, now: number): Promise<OAuthGrant[]>;
  /** Live grants, newest first, for the admin. */
  recent(limit: number, now: number): Promise<OAuthGrant[]>;
}

/**
 * The secret a client holds, as stored: hex SHA-256.
 *
 * @experimental
 * @param secret The code or token.
 */
export async function hashSecret(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * A new secret: 256 random bits, base64url.
 *
 * @experimental
 */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const live = (g: OAuthGrant, now: number) => g.revokedAt === null && g.expiresAt > now;

/**
 * Keeps grants in memory: for development and single-server sites. Single
 * use is per process, so with several servers use oauthStore(db) from
 * @pexis/data.
 *
 * @experimental
 * @param options How many grants to keep at most.
 */
export function memoryOAuthStore(options: {
  /**
   * The most grants kept.
   *
   * @default 10000
   */
  maxGrants?: number;
} = {}): OAuthStore {
  const maxGrants = options.maxGrants ?? 10_000;
  const grants = new Map<string, OAuthGrant>();
  const secrets = new Map<string, StoredSecret>();
  const sweep = (now: number) => {
    for (const [id, g] of grants) {
      if (g.expiresAt <= now || (g.revokedAt !== null && now - g.revokedAt > g.expiresAt - g.createdAt)) {
        grants.delete(id);
        for (const [hash, s] of secrets) if (s.grantId === id) secrets.delete(hash);
      }
    }
    // Oldest first, when full.
    while (grants.size > maxGrants) {
      const [oldest] = grants.keys();
      grants.delete(oldest!);
      for (const [hash, s] of secrets) if (s.grantId === oldest) secrets.delete(hash);
    }
  };
  return {
    async createGrant(grant, code) {
      sweep(grant.createdAt);
      grants.set(grant.id, { ...grant, scopes: [...grant.scopes] });
      secrets.set(code.hash, { ...code });
    },
    async getGrant(id) {
      const g = grants.get(id);
      return g ? { ...g, scopes: [...g.scopes] } : undefined;
    },
    async use(hash, kind, now) {
      const s = secrets.get(hash);
      if (!s || s.kind !== kind) return { ok: false, reason: 'unknown' };
      // No await between the check and the write, so this is atomic in one process.
      if (s.usedAt !== null) return { ok: false, reason: 'reused', grantId: s.grantId };
      if (s.expiresAt <= now) return { ok: false, reason: 'expired' };
      s.usedAt = now;
      return { ok: true, secret: { ...s } };
    },
    async burn(hash, now) {
      const s = secrets.get(hash);
      if (s && s.usedAt === null) s.usedAt = now;
    },
    async issue(list) {
      for (const s of list) secrets.set(s.hash, { ...s });
    },
    async lookup(hash) {
      const s = secrets.get(hash);
      return s ? { ...s } : undefined;
    },
    async access(hash, now) {
      const s = secrets.get(hash);
      return s && s.kind === 'access' && s.expiresAt > now ? { ...s } : undefined;
    },
    async revoke(grantId, now) {
      const g = grants.get(grantId);
      if (g && g.revokedAt === null) g.revokedAt = now;
      for (const [hash, s] of secrets) if (s.grantId === grantId && s.kind !== 'code') secrets.delete(hash);
    },
    async touch(grantId, now) {
      const g = grants.get(grantId);
      if (g && (g.lastUsedAt === null || now - g.lastUsedAt >= 60_000)) g.lastUsedAt = now;
    },
    async grantsOf(userId, now) {
      return [...grants.values()].filter((g) => g.userId === userId && live(g, now)).sort((a, b) => b.createdAt - a.createdAt).map((g) => ({ ...g, scopes: [...g.scopes] }));
    },
    async recent(limit, now) {
      return [...grants.values()].filter((g) => live(g, now)).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit).map((g) => ({ ...g, scopes: [...g.scopes] }));
    },
  };
}
