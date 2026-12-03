// JSON Web Token verification and signing on WebCrypto, for OpenID Connect.
// Deliberately narrow: RS256 and ES256 only. Never "none", never HMAC, and
// the key's algorithm must match the token's.

/**
 * A JWT's claims: the registered ones typed, any others as unknown.
 *
 * @category plugins
 */
export type Claims = Record<string, unknown> & {
  iss?: string;
  sub?: string;
  aud?: string | string[];
  azp?: string;
  exp?: number;
  iat?: number;
  nbf?: number;
  nonce?: string;
};

export interface JoseHeader {
  alg: string;
  kid?: string;
  typ?: string;
}

/**
 * A public key in JSON Web Key form, as providers publish them.
 *
 * @category plugins
 */
export interface Jwk {
  /** The key type: "RSA" or "EC". */
  kty: string;
  /** The key's id, which tokens name in their header. */
  kid?: string;
  /** The algorithm the key is for, such as "RS256". */
  alg?: string;
  /** What the key is for: "sig" for signatures. */
  use?: string;
  /** An RSA key's modulus. */
  n?: string;
  /** An RSA key's exponent. */
  e?: string;
  /** An EC key's curve, such as "P-256". */
  crv?: string;
  /** An EC key's x coordinate. */
  x?: string;
  /** An EC key's y coordinate. */
  y?: string;
}

const ALGORITHMS = {
  RS256: { import: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verify: { name: 'RSASSA-PKCS1-v1_5' }, kty: 'RSA' },
  ES256: { import: { name: 'ECDSA', namedCurve: 'P-256' }, verify: { name: 'ECDSA', hash: 'SHA-256' }, kty: 'EC' },
} as const;
type Alg = keyof typeof ALGORITHMS;

/**
 * A token that failed verification, or keys that could not be read. The
 * message says why, never the token.
 *
 * @category plugins
 */
export class JwtError extends Error {}

/**
 * Base64url without padding, as JWTs and PKCE use.
 *
 * @category plugins
 * @param bytes Bytes, or text encoded as UTF-8.
 */
export function base64urlEncode(bytes: Uint8Array | string): string {
  const data = typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes;
  let binary = '';
  for (const b of data) binary += String.fromCharCode(b);
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function base64urlDecode(text: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new JwtError('Invalid base64url.');
  const padded = text.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function parseJson<T>(bytes: Uint8Array): T {
  try {
    const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error();
    return value as T;
  } catch {
    throw new JwtError('A token part is not a JSON object.');
  }
}

/**
 * Splits a JWT into its header, claims and signature without verifying it.
 * Never trust the claims from this alone; use verifyJwt(). Throws JwtError
 * for a malformed token.
 *
 * @category plugins
 * @param token A compact JWT.
 */
export function decodeJwt(token: string): { header: JoseHeader; claims: Claims; signingInput: string; signature: Uint8Array<ArrayBuffer> } {
  if (typeof token !== 'string' || token.length > 16_384) throw new JwtError('Token missing or too large.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('A token has three parts.');
  const [h, p, s] = parts as [string, string, string];
  return { header: parseJson<JoseHeader>(base64urlDecode(h)), claims: parseJson<Claims>(base64urlDecode(p)), signingInput: `${h}.${p}`, signature: base64urlDecode(s) };
}

/**
 * Fetches and caches a provider's signing keys, fetching again when a token
 * names a key it has not seen (at most once a minute).
 *
 * @category plugins
 */
export class KeySet {
  private keys = new Map<string, Jwk>();
  private fetchedAt = 0;
  private readonly url: string;
  private readonly fetch: typeof fetch;

  /** A key set read from a provider's JWKS URL, with an optional fetch for tests. */
  constructor(url: string, fetcher: typeof fetch = fetch) {
    this.url = url;
    this.fetch = fetcher;
  }

  private loading: Promise<void> | null = null;

  // Concurrent callers share one request for the key set.
  private load(): Promise<void> {
    this.loading ??= this.fetchKeys().finally(() => (this.loading = null));
    return this.loading;
  }

  private async fetchKeys(): Promise<void> {
    const res = await this.fetch(this.url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new JwtError(`Could not fetch signing keys (${res.status}).`);
    const body = (await res.json()) as { keys?: Jwk[] };
    if (!Array.isArray(body.keys)) throw new JwtError('The key set has no keys.');
    this.keys = new Map(body.keys.filter((k) => typeof k.kid === 'string').map((k) => [k.kid!, k]));
    this.fetchedAt = Date.now();
  }

  /** The key with this id, fetching the key set again if it is not known yet. Throws JwtError when there is none. */
  async get(kid: string): Promise<Jwk> {
    if (Date.now() - this.fetchedAt > 3_600_000) await this.load();
    let key = this.keys.get(kid);
    // Keys rotate: refetch once for an unknown key id, at most once a minute.
    // Measured after any load above, so a key set fetched just now is not fetched again.
    if (!key && Date.now() - this.fetchedAt > 60_000) {
      await this.load();
      key = this.keys.get(kid);
    }
    if (!key) throw new JwtError('The token was signed with an unknown key.');
    return key;
  }
}

export interface Expectations {
  /** Exact issuer, or a check for providers whose issuer varies (Microsoft). */
  issuer: string | string[] | ((iss: string, claims: Claims) => boolean);
  audience: string;
  nonce?: string;
  /** Allowed clock difference. Default 60 seconds. */
  skewSeconds?: number;
  now?: number;
}

/**
 * Verifies a JWT's signature (RS256 or ES256), issuer, audience, expiry and
 * nonce, and returns its claims. Throws JwtError when anything is wrong.
 *
 * @category plugins
 * @param token A compact JWT.
 * @param keys Where to find the signing key by id, such as a KeySet.
 * @param expect The issuer, audience and nonce the token must have.
 */
export async function verifyJwt(token: string, keys: {
  /** The key with this id. */
  get(kid: string): Promise<Jwk>;
}, expect: Expectations): Promise<Claims> {
  const { header, claims, signingInput, signature } = decodeJwt(token);
  if (!(header.alg in ALGORITHMS)) throw new JwtError(`Algorithm "${String(header.alg)}" is not accepted.`);
  if (typeof header.kid !== 'string') throw new JwtError('The token names no key.');
  const alg = header.alg as Alg;
  const jwk = await keys.get(header.kid);
  if (jwk.kty !== ALGORITHMS[alg].kty) throw new JwtError('The key does not match the token algorithm.');
  if (jwk.alg && jwk.alg !== alg) throw new JwtError('The key is for a different algorithm.');
  if (jwk.use && jwk.use !== 'sig') throw new JwtError('The key is not a signing key.');

  const key = await crypto.subtle.importKey('jwk', { ...jwk, ext: true } as JsonWebKey, ALGORITHMS[alg].import, false, ['verify']);
  const ok = await crypto.subtle.verify(ALGORITHMS[alg].verify, key, signature, new TextEncoder().encode(signingInput));
  if (!ok) throw new JwtError('The token signature is not valid.');

  const now = Math.floor((expect.now ?? Date.now()) / 1000);
  const skew = expect.skewSeconds ?? 60;
  const iss = claims.iss;
  const issuerOk =
    typeof iss === 'string' &&
    (typeof expect.issuer === 'function' ? expect.issuer(iss, claims) : Array.isArray(expect.issuer) ? expect.issuer.includes(iss) : iss === expect.issuer);
  if (!issuerOk) throw new JwtError('The token comes from the wrong issuer.');
  const aud = claims.aud;
  const audiences = typeof aud === 'string' ? [aud] : Array.isArray(aud) ? aud : [];
  if (!audiences.includes(expect.audience)) throw new JwtError('The token is for a different application.');
  if (audiences.length > 1 && claims.azp !== expect.audience) throw new JwtError('The token has several audiences and is not authorized for this application.');
  if (typeof claims.exp !== 'number' || claims.exp + skew < now) throw new JwtError('The token has expired.');
  if (typeof claims.iat === 'number' && claims.iat - skew > now) throw new JwtError('The token was issued in the future.');
  if (typeof claims.nbf === 'number' && claims.nbf - skew > now) throw new JwtError('The token is not valid yet.');
  if (expect.nonce !== undefined && claims.nonce !== expect.nonce) throw new JwtError('The token nonce does not match.');
  if (typeof claims.sub !== 'string' || !claims.sub) throw new JwtError('The token has no subject.');
  return claims;
}

/**
 * Signs an ES256 token with a PKCS#8 PEM private key, for Apple's client secret.
 *
 * @category plugins
 * @param header The JOSE header; `alg` is set to ES256.
 * @param claims The claims.
 * @param pem The private key, as PEM text.
 */
export async function signEs256(header: Record<string, unknown>, claims: Record<string, unknown>, pem: string): Promise<string> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const input = `${base64urlEncode(JSON.stringify({ ...header, alg: 'ES256' }))}.${base64urlEncode(JSON.stringify(claims))}`;
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(input));
  return `${input}.${base64urlEncode(new Uint8Array(signature))}`;
}
