// MCP clients signed in through oauthServer(): the roadmap's 0.3 promise.
// A client signs in, calls an action that needs a permission, and cannot
// approve its own request.
import { approvals } from '@pexis/approvals';
import { hashSecret, memoryOAuthStore, newSecret, oauthServer } from '@pexis/auth/server';
import { createApp, defineAction, definePlugin, field } from '@pexis/core';
import { sessions } from '@pexis/sessions';
import { describe, expect, it } from 'vitest';
import { mcp } from '../src/index.js';

const ORIGIN = 'https://shop.example.com';
const META = 'io.modelcontextprotocol/';
const CLIENT = 'https://client.example.com/meta.json';

function call(name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  const method = 'tools/call';
  return new Request(`${ORIGIN}/pexis/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': method, 'mcp-name': name, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { name, arguments: args, _meta: { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientCapabilities`]: {} } } }),
  });
}

function setup(mcpOptions: Parameters<typeof mcp>[0] = {}) {
  const booked: string[] = [];
  const cookiesSeen: (string | null)[] = [];
  const account = defineAction({
    name: 'account',
    title: 'My account',
    description: 'The signed-in person’s account.',
    risk: 'read',
    permission: (ctx) => Boolean(ctx.user),
    input: {},
    run: (_, ctx) => {
      cookiesSeen.push(ctx.request.headers.get('cookie'));
      return { message: `Account of ${ctx.user!.id}`, data: { id: ctx.user!.id } };
    },
  });
  const book = defineAction({
    name: 'book',
    title: 'Book',
    description: 'Books for the signed-in person.',
    risk: 'write',
    permission: (ctx) => Boolean(ctx.user),
    input: { what: field.text({ label: 'What', max: 40 }) },
    run: ({ what }, ctx) => {
      booked.push(`${ctx.user!.id}:${what}`);
      return { message: 'Booked.' };
    },
  });
  const pay = defineAction({
    name: 'pay',
    title: 'Pay',
    description: 'Pays, after the person approves.',
    risk: 'write',
    confirm: true,
    permission: (ctx) => Boolean(ctx.user),
    input: {},
    run: (_, ctx) => {
      booked.push(`${ctx.user!.id}:paid`);
      return { message: 'Paid.' };
    },
  });
  const store = memoryOAuthStore();
  // The person's own browser session, for approving.
  const signInRoute = definePlugin({
    name: 'test-sign-in',
    setup(api) {
      api.route('POST', '/test/sign-in', (ctx) => {
        ctx.session.signIn({ id: 'u1' });
        return new Response('ok');
      });
    },
  });
  const app = createApp({
    origin: ORIGIN,
    actions: [account, book, pay],
    plugins: [sessions(), oauthServer({ loadUser: (id) => (id === 'u1' ? { id } : null), clients: [CLIENT], store }), mcp(mcpOptions), approvals(), signInRoute],
  });
  /** A token as the token endpoint would issue it (the flow itself is tested in @pexis/auth). */
  async function token(scopes: string[]) {
    const now = Date.now();
    const grantId = newSecret();
    await store.createGrant(
      { id: grantId, userId: 'u1', clientId: CLIENT, clientName: 'Client', redirectHost: '127.0.0.1:3333', scopes, createdAt: now, expiresAt: now + 86_400_000, lastUsedAt: null, revokedAt: null },
      { hash: await hashSecret(newSecret()), grantId, kind: 'code', expiresAt: now + 60_000, usedAt: now },
    );
    const access = newSecret();
    await store.issue([{ hash: await hashSecret(access), grantId, kind: 'access', expiresAt: now + 900_000, usedAt: null }]);
    return access;
  }
  return { app, booked, cookiesSeen, token };
}

describe('MCP sign-in', () => {
  it('tells an anonymous client to sign in when a permission refuses it', async () => {
    const { app } = setup();
    const res = await app.fetch(call('account'));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/pexis/mcp", scope="actions:read"`);
  });

  it('refuses a token that is not valid, rather than treating it as anonymous', async () => {
    const { app } = setup();
    const res = await app.fetch(call('account', {}, { authorization: 'Bearer not-a-real-token' }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });

  it('calls a permissioned action as the person, with no cookie passed on', async () => {
    const { app, cookiesSeen, token } = setup();
    const res = await app.fetch(call('account', {}, { authorization: `Bearer ${await token(['actions:read'])}`, cookie: 'other=1' }));
    expect(res.status).toBe(200);
    const { result } = await res.json();
    expect(result.structuredContent).toEqual({ message: 'Account of u1', data: { id: 'u1' } });
    expect(cookiesSeen).toEqual([null]);
  });

  it('asks for the write scope with a standard step-up challenge', async () => {
    const { app, booked, token } = setup();
    const res = await app.fetch(call('book', { what: 'table' }, { authorization: `Bearer ${await token(['actions:read'])}` }));
    expect(res.status).toBe(403);
    expect(res.headers.get('www-authenticate')).toContain('error="insufficient_scope", scope="actions:write"');
    expect(booked).toEqual([]);
    const ok = await app.fetch(call('book', { what: 'table' }, { authorization: `Bearer ${await token(['actions:read', 'actions:write'])}` }));
    expect(ok.status).toBe(200);
    expect(booked).toEqual(['u1:table']);
  });

  it('stages an approval for the person, which the client cannot approve itself', async () => {
    const { app, booked, token } = setup();
    const bearer = { authorization: `Bearer ${await token(['actions:write'])}` };
    const staged = (await (await app.fetch(call('pay', {}, bearer))).json()).result.structuredContent;
    expect(staged).toMatchObject({ status: 'pending' });

    // The client tries everything it holds: its token, forged browser headers.
    const attempt = await app.fetch(
      new Request(staged.approvalUrl, {
        method: 'POST',
        headers: { ...bearer, 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        body: 'decision=approve',
      }),
    );
    expect(attempt.status).toBe(403);
    // Without the token, it is no one, and the request belongs to u1.
    await app.fetch(
      new Request(staged.approvalUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        body: 'decision=approve',
      }),
    );
    expect(booked).toEqual([]);
    const status = await (await app.fetch(call('pexis-approval-status', { approvalUrl: staged.approvalUrl }, bearer))).json();
    expect(status.result.structuredContent.status).toBe('pending');

    // The person, signed in in their browser, approves.
    const signIn = await app.fetch(new Request(`${ORIGIN}/test/sign-in`, { method: 'POST', headers: { origin: ORIGIN } }));
    const cookie = signIn.headers.get('set-cookie')!.split(';')[0]!;
    await app.fetch(
      new Request(staged.approvalUrl, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        body: 'decision=approve',
      }),
    );
    expect(booked).toEqual(['u1:paid']);
    const done = await (await app.fetch(call('pexis-approval-status', { approvalUrl: staged.approvalUrl }, bearer))).json();
    expect(done.result.structuredContent.status).toBe('done');
  });

  it("refuses every anonymous call with signIn: 'required'", async () => {
    const { app } = setup({ signIn: 'required' });
    const res = await app.fetch(call('account'));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('challenges with real HTTP statuses at the older protocol versions too', async () => {
    const { app } = setup();
    const res = await app.fetch(
      new Request(`${ORIGIN}/pexis/mcp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-11-25' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'account', arguments: {} } }),
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toContain('resource_metadata=');
  });

  it('lists only the tools a read-only grant can call, marked private to caches', async () => {
    const { app, token } = setup();
    const list = (auth?: string) =>
      app.fetch(
        new Request(`${ORIGIN}/pexis/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2026-07-28', 'mcp-method': 'tools/list', ...(auth ? { authorization: `Bearer ${auth}` } : {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientCapabilities`]: {} } } }),
        }),
      ).then((r) => r.json());
    const reader = (await list(await token(['actions:read']))).result;
    expect(reader.tools.map((t: { name: string }) => t.name).sort()).toEqual(['account', 'pexis-approval-status']);
    expect(reader.cacheScope).toBe('private');
    const writer = (await list(await token(['actions:write']))).result;
    expect(writer.tools.map((t: { name: string }) => t.name)).toContain('book');
    expect(writer.cacheScope).toBe('public');
    const anonymous = (await list()).result;
    expect(anonymous.tools.map((t: { name: string }) => t.name)).toContain('book');
  });

  it('tells onCall who called which tool and how it ended, never the arguments', async () => {
    const calls: import('../src/index.js').McpCallEvent[] = [];
    const { app, token } = setup({ onCall: (e) => void calls.push(e) });
    const reader = await token(['actions:read']);
    await app.fetch(call('account', {}, { authorization: `Bearer ${reader}` }));
    await app.fetch(call('book', { what: 'secret-table' }, { authorization: `Bearer ${reader}` }));
    await app.fetch(call('book', { what: 'x'.repeat(100) }, { authorization: `Bearer ${await token(['actions:write'])}` }));
    expect(calls.map((c) => [c.tool, c.outcome])).toEqual([
      ['account', 'ok'],
      ['book', 'refused'],
      ['book', 'error'],
    ]);
    expect(calls[0]).toMatchObject({ userId: 'u1', clientId: CLIENT, grantId: expect.any(String), ms: expect.any(Number) });
    expect(JSON.stringify(calls)).not.toContain('secret-table');
  });

  it('gives actions the grant, so an app can tell its own API which grant is asking', async () => {
    const seen: { grantId?: string; clientId?: string }[] = [];
    const store = memoryOAuthStore();
    const whoAsks = defineAction({
      name: 'who_asks',
      title: 'Who asks',
      description: 'Says which grant is calling.',
      risk: 'read',
      permission: (ctx) => Boolean(ctx.user),
      input: {},
      run: (_, ctx) => {
        seen.push({ ...(ctx.agent ? { grantId: ctx.agent.grantId, clientId: ctx.agent.clientId } : {}) });
        return { message: 'ok' };
      },
    });
    const app = createApp({ origin: ORIGIN, actions: [whoAsks], plugins: [sessions(), oauthServer({ loadUser: (id) => ({ id }), clients: [CLIENT], store }), mcp()] });
    const now = Date.now();
    const grantId = newSecret();
    await store.createGrant(
      { id: grantId, userId: 'u1', clientId: CLIENT, clientName: 'Client', redirectHost: '127.0.0.1:3333', scopes: ['actions:read'], createdAt: now, expiresAt: now + 86_400_000, lastUsedAt: null, revokedAt: null },
      { hash: await hashSecret(newSecret()), grantId, kind: 'code', expiresAt: now + 60_000, usedAt: now },
    );
    const access = newSecret();
    await store.issue([{ hash: await hashSecret(access), grantId, kind: 'access', expiresAt: now + 900_000, usedAt: null }]);
    await app.fetch(call('who_asks', {}, { authorization: `Bearer ${access}` }));
    expect(seen).toEqual([{ grantId, clientId: CLIENT }]);
  });
});
