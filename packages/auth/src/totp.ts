// Two-factor codes from authenticator apps (TOTP, RFC 6238), and the
// encryption that keeps each person's TOTP secret unreadable in the database.
// Web Crypto only, so this runs on every host.
//
// TOTP uses HMAC-SHA1 because that is what authenticator apps implement; its
// security here rests on the HMAC, not on SHA-1's collision resistance.

const STEP_SECONDS = 30;
const DIGITS = 6;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Encodes bytes as base32 without padding, as authenticator apps expect. */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
  return out;
}

/** Decodes base32, ignoring spaces and case. Throws on other characters. */
export function base32Decode(text: string): Uint8Array<ArrayBuffer> {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  const out: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index === -1) throw new Error('Not base32.');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** A new TOTP secret: 20 random bytes (160 bits, as RFC 4226 recommends), base32. */
export function newTotpSecret(): string {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

/** The six-digit code for one 30-second step. */
export async function totpCode(secret: string, step: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setBigUint64(0, BigInt(step));
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, counter));
  const offset = mac[mac.length - 1]! & 0x0f;
  const binary = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(binary % 10 ** DIGITS).padStart(DIGITS, '0');
}

/** The current 30-second step. */
export function currentStep(now = Date.now()): number {
  return Math.floor(now / 1000 / STEP_SECONDS);
}

/**
 * The step a typed code matches, allowing one step either side for clock
 * drift, or null. A step at or before `lastUsedStep` never matches, so a code
 * seen once cannot be used again.
 */
export async function matchTotp(secret: string, code: string, lastUsedStep: number, now = Date.now()): Promise<number | null> {
  const typed = code.replace(/\s/g, '');
  if (!/^\d{6}$/.test(typed)) return null;
  const step = currentStep(now);
  let found: number | null = null;
  // Every candidate is computed and compared, so the time taken does not say which matched.
  for (const candidate of [step - 1, step, step + 1]) {
    const expected = await totpCode(secret, candidate);
    if (equalStrings(expected, typed) && candidate > lastUsedStep) found = candidate;
  }
  return found;
}

/** The otpauth:// link authenticator apps read, from a QR code or pasted. */
export function otpauthUrl(secret: string, issuer: string, account: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}

function equalStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// --- Secrets at rest ----------------------------------------------------------

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const fromB64url = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array([...atob(text.replaceAll('-', '+').replaceAll('_', '/'))].map((c) => c.charCodeAt(0)));

/**
 * The AES-256-GCM key for two-factor secrets, from the app's key: 32 random
 * bytes, base64 or base64url (`openssl rand -base64 32`). Throws on anything else.
 */
export async function secretKey(key: string): Promise<CryptoKey> {
  let raw: Uint8Array<ArrayBuffer>;
  try {
    raw = fromB64url(key.trim().replace(/=+$/, ''));
  } catch {
    raw = new Uint8Array();
  }
  if (raw.length !== 32) throw new Error('auth({ passwords: { twoFactor: { key } } }): the key must be 32 random bytes in base64. Make one with: openssl rand -base64 32');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/**
 * Encrypts a TOTP secret with AES-256-GCM and a fresh 96-bit nonce. The
 * account id is bound in as associated data, so a secret copied onto another
 * account does not decrypt.
 */
export async function sealSecret(key: CryptoKey, secret: string, accountId: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(accountId) }, key, new TextEncoder().encode(secret)));
  return `v1.${b64url(iv)}.${b64url(sealed)}`;
}

/** Decrypts what sealSecret() wrote. Throws when it was changed, or belongs to another account. */
export async function openSecret(key: CryptoKey, sealed: string, accountId: string): Promise<string> {
  const [version, iv, data] = sealed.split('.');
  if (version !== 'v1' || !iv || !data) throw new Error('Not a sealed secret.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(iv), additionalData: new TextEncoder().encode(accountId) }, key, fromB64url(data));
  return new TextDecoder().decode(plain);
}

/** One-time recovery codes: ten of them, each 10 random base32 characters shown as xxxxx-xxxxx. */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: 10 }, () => {
    const code = base32Encode(crypto.getRandomValues(new Uint8Array(7))).slice(0, 10).toLowerCase();
    return `${code.slice(0, 5)}-${code.slice(5)}`;
  });
}

/** How a recovery code is stored and compared: SHA-256 of its normalized form, as hex. */
export async function recoveryCodeHash(code: string): Promise<string> {
  const normalized = code.replace(/[\s-]/g, '').toLowerCase();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}
