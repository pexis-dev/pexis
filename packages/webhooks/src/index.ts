// Webhooks: signed calls from other services (Stripe, GitHub, anything that
// follows Standard Webhooks) reporting events.
//
// 1. The body is read raw, within the app's body limit, and the signature is
//    checked over exactly those bytes with the shared secret, in constant time
//    (crypto.subtle.verify). Schemes with a timestamp refuse deliveries more
//    than five minutes off, so a captured call cannot be sent again later.
// 2. The event id, and a SHA-256 of the body, are claimed in a store, so a
//    delivery seen before (a retry, or a replay inside the five minutes) is
//    answered without running again. The body counts because an id outside
//    the signature (GitHub's X-GitHub-Delivery) can be changed by whoever
//    replays it, and GitHub signs no timestamp, so its signed body would
//    otherwise run again under any new id. A handler that fails gives both
//    back, so the sender's retry runs it.
// 3. The app's handler runs with the full ctx. Webhooks are not actions:
//    they have no form, no agent tool and no person; the signature is their
//    only permission, so a webhook with no secret answers nothing.
//
// Browsers never send webhooks, so the core's cross-site check still applies
// to these paths: a POST from another site's page is refused before any of this.
// Bodies are never logged.

import { BodyError, definePlugin, readBodyText, type Context, type Plugin } from '@pexis/core';

declare const process: { env: Record<string, string | undefined> };

function production(): boolean {
  try {
    // Read from the environment: on Node and Bun this package is not bundled,
    // so a build's define never reaches it, and the built server sets NODE_ENV
    // to production when it is unset. Written out in full so a Workers build,
    // which bundles every package, can replace it.
    return process.env.NODE_ENV === 'production';
  } catch {
    return false;
  }
}

// --- Verifiers ------------------------------------------------------------------

/**
 * What a verifier found: a delivery whose signature holds, with the event id
 * used to refuse repeats (null when the scheme has none), or why it was refused.
 *
 * @experimental
 */
export type Verification = { ok: true; id: string | null } | { ok: false; reason: 'signature' | 'expired' };

/**
 * Checks a delivery's signature. Use stripe(), github() or standardWebhooks(),
 * or write one for another scheme.
 *
 * @experimental
 */
export interface Verifier {
  /** The scheme, for messages: "Stripe", "GitHub", "Standard Webhooks". */
  readonly scheme: string;
  /** False when no secret was given, so nothing can verify. */
  readonly configured: boolean;
  /**
   * Checks the request's signature over the raw body.
   *
   * @param request The request, for its headers.
   * @param body The raw body, as received.
   * @param now The time, in milliseconds since the epoch.
   */
  verify(request: Request, body: string, now: number): Promise<Verification>;
}

/** How far a signed timestamp may be from now. */
export const TOLERANCE_SECONDS = 300;

const encoder = new TextEncoder();

function secretsOf(secret: string | readonly string[] | undefined): string[] {
  return (typeof secret === 'string' ? [secret] : (secret ?? [])).filter((s) => typeof s === 'string' && s !== '');
}

function hexBytes(hex: string): Uint8Array | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

function base64Bytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return null;
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

async function hmacKey(secret: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', secret as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
}

/** Whether any signature matches under any key. subtle.verify compares in constant time. */
async function anyMatches(keys: readonly CryptoKey[], signatures: readonly Uint8Array[], data: string): Promise<boolean> {
  const bytes = encoder.encode(data);
  for (const key of keys) {
    for (const signature of signatures) {
      if (signature.byteLength === 32 && (await crypto.subtle.verify('HMAC', key, signature as Uint8Array<ArrayBuffer>, bytes))) return true;
    }
  }
  return false;
}

function withinTolerance(seconds: number, now: number): boolean {
  return Number.isSafeInteger(seconds) && Math.abs(now / 1000 - seconds) <= TOLERANCE_SECONDS;
}

function lazyKeys(secrets: readonly string[], toBytes: (secret: string) => Uint8Array | null): () => Promise<CryptoKey[]> {
  let keys: Promise<CryptoKey[]> | undefined;
  return () =>
    (keys ??= Promise.all(
      secrets.map((secret) => {
        const bytes = toBytes(secret);
        if (!bytes) throw new Error('A webhook secret is not in the form its service gives it.');
        return hmacKey(bytes);
      }),
    ));
}

/**
 * Verifies Stripe's `Stripe-Signature` header: an HMAC-SHA256 of the timestamp
 * and the body, refused when more than five minutes off. The event id is the
 * body's `id`, so Stripe's retries of one event run once.
 *
 * @experimental
 * @param secret The endpoint's signing secret (`whsec_…`), from an environment variable. Several during a rotation.
 * @example
 * ```ts
 * stripe(process.env.STRIPE_WEBHOOK_SECRET)
 * ```
 */
export function stripe(secret: string | readonly string[] | undefined): Verifier {
  const secrets = secretsOf(secret);
  // Stripe signs with the secret's text as it is, prefix included.
  const keys = lazyKeys(secrets, (s) => encoder.encode(s));
  return {
    scheme: 'Stripe',
    configured: secrets.length > 0,
    async verify(request, body, now) {
      const header = request.headers.get('stripe-signature') ?? '';
      let timestamp: number | null = null;
      const signatures: Uint8Array[] = [];
      for (const part of header.split(',')) {
        const [name, value = ''] = part.trim().split('=', 2) as [string, string?];
        if (name === 't' && /^\d{1,12}$/.test(value)) timestamp = Number(value);
        else if (name === 'v1') {
          const bytes = hexBytes(value);
          if (bytes) signatures.push(bytes);
        }
      }
      if (timestamp === null || signatures.length === 0) return { ok: false, reason: 'signature' };
      if (!(await anyMatches(await keys(), signatures, `${timestamp}.${body}`))) return { ok: false, reason: 'signature' };
      if (!withinTolerance(timestamp, now)) return { ok: false, reason: 'expired' };
      return { ok: true, id: eventId(body) };
    },
  };
}

function eventId(body: string): string | null {
  try {
    const id = (JSON.parse(body) as { id?: unknown }).id;
    return typeof id === 'string' && id !== '' ? id : null;
  } catch {
    return null;
  }
}

/**
 * Verifies GitHub's `X-Hub-Signature-256` header: an HMAC-SHA256 of the body.
 * GitHub signs neither a timestamp nor the delivery id (`X-GitHub-Delivery`),
 * so repeats are refused by the body as well as the id, and a delivery
 * without an id is refused.
 *
 * @experimental
 * @param secret The webhook's secret, from an environment variable. Several during a rotation.
 * @example
 * ```ts
 * github(process.env.GITHUB_WEBHOOK_SECRET)
 * ```
 */
export function github(secret: string | readonly string[] | undefined): Verifier {
  const secrets = secretsOf(secret);
  const keys = lazyKeys(secrets, (s) => encoder.encode(s));
  return {
    scheme: 'GitHub',
    configured: secrets.length > 0,
    async verify(request, body) {
      const header = request.headers.get('x-hub-signature-256') ?? '';
      const signature = header.startsWith('sha256=') ? hexBytes(header.slice(7)) : null;
      const id = request.headers.get('x-github-delivery') ?? '';
      if (!signature || id === '' || id.length > 200 || !(await anyMatches(await keys(), [signature], body))) return { ok: false, reason: 'signature' };
      return { ok: true, id };
    },
  };
}

/**
 * Verifies the Standard Webhooks scheme (standardwebhooks.com), used by
 * Svix, Resend, Clerk and others: `webhook-id`, `webhook-timestamp` and
 * `webhook-signature` headers, an HMAC-SHA256 of all three, refused when more
 * than five minutes off. The event id is `webhook-id`.
 *
 * @experimental
 * @param secret The endpoint's secret (`whsec_` and base64), from an environment variable. Several during a rotation.
 * @example
 * ```ts
 * standardWebhooks(process.env.RESEND_WEBHOOK_SECRET)
 * ```
 */
export function standardWebhooks(secret: string | readonly string[] | undefined): Verifier {
  const secrets = secretsOf(secret);
  const keys = lazyKeys(secrets, (s) => base64Bytes(s.startsWith('whsec_') ? s.slice(6) : s));
  return {
    scheme: 'Standard Webhooks',
    configured: secrets.length > 0,
    async verify(request, body, now) {
      const id = request.headers.get('webhook-id') ?? '';
      const timestamp = request.headers.get('webhook-timestamp') ?? '';
      const signatures = (request.headers.get('webhook-signature') ?? '')
        .split(' ')
        .filter((s) => s.startsWith('v1,'))
        .map((s) => base64Bytes(s.slice(3)))
        .filter((b): b is Uint8Array => b !== null);
      if (id === '' || id.length > 200 || !/^\d{1,12}$/.test(timestamp) || signatures.length === 0) return { ok: false, reason: 'signature' };
      if (!(await anyMatches(await keys(), signatures, `${id}.${timestamp}.${body}`))) return { ok: false, reason: 'signature' };
      if (!withinTolerance(Number(timestamp), now)) return { ok: false, reason: 'expired' };
      return { ok: true, id };
    },
  };
}

// --- Definitions ----------------------------------------------------------------

/**
 * A verified delivery, as a webhook's handle() receives it.
 *
 * @experimental
 */
export interface WebhookEvent {
  /** The event id the verifier found, or null. */
  readonly id: string | null;
  /** The body as received. */
  readonly text: string;
  /** The body parsed as JSON, or undefined when it is not JSON. */
  readonly json: unknown;
}

/**
 * A webhook, as defineWebhook() takes it.
 *
 * @experimental
 */
export interface WebhookDefinition {
  /** A unique name: a lowercase letter, then lowercase letters, digits and underscores (64 characters at most). */
  name: string;
  /** The path the service posts to, such as "/webhooks/stripe". */
  path: string;
  /** How its signature is checked: stripe(), github(), standardWebhooks(), or your own. */
  verify: Verifier;
  /**
   * Handles a verified delivery, once per event id. Return nothing for 200,
   * or a Response. Throw to answer 500, so the service tries again. Keep it
   * short: services wait only seconds, so enqueue slow work as a job.
   */
  handle(ctx: Context, event: WebhookEvent): void | Response | Promise<void | Response>;
}

/**
 * A webhook from defineWebhook(), for webhooks({ webhooks }).
 *
 * @experimental
 */
export interface Webhook extends Readonly<WebhookDefinition> {}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Declares a webhook: where a service posts, how its signature is checked,
 * and what to do with each event. Throws when the definition is not valid.
 *
 * @experimental
 * @param def Its name, path, verifier and handler.
 * @returns The webhook, for webhooks({ webhooks }).
 * @example
 * ```ts
 * import { defineWebhook, stripe } from '@pexis/webhooks';
 *
 * export const payments = defineWebhook({
 *   name: 'stripe',
 *   path: '/webhooks/stripe',
 *   verify: stripe(process.env.STRIPE_WEBHOOK_SECRET),
 *   async handle(ctx, event) {
 *     const { type, data } = event.json as { type: string; data: { object: { id: string } } };
 *     if (type === 'checkout.session.completed') await ctx.enqueue(fulfill, { session: data.object.id }, { key: data.object.id });
 *   },
 * });
 * ```
 */
export function defineWebhook(def: WebhookDefinition): Webhook {
  if (!NAME.test(def.name)) throw new Error(`Webhook name "${def.name}" must start with a lowercase letter and use only lowercase letters, digits and underscores (64 characters at most).`);
  if (!def.path.startsWith('/') || def.path.includes(':') || def.path.includes('*')) {
    throw new Error(`Webhook "${def.name}": path "${def.path}" must start with "/" and have no parameters, such as "/webhooks/stripe".`);
  }
  if (!def.verify || typeof def.verify.verify !== 'function') throw new Error(`Webhook "${def.name}" needs verify: stripe(), github(), standardWebhooks(), or your own.`);
  return Object.freeze({ ...def });
}

// --- Store ----------------------------------------------------------------------

/**
 * Remembers which events were handled, so repeats are not. Use
 * webhookStore(db) from @pexis/data when several servers receive webhooks.
 *
 * @experimental
 */
export interface WebhookStore {
  /**
   * Records the key until `until`, if it is not already recorded (or its
   * time has passed). Returns whether this call recorded it. One caller wins,
   * even when several servers ask at once.
   */
  claim(key: string, until: number, now: number): Promise<boolean>;
  /** Forgets the key, so a retry of a delivery that failed runs again. */
  release(key: string): Promise<void>;
}

/** How long event ids are remembered: longer than Stripe's three days of retries. */
export const SEEN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * A WebhookStore in this process's memory: lost on restart and not shared
 * between servers. The default.
 *
 * @experimental
 */
export function memoryWebhookStore(): WebhookStore {
  const seen = new Map<string, number>();
  let lastSweep = 0;
  return {
    async claim(key, until, now) {
      if (now - lastSweep > 60_000) {
        lastSweep = now;
        for (const [k, at] of seen) if (at <= now) seen.delete(k);
      }
      const at = seen.get(key);
      if (at !== undefined && at > now) return false;
      seen.set(key, until);
      return true;
    },
    async release(key) {
      seen.delete(key);
    },
  };
}

// --- Plugin ---------------------------------------------------------------------

/**
 * Options for the webhooks plugin.
 *
 * @experimental
 */
export interface WebhooksOptions {
  /** The app's webhooks, from defineWebhook(). */
  webhooks: readonly Webhook[];
  /**
   * Where handled event ids are remembered. Use webhookStore(db) from
   * @pexis/data for several servers.
   *
   * @default memoryWebhookStore()
   */
  store?: WebhookStore;
}

const MAX_ERROR = 500;

/** The error's name and message, with the body's values removed, shortened. */
function scrubbed(error: unknown, json: unknown, text: string): string {
  let message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const values: string[] = [];
  const walk = (v: unknown, depth: number) => {
    if (depth > 8) return;
    if (typeof v === 'string' || typeof v === 'number') values.push(String(v).trim());
    else if (v && typeof v === 'object') for (const item of Object.values(v)) walk(item, depth + 1);
  };
  walk(json === undefined ? text : json, 0);
  // Very short values would erase ordinary words; they say little about anyone.
  for (const value of values.filter((v) => v.length >= 3).sort((a, b) => b.length - a.length)) message = message.split(value).join('[value removed]');
  return message.length > MAX_ERROR ? `${message.slice(0, MAX_ERROR - 1)}…` : message;
}

/** A SHA-256 of the body, in hex: what makes a delivery the same delivery, whatever its unsigned headers say. */
async function bodyDigest(body: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(body)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

const text = (body: string, status: number) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });

/**
 * Receives the app's webhooks: a POST route for each, which verifies the
 * signature over the raw body, refuses old deliveries and runs each event once.
 *
 * @experimental
 * @param options The app's webhooks, and where handled event ids are remembered.
 * @example
 * ```ts
 * import { webhookStore } from '@pexis/data';
 * import { webhooks } from '@pexis/webhooks';
 * import { payments } from './webhooks/stripe.js';
 *
 * createApp({ plugins: [webhooks({ webhooks: [payments], store: webhookStore(db) })] });
 * ```
 */
export function webhooks(options: WebhooksOptions): Plugin {
  const store = options.store ?? memoryWebhookStore();
  const names = new Set<string>();
  for (const hook of options.webhooks) {
    if (names.has(hook.name)) throw new Error(`webhooks(): two webhooks are named "${hook.name}".`);
    names.add(hook.name);
  }
  return definePlugin({
    name: 'webhooks',
    setup(api) {
      if (!options.store) api.memoryState('webhook event ids (so repeats run once)', 'webhooks({ store: webhookStore(db) })');
      for (const hook of options.webhooks) {
        if (!hook.verify.configured) {
          const message = `Webhook "${hook.name}" has no ${hook.verify.scheme} secret, so it refuses every delivery. Set it from an environment variable.`;
          if (production()) throw new Error(message);
          console.warn(`[pexis] ${message}`);
        }
        api.route('POST', hook.path, async (ctx) => {
          // Without a secret nothing can be trusted, so nothing is read.
          if (!hook.verify.configured) return text('This webhook is not set up.', 503);
          let body: string;
          try {
            body = await readBodyText(ctx.request, api.maxBodyBytes);
          } catch (error) {
            if (error instanceof BodyError) return text(error.message, error.status);
            return text('The request body is not valid UTF-8.', 400);
          }
          const now = Date.now();
          const verified = await hook.verify.verify(ctx.request, body, now);
          if (!verified.ok) {
            return text(verified.reason === 'expired' ? 'The signature is too old. Send a new delivery.' : 'The signature did not verify.', 401);
          }
          const key = verified.id === null ? null : `${hook.name}:${verified.id}`;
          const sameBody = `${hook.name}:sha256:${await bodyDigest(body)}`;
          const until = now + SEEN_RETENTION_MS;
          if (key !== null && !(await store.claim(key, until, now))) return text('Already received.', 200);
          if (!(await store.claim(sameBody, until, now))) {
            if (key !== null) await store.release(key).catch(() => {});
            return text('Already received.', 200);
          }
          let json: unknown;
          try {
            json = JSON.parse(body);
          } catch {
            json = undefined;
          }
          try {
            const answer = await hook.handle(ctx, Object.freeze({ id: verified.id, text: body, json }));
            return answer instanceof Response ? answer : text('Received.', 200);
          } catch (error) {
            // Given back, so the service's retry runs it.
            if (key !== null) await store.release(key).catch(() => {});
            await store.release(sameBody).catch(() => {});
            console.error(`[pexis] Webhook "${hook.name}" failed${verified.id ? ` for event ${verified.id.slice(0, 100)}` : ''}: ${scrubbed(error, json, body)}`);
            return text('The event could not be handled. Try again later.', 500);
          }
        });
      }
    },
  });
}
