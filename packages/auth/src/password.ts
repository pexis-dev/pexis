// Password hashes: scrypt, stored as "scrypt$N$r$p$<salt hex>$<hash hex>", the
// form many apps already use (CloseIQ's included), so accounts can move to
// Pexis without anyone resetting a password. node:crypto has scrypt on Node,
// Bun and Workers (nodejs_compat); it is loaded only when a password is used,
// so apps that sign in with providers alone never need it.

/** The cost new hashes use. 2^15 × 8 × 128 bytes is 32 MiB of memory per hash. */
export const PASSWORD_COST = { N: 2 ** 15, r: 8, p: 1 } as const;
const KEY_LENGTH = 32;
// What a stored hash may ask for, so a planted or corrupt row cannot make a
// sign-in use gigabytes of memory or minutes of time.
const LIMITS = { minN: 2 ** 10, maxN: 2 ** 20, maxR: 32, maxP: 16 };
const FORMAT = /^scrypt\$(\d+)\$(\d+)\$(\d+)\$([0-9a-f]{16,128})\$([0-9a-f]{32,256})$/;

/** The shortest new password accepted. Long passphrases beat composition rules (NIST SP 800-63B). */
export const MIN_PASSWORD_LENGTH = 12;
/** The longest password accepted, so hashing stays cheap for the server. */
export const MAX_PASSWORD_LENGTH = 256;

interface NodeCrypto {
  scrypt(password: string, salt: Uint8Array, keylen: number, options: { N: number; r: number; p: number; maxmem: number }, done: (error: Error | null, key: Uint8Array) => void): void;
  timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean;
}

// Found without importing anything host-specific, as the core finds its
// context storage: Node, Bun and Workers (nodejs_compat) all provide it.
async function nodeCrypto() {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const c = proc?.getBuiltinModule?.('node:crypto') as NodeCrypto | undefined;
  if (!c) throw new Error('Password sign-in needs node:crypto: Node, Bun, or Cloudflare Workers with the nodejs_compat flag.');
  return {
    scrypt: (password: string, salt: Uint8Array, keylen: number, options: { N: number; r: number; p: number; maxmem: number }) =>
      // NFKC, so the same password typed on different keyboards hashes the same.
      new Promise<Uint8Array>((resolve, reject) => c.scrypt(password.normalize('NFKC'), salt, keylen, options, (error, key) => (error ? reject(error) : resolve(key)))),
    timingSafeEqual: (a: Uint8Array, b: Uint8Array) => c.timingSafeEqual(a, b),
  };
}

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
const maxmem = (N: number, r: number) => 128 * N * r * 2;

/**
 * Why a new password is refused, or null when it is acceptable: too short,
 * too long, or the same as the email address.
 *
 * @param password The new password.
 * @param email The account's email, which the password must not be.
 */
export function passwordProblem(password: string, email = ''): string | null {
  const length = [...password].length;
  if (length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters. A few unrelated words make a strong password.`;
  if (length > MAX_PASSWORD_LENGTH) return `Use at most ${MAX_PASSWORD_LENGTH} characters.`;
  if (email && password.trim().toLowerCase() === email.trim().toLowerCase()) return 'Your password cannot be your email address.';
  return null;
}

/**
 * A password's scrypt hash, with a new random salt, in the
 * `scrypt$N$r$p$salt$hash` form.
 *
 * @category plugins
 * @param password The password, as typed.
 */
export async function hashPassword(password: string): Promise<string> {
  const { scrypt } = await nodeCrypto();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const { N, r, p } = PASSWORD_COST;
  const key = await scrypt(password, salt, KEY_LENGTH, { N, r, p, maxmem: maxmem(N, r) });
  return `scrypt$${N}$${r}$${p}$${hex(salt)}$${hex(key)}`;
}

/**
 * Whether a password matches a stored hash, compared in constant time.
 * `rehash` is true when the hash used a lower cost than new ones do, so the
 * caller can store a fresh hash now that it has the password.
 *
 * @category plugins
 * @param password The password, as typed.
 * @param stored A hash from hashPassword(), or another `scrypt$N$r$p$salt$hash` with a 32-byte key.
 */
export async function verifyPassword(password: string, stored: string): Promise<{ ok: boolean; rehash: boolean }> {
  const m = FORMAT.exec(stored);
  if (!m) return { ok: false, rehash: false };
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (N < LIMITS.minN || N > LIMITS.maxN || (N & (N - 1)) !== 0 || r < 1 || r > LIMITS.maxR || p < 1 || p > LIMITS.maxP) return { ok: false, rehash: false };
  const expected = fromHex(m[5]!);
  const { scrypt, timingSafeEqual } = await nodeCrypto();
  const key = await scrypt(password, fromHex(m[4]!), expected.length, { N, r, p, maxmem: maxmem(N, r) });
  const ok = timingSafeEqual(key, expected);
  return { ok, rehash: ok && (N < PASSWORD_COST.N || r < PASSWORD_COST.r || expected.length < KEY_LENGTH) };
}

// A hash of nothing in particular, checked when no account matches, so a
// wrong email takes as long as a wrong password and the timing gives
// nothing away.
let decoy: Promise<string> | undefined;
/** Spends the same time as checking a real password. */
export async function verifyDecoy(password: string): Promise<void> {
  decoy ??= hashPassword('decoy password that matches nothing');
  await verifyPassword(password, await decoy);
}
