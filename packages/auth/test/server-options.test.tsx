// oauthServer() on apps whose sign-in is another system's (sessions({ userFrom })),
// with Claude's own client ids, fewer scopes, an audit hook and page classes:
// what Intelligant met wiring two apps to Claude (December 18, 2026).
import { createApp } from '@pexis/core';
import { sessions, type SessionOptions } from '@pexis/sessions';
import { describe, expect, it } from 'vitest';
import { CLAUDE_CLIENTS, memoryOAuthStore, oauthServer, type MetadataFetch, type OAuthEvent, type OAuthServerOptions } from '../src/server/index.js';

const ORIGIN = 'https://site.example.com';
const CLAUDE = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const RESOURCE = `${ORIGIN}/pexis/mcp`;
const VERIFIER = 'v'.repeat(50);

async function s256(v: string) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v)));
  return btoa(String.fromCharCode(...d)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const metadata: MetadataFetch = async (url) => ({
  status: 200,
  headers: new Headers({ 'content-type': 'application/json' }),
  body: new TextEncoder().encode(JSON.stringify({ client_id: url.href, client_name: 'Claude', redirect_uris: [REDIRECT] })),
});

/** A site whose sign-in is another system's: a cookie it reads with userFrom. */
function setup(opts: { server?: Partial<OAuthServerOptions>; sessions?: SessionOptions; signedInAt?: () => number | undefined } = {}) {
  const events: OAuthEvent[] = [];
  const app = createApp({
    origin: ORIGIN,
    plugins: [
      sessions({
        userFrom: (ctx) => {
          if (!(ctx.request.headers.get('cookie') ?? '').includes('own=ada')) return null;
          const at = opts.signedInAt?.();
          return { user: { id: 'u1', email: 'ada@example.com' }, ...(at !== undefined ? { signedInAt: at } : {}) };
        },
        ...opts.sessions,
      }),
      oauthServer({ loadUser: (id) => (id === 'u1' ? { id } : null), clients: CLAUDE_CLIENTS, fetchMetadata: metadata, store: memoryOAuthStore(), onEvent: (e) => void events.push(e), ...opts.server }),
    ],
  });
  let cookie = 'own=ada';
  const fetch = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookie && !headers.has('cookie')) headers.set('cookie', cookie);
    const res = await app.fetch(new Request(new URL(path, ORIGIN), { ...init, headers }));
    const set = res.headers.get('set-cookie');
    if (set) cookie = `${cookie}; ${set.split(';')[0]!}`;
    return res;
  };
  const signOut = () => (cookie = '');
  return { app, fetch, events, signOut };
}

async function authorizeUrl(over: Record<string, string> = {}) {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: CLAUDE,
    redirect_uri: REDIRECT,
    code_challenge: await s256(VERIFIER),
    code_challenge_method: 'S256',
    state: 'xyz',
    scope: 'actions:read actions:write',
    resource: RESOURCE,
    ...over,
  });
  return `/oauth/authorize?${q}`;
}

/** Starts a request and returns the consent page's answer. */
async function consentPage(t: ReturnType<typeof setup>, over: Record<string, string> = {}) {
  const start = await t.fetch(await authorizeUrl(over));
  expect(start.status).toBe(303);
  return t.fetch(start.headers.get('location')!);
}

async function allow(t: ReturnType<typeof setup>, html: string) {
  const request = /name="request" value="([^"]+)"/.exec(html)![1]!;
  const decided = await t.fetch('/oauth/authorize', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
    body: new URLSearchParams({ request, decision: 'allow' }),
  });
  expect(decided.status).toBe(303);
  return new URL(decided.headers.get('location')!);
}

describe('Claude as a client', () => {
  it('lists the client ids claude.ai and Claude Code publish', () => {
    expect(CLAUDE_CLIENTS).toEqual(['https://claude.ai/oauth/mcp-oauth-client-metadata', 'https://claude.ai/oauth/claude-code-client-metadata']);
    expect(Object.isFrozen(CLAUDE_CLIENTS)).toBe(true);
  });

  it('lets claude.ai sign in with clients: CLAUDE_CLIENTS', async () => {
    const t = setup({ signedInAt: () => Date.now() });
    const page = await consentPage(t);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('claude.ai');
  });
});

describe('sessions({ signInPath })', () => {
  it('sends a signed-out person to the site’s own sign-in page', async () => {
    const t = setup({ sessions: { signInPath: '/sign-in' } });
    t.signOut();
    const start = await t.fetch(await authorizeUrl());
    const page = await t.fetch(start.headers.get('location')!);
    expect(page.status).toBe(303);
    const to = new URL(page.headers.get('location')!, ORIGIN);
    expect(to.pathname).toBe('/sign-in');
    expect(to.searchParams.get('returnTo')).toMatch(/^\/oauth\/authorize\?request=/);
  });

  it('keeps /auth/sign-in when not set', async () => {
    const t = setup();
    t.signOut();
    const start = await t.fetch(await authorizeUrl());
    const page = await t.fetch(start.headers.get('location')!);
    expect(new URL(page.headers.get('location')!, ORIGIN).pathname).toBe('/auth/sign-in');
  });

  it('refuses a signInPath that is not a plain path on this site', () => {
    expect(() => sessions({ signInPath: '//evil.example' })).toThrow(/signInPath/);
    expect(() => sessions({ signInPath: 'https://evil.example/sign-in' })).toThrow(/signInPath/);
  });
});

describe('making changes needs a sign-in time', () => {
  it('offers reading only, without a sign-in loop, when userFrom gives no signedInAt', async () => {
    const t = setup({ sessions: { signInPath: '/sign-in' } });
    const page = await consentPage(t);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('Look things up on this site as you');
    expect(html).not.toContain('Make changes on this site as you');
    expect(html).toContain('cannot tell when you last signed in');
    await allow(t, html);
    expect(t.events.find((e) => e.type === 'allowed')?.scopes).toEqual(['actions:read']);
    expect(t.events.some((e) => e.type === 'narrowed')).toBe(true);
  });

  it('allows changes when userFrom gives a recent signedInAt', async () => {
    const t = setup({ signedInAt: () => Date.now() - 60_000 });
    const html = await (await consentPage(t)).text();
    expect(html).toContain('Make changes on this site as you');
  });

  it('asks for a fresh sign-in at signInPath when the known time is too old', async () => {
    const t = setup({ sessions: { signInPath: '/sign-in' }, signedInAt: () => Date.now() - 2 * 86_400_000 });
    const page = await consentPage(t);
    expect(page.status).toBe(303);
    const to = new URL(page.headers.get('location')!, ORIGIN);
    expect(to.pathname).toBe('/sign-in');
    expect(to.searchParams.get('fresh')).toBe('1');
  });

  it('freshSignInSeconds: false trusts the site’s own sign-in', async () => {
    const t = setup({ server: { freshSignInSeconds: false } });
    const html = await (await consentPage(t)).text();
    expect(html).toContain('Make changes on this site as you');
  });

  it('refuses a freshSignInSeconds that is not positive', () => {
    expect(() => oauthServer({ loadUser: () => null, clients: CLAUDE_CLIENTS, freshSignInSeconds: 0 })).toThrow(/freshSignInSeconds/);
  });
});

describe('scopes', () => {
  it('offers reading only when the site gives apps only actions:read', async () => {
    const t = setup({ server: { scopes: ['actions:read'], freshSignInSeconds: false } });
    const pr = await (await t.fetch('/.well-known/oauth-protected-resource/pexis/mcp')).json();
    expect(pr.scopes_supported).toEqual(['actions:read']);
    const page = await consentPage(t);
    const html = await page.text();
    expect(html).not.toContain('Make changes on this site as you');
    expect(html).toContain('lets apps look things up only');
    const back = await allow(t, html);
    const token = await t.app.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code: back.searchParams.get('code')!, code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: REDIRECT, resource: RESOURCE }),
      }),
    );
    expect((await token.json()).scope).toBe('actions:read');
  });

  it('still refuses a scope it has never heard of', async () => {
    const t = setup({ server: { scopes: ['actions:read'] } });
    const res = await t.fetch(await authorizeUrl({ scope: 'admin' }));
    expect(res.status).toBe(400);
    expect(t.events.at(-1)).toMatchObject({ type: 'refused', clientId: CLAUDE });
  });

  it('refuses an empty or unknown scopes option', () => {
    expect(() => oauthServer({ loadUser: () => null, clients: CLAUDE_CLIENTS, scopes: [] })).toThrow(/scopes/);
    expect(() => oauthServer({ loadUser: () => null, clients: CLAUDE_CLIENTS, scopes: ['admin' as 'actions:read'] })).toThrow(/scopes/);
  });
});

describe('onEvent', () => {
  it('tells each step by id, never a code or token', async () => {
    const t = setup({ signedInAt: () => Date.now() });
    const html = await (await consentPage(t)).text();
    const back = await allow(t, html);
    const code = back.searchParams.get('code')!;
    const res = await t.app.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: REDIRECT, resource: RESOURCE }),
      }),
    );
    const tokens = await res.json();
    expect(t.events.map((e) => e.type)).toEqual(['shown', 'allowed', 'issued']);
    expect(t.events[1]).toMatchObject({ clientId: CLAUDE, userId: 'u1', scopes: ['actions:read', 'actions:write'] });
    expect(t.events[1]!.grantId).toEqual(expect.any(String));
    const said = JSON.stringify(t.events);
    for (const secret of [code, tokens.access_token, tokens.refresh_token, VERIFIER]) expect(said).not.toContain(secret);
    // A code used twice revokes the grant, and says so.
    await t.app.fetch(
      new Request(`${ORIGIN}/oauth/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: VERIFIER, client_id: CLAUDE, redirect_uri: REDIRECT }),
      }),
    );
    expect(t.events.at(-1)).toMatchObject({ type: 'reused', grantId: t.events[1]!.grantId });
  });

  it('does not change the answer when the hook throws', async () => {
    const t = setup({ signedInAt: () => Date.now(), server: { onEvent: () => { throw new Error('audit down'); } } });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      const page = await consentPage(t);
      expect(page.status).toBe(200);
    } finally {
      console.error = original;
    }
    expect(JSON.stringify(errors)).not.toContain('audit down');
  });
});

describe('page classes', () => {
  it('adds fixed px-oauth classes and the site’s own', async () => {
    const t = setup({ signedInAt: () => Date.now(), server: { classes: { card: 'card', primaryButton: 'btn btn-primary', button: 'btn', dangerButton: 'btn btn-danger' } } });
    const html = await (await consentPage(t)).text();
    expect(html).toContain('class="px-oauth px-oauth-consent card"');
    expect(html).toContain('class="px-oauth-allow btn btn-primary"');
    expect(html).toContain('class="px-oauth-deny btn"');
    await allow(t, html);
    const apps = await (await t.fetch('/account/connected-apps')).text();
    expect(apps).toContain('class="px-oauth px-oauth-apps card"');
    expect(apps).toContain('class="px-oauth-remove btn btn-danger"');
  });
});
