import { createApp, defineAction, definePage } from '@pexis/core';
import { memoryStore, sessions, signedInWithin } from '@pexis/sessions';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { auth, oidc, requireRecentSignIn, requireUser, safeReturnTo } from '../src/index.js';
import { microsoft } from '../src/providers.js';
import { base64urlDecode, base64urlEncode } from '../src/jwt.js';

const origin = 'https://app.example';
const issuer = 'https://id.example';

// --- A fake OpenID Connect provider -------------------------------------------------

let signingKey: CryptoKey;
let otherKey: CryptoKey;
let publicJwk: JsonWebKey;

async function rsa() {
  return crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
}

beforeAll(async () => {
  const main = await rsa();
  signingKey = main.privateKey;
  publicJwk = { ...(await crypto.subtle.exportKey('jwk', main.publicKey)), kid: 'k1', use: 'sig', alg: 'RS256' } as JsonWebKey;
  otherKey = (await rsa()).privateKey;
});

async function sign(claims: Record<string, unknown>, key = signingKey, header: Record<string, unknown> = { alg: 'RS256', kid: 'k1' }) {
  const input = `${base64urlEncode(JSON.stringify(header))}.${base64urlEncode(JSON.stringify(claims))}`;
  if (header.alg === 'none') return `${input}.`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  return `${input}.${base64urlEncode(new Uint8Array(sig))}`;
}

interface Pending {
  challenge: string;
  nonce: string;
  used?: boolean;
}
let pending: Pending;
let tamper: (claims: Record<string, unknown>) => Promise<string> | string = (c) => sign(c);

const fakeFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.href === `${issuer}/.well-known/openid-configuration`) {
    return Response.json({ issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks` });
  }
  if (url.href === `${issuer}/jwks`) return Response.json({ keys: [publicJwk] });
  if (url.href === `${issuer}/token`) {
    const body = new URLSearchParams(String(init?.body));
    // PKCE: the verifier must hash to the challenge sent at the start.
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body.get('code_verifier') ?? '')));
    if (base64urlEncode(digest) !== pending.challenge || body.get('code') !== 'good-code' || body.get('client_secret') !== 'shh' || pending.used) {
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    }
    // Like every provider, a code works once.
    pending.used = true;
    const now = Math.floor(Date.now() / 1000);
    const id_token = await tamper({ iss: issuer, aud: 'client', sub: 'user-42', nonce: pending.nonce, iat: now, exp: now + 300, email: 'ada@example.com', email_verified: true, name: 'Ada' });
    return Response.json({ access_token: 'at', token_type: 'Bearer', id_token });
  }
  return new Response('not found', { status: 404 });
});

const account = definePage({
  path: '/account',
  index: false,
  load: (ctx) => requireUser(ctx) ?? ctx.user!,
  head: { title: 'Account', description: 'Your account.' },
  render: ({ data }) => <p>Hello {data.name} ({data.id}, {data.email})</p>,
});

function makeApp() {
  return createApp({
    origin,
    pages: [account],
    plugins: [sessions({ store: memoryStore() }), auth({ providers: [oidc({ id: 'test', name: 'Test ID', issuer, clientId: 'client', clientSecret: 'shh' })], fetch: fakeFetch as unknown as typeof fetch })],
  });
}

const cookies = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!);

async function start(app: ReturnType<typeof makeApp>, returnTo = '/account') {
  const res = await app.fetch(new Request(`${origin}/auth/test/start?returnTo=${encodeURIComponent(returnTo)}`));
  expect(res.status).toBe(303);
  const location = new URL(res.headers.get('location')!);
  pending = { challenge: location.searchParams.get('code_challenge')!, nonce: location.searchParams.get('nonce')! };
  return { location, binding: cookies(res)[0]!, state: location.searchParams.get('state')! };
}

const callback = (app: ReturnType<typeof makeApp>, query: Record<string, string>, cookie: string) =>
  app.fetch(new Request(`${origin}/auth/test/callback?${new URLSearchParams(query)}`, { headers: cookie ? { cookie } : {} }));

const quiet = async <T,>(fn: () => Promise<T>): Promise<T> => {
  const err = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = err;
  }
};

describe('sign-in flow', () => {
  it('sends unsigned visitors to the sign-in page, then signs them in and back', async () => {
    tamper = (c) => sign(c);
    const app = makeApp();
    const gate = await app.fetch(new Request(`${origin}/account`));
    expect(gate.headers.get('location')).toBe(`${origin}/auth/sign-in?returnTo=%2Faccount`);
    const signInPage = await (await app.fetch(new Request(`${origin}/auth/sign-in?returnTo=%2Faccount`))).text();
    expect(signInPage).toContain('href="/auth/test/start?returnTo=%2Faccount"');
    expect(signInPage).toContain('Continue with Test ID');

    const { location, binding, state } = await start(app);
    expect(location.origin + location.pathname).toBe(`${issuer}/authorize`);
    for (const [k, v] of Object.entries({ response_type: 'code', client_id: 'client', redirect_uri: `${origin}/auth/test/callback`, code_challenge_method: 'S256' })) {
      expect(location.searchParams.get(k)).toBe(v);
    }
    expect(binding).toMatch(/^__Host-pexis_auth=/);

    const done = await callback(app, { code: 'good-code', state }, binding);
    expect(done.status).toBe(303);
    expect(done.headers.get('location')).toBe('/account');
    const session = cookies(done).find((c) => c.startsWith('__Host-pexis_session='))!;
    const page = await (await app.fetch(new Request(`${origin}/account`, { headers: { cookie: session } }))).text();
    expect(page).toContain('Hello Ada (test:user-42, ada@example.com)');
  });

  it('finishes a sign-in on another server than the one that started it', async () => {
    // Lambda, Cloud Run and Workers send each request to any of several instances.
    tamper = (c) => sign(c);
    const store = memoryStore();
    const instance = () =>
      createApp({ origin, pages: [account], plugins: [sessions({ store }), auth({ providers: [oidc({ id: 'test', name: 'Test ID', issuer, clientId: 'client', clientSecret: 'shh' })], fetch: fakeFetch as unknown as typeof fetch })] });
    const { binding, state } = await start(instance());
    const done = await callback(instance(), { code: 'good-code', state }, binding);
    expect(done.headers.get('location')).toBe('/account');
  });

  it('refuses a replayed callback and clears the browser flow', async () => {
    tamper = (c) => sign(c);
    const app = makeApp();
    const { binding, state } = await start(app);
    const first = await callback(app, { code: 'good-code', state }, binding);
    expect(first.headers.get('location')).toBe('/account');
    expect(first.headers.getSetCookie().some((c) => c.startsWith('__Host-pexis_auth=;') && c.includes('Max-Age=0'))).toBe(true);
    const again = await quiet(() => callback(app, { code: 'good-code', state }, binding));
    expect(again.headers.get('location')).toMatch(/error=/);
    expect(cookies(again).some((c) => c.startsWith('__Host-pexis_session=') && c.length > 30)).toBe(false);
  });

  it('refuses a flow cookie that was altered or made up', async () => {
    tamper = (c) => sign(c);
    const app = makeApp();
    const { binding, state } = await start(app);
    expect((await callback(app, { code: 'good-code', state }, '__Host-pexis_auth=bm90LWpzb24')).headers.get('location')).toMatch(/error=expired/);
    // Another provider's flow does not finish this one.
    const value = binding.split('=')[1]!;
    const flow = JSON.parse(new TextDecoder().decode(base64urlDecode(value)));
    const other = `__Host-pexis_auth=${base64urlEncode(JSON.stringify({ ...flow, provider: 'other' }))}`;
    expect((await callback(app, { code: 'good-code', state }, other)).headers.get('location')).toMatch(/error=expired/);
  });

  it('refuses a callback without the browser binding (login CSRF)', async () => {
    tamper = (c) => sign(c);
    const app = makeApp();
    const { state } = await start(app);
    const res = await callback(app, { code: 'good-code', state }, '__Host-pexis_auth=someone-else');
    expect(res.headers.get('location')).toMatch(/error=expired/);
    expect(cookies(res).some((c) => c.startsWith('__Host-pexis_session=') && c.length > 30)).toBe(false);
  });

  it('refuses an unknown state', async () => {
    const app = makeApp();
    const { binding } = await start(app);
    expect((await callback(app, { code: 'good-code', state: 'made-up' }, binding)).headers.get('location')).toMatch(/error=expired/);
  });

  for (const [name, forge] of [
    ['a token signed with another key', (c: Record<string, unknown>) => sign(c, otherKey)],
    ['an unsigned token (alg none)', (c: Record<string, unknown>) => sign(c, signingKey, { alg: 'none', kid: 'k1' })],
    ['a token for another application', (c: Record<string, unknown>) => sign({ ...c, aud: 'someone-else' })],
    ['a token from another issuer', (c: Record<string, unknown>) => sign({ ...c, iss: 'https://evil.example' })],
    ['a token with the wrong nonce', (c: Record<string, unknown>) => sign({ ...c, nonce: 'replayed' })],
    ['an expired token', (c: Record<string, unknown>) => sign({ ...c, exp: 1000 })],
  ] as const) {
    it(`refuses ${name}`, async () => {
      tamper = forge;
      const app = makeApp();
      const { binding, state } = await start(app);
      const res = await quiet(() => callback(app, { code: 'good-code', state }, binding));
      expect(res.headers.get('location')).toMatch(/error=failed/);
      expect(cookies(res).some((c) => c.startsWith('__Host-pexis_session='))).toBe(false);
    });
  }

  it('refuses a stolen code without the PKCE verifier', async () => {
    tamper = (c) => sign(c);
    const app = makeApp();
    const { binding, state } = await start(app);
    pending.challenge = 'a-different-challenge';
    const res = await quiet(() => callback(app, { code: 'good-code', state }, binding));
    expect(res.headers.get('location')).toMatch(/error=failed/);
  });

  it('reports a canceled sign-in plainly', async () => {
    const app = makeApp();
    const { binding, state } = await start(app);
    const res = await callback(app, { error: 'access_denied', state }, binding);
    expect(res.headers.get('location')).toMatch(/error=denied/);
    const page = await (await app.fetch(new Request(`${origin}${res.headers.get('location')}`))).text();
    expect(page).toContain('<p role="alert">Sign-in was canceled.</p>');
  });

  it('never sends people to another site after signing in', async () => {
    for (const evil of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/ok\u0000']) expect(safeReturnTo(evil)).toBe('/');
    expect(safeReturnTo('/account?tab=2')).toBe('/account?tab=2');
    tamper = (c) => sign(c);
    const app = makeApp();
    const { binding, state } = await start(app, 'https://evil.example/phish');
    expect((await callback(app, { code: 'good-code', state }, binding)).headers.get('location')).toBe('/');
  });

  it('signs out with a POST only', async () => {
    const app = makeApp();
    const get = await app.fetch(new Request(`${origin}/auth/sign-out`));
    expect(get.status).toBe(405);
    expect(get.headers.get('allow')).toBe('POST');
    const out = await app.fetch(new Request(`${origin}/auth/sign-out`, { method: 'POST', headers: { origin } }));
    expect(out.status).toBe(303);
    expect((await app.fetch(new Request(`${origin}/auth/sign-out`, { method: 'POST', headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }))).status).toBe(403);
  });

  it('needs the sessions plugin listed first', () => {
    expect(() => createApp({ origin, plugins: [auth({ providers: [] })] })).toThrow(/needs "sessions"/);
  });
});

describe('sign-in hardening', () => {
  it('limits how many sign-ins one client can start', async () => {
    const app = makeApp();
    const begin = () => app.fetch(new Request(`${origin}/auth/test/start`), { clientAddress: '203.0.113.7' });
    for (let i = 0; i < 20; i++) expect((await begin()).status).toBe(303);
    const refused = await begin();
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBeTruthy();
    // Someone else can still sign in.
    expect((await app.fetch(new Request(`${origin}/auth/test/start`), { clientAddress: '198.51.100.1' })).status).toBe(303);
  });

  it('refuses an oversized callback body without reading it all', async () => {
    const app = makeApp();
    const huge = new URLSearchParams({ state: 'x', code: 'y'.repeat(70_000) }).toString();
    const res = await app.fetch(new Request(`${origin}/auth/test/callback`, { method: 'POST', body: huge, headers: { 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(res.status).toBe(413);
  });

  it('keeps an issuer that ends in "/" exactly, as Auth0 publishes it', async () => {
    const slashed = 'https://tenant.id.example/';
    const seen: string[] = [];
    const discovery = (async (input: string | URL | Request) => {
      const url = String(input instanceof Request ? input.url : input);
      seen.push(url);
      return Response.json({ issuer: slashed, authorization_endpoint: `${slashed}authorize`, token_endpoint: `${slashed}oauth/token`, jwks_uri: `${slashed}.well-known/jwks.json` });
    }) as typeof fetch;
    const app = createApp({ origin, pages: [account], plugins: [sessions({ store: memoryStore() }), auth({ providers: [oidc({ id: 'auth0', name: 'Auth0', issuer: slashed, clientId: 'c', clientSecret: 's' })], fetch: discovery })] });
    const res = await app.fetch(new Request(`${origin}/auth/auth0/start`));
    expect(res.status).toBe(303);
    expect(seen[0]).toBe('https://tenant.id.example/.well-known/openid-configuration');
  });

  it('asks for a Microsoft tenant ID, since tokens never carry the domain', () => {
    expect(() => microsoft({ clientId: 'c', clientSecret: 's', tenant: 'contoso.com' })).toThrow(/tenant ID/);
    expect(microsoft({ clientId: 'c', clientSecret: 's', tenant: '72F988BF-86F1-41AF-91AB-2D7CD011DB47' }).issuer).toContain('72f988bf-86f1-41af-91ab-2d7cd011db47');
    expect(microsoft({ clientId: 'c', clientSecret: 's' }).issuer).toContain('/common/');
  });
});

describe('signing keys', () => {
  it('share one fetch when many tokens arrive with an unknown key at once', async () => {
    const { KeySet } = await import('../src/jwt.js');
    let calls = 0;
    const keys = new KeySet('https://id.example/jwks', (async () => (calls++, await new Promise((r) => setTimeout(r, 5)), Response.json({ keys: [] }))) as unknown as typeof fetch);
    await Promise.allSettled(Array.from({ length: 20 }, () => keys.get('unknown')));
    expect(calls).toBe(1);
  });
});

describe('signing in again before something sensitive', () => {
  afterEach(() => vi.useRealTimers());

  it('asks for credentials again once the sign-in is old, and needs the provider to prove it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    tamper = (c) => sign(c);
    const settings = definePage({
      path: '/settings',
      index: false,
      load: (ctx) => requireRecentSignIn(ctx, 300) ?? ctx.user!,
      head: { title: 'Settings', description: 'Your settings.' },
      render: ({ data }) => <p>Settings for {data.name}</p>,
    });
    const deleteAccount = defineAction({ name: 'delete_account', title: 'Delete account', description: 'Deletes it.', risk: 'irreversible', permission: (ctx) => signedInWithin(ctx, 300), input: {}, run: () => ({ message: 'Deleted.' }) });
    const app = createApp({
      origin,
      pages: [settings],
      actions: [deleteAccount],
      plugins: [sessions({ store: memoryStore() }), auth({ providers: [oidc({ id: 'test', name: 'Test ID', issuer, clientId: 'client', clientSecret: 'shh' })], fetch: fakeFetch as unknown as typeof fetch })],
    });
    const first = await start(app as never, '/settings');
    const signedIn = await callback(app as never, { code: 'good-code', state: first.state }, first.binding);
    const session = cookies(signedIn).find((c) => c.startsWith('__Host-pexis_session='))!;
    const visit = (path: string, init: RequestInit = {}) => app.fetch(new Request(`${origin}${path}`, { ...init, headers: { cookie: session, ...(init.headers ?? {}) } }));
    const del = () => visit('/actions/delete_account', { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{}' });

    // Just signed in, but the provider was not asked for credentials and may
    // have remembered the person (a browser left signed in there): signed in,
    // yet not recently enough for this (a fresh=1 link means signed in).
    expect((await visit('/settings')).headers.get('location')).toBe(`${origin}/auth/sign-in?fresh=1&returnTo=%2Fsettings`);
    expect((await del()).status).toBe(403);

    // Ten minutes later: still sent to sign in again, and the action refuses.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    const gate = await visit('/settings');
    expect(gate.headers.get('location')).toBe(`${origin}/auth/sign-in?fresh=1&returnTo=%2Fsettings`);
    expect((await del()).status).toBe(403);
    const page = await (await visit('/auth/sign-in?fresh=1&returnTo=%2Fsettings')).text();
    expect(page).toContain('For your security, sign in again to continue.');
    expect(page).toContain('href="/auth/test/start?returnTo=%2Fsettings&amp;fresh=1"');

    // The provider is asked for credentials, not a remembered session.
    const again = await app.fetch(new Request(`${origin}/auth/test/start?returnTo=%2Fsettings&fresh=1`));
    const location = new URL(again.headers.get('location')!);
    expect(location.searchParams.get('prompt')).toBe('login');
    expect(location.searchParams.get('max_age')).toBe('0');
    pending = { challenge: location.searchParams.get('code_challenge')!, nonce: location.searchParams.get('nonce')! };
    const binding = cookies(again)[0]!;

    // A provider that skipped the credentials (no recent auth_time) is not proof.
    const stale = await callback(app as never, { code: 'good-code', state: location.searchParams.get('state')! }, binding);
    expect(stale.headers.get('location')).toMatch(/error=stale/);

    // With a fresh auth_time, the person is back where they were going.
    const retry = await app.fetch(new Request(`${origin}/auth/test/start?returnTo=%2Fsettings&fresh=1`));
    const retryLocation = new URL(retry.headers.get('location')!);
    pending = { challenge: retryLocation.searchParams.get('code_challenge')!, nonce: retryLocation.searchParams.get('nonce')! };
    tamper = (c) => sign({ ...c, auth_time: Math.floor(Date.now() / 1000) });
    const fresh = await callback(app as never, { code: 'good-code', state: retryLocation.searchParams.get('state')! }, cookies(retry)[0]!);
    expect(fresh.headers.get('location')).toBe('/settings');
    const freshSession = cookies(fresh).find((c) => c.startsWith('__Host-pexis_session='))!;
    const res = await app.fetch(new Request(`${origin}/settings`, { headers: { cookie: freshSession } }));
    expect(await res.text()).toContain('Settings for Ada');
    const delFresh = () => app.fetch(new Request(`${origin}/actions/delete_account`, { method: 'POST', headers: { cookie: freshSession, accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{}' }));
    expect((await delFresh()).status).toBe(200);
    // Ten minutes after that, it is old again.
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect((await delFresh()).status).toBe(403);
    tamper = (c) => sign(c);
  });
});
