import { createApp, definePlugin, memoryRateStore, type BearerCheck } from '@pexis/core';
import { endSessions, sessions, type User } from '@pexis/sessions';
import { describe, expect, it, vi } from 'vitest';
import { memoryOAuthStore, oauthServer, type MetadataFetch } from '../src/server/index.js';

const ORIGIN = 'https://site.example.com';
const CLIENT = 'https://client.example.com/oauth/meta.json';
const REDIRECT = 'http://127.0.0.1:3333/callback';
const RESOURCE = `${ORIGIN}/pexis/mcp`;
const VERIFIER = 'v'.repeat(50);

async function s256(v: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  return btoa(String.fromCharCode(...d)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const metadata: MetadataFetch = async (url) => ({
  status: 200,
  headers: new Headers({ 'content-type': 'application/json' }),
  body: new TextEncoder().encode(JSON.stringify({ client_id: url.href, client_name: 'Example <b>Client</b>', redirect_uris: [REDIRECT, 'https://client.example.com/cb'] })),
});

function setup(users: Record<string, User | null> = { u1: { id: 'u1', email: 'ada@example.com' } }) {
  const seen: (BearerCheck | undefined)[] = [];
  // Stands in for a sign-in provider, and for the MCP endpoint.
  const testing = definePlugin({
    name: 'testing',
    setup(api) {
      api.route('POST', '/test/sign-in', (ctx) => {
        ctx.session.signIn({ id: 'u1', email: 'ada@example.com' });
        return new Response('ok');
      });
      // What a password change or reset does.
      api.route('POST', '/test/end-sessions', async (ctx) => {
        await endSessions(ctx, 'u1', { keepCurrent: true });
        return new Response('ok');
      });
      api.route('POST', '/pexis/mcp', (ctx) => {
        seen.push(ctx.bearer);
        return new Response('ok');
      });
      api.route('GET', '/elsewhere', (ctx) => {
        seen.push(ctx.bearer);
        return new Response('ok');
      });
    },
  });
  const app = createApp({
    origin: ORIGIN,
    plugins: [sessions(), oauthServer({ loadUser: (id) => users[id] ?? null, clients: [CLIENT], fetchMetadata: metadata, store: memoryOAuthStore() }), testing],
  });
  let cookie = '';
  const fetch = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookie && !headers.has('cookie')) headers.set('cookie', cookie);
    const res = await app.fetch(new Request(new URL(path, ORIGIN), { ...init, headers }));
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return res;
  };
  const browserPost = (path: string, body: Record<string, string>, extra: Record<string, string> = {}) =>
    fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...extra },
      body: new URLSearchParams(body),
    });
  const tokenPost = (body: Record<string, string>) =>
    app.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) }));
  const callMcp = async (token: string) => {
    await app.fetch(new Request(`${ORIGIN}/pexis/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}` } }));
    return seen.at(-1);
  };
  return { app, fetch, browserPost, tokenPost, callMcp, seen, signIn: () => fetch('/test/sign-in', { method: 'POST', headers: { origin: ORIGIN } }) };
}

async function authorizeUrl(over: Record<string, string | null> = {}) {
  const params: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'actions:read actions:write',
    resource: RESOURCE,
    ...over,
  };
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null) q.set(k, v);
  return `/oauth/authorize?${q}`;
}

/** Signs in, consents, and returns the code. */
async function consent(t: ReturnType<typeof setup>, over: Record<string, string | null> = {}) {
  await t.signIn();
  const start = await t.fetch(await authorizeUrl(over));
  expect(start.status).toBe(303);
  const page = await t.fetch(start.headers.get('location')!);
  expect(page.status).toBe(200);
  const html = await page.text();
  const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
  const decided = await t.browserPost('/oauth/authorize', { request, decision: 'allow' });
  expect(decided.status).toBe(303);
  return new URL(decided.headers.get('location')!);
}

describe('discovery', () => {
  it('publishes the protected resource and authorization server metadata', async () => {
    const t = setup();
    const pr = await (await t.fetch('/.well-known/oauth-protected-resource/pexis/mcp')).json();
    expect(pr).toEqual({ resource: RESOURCE, authorization_servers: [ORIGIN], scopes_supported: ['actions:read', 'actions:write'], bearer_methods_supported: ['header'] });
    const as = await (await t.fetch('/.well-known/oauth-authorization-server')).json();
    expect(as).toMatchObject({
      issuer: ORIGIN,
      code_challenge_methods_supported: ['S256'],
      client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true,
      token_endpoint_auth_methods_supported: ['none'],
    });
    expect(as.registration_endpoint).toBeUndefined();
  });
});

describe('the authorization request', () => {
  it('shows every problem on a page and never redirects to the app', async () => {
    const t = setup();
    const cases: [Record<string, string | null>, string][] = [
      [{ client_id: null }, 'client_id'],
      [{ client_id: 'https://other.example.com/meta.json' }, 'not allowed'],
      [{ client_id: 'https://127.0.0.1/meta.json' }, 'IP address'],
      [{ redirect_uri: 'https://evil.example.com/phish' }, 'did not register'],
      [{ response_type: 'token' }, 'response_type'],
      [{ code_challenge_method: 'plain' }, 'PKCE'],
      [{ code_challenge: null }, 'PKCE'],
      [{ resource: null }, 'resource'],
      [{ resource: 'https://other.example.com/pexis/mcp' }, 'resource'],
      [{ scope: 'admin' }, 'scope'],
    ];
    for (const [over, text] of cases) {
      const res = await t.fetch(await authorizeUrl(over));
      expect(res.status, JSON.stringify(over)).toBe(400);
      expect(res.headers.get('location')).toBeNull();
      expect(await res.text()).toContain(text);
    }
  });

  it('keeps the request on the server and asks the person to sign in', async () => {
    const t = setup();
    const start = await t.fetch(await authorizeUrl());
    expect(start.status).toBe(303);
    const short = new URL(start.headers.get('location')!);
    expect(short.origin).toBe(ORIGIN);
    expect(short.pathname + short.search).toMatch(/^\/oauth\/authorize\?request=[\w-]{43}$/);
    const page = await t.fetch(short.href);
    expect(page.status).toBe(303);
    expect(new URL(page.headers.get('location')!, ORIGIN).search).toBe(`?returnTo=${encodeURIComponent(short.pathname + short.search)}`);
  });

  it('shows the app by its address, escapes its name, and locks the page down', async () => {
    const t = setup();
    await t.signIn();
    const start = await t.fetch(await authorizeUrl());
    const page = await t.fetch(start.headers.get('location')!);
    const html = await page.text();
    expect(html).toContain('<strong>client.example.com</strong>');
    expect(html).toContain('Example &lt;b&gt;Client&lt;/b&gt;');
    expect(html).toContain('an app running on this computer');
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("form-action 'self' http://127.0.0.1:3333");
    expect(page.headers.get('x-frame-options')).toBe('DENY');
    expect(page.headers.get('cache-control')).toContain('no-store');
  });

  it('takes the decision only from the signed-in person in a browser, once', async () => {
    const t = setup();
    await t.signIn();
    const start = await t.fetch(await authorizeUrl());
    const html = await (await t.fetch(start.headers.get('location')!)).text();
    const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
    expect((await t.browserPost('/oauth/authorize', { request, decision: 'allow' }, { 'sec-fetch-mode': 'cors' })).status).toBe(403);
    expect((await t.browserPost('/oauth/authorize', { request, decision: 'allow' }, { 'sec-fetch-dest': 'iframe' })).status).toBe(403);
    expect((await t.browserPost('/oauth/authorize', { request, decision: 'allow' }, { authorization: 'Bearer x' })).status).toBe(403);
    const ok = await t.browserPost('/oauth/authorize', { request, decision: 'allow' });
    expect(ok.status).toBe(303);
    const back = new URL(ok.headers.get('location')!);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get('state')).toBe('xyz');
    expect(back.searchParams.get('iss')).toBe(ORIGIN);
    expect(back.searchParams.get('code')).toMatch(/^[\w-]{43}$/);
    expect(ok.headers.get('referrer-policy')).toBe('no-referrer');
    expect((await t.browserPost('/oauth/authorize', { request, decision: 'allow' })).status).toBe(400);
  });

  it('sends access_denied when the person denies', async () => {
    const t = setup();
    await t.signIn();
    const start = await t.fetch(await authorizeUrl());
    const request = /name="request" value="([^"]+)"/.exec(await (await t.fetch(start.headers.get('location')!)).text())![1]!;
    const res = await t.browserPost('/oauth/authorize', { request, decision: 'deny' });
    const back = new URL(res.headers.get('location')!);
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });
});

describe('tokens', () => {
  const exchange = (t: ReturnType<typeof setup>, code: string, over: Record<string, string> = {}) =>
    t.tokenPost({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLIENT, redirect_uri: REDIRECT, resource: RESOURCE, ...over });

  it('exchanges a code once, for tokens that work only at the MCP endpoint', async () => {
    const t = setup();
    const code = (await consent(t)).searchParams.get('code')!;
    const res = await exchange(t, code);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json();
    expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 900, scope: 'actions:read actions:write' });
    const check = await t.callMcp(body.access_token);
    expect(check).toMatchObject({ ok: true, agent: { user: { id: 'u1' }, clientId: CLIENT, scopes: ['actions:read', 'actions:write'] } });
    // Not checked anywhere else.
    await t.app.fetch(new Request(`${ORIGIN}/elsewhere`, { headers: { authorization: `Bearer ${body.access_token}` } }));
    expect(t.seen.at(-1)).toBeUndefined();
    // Reusing the code revokes what it issued.
    expect((await (await exchange(t, code)).json()).error).toBe('invalid_grant');
    expect(await t.callMcp(body.access_token)).toEqual({ ok: false, error: 'invalid_token' });
  });

  it('refuses a wrong verifier, client, redirect URI or resource, and spends the code', async () => {
    for (const over of [{ code_verifier: 'w'.repeat(50) }, { client_id: 'https://other.example.com/m.json' }, { redirect_uri: 'http://127.0.0.1:3333/other' }, { resource: 'https://x.example.com/pexis/mcp' }]) {
      const t = setup();
      const code = (await consent(t)).searchParams.get('code')!;
      expect((await (await exchange(t, code, over)).json()).error, JSON.stringify(over)).toBe('invalid_grant');
      expect((await (await exchange(t, code)).json()).error).toBe('invalid_grant');
    }
  });

  it('rotates refresh tokens, and a reused one ends the grant', async () => {
    const t = setup();
    const first = await (await exchange(t, (await consent(t)).searchParams.get('code')!)).json();
    const refresh = () => t.tokenPost({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: CLIENT });
    const second = await (await refresh()).json();
    expect(second.access_token).toBeTruthy();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    expect((await (await refresh()).json()).error).toBe('invalid_grant');
    expect(await t.callMcp(second.access_token)).toEqual({ ok: false, error: 'invalid_token' });
  });

  it('keeps the granted scopes on refresh', async () => {
    const t = setup();
    const first = await (await exchange(t, (await consent(t, { scope: 'actions:read' })).searchParams.get('code')!)).json();
    const wider = await t.tokenPost({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: CLIENT, scope: 'actions:read actions:write' });
    expect((await wider.json()).error).toBe('invalid_scope');
  });

  it('stops working when the account is gone, within the minute loadUser is cached', async () => {
    const users: Record<string, User | null> = { u1: { id: 'u1' } };
    const t = setup(users);
    const tokens = await (await exchange(t, (await consent(t)).searchParams.get('code')!)).json();
    expect((await t.callMcp(tokens.access_token))?.ok).toBe(true);
    users.u1 = null;
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 61_000);
      expect(await t.callMcp(tokens.access_token)).toEqual({ ok: false, error: 'invalid_token' });
      // And the grant was revoked, not just refused once.
      users.u1 = { id: 'u1' };
      vi.setSystemTime(Date.now() + 61_000);
      expect(await t.callMcp(tokens.access_token)).toEqual({ ok: false, error: 'invalid_token' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('ends the apps a person connected when their sessions end, as a password change does', async () => {
    const t = setup();
    const tokens = await (await exchange(t, (await consent(t)).searchParams.get('code')!)).json();
    expect((await t.callMcp(tokens.access_token))?.ok).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 2));
    await t.fetch('/test/end-sessions', { method: 'POST', headers: { origin: ORIGIN } });
    expect(await t.callMcp(tokens.access_token)).toEqual({ ok: false, error: 'invalid_token' });
    expect((await (await t.tokenPost({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT })).json()).error).toBe('invalid_grant');
    // An app connected afterwards works.
    await new Promise((resolve) => setTimeout(resolve, 2));
    const fresh = await (await exchange(t, (await consent(t)).searchParams.get('code')!)).json();
    expect((await t.callMcp(fresh.access_token))?.ok).toBe(true);
  });

  it('revokes through the revocation endpoint, for the client that holds the grant', async () => {
    const t = setup();
    const tokens = await (await exchange(t, (await consent(t)).searchParams.get('code')!)).json();
    const revoke = (client: string) => t.app.fetch(new Request(`${ORIGIN}/oauth/revoke`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: tokens.refresh_token, client_id: client }) }));
    expect((await revoke('https://other.example.com/m.json')).status).toBe(200);
    expect((await t.callMcp(tokens.access_token))?.ok).toBe(true);
    expect((await revoke(CLIENT)).status).toBe(200);
    expect(await t.callMcp(tokens.access_token)).toEqual({ ok: false, error: 'invalid_token' });
  });
});

describe('connected apps', () => {
  it('lists the person’s apps and removes one through a people-only action', async () => {
    const t = setup();
    const tokens = await (await t.tokenPost({ grant_type: 'authorization_code', code: (await consent(t)).searchParams.get('code')!, code_verifier: VERIFIER, client_id: CLIENT, redirect_uri: REDIRECT, resource: RESOURCE })).json();
    const page = await t.fetch('/account/connected-apps');
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    const html = await page.text();
    expect(html).toContain('client.example.com');
    const grant = /name="grant" value="([^"]+)"/.exec(html)![1]!;
    const removed = await t.browserPost('/actions/revoke_connected_app', { grant });
    expect(removed.status).toBe(200);
    expect(await t.callMcp(tokens.access_token)).toEqual({ ok: false, error: 'invalid_token' });
    expect(await (await t.fetch('/account/connected-apps')).text()).toContain('No apps can act for you.');
  });
});

describe('configuration', () => {
  it("refuses 'any' client without a fetcher that checks addresses, and needs loadUser", () => {
    expect(() => oauthServer({ loadUser: () => null, clients: 'any' })).toThrow('publicFetch');
    expect(() => oauthServer({ clients: [CLIENT] } as never)).toThrow('loadUser');
  });
});

describe('state kept in memory', () => {
  it('names sessions and grants without a store in the production warning, and not with one', () => {
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createApp({ origin: 'https://app.example', plugins: [sessions(), oauthServer({ loadUser: () => null, clients: [CLIENT] })] });
      expect(String(warn.mock.calls[0]?.[0])).toContain('- sessions (who is signed in): sessions({ store: sessionStore(db) })');
      expect(String(warn.mock.calls[0]?.[0])).toContain('- MCP and OAuth sign-in grants: oauthServer({ store: oauthStore(db) })');
      warn.mockClear();
      createApp({ origin: 'https://app.example', security: { rateLimit: { store: memoryRateStore() } }, plugins: [sessions({ store: {} as never }), oauthServer({ loadUser: () => null, clients: [CLIENT], store: memoryOAuthStore() })] });
      expect(warn).not.toHaveBeenCalled();
    } finally {
      process.env.NODE_ENV = was;
      warn.mockRestore();
    }
  });
});
