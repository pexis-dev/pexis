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
// - endSessions() ends every session of one user at once: a mark per user,
//   kept in the same store, says which sign-ins no longer count.

import { definePlugin, raw, type Context, type Plugin } from '@pexis/core';

/** A signed-in user. Apps can add fields by declaration merging. */
export interface User {
  /** A stable id for the person, unique in the app. */
  id: string;
  /** Their display name. */
  name?: string;
  /** Their email address. */
  email?: string;
  /** Whether the sign-in provider verified the email address. Trust the address only when true. */
  emailVerified?: boolean;
  /** The URL of their picture, from the provider. */
  picture?: string;
  /** How they signed in, for example "google". */
  provider?: string;
}

/** The visitor's session, as `ctx.session`: who is signed in, and small values kept between requests. */
export interface Session {
  /** The signed-in user, or null. */
  readonly user: User | null;
  /**
   * When this person last proved who they are (ms since the epoch), or null:
   * a password, or a provider that showed it asked for their credentials just
   * then. A sign-in with `{ fresh: false }`, such as a provider remembering
   * them, leaves it null. For "sign in again" before sensitive actions.
   */
  readonly signedInAt: number | null;
  /** A value kept in the session, or undefined. */
  get<T = unknown>(key: string): T | undefined;
  /** Keeps a value in the session. It must survive structuredClone, and a shared store must be able to save it. */
  set(key: string, value: unknown): void;
  /** Removes a value. */
  delete(key: string): void;
  /**
   * Signs a user in, replacing the session ID. Pass `{ fresh: false }` when
   * the sign-in did not prove the person is here now, such as a provider
   * that may have remembered them: they are signed in, but signedInWithin()
   * does not count it. Default: fresh.
   */
  signIn(user: User, options?: { fresh?: boolean }): void;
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

/**
 * A session as a store keeps it.
 *
 * @category plugins
 */
export interface StoredSession {
  /** The signed-in user, or null. */
  user: User | null;
  /** The values set with session.set(). */
  values: Record<string, unknown>;
  /** When the session started, in ms since the epoch. */
  createdAt: number;
  /** When the session was last used, in ms since the epoch. */
  touchedAt: number;
  /**
   * When the user last proved who they are (a fresh sign-in). Missing when
   * the sign-in was not fresh, and in sessions stored before it existed.
   */
  signedInAt?: number;
}

/** Where sessions live. Swap the in-memory store for a shared one in production. */
export interface SessionStore {
  /** The session stored under key, or undefined when there is none or it expired. */
  get(key: string): Promise<StoredSession | undefined>;
  /**
   * Stores a session until expiresAt (ms since the epoch). endSessions() also
   * keeps a mark per user here, under a key no session can have, shaped like
   * a session with no user.
   */
  set(key: string, value: StoredSession, expiresAt: number): Promise<void>;
  /** Removes a session. */
  delete(key: string): Promise<void>;
}

/**
 * Keeps sessions in this process's memory. Fine for development and a single
 * server; sessions are lost on restart and not shared between servers. In
 * production on more than one server, use `sessionStore(db)` from @pexis/data.
 *
 * @param options How many sessions to keep at most.
 */
export function memoryStore(options: {
  /**
   * The most sessions kept; when full, the oldest goes first.
   *
   * @default 100000
   */
  maxEntries?: number;
} = {}): SessionStore {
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
      // Rewritten entries move to the end, so an endSessions() mark is always
      // newer than the sessions it ends and is never dropped before them.
      entries.delete(key);
      entries.set(key, { value: structuredClone(value), expiresAt });
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}

/** What the middleware shares with endSessions() for one request. */
interface Handle {
  store: SessionStore;
  absolute: number;
  /** The request's own cookie session; null for an agent's request. */
  state: SessionState | null;
  /** What whenSessionsEnd() asked to run when endSessions() ends a user's sessions in this request. */
  listeners: ((userId: string, at: number) => void | Promise<void>)[];
  /** Seconds until this session ends for want of a visit, as the idle warning shows it. */
  remaining?: number;
  /** This session's idle limit in seconds. */
  idleLimit?: number;
  /** sessions({ signInPath }), when set. */
  signInPath?: string;
  /** Set when sessions({ userFrom }) answered who is signed in. */
  external?: boolean;
}
const handles = new WeakMap<object, Handle>();

/**
 * Where a user's "sessions valid after" mark is kept. Session keys are
 * SHA-256 hashes of base64url tokens, which never contain ':', so no session
 * key can equal this one.
 */
const markKey = (userId: string) => sha256(`pexis-user:${userId}`);

/** What sessions() takes. */
export interface SessionOptions {
  /** Where sessions are kept. Default: memoryStore(), in this process only. */
  store?: SessionStore;
  /**
   * End a session after this long without a visit. Default 7 days. A
   * function (experimental) gives each signed-in person their own limit,
   * such as one their company chose; it gets null for visitors who are not
   * signed in.
   */
  idleSeconds?: number | ((user: User | null) => number);
  /**
   * Warns people before an idle session ends, and lets them stay signed in
   * (WCAG 2.2.1): on pages for a signed-in person, a dialog appears
   * `secondsBefore` the end (default 120) with "Stay signed in". Typing or
   * clicking on the page also keeps the session going, at most once per
   * tenth of the limit, and all of a person's tabs share what they know. When
   * the time runs out the page goes to `signInUrl` (default `/auth/sign-in`)
   * with `returnTo` set to the page, so they come back to it. The server
   * keeps the limit either way; with JavaScript off nothing changes.
   *
   * @experimental
   */
  idleWarning?: {
    /** How long before the end the dialog appears, in seconds. Default 120. */
    secondsBefore?: number;
    /** Where people sign in again, a path on this site; `returnTo` is added. Default: `signInPath`, else `/auth/sign-in`. */
    signInUrl?: string;
  };
  /**
   * Where people go to sign in, a path on this site, for `requireUser` and
   * `requireRecentSignIn` from @pexis/auth (which add `returnTo`, and
   * `fresh=1` for a recent sign-in), the consent page of `oauthServer()` and
   * the idle warning. Set it when your sign-in page is not auth()'s, such as
   * with `userFrom`. Default: auth()'s page, `/auth/sign-in` (or under its
   * `basePath`).
   *
   * @experimental
   */
  signInPath?: string;
  /** End a session this long after it started, however active. Default 30 days. */
  absoluteSeconds?: number;
  /**
   * Who is signed in, when another system owns accounts and sessions, such as
   * an existing API that checks passwords and sets its own cookie. Called
   * once per request before the page or action runs; its answer is
   * `ctx.user` and `ctx.session.signedInAt` (null when it gives none), so
   * permissions, `requireUser` and the plugins built on `ctx.user` work. Pexis
   * then keeps only values in its own session: `signIn()` and `signOut()`
   * throw, since signing in and out happen in that system. A throw is treated
   * as signed out and logged. Pass on what that system needs with
   * `ctx.request` (its cookies) and `ctx.clientAddress`. Return `signedInAt`
   * when that system knows it: without it no sign-in counts as recent, so
   * `requireRecentSignIn` can never be passed (see `signInTimeKnown`).
   *
   * @experimental
   * @example
   * ```ts
   * sessions({
   *   userFrom: async (ctx) => {
   *     const res = await fetch('https://api.example.com/me', { headers: { cookie: ctx.request.headers.get('cookie') ?? '' }, signal: AbortSignal.timeout(3000) });
   *     if (!res.ok) return null;
   *     const me = await res.json();
   *     return { user: { id: me.id, name: me.name, email: me.email }, signedInAt: Date.parse(me.authenticatedAt) };
   *   },
   * })
   * ```
   */
  userFrom?: (ctx: Context) => Promise<{ user: User; signedInAt?: number | null } | null> | { user: User; signedInAt?: number | null } | null;
}

const DAY = 86_400;
const TOUCH_INTERVAL_MS = 60 * 60 * 1000;
const IDLE_SCRIPT_PATH = '/pexis/session/idle.js';
const STAY_PATH = '/pexis/session/stay';

// The idle warning's browser side, served as a file so the CSP needs no
// inline script. The server's answer is the clock: each tab keeps when the
// session ends in localStorage, so a request in one tab moves every tab's
// warning. Activity (keys, clicks) asks the server to keep the session.
const IDLE_SCRIPT = `const d = document.getElementById('px-idle');
if (d) {
  const warn = Number(d.dataset.warn) * 1000;
  const idle = Number(d.dataset.idle) * 1000;
  const key = 'pexis-session-ends';
  const left = d.querySelector('[data-left]');
  let ends = 0;
  let asked = Date.now();
  let busy = false;
  const keep = (ms) => {
    ends = ms;
    try { localStorage.setItem(key, String(ms)); } catch {}
  };
  keep(Date.now() + Number(d.dataset.remaining) * 1000);
  addEventListener('storage', (e) => {
    if (e.key === key && e.newValue) ends = Math.max(ends, Number(e.newValue));
  });
  const stay = async () => {
    if (busy) return;
    busy = true;
    asked = Date.now();
    try {
      const res = await fetch(d.dataset.stay, { method: 'POST', headers: { accept: 'application/json' }, credentials: 'same-origin' });
      const body = res.ok ? await res.json() : null;
      if (body && body.remaining > 0) keep(Date.now() + body.remaining * 1000);
    } catch {}
    busy = false;
  };
  for (const type of ['keydown', 'pointerdown']) {
    addEventListener(type, () => { if (!d.open && Date.now() - asked > idle / 10) stay(); }, { capture: true, passive: true });
  }
  d.querySelector('[data-stay]').addEventListener('click', async () => { await stay(); if (ends - Date.now() > warn) d.close(); });
  d.addEventListener('cancel', () => { stay(); });
  const tick = () => {
    const ms = ends - Date.now();
    if (ms <= 0) {
      const to = d.dataset.signIn;
      location.assign(to + (to.includes('?') ? '&' : '?') + 'returnTo=' + encodeURIComponent(location.pathname + location.search));
      return;
    }
    if (ms > warn) {
      if (d.open) d.close();
      return;
    }
    const s = Math.ceil(ms / 1000);
    left.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
    if (!d.open) d.showModal();
  };
  setInterval(tick, 1000);
}
`;

/**
 * How often an active session is written again to push back its end: hourly,
 * or more often for short limits, so a session in use never ends because it
 * was last written too long ago.
 */
function touchInterval(idleMs: number): number {
  return Math.min(TOUCH_INTERVAL_MS, idleMs / 10);
}

function escapeAttribute(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/**
 * A random token, base64url-encoded, from the platform's secure random source.
 *
 * @category plugins
 * @param bytes How many random bytes. Default: 32.
 */
export function randomToken(bytes = 32): string {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return base64url(buffer);
}

/**
 * The SHA-256 hash of text, as lowercase hex. Stores keep hashes of session
 * tokens, never the tokens themselves.
 *
 * @category plugins
 * @param text The text to hash.
 */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The cookies in a Cookie header, by name. The first of two with one name wins.
 *
 * @category plugins
 * @param header The Cookie header, or null.
 */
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

/**
 * The session cookie's name and whether it is Secure.
 *
 * @category plugins
 */
export interface CookieSettings {
  /** The cookie's name. */
  name: string;
  /** Whether the cookie is marked Secure (https only). */
  secure: boolean;
}

/**
 * __Host-pexis_session on https origins; pexis_session on plain http (local development).
 *
 * @category plugins
 * @param origin The app's origin.
 */
export function cookieSettings(origin: string): CookieSettings {
  const secure = origin.startsWith('https://');
  return { name: secure ? '__Host-pexis_session' : 'pexis_session', secure };
}

/**
 * A Set-Cookie value for the session: HttpOnly, SameSite=Lax, Path=/, and
 * Secure on https.
 *
 * @category plugins
 * @param settings The cookie's name and whether it is Secure.
 * @param value The session token.
 * @param maxAgeSeconds How long the browser keeps it; 0 deletes it.
 */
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
  /** Users whose sessions endSessions() ended during this request, with the mark's time. */
  marks = new Map<string, number>();
  /** Set when sessions({ userFrom }) owns who is signed in: never stored here. */
  external = false;

  constructor(stored: StoredSession | undefined) {
    const now = Date.now();
    this.user = stored?.user ?? null;
    this.values = stored?.values ?? {};
    this.createdAt = stored?.createdAt ?? now;
    this.touchedAt = stored?.touchedAt ?? now;
    // Only a recorded fresh sign-in counts; older sessions, which recorded
    // every sign-in alike, ask the person to sign in again.
    this.signedInAt = stored?.user && typeof stored.signedInAt === 'number' ? stored.signedInAt : null;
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
  signIn(user: User, options: { fresh?: boolean } = {}): void {
    if (this.external) throw new Error('session.signIn(): sessions({ userFrom }) is set, so people sign in through the system that owns accounts, not here.');
    if (!user || typeof user.id !== 'string' || !user.id) throw new Error('session.signIn(user): user.id must be a non-empty string.');
    this.user = { ...user };
    this.createdAt = Date.now();
    this.signedInAt = options.fresh === false ? null : this.createdAt;
    this.changed = true;
    this.rotate = true;
    this.ended = false;
  }
  signOut(): void {
    if (this.external) throw new Error('session.signOut(): sessions({ userFrom }) is set, so people sign out through the system that owns accounts, not here.');
    this.user = null;
    this.signedInAt = null;
    this.values = {};
    this.ended = true;
    this.changed = true;
  }
  snapshot(): StoredSession {
    if (this.external) return { user: null, values: this.values, createdAt: this.createdAt, touchedAt: Date.now() };
    return { user: this.user, values: this.values, createdAt: this.createdAt, touchedAt: Date.now(), ...(this.signedInAt !== null ? { signedInAt: this.signedInAt } : {}) };
  }
}

/**
 * Sessions and `ctx.user`: a cookie names each visitor's session, kept in a
 * store. Signing in and out replaces the session's id. Sessions end after a
 * week without a visit and a month in all, by default.
 *
 * @param options The store and how long sessions last.
 * @example
 * ```ts
 * createApp({ origin, plugins: [sessions({ store: sessionStore(db) })] });
 * ```
 */
export function sessions(options: SessionOptions = {}): Plugin {
  const store = options.store ?? memoryStore();
  const absolute = (options.absoluteSeconds ?? 30 * DAY) * 1000;
  const idleOf = (user: User | null): number => {
    const seconds = typeof options.idleSeconds === 'function' ? options.idleSeconds(user) : (options.idleSeconds ?? 7 * DAY);
    if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('sessions(): idleSeconds must be a positive number of seconds.');
    return seconds * 1000;
  };
  if (typeof options.idleSeconds !== 'function') idleOf(null);
  if (absolute <= 0) throw new Error('sessions(): idleSeconds and absoluteSeconds must be positive.');
  const warning = options.idleWarning;
  const warnBefore = (warning?.secondsBefore ?? 120) * 1000;
  if (warning && !(warnBefore > 0)) throw new Error('sessions(): idleWarning.secondsBefore must be positive.');
  const signInPath = options.signInPath;
  if (signInPath !== undefined && !/^\/(?!\/)[^?#\s]*$/.test(signInPath)) throw new Error('sessions(): signInPath must be a path on this site, such as "/sign-in", with no query.');
  const signInUrl = warning?.signInUrl ?? signInPath ?? '/auth/sign-in';
  if (warning && !signInUrl.startsWith('/')) throw new Error('sessions(): idleWarning.signInUrl must be a path on this site, starting with "/".');

  return definePlugin({
    name: 'sessions',
    setup(api) {
      if (!options.store) api.memoryState('sessions (who is signed in)', 'sessions({ store: sessionStore(db) })');
      const settings = cookieSettings(api.config.origin);
      if (warning) {
        api.route('GET', IDLE_SCRIPT_PATH, () => new Response(IDLE_SCRIPT, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600' } }));
        // Visiting this keeps the session: the middleware writes it again.
        api.route('POST', STAY_PATH, (ctx: Context) => {
          const handle = handles.get(ctx);
          if (!handle?.state?.user) return new Response(JSON.stringify({ remaining: 0 }), { status: 401, headers: { 'content-type': 'application/json' } });
          handle.state.changed = true;
          return new Response(JSON.stringify({ remaining: Math.floor((handle.idleLimit ?? 0) / 1000) }), { headers: { 'content-type': 'application/json' } });
        });
        api.bodyEnd((ctx: Context) => {
          const handle = handles.get(ctx);
          if (ctx.route.kind !== 'page' || !handle?.state?.user || handle.remaining === undefined) return null;
          const nonce = escapeAttribute(ctx.nonce);
          return raw(`<dialog id="px-idle" aria-labelledby="px-idle-title" data-idle="${Math.floor((handle.idleLimit ?? 0) / 1000)}" data-warn="${warnBefore / 1000}" data-remaining="${handle.remaining}" data-stay="${STAY_PATH}" data-sign-in="${escapeAttribute(signInUrl)}">
<h2 id="px-idle-title">Are you still there?</h2>
<p>Nothing has happened here for a while, so you will be signed out in <span role="timer" data-left></span>. Anything you have typed and not sent will be lost.</p>
<button type="button" data-stay autofocus>Stay signed in</button>
</dialog>
<script type="module" src="${IDLE_SCRIPT_PATH}" nonce="${nonce}"></script>`);
        });
      }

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
          handles.set(ctx, { store, absolute, state: null, listeners: [], ...(signInPath ? { signInPath } : {}) });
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
          if (stored && (now - stored.touchedAt > idleOf(stored.user) || now - stored.createdAt > absolute)) {
            await store.delete(storedKey);
            stored = undefined;
          }
          // Signed in at or before endSessions() last ran for this user: the
          // sign-in no longer counts. One read per signed-in request.
          if (stored?.user && typeof stored.user.id === 'string') {
            const mark = await store.get(await markKey(stored.user.id));
            if (mark && stored.createdAt <= mark.createdAt) {
              await store.delete(storedKey);
              stored = undefined;
            }
          }
        }

        const state = new SessionState(options.userFrom ? (stored ? { ...stored, user: null } : undefined) : stored);
        ctx.session = state;
        if (options.userFrom) {
          state.external = true;
          let found: { user: User; signedInAt?: number | null } | null = null;
          try {
            found = await options.userFrom(ctx);
          } catch (error) {
            // Signed out is the safe answer when the owner of accounts cannot be asked.
            console.error('[pexis] sessions({ userFrom }) failed, so this request is treated as signed out:', error instanceof Error ? error.message : error);
          }
          if (found?.user && typeof found.user.id === 'string' && found.user.id) {
            state.user = { ...found.user };
            state.signedInAt = typeof found.signedInAt === 'number' && Number.isFinite(found.signedInAt) ? found.signedInAt : null;
          }
        }
        const handle: Handle = { store, absolute, state, listeners: [], external: options.userFrom !== undefined, ...(signInPath ? { signInPath } : {}) };
        handles.set(ctx, handle);
        Object.defineProperty(ctx, 'user', {
          configurable: true,
          enumerable: true,
          get: () => {
            state.read = true;
            return state.user;
          },
        });
        if (state.user) {
          const idle = idleOf(state.user);
          const now = Date.now();
          handle.idleLimit = Math.min(idle, state.createdAt + absolute - now);
          // A visit that writes the session again starts the idle time over.
          const touches = !stored || options.userFrom !== undefined || now - stored.touchedAt > touchInterval(idle);
          handle.remaining = Math.max(0, Math.floor(Math.min(touches || !stored ? idle : stored.touchedAt + idle - now, state.createdAt + absolute - now) / 1000));
        }

        const response = await next();
        const headers = new Headers(response.headers);
        const now = Date.now();
        let cookieHeader: string | null = null;

        if (state.ended) {
          if (storedKey) await store.delete(storedKey);
          if (token) cookieHeader = sessionCookie(settings, '', 0);
        } else {
          // A session that outlived endSessions() in this request (kept, or
          // signed in after it) must count as newer than the mark.
          const mark = state.user ? state.marks.get(state.user.id) : undefined;
          if (mark !== undefined && state.createdAt <= mark) {
            state.createdAt = mark + 1;
            state.changed = true;
            state.rotate = true;
          }
          const idle = idleOf(state.user);
          const stale = stored !== undefined && now - stored.touchedAt > touchInterval(idle);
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

/**
 * Ends every session of one user, on every device, from the next request on:
 * after a password reset or change, when two-factor sign-in changes, and when
 * the app removes, bans or demotes someone. `ctx.user` is a copy made at
 * sign-in, so a change to the person (a new role, a ban) reaches their
 * sessions only when they sign in again; end their sessions to make it count
 * now.
 *
 * The session making this request ends too, unless it belongs to that user
 * and `keepCurrent` is set: then it gets a new id and stays signed in, as
 * after changing your own password. Grants given to agents (tokens) are not
 * sessions; revoke them separately.
 *
 * @experimental Still being designed: may change without a deprecation period.
 * @param ctx The request's context.
 * @param userId The user's id, as in `ctx.user.id`.
 * @param options Whether to keep the current session when it is that user's.
 * @example
 * ```ts
 * // In a staff action that bans someone:
 * await ctx.db.run(sql`UPDATE users SET banned = 1 WHERE id = ${input.user}`);
 * await endSessions(ctx, input.user);
 * ```
 */
export async function endSessions(
  ctx: Context,
  userId: string,
  options: {
    /**
     * Keep the session making this request signed in, with a new id, when it is that user's.
     *
     * @default false
     */
    keepCurrent?: boolean;
  } = {},
): Promise<void> {
  const handle = handles.get(ctx);
  if (!handle) throw new Error('endSessions(): add sessions() to the app first, before the plugin that calls it.');
  if (typeof userId !== 'string' || !userId) throw new Error('endSessions(ctx, userId): userId must be a non-empty string.');
  const now = Date.now();
  // Every session older than the absolute lifetime has ended anyway, so the mark need not outlast it.
  await handle.store.set(await markKey(userId), { user: null, values: {}, createdAt: now, touchedAt: now }, now + handle.absolute);
  // What else acts for the user ends with their sessions, such as an app's sign-in grant.
  for (const listener of handle.listeners) await listener(userId, now);
  const state = handle.state;
  if (!state) return;
  if (state.user?.id === userId) {
    if (options.keepCurrent) {
      state.changed = true;
      state.rotate = true;
    } else {
      state.signOut();
    }
  }
  state.marks.set(userId, Math.max(now, state.marks.get(userId) ?? 0));
}

/**
 * Runs `listener` when endSessions() ends a user's sessions during this
 * request, so a plugin can end what else acts for them: `@pexis/auth/server`
 * revokes the apps the person connected, so a password change or reset also
 * cuts off an app someone else connected while they held the session. Call
 * it from middleware of a plugin listed after sessions(); it does nothing
 * without sessions().
 *
 * @experimental
 * @param ctx The request's context.
 * @param listener Gets the user's id and the time their sessions ended (ms since the epoch).
 */
export function whenSessionsEnd(ctx: Context, listener: (userId: string, at: number) => void | Promise<void>): void {
  handles.get(ctx)?.listeners.push(listener);
}

/**
 * Where this site's sign-in page is, as `sessions({ signInPath })` says, or
 * undefined when it is not set (then auth()'s page is used). `requireUser`
 * and `requireRecentSignIn` from @pexis/auth read it.
 *
 * @experimental
 * @param ctx The request's context.
 */
export function signInPathOf(ctx: Context): string | undefined {
  return handles.get(ctx)?.signInPath;
}

/**
 * Whether this request can show when the person last signed in. False for
 * an app acting with a token, and with `sessions({ userFrom })` when that
 * system gave no `signedInAt`: then no sign-in ever counts as recent, so
 * sending the person to sign in again would only bring them back here.
 * `oauthServer()` reads it to offer apps reading only, rather than ask for a
 * sign-in that can never count.
 *
 * @experimental
 * @param ctx The request's context.
 */
export function signInTimeKnown(ctx: Context): boolean {
  const handle = handles.get(ctx);
  if (!handle || !handle.state) return false;
  if (handle.external) return handle.state.signedInAt !== null;
  return true;
}

/**
 * For actions: only signed-in users may call it.
 *
 * @param ctx The request's context.
 * @example
 * ```ts
 * defineAction({ ..., permission: signedIn });
 * ```
 */
export function signedIn(ctx: Context): boolean {
  return ctx.user !== null && ctx.user !== undefined;
}

/**
 * For sensitive actions: the person proved who they are within the last
 * `seconds` (default five minutes), not just at some point. Only a fresh
 * sign-in counts (see Session.signedInAt): a password, or a provider that
 * showed it asked for credentials, never one that may have remembered them. Pair it with
 * requireRecentSignIn() from @pexis/auth on the page with the form, so people
 * are asked to sign in again before they get there.
 *
 * @param ctx The request's context.
 * @param seconds How recent the sign-in must be. Default: 300.
 * @example
 * ```ts
 * permission: (ctx) => signedInWithin(ctx, 300),
 * ```
 */
export function signedInWithin(ctx: Context, seconds = 300): boolean {
  const at = ctx.user ? ctx.session?.signedInAt : null;
  return typeof at === 'number' && Date.now() - at <= seconds * 1000;
}
