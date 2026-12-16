import { createApp, defineAction, definePage, definePlugin, field } from '@pexis/core';
import { describe, expect, it, vi } from 'vitest';
import { endSessions, memoryStore, sessions, sha256, signedIn, signedInWithin, whenSessionsEnd, type SessionStore } from '../src/index.js';

const origin = 'https://example.com';

function makeApp(store: SessionStore = memoryStore(), opts: { idleSeconds?: number; origin?: string } = {}) {
  const remember = defineAction({
    name: 'remember',
    title: 'Remember',
    description: 'Stores a value in the session.',
    risk: 'write',
    public: true,
    input: { value: field.text({ label: 'Value' }) },
    run: ({ value }, ctx) => {
      ctx.session.set('value', value);
      return { message: 'ok' };
    },
  });
  const login = defineAction({
    name: 'login',
    title: 'Log in',
    description: 'Signs in a test user.',
    risk: 'write',
    public: true,
    input: { id: field.text({ label: 'Id' }) },
    run: ({ id }, ctx) => {
      ctx.session.signIn({ id, name: 'Ada' });
      return { message: 'in' };
    },
  });
  const logout = defineAction({ name: 'logout', title: 'Log out', description: 'Signs out.', risk: 'write', public: true, input: {}, run: (_i, ctx) => (ctx.session.signOut(), { message: 'out' }) });
  const secret = defineAction({ name: 'secret', title: 'Secret', description: 'Signed-in only.', risk: 'read', permission: signedIn, input: {}, run: (_i, ctx) => ({ message: `hi ${ctx.user!.id}` }) });
  const page = definePage({
    path: '/',
    head: { title: 'Home', description: 'Home.' },
    render: ({ ctx }) => <p>{ctx.user ? `user ${ctx.user.id}` : 'anonymous'} {String(ctx.session.get('value') ?? '')}</p>,
  });
  const plain = definePage({ path: '/plain', head: { title: 'Plain', description: 'Plain.' }, render: () => <p>static</p> });
  return createApp({ origin: opts.origin ?? origin, pages: [page, plain], actions: [remember, login, logout, secret], plugins: [sessions({ store, ...(opts.idleSeconds ? { idleSeconds: opts.idleSeconds } : {}) })] });
}

const cookieOf = (res: Response) => res.headers.getSetCookie()[0] ?? '';
const valueOf = (setCookie: string) => setCookie.split(';')[0]!;
const post = (app: ReturnType<typeof makeApp>, action: string, body: Record<string, string>, cookie = '') =>
  app.fetch(
    new Request(`${origin}/actions/${action}`, {
      method: 'POST',
      body: new URLSearchParams(body),
      headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) },
    }),
  );
const get = (app: ReturnType<typeof makeApp>, path: string, cookie = '') =>
  app.fetch(new Request(`${origin}${path}`, { headers: cookie ? { cookie } : {} }));

describe('sessions', () => {
  it('sets no cookie for anonymous visitors', async () => {
    const res = await get(makeApp(), '/');
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(await res.text()).toContain('anonymous');
  });

  it('sets a hardened cookie once something is stored, and reads it back', async () => {
    const app = makeApp();
    const res = await post(app, 'remember', { value: 'blue' });
    const set = cookieOf(res);
    expect(set).toMatch(/^__Host-pexis_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
    expect(await (await get(app, '/', valueOf(set))).text()).toContain('blue');
  });

  it('uses a plain cookie name without Secure on http origins (local development)', async () => {
    const app = makeApp(memoryStore(), { origin: 'http://localhost:3000' });
    const res = await app.fetch(new Request('http://localhost:3000/actions/remember', { method: 'POST', body: new URLSearchParams({ value: 'x' }), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(cookieOf(res)).toMatch(/^pexis_session=.*SameSite=Lax; Max-Age=\d+$/);
  });

  it('stores sessions under a hash of the ID, never the ID itself', async () => {
    const keys: string[] = [];
    const inner = memoryStore();
    const spy: SessionStore = { get: (k) => inner.get(k), set: (k, v, e) => (keys.push(k), inner.set(k, v, e)), delete: (k) => inner.delete(k) };
    const res = await post(makeApp(spy), 'remember', { value: 'x' });
    const id = valueOf(cookieOf(res)).split('=')[1]!;
    expect(keys).toEqual([await sha256(id)]);
    expect(keys[0]).not.toContain(id);
  });

  it('replaces the session ID on sign-in, so a planted ID is useless', async () => {
    const app = makeApp();
    const before = valueOf(cookieOf(await post(app, 'remember', { value: 'x' })));
    const after = valueOf(cookieOf(await post(app, 'login', { id: 'u1' }, before)));
    expect(after).not.toBe(before);
    expect(await (await get(app, '/', after)).text()).toContain('user u1');
    // The old ID no longer works.
    expect(await (await get(app, '/', before)).text()).toContain('anonymous');
  });

  it('ends the session on sign-out and clears the cookie', async () => {
    const app = makeApp();
    const cookie = valueOf(cookieOf(await post(app, 'login', { id: 'u1' })));
    const out = await post(app, 'logout', {}, cookie);
    expect(cookieOf(out)).toMatch(/Max-Age=0/);
    expect(await (await get(app, '/', cookie)).text()).toContain('anonymous');
  });

  it('guards actions with signedIn', async () => {
    const app = makeApp();
    // A read action is called with GET.
    const read = (cookie = '') => app.fetch(new Request(`${origin}/actions/secret`, { headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) } }));
    expect((await read()).status).toBe(403);
    const cookie = valueOf(cookieOf(await post(app, 'login', { id: 'u9' })));
    expect(await (await read(cookie)).json()).toMatchObject({ message: 'hi u9' });
  });

  it('marks personal responses private and leaves static pages cacheable', async () => {
    const app = makeApp();
    const cookie = valueOf(cookieOf(await post(app, 'login', { id: 'u1' })));
    const personal = await get(app, '/', cookie);
    expect(personal.headers.get('cache-control')).toBe('private, no-store');
    expect(personal.headers.get('vary')).toContain('Cookie');
    expect((await get(app, '/plain')).headers.get('cache-control')).toBeNull();
  });

  it('ignores malformed cookies and clears cookies for sessions that no longer exist', async () => {
    const app = makeApp();
    expect(await (await get(app, '/', '__Host-pexis_session=../../etc')).text()).toContain('anonymous');
    const stale = await get(app, '/', `__Host-pexis_session=${'a'.repeat(43)}`);
    expect(cookieOf(stale)).toMatch(/Max-Age=0/);
  });

  it('expires idle sessions', async () => {
    const app = makeApp(memoryStore(), { idleSeconds: 1 });
    const cookie = valueOf(cookieOf(await post(app, 'login', { id: 'u1' })));
    await new Promise((r) => setTimeout(r, 1100));
    expect(await (await get(app, '/', cookie)).text()).toContain('anonymous');
  });
});

describe('endSessions', () => {
  function endApp(store: SessionStore = memoryStore()) {
    const login = defineAction({
      name: 'login',
      title: 'Log in',
      description: 'Signs in a test user.',
      risk: 'write',
      public: true,
      input: { id: field.text({ label: 'Id' }), fresh: field.boolean({ label: 'Fresh', optional: true }) },
      run: ({ id, fresh }, ctx) => {
        ctx.session.signIn({ id }, { fresh: fresh !== false });
        return { message: 'in' };
      },
    });
    const end = defineAction({
      name: 'end',
      title: 'End sessions',
      description: 'Ends every session of a user.',
      risk: 'write',
      public: true,
      input: { id: field.text({ label: 'Id' }), keep: field.boolean({ label: 'Keep', optional: true }) },
      run: async ({ id, keep }, ctx) => {
        await endSessions(ctx, id, { keepCurrent: keep === true });
        return { message: ctx.user ? `still ${ctx.user.id}` : 'out' };
      },
    });
    const recent = definePage({ path: '/recent', head: { title: 'Recent', description: 'Recent.' }, render: ({ ctx }) => <p>{signedInWithin(ctx, 300) ? 'recent' : 'not recent'}</p> });
    const page = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: ({ ctx }) => <p>{ctx.user ? `user ${ctx.user.id}` : 'anonymous'}</p> });
    return createApp({ origin, pages: [page, recent], actions: [login, end], plugins: [sessions({ store })] });
  }
  const call = (app: ReturnType<typeof endApp>, action: string, body: Record<string, string>, cookie = '') =>
    app.fetch(new Request(`${origin}/actions/${action}`, { method: 'POST', body: new URLSearchParams(body), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', ...(cookie ? { cookie } : {}) } }));
  const who = async (app: ReturnType<typeof endApp>, cookie: string) => (await (await app.fetch(new Request(`${origin}/`, { headers: { cookie } }))).text()).match(/<p>(.*?)<\/p>/)![1];

  it("ends every one of that user's sessions, and nobody else's", async () => {
    const app = endApp();
    const phone = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    const laptop = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    const other = valueOf(cookieOf(await call(app, 'login', { id: 'bob' })));
    const ended = await call(app, 'end', { id: 'ada' }, laptop);
    expect(await ended.json()).toMatchObject({ message: 'out' });
    expect(cookieOf(ended)).toMatch(/Max-Age=0/);
    expect(await who(app, phone)).toBe('anonymous');
    expect(await who(app, laptop)).toBe('anonymous');
    expect(await who(app, other)).toBe('user bob');
    // Signing in again afterwards works as usual.
    const again = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    expect(await who(app, again)).toBe('user ada');
  });

  it('keeps the current session with a new id when asked, and ends the rest', async () => {
    const app = endApp();
    const phone = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    const laptop = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    const kept = await call(app, 'end', { id: 'ada', keep: 'true' }, laptop);
    expect(await kept.json()).toMatchObject({ message: 'still ada' });
    const renewed = valueOf(cookieOf(kept));
    expect(renewed).not.toBe(laptop);
    expect(await who(app, renewed)).toBe('user ada');
    // Kept sessions survive later requests too, and the old id is gone.
    expect(await who(app, renewed)).toBe('user ada');
    expect(await who(app, laptop)).toBe('anonymous');
    expect(await who(app, phone)).toBe('anonymous');
  });

  it('keeps its mark under a key no session can have, and costs one read per signed-in request', async () => {
    const inner = memoryStore();
    const reads: string[] = [];
    const writes: string[] = [];
    const spy: SessionStore = { get: (k) => (reads.push(k), inner.get(k)), set: (k, v, e) => (writes.push(k), inner.set(k, v, e)), delete: (k) => inner.delete(k) };
    const app = endApp(spy);
    const cookie = valueOf(cookieOf(await call(app, 'login', { id: 'ada' })));
    reads.length = 0;
    await who(app, cookie);
    expect(reads).toEqual([await sha256(cookie.split('=')[1]!), await sha256('pexis-user:ada')]);
    writes.length = 0;
    await call(app, 'end', { id: 'ada' });
    expect(writes).toEqual([await sha256('pexis-user:ada')]);
    // The mark is never mistaken for a session: it has no user.
    expect((await inner.get(await sha256('pexis-user:ada')))!.user).toBeNull();
  });

  it('fails clearly without sessions()', async () => {
    const end = defineAction({ name: 'end', title: 'End', description: 'Ends.', risk: 'write', public: true, input: {}, run: async (_i, ctx) => (await endSessions(ctx, 'ada'), { message: 'ok' }) });
    const app = createApp({ origin, actions: [end] });
    const res = await app.fetch(new Request(`${origin}/actions/end`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: '{}' }));
    expect(res.status).toBe(500);
  });
});

describe('fresh sign-ins', () => {
  it('count for signedInWithin only when the sign-in proved the person is here', async () => {
    const login = defineAction({
      name: 'login',
      title: 'Log in',
      description: 'Signs in a test user.',
      risk: 'write',
      public: true,
      input: { fresh: field.boolean({ label: 'Fresh', optional: true }) },
      run: ({ fresh }, ctx) => {
        ctx.session.signIn({ id: 'ada' }, fresh === false ? { fresh: false } : undefined);
        return { message: 'in' };
      },
    });
    const recent = definePage({ path: '/', head: { title: 'Recent', description: 'Recent.' }, render: ({ ctx }) => <p>{ctx.user ? 'in' : 'out'} {signedInWithin(ctx, 300) ? 'recent' : 'not recent'} {String(ctx.session.signedInAt === null)}</p> });
    const app = createApp({ origin, pages: [recent], actions: [login], plugins: [sessions()] });
    const signIn = async (body: Record<string, string>) =>
      valueOf(cookieOf(await app.fetch(new Request(`${origin}/actions/login`, { method: 'POST', body: new URLSearchParams(body), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }))));
    const page = async (cookie: string) => (await (await app.fetch(new Request(`${origin}/`, { headers: { cookie } }))).text()).match(/<p>(.*?)<\/p>/)![1];
    expect(await page(await signIn({ fresh: 'true' }))).toBe('in recent false');
    expect(await page(await signIn({ fresh: 'false' }))).toBe('in not recent true');
  });
});

describe('agent requests', () => {
  it('use the person the grant names, ignore cookies, write nothing and have no recent sign-in', async () => {
    const seen: Record<string, unknown> = {};
    const who = defineAction({
      name: 'who',
      title: 'Who',
      description: 'Says who is asking.',
      risk: 'read',
      input: {},
      run: (_, ctx) => {
        seen.user = ctx.user;
        seen.signedInAt = ctx.session.signedInAt;
        try {
          ctx.session.set('x', 1);
        } catch (error) {
          seen.write = (error as Error).message;
        }
        return { message: 'ok' };
      },
    });
    const app = createApp({ origin: 'https://example.com', actions: [who], plugins: [sessions()] });
    const res = await app.fetch(new Request('https://example.com/actions/who', { headers: { accept: 'application/json', cookie: '__Host-pexis-session=forged' } }), {
      agent: { user: { id: 'u7' }, clientId: 'https://client.example/m.json', scopes: ['actions:read'], grantId: 'g' },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(seen).toEqual({ user: { id: 'u7' }, signedInAt: null, write: 'An agent request cannot write to the session.' });
  });
});

describe('whenSessionsEnd', () => {
  it('runs what a plugin asked for when endSessions() ends a user’s sessions in the request', async () => {
    const ended: [string, number][] = [];
    const listening = definePlugin({
      name: 'listening',
      setup(api) {
        api.use((ctx, next) => {
          whenSessionsEnd(ctx, (userId, at) => {
            ended.push([userId, at]);
          });
          return next();
        });
        api.route('POST', '/end', async (ctx) => {
          await endSessions(ctx, 'u7');
          return new Response('ok');
        });
        api.route('POST', '/nothing', () => new Response('ok'));
      },
    });
    const app = createApp({ origin, plugins: [sessions(), listening] });
    await app.fetch(new Request(`${origin}/nothing`, { method: 'POST', headers: { origin } }));
    expect(ended).toEqual([]);
    const before = Date.now();
    await app.fetch(new Request(`${origin}/end`, { method: 'POST', headers: { origin } }));
    expect(ended).toHaveLength(1);
    expect(ended[0]![0]).toBe('u7');
    expect(ended[0]![1]).toBeGreaterThanOrEqual(before);
  });
});

// PEX-147: an existing backend that owns accounts and sessions could not set ctx.user.
describe('sessions({ userFrom })', () => {
  const page = definePage({
    path: '/me',
    head: { title: 'Me', description: 'Who is signed in.' },
    render: ({ ctx }) => <p>{ctx.user ? `Hello, ${ctx.user.name} (${ctx.session.signedInAt ?? 'not recent'})` : 'Signed out'}</p>,
  });
  const staffOnly = defineAction({
    name: 'staff_note',
    title: 'Leave a note',
    description: 'Staff only.',
    risk: 'write',
    permission: (ctx) => ctx.user?.id === 'u1',
    input: {},
    run: (_input, ctx) => {
      ctx.session.set('noted', true);
      return { message: 'Noted.' };
    },
  });
  const trySignIn = defineAction({
    name: 'try_sign_in',
    title: 'Sign in here',
    description: 'Not allowed with userFrom.',
    risk: 'write',
    public: true,
    input: {},
    run: (_input, ctx) => {
      ctx.session.signIn({ id: 'x' });
      return { message: 'in' };
    },
  });
  const calls: string[] = [];
  const app = createApp({
    origin,
    pages: [page],
    actions: [staffOnly, trySignIn],
    plugins: [
      sessions({
        userFrom: async (ctx) => {
          const cookie = ctx.request.headers.get('cookie') ?? '';
          calls.push(cookie);
          if (cookie.includes('backend=down')) throw new Error('API unreachable');
          return cookie.includes('backend=ada') ? { user: { id: 'u1', name: 'Ada' }, signedInAt: 1234 } : null;
        },
      }),
    ],
  });
  const post = (name: string, cookie: string) =>
    app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', body: '{}', headers: { origin, cookie, 'content-type': 'application/json', accept: 'application/json' } }));

  it('takes ctx.user and signedInAt from the app’s own lookup, once per request', async () => {
    calls.length = 0;
    const html = await (await app.fetch(new Request(`${origin}/me`, { headers: { cookie: 'backend=ada' } }))).text();
    expect(html).toContain('Hello, Ada (1234)');
    expect(calls).toEqual(['backend=ada']);
    expect(await (await app.fetch(new Request(`${origin}/me`))).text()).toContain('Signed out');
  });

  it('lets permissions use it, keeps values in Pexis’s session but never the user', async () => {
    expect((await post('staff_note', 'backend=bob')).status).toBe(403);
    const res = await post('staff_note', 'backend=ada');
    expect(res.status).toBe(200);
    // The Pexis session cookie holds only the value; without the backend's cookie it is signed out.
    const pexis = res.headers.get('set-cookie')!.split(';')[0]!;
    expect(await (await app.fetch(new Request(`${origin}/me`, { headers: { cookie: pexis } }))).text()).toContain('Signed out');
  });

  it('treats a failed lookup as signed out, and refuses signIn()', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await (await app.fetch(new Request(`${origin}/me`, { headers: { cookie: 'backend=down' } }))).text()).toContain('Signed out');
    expect(error.mock.calls.join(' ')).toContain('API unreachable');
    expect((await post('try_sign_in', '')).status).toBe(500);
    error.mockRestore();
  });
});

// PEX-149: an idle session ended with no warning, and a short limit ended active sessions.
describe('idle limits and the warning', () => {
  const page = definePage({ path: '/form', head: { title: 'Form', description: 'A long form.' }, render: ({ ctx }) => <p>{ctx.user ? `user ${ctx.user.id}` : 'anonymous'}</p> });
  const login = defineAction({
    name: 'login',
    title: 'Log in',
    description: 'Signs in a test user.',
    risk: 'write',
    public: true,
    input: { id: field.text({ label: 'Id' }) },
    run: ({ id }, ctx) => {
      ctx.session.signIn({ id, name: id });
      return { message: 'in' };
    },
  });
  const make = (opts: Parameters<typeof sessions>[0]) => createApp({ origin, pages: [page], actions: [login], plugins: [sessions(opts)] });
  const signIn = async (app: ReturnType<typeof make>, id: string) =>
    cookieOf(await app.fetch(new Request(`${origin}/actions/login`, { method: 'POST', body: JSON.stringify({ id }), headers: { origin, 'content-type': 'application/json', accept: 'application/json' } }))).split(';')[0]!;
  const visit = (app: ReturnType<typeof make>, cookie: string) => app.fetch(new Request(`${origin}/form`, { headers: { cookie } }));

  it('keeps a session in use when the limit is under an hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const app = make({ idleSeconds: 600 });
      const cookie = await signIn(app, 'ada');
      for (let i = 0; i < 4; i++) {
        vi.advanceTimersByTime(400_000);
        expect(await (await visit(app, cookie)).text()).toContain('user ada');
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives each person their own limit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const app = make({ idleSeconds: (user) => (user?.id === 'strict' ? 60 : 3600) });
      const strict = await signIn(app, 'strict');
      const relaxed = await signIn(app, 'relaxed');
      vi.advanceTimersByTime(120_000);
      expect(await (await visit(app, strict)).text()).toContain('anonymous');
      expect(await (await visit(app, relaxed)).text()).toContain('user relaxed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the warning on pages for signed-in people, and staying resets the time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const app = make({ idleSeconds: 900, idleWarning: { secondsBefore: 60, signInUrl: '/sign-in' } });
      expect(await (await app.fetch(new Request(`${origin}/form`))).text()).not.toContain('px-idle');
      const cookie = await signIn(app, 'ada');
      vi.advanceTimersByTime(30_000);
      const html = await (await visit(app, cookie)).text();
      expect(html).toMatch(/<dialog id="px-idle" aria-labelledby="px-idle-title" data-idle="900" data-warn="60" data-remaining="870" data-stay="\/pexis\/session\/stay" data-sign-in="\/sign-in">/);
      expect(html).toContain('<button type="button" data-stay autofocus>Stay signed in</button>');
      expect(html).toMatch(/<script type="module" src="\/pexis\/session\/idle.js" nonce="[^"]+"><\/script>/);
      const script = await app.fetch(new Request(`${origin}/pexis/session/idle.js`));
      expect(script.headers.get('content-type')).toContain('text/javascript');
      vi.advanceTimersByTime(800_000);
      const stay = await app.fetch(new Request(`${origin}/pexis/session/stay`, { method: 'POST', headers: { origin, cookie, 'sec-fetch-site': 'same-origin', accept: 'application/json' } }));
      expect(await stay.json()).toEqual({ remaining: 900 });
      vi.advanceTimersByTime(800_000);
      expect(await (await visit(app, cookie)).text()).toContain('user ada');
      const signedOut = await app.fetch(new Request(`${origin}/pexis/session/stay`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } }));
      expect(signedOut.status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });
});
