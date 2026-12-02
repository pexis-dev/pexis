// Cookie sessions with a server-side store.
//
// - The cookie holds only a random 256-bit session ID. HttpOnly, SameSite=Lax,
//   Path=/; on https origins also Secure with the __Host- prefix, so it cannot
//   be set by a subdomain or sent over plain HTTP.
// - The store is keyed by the SHA-256 of that ID, so a leaked store holds no
//   usable cookies.
// - The ID is replaced on sign-in and sign-out (no session fixation).
// - Sessions end after an idle timeout and an absolute lifetime.
// - Anonymous visitors get no cookie until something is stored.
// - Responses that used a session are marked private and never cached.

import { definePlugin, type Context, type Plugin } from '@pexis/core';

/** A signed-in user. Apps can add fields by declaration merging. */
export interface User {
  id: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
  picture?: string;
  /** How they signed in, for example "google". */
  provider?: string;
}

export interface Session {
  /** The signed-in user, or null. */
  readonly user: User | null;
  /** When this person last actually signed in (ms since the epoch), or null. For "sign in again" before sensitive actions. */
  readonly signedInAt: number | null;
  get<T = unknown>(key: string): T | undefined;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** Signs a user in, replacing the session ID. */
  signIn(user: User): void;
  /** Signs out and ends the session, replacing the session ID. */
  signOut(): void;
}

declare module '@pexis/core' {
  interface Context {
    /** The visitor's session. From @pexis/sessions. */
    session: Session;
    /** The signed-in user, or null. From @pexis/sessions. */
    readonly user: User | null;
  }
}

export interface StoredSession {
  user: User | null;
  values: Record<string, unknown>;
  createdAt: number;
  touchedAt: number;
  /** When the user last signed in. Missing in sessions stored before it existed. */
  signedInAt?: number;
}

/** Where sessions live. Swap the in-memory store for a shared one in production. */
export interface SessionStore {
  get(key: string): Promise<StoredSession | undefined>;
  set(key: string, value: StoredSession, expiresAt: number): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Keeps sessions in this process's memory. Fine for development and a single
 * server; sessions are lost on restart and not shared between servers.
 */
export function memoryStore(options: { maxEntries?: number } = {}): SessionStore {
  const max = options.maxEntries ?? 100_000;
  const entries = new Map<string, { value: StoredSession; expiresAt: number }>();
  const sweep = (): void => {
    const now = Date.now();
    for (const [key, entry] of entries) if (entry.expiresAt <= now) entries.delete(key);
  };
  return {
    async get(key) {
      const entry = entries.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        entries.delete(key);
        return undefined;
      }
      return structuredClone(entry.value);
    },
    async set(key, value, expiresAt) {
      if (entries.size >= max) sweep();
      if (entries.size >= max && !entries.has(key)) {
        // Still full: drop the oldest entry rather than grow without bound.
        const oldest = entries.keys().next().value;
        if (oldest !== undefined) entries.delete(oldest);
      }
      entries.set(key, { value: structuredClone(value), expiresAt });
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}

export interface SessionOptions {
  store?: SessionStore;
  /** End a session after this long without a visit. Default 7 days. */
  idleSeconds?: number;
  /** End a session this long after it started, however active. Default 30 days. */
  absoluteSeconds?: number;
}

const DAY = 86_400;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64url(buffer);
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function parseCookies(header: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    if (name && !(name in out)) out[name] = part.slice(eq + 1).trim();
  }
  return out;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export interface CookieSettings {
  name: string;
  secure: boolean;
}

/** __Host-pexis_session on https origins; pexis_session on plain http (local development). */
export function cookieSettings(origin: string): CookieSettings {
  const secure = origin.startsWith('https://');
  return { name: secure ? '__Host-pexis_session' : 'pexis_session', secure };
}

export function sessionCookie(settings: CookieSettings, value: string, maxAgeSeconds: number): string {
  return [
    `${settings.name}=${value}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
    settings.secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}

class SessionState implements Session {
  user: User | null;
  values: Record<string, unknown>;
  createdAt: number;
  touchedAt: number;
  signedInAt: number | null;
  changed = false;
  rotate = false;
  ended = false;
  read = false;

  constructor(stored: StoredSession | undefined) {
    const now = Date.now();
    this.user = stored?.user ?? null;
    this.values = stored?.values ?? {};
    this.createdAt = stored?.createdAt ?? now;
    this.touchedAt = stored?.touchedAt ?? now;
    // Older stored sessions: signing in also started the session.
    this.signedInAt = stored?.signedInAt ?? (stored?.user ? stored.createdAt : null);
  }

  get<T>(key: string): T | undefined {
    this.read = true;
    return Object.hasOwn(this.values, key) ? (this.values[key] as T) : undefined;
  }
  set(key: string, value: unknown): void {
    if (value === undefined) return this.delete(key);
    this.values[key] = value;
    this.changed = true;
  }
  delete(key: string): void {
    if (Object.hasOwn(this.values, key)) {
      delete this.values[key];
      this.changed = true;
    }
  }
  signIn(user: User): void {
    if (!user || typeof user.id !== 'string' || !user.id) throw new Error('session.signIn(user): user.id must be a non-empty string.');
    this.user = { ...user };
    this.createdAt = Date.now();
    this.signedInAt = this.createdAt;
    this.changed = true;
    this.rotate = true;
    this.ended = false;
  }
  signOut(): void {
    this.user = null;
    this.signedInAt = null;
    this.values = {};
    this.ended = true;
    this.changed = true;
  }
  snapshot(): StoredSession {
    return { user: this.user, values: this.values, createdAt: this.createdAt, touchedAt: Date.now(), ...(this.signedInAt !== null ? { signedInAt: this.signedInAt } : {}) };
  }
}

/** Stores a session, remembering for the response which cookie to set. */
export function sessions(options: SessionOptions = {}): Plugin {
  const store = options.store ?? memoryStore();
  const idle = (options.idleSeconds ?? 7 * DAY) * 1000;
  const absolute = (options.absoluteSeconds ?? 30 * DAY) * 1000;
  if (idle <= 0 || absolute <= 0) throw new Error('sessions(): idleSeconds and absoluteSeconds must be positive.');

  return definePlugin({
    name: 'sessions',
    setup(api) {
      const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
      if (!options.store && env?.NODE_ENV === 'production') {
        console.warn('[pexis] sessions(): using the in-memory store in production. Sessions are lost on restart and not shared between servers; pass a persistent store.');
      }
      const settings = cookieSettings(api.config.origin);

      api.use(async (ctx: Context, next) => {
        // An agent acting with a token: the person is the one who granted it.
        // Cookies are ignored, nothing is written, and there is no recent
        // sign-in, so requireRecentSignIn and signedInWithin refuse it.
        if (ctx.agent) {
          const user = ctx.agent.user as User;
          const refuse = (what: string) => () => {
            throw new Error(`An agent request cannot ${what}.`);
          };
          const readOnly: Session = {
            user,
            signedInAt: null,
            get: <T>() => undefined as T | undefined,
            set: refuse('write to the session'),
            delete: () => {},
            signIn: refuse('sign anyone in'),
            signOut: refuse('sign out; revoke the grant instead'),
          };
          ctx.session = Object.freeze(readOnly);
          Object.defineProperty(ctx, 'user', { configurable: true, enumerable: true, value: user });
          const response = await next();
          const headers = new Headers(response.headers);
          headers.set('cache-control', 'private, no-store');
          return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
        }
        const cookie = parseCookies(ctx.request.headers.get('cookie'))[settings.name];
        const token = cookie && TOKEN.test(cookie) ? cookie : undefined;
        let stored: StoredSession | undefined;
        let storedKey: string | undefined;
        if (token) {
          storedKey = await sha256(token);
          stored = await store.get(storedKey);
          const now = Date.now();
          if (stored && (now - stored.touchedAt > idle || now - stored.createdAt > absolute)) {
            await store.delete(storedKey);
            stored = undefined;
          }
        }

        const state = new SessionState(stored);
        ctx.session = state;
        Object.defineProperty(ctx, 'user', {
          configurable: true,
          enumerable: true,
          get: () => {
            state.read = true;
            return state.user;
          },
        });

        const response = await next();
        const headers = new Headers(response.headers);
        const now = Date.now();
        let cookieHeader: string | null = null;

        if (state.ended) {
          if (storedKey) await store.delete(storedKey);
          if (token) cookieHeader = sessionCookie(settings, '', 0);
        } else {
          const stale = stored !== undefined && now - stored.touchedAt > TOUCH_INTERVAL_MS;
          const hasContent = state.user !== null || Object.keys(state.values).length > 0;
          if (hasContent && (state.changed || stale || !stored)) {
            let id = token;
            if (!id || state.rotate || !stored) {
              if (storedKey) await store.delete(storedKey);
              id = randomToken();
            }
            const expiresAt = Math.min(now + idle, state.createdAt + absolute);
            await store.set(await sha256(id), state.snapshot(), expiresAt);
            cookieHeader = sessionCookie(settings, id, Math.max(1, Math.floor((expiresAt - now) / 1000)));
          } else if (token && !stored) {
            // A cookie for a session that no longer exists: clear it.
            cookieHeader = sessionCookie(settings, '', 0);
          }
        }

        if (cookieHeader) headers.append('set-cookie', cookieHeader);
        if (cookieHeader || state.read || state.user) {
          // Personal responses must never be stored by shared caches.
          headers.set('cache-control', 'private, no-store');
          const vary = headers.get('vary');
          if (!vary) headers.set('vary', 'Cookie');
          else if (!/\bcookie\b/i.test(vary)) headers.set('vary', `${vary}, Cookie`);
        }
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      });
    },
  });
}

/** For actions: only signed-in users may call it. permission: signedIn */
export function signedIn(ctx: Context): boolean {
  return ctx.user !== null && ctx.user !== undefined;
}

/**
 * For sensitive actions: the person signed in within the last `seconds`
 * (default five minutes), not just at some point. Pair it with
 * requireRecentSignIn() from @pexis/auth on the page with the form, so people
 * are asked to sign in again before they get there:
 *
 *   permission: (ctx) => signedInWithin(ctx, 300)
 */
export function signedInWithin(ctx: Context, seconds = 300): boolean {
  const at = ctx.user ? ctx.session?.signedInAt : null;
  return typeof at === 'number' && Date.now() - at <= seconds * 1000;
}
