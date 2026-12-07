// Fixed-window rate limiting, keyed by client address.
//
// The client address comes from the adapter (the socket, or a proxy header the
// adapter was told to trust), never from a request header the app reads
// itself, so a client cannot claim to be someone else. Requests with no
// address (an adapter that cannot know it) share one count, so a limit still
// holds rather than failing open. The app's own requests through api.fetch
// (a plugin calling the site, a background job) are the exception: without an
// address they are not counted, since a request or job that was itself
// limited started them.

import { peekContext } from './context.js';
import type { Context } from './types.js';

/** Set on the context of the app's own requests, made through api.fetch. Registered, so two copies of the core agree. */
export const INTERNAL_REQUEST = Symbol.for('pexis.internal-request');

/** Whether a request is the app's own, made through api.fetch. */
export function isInternalRequest(ctx: Context | undefined): boolean {
  return ctx !== undefined && (ctx as unknown as Record<symbol, unknown>)[INTERNAL_REQUEST] === true;
}

/** The count requests without a client address share. */
const NO_ADDRESS = 'no-address';
//
// The default store keeps counts in memory, per process. Several processes or
// servers each count separately; pass a shared store to count across them.

/**
 * Where rate-limit counts are kept. The default is in memory, per process;
 * a shared store (such as `rateLimitStore(db)` from @pexis/data) counts across servers.
 *
 * @category plugins
 */
export interface RateLimitStore {
  /** Counts one hit on key in the current window and returns the count and when the window ends (ms since epoch). */
  hit(key: string, windowMs: number): Promise<{ count: number; resetAt: number }>;
  /** The current window's count without adding to it, or null if there is none. */
  get(key: string): Promise<{ count: number; resetAt: number } | null>;
}

/**
 * How many hits a client may make in a window.
 *
 * @category plugins
 */
export interface RateLimitRule {
  /** Most hits allowed per window. */
  limit: number;
  /** Window length, in seconds. */
  windowSeconds: number;
}

/**
 * Whether a hit is within the limit.
 *
 * @category plugins
 */
export interface RateLimitDecision {
  /** True when the client is within the limit. */
  allowed: boolean;
  /** Seconds until the window resets, for the Retry-After header. */
  retryAfter: number;
}

/**
 * Counts hits per client and says whether each is within the limit.
 *
 * @category plugins
 */
export interface RateLimiter {
  /**
   * Counts a hit for this client and says whether it is within the limit.
   * Without an address, the hit is counted with every other request that has
   * none, except the app's own requests through api.fetch, which are allowed.
   */
  hit(clientAddress: string | undefined, scope?: string): Promise<RateLimitDecision>;
  /** Whether this client is already over the limit, without counting a hit. */
  check(clientAddress: string | undefined, scope?: string): Promise<RateLimitDecision>;
}

/**
 * In-memory counts with a cap on how many clients are tracked, so a flood of
 * distinct addresses cannot exhaust memory. When full, expired entries are
 * dropped first, then the ones with the fewest hits: a flood of new
 * addresses then pushes out clients who barely called, never the one close
 * to its limit, whose count would otherwise reset.
 *
 * @category plugins
 * @param options How many clients to track at most.
 */
export function memoryRateStore(options: {
  /**
   * The most clients tracked at once.
   *
   * @default 100000
   */
  maxKeys?: number;
} = {}): RateLimitStore {
  const maxKeys = options.maxKeys ?? 100_000;
  const entries = new Map<string, { count: number; resetAt: number }>();
  return {
    async hit(key, windowMs) {
      const now = Date.now();
      let entry = entries.get(key);
      if (!entry || entry.resetAt <= now) {
        if (entry) entries.delete(key);
        if (entries.size >= maxKeys) {
          for (const [k, e] of entries) if (e.resetAt <= now) entries.delete(k);
          // In one go, down to nine tenths, so a flood sorts once per many
          // new clients rather than on every request.
          if (entries.size >= maxKeys) {
            const quietest = [...entries].sort((a, b) => a[1].count - b[1].count);
            for (const [k] of quietest.slice(0, entries.size - Math.floor(maxKeys * 0.9))) entries.delete(k);
          }
        }
        entry = { count: 0, resetAt: now + windowMs };
        entries.set(key, entry);
      }
      entry.count += 1;
      return { count: entry.count, resetAt: entry.resetAt };
    },
    async get(key) {
      const entry = entries.get(key);
      return entry && entry.resetAt > Date.now() ? { ...entry } : null;
    },
  };
}

/**
 * The part of an address that identifies one client. IPv6 clients usually
 * hold a whole /64 and can switch addresses inside it at will, so they are
 * counted by that prefix.
 *
 * @category plugins
 * @param address An IPv4 or IPv6 address.
 */
export function clientKey(address: string): string {
  const plain = address.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(plain);
  if (mapped) return mapped[1]!;
  if (!plain.includes(':')) return plain;
  const [head = '', tail = ''] = plain.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = plain.includes('::') ? [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups
    .slice(0, 4)
    .map((g) => (g.replace(/^0+/, '') || '0'))
    .join(':')}::/64`;
}

/**
 * The client's address behind a known number of proxies. Each proxy appends
 * the address it received the request from to X-Forwarded-For, so with N
 * trusted proxies the client is the Nth entry from the right, counting the
 * socket's address. Entries further left were written by the client and can
 * be forged, so they are never used.
 *
 * @category plugins
 * @param socketAddress The address the connection came from.
 * @param forwardedFor The X-Forwarded-For header, if any.
 * @param trustedProxies How many proxies in front of the server append to it.
 */
export function forwardedClient(socketAddress: string | undefined, forwardedFor: string | null, trustedProxies: number): string | undefined {
  if (!socketAddress || trustedProxies <= 0) return socketAddress;
  const chain = [
    ...(forwardedFor ?? '')
      .split(',')
      .map((a) => a.trim())
      .filter(Boolean),
    socketAddress,
  ];
  // Fewer entries than proxies means the request skipped a proxy; use the
  // furthest address we have rather than guess.
  return chain[Math.max(0, chain.length - 1 - trustedProxies)];
}

/**
 * A rate limiter for one rule, counting by client address (IPv6 by /64).
 * Throws when the rule's numbers are not positive.
 *
 * @category plugins
 * @param rule How many hits per window.
 * @param store Where counts are kept. Default: in memory, per process.
 */
export function rateLimiter(rule: RateLimitRule, store: RateLimitStore = memoryRateStore()): RateLimiter {
  if (!(rule.limit > 0) || !(rule.windowSeconds > 0)) throw new Error('rateLimiter: limit and windowSeconds must be positive.');
  const windowMs = rule.windowSeconds * 1000;
  const decide = (count: number, resetAt: number): RateLimitDecision => ({
    allowed: count <= rule.limit,
    retryAfter: Math.max(1, Math.ceil((resetAt - Date.now()) / 1000)),
  });
  // null: the app's own request, not counted.
  const keyOf = (clientAddress: string | undefined): string | null =>
    clientAddress ? clientKey(clientAddress) : isInternalRequest(peekContext()) ? null : NO_ADDRESS;
  return {
    async hit(clientAddress, scope = '') {
      const key = keyOf(clientAddress);
      if (key === null) return { allowed: true, retryAfter: 0 };
      const { count, resetAt } = await store.hit(`${scope}|${key}`, windowMs);
      return decide(count, resetAt);
    },
    async check(clientAddress, scope = '') {
      const key = keyOf(clientAddress);
      if (key === null) return { allowed: true, retryAfter: 0 };
      const entry = await store.get(`${scope}|${key}`);
      // At the limit already means the next attempt would be over it.
      return entry ? decide(entry.count + 1, entry.resetAt) : { allowed: true, retryAfter: 0 };
    },
  };
}
