// An app on a serverless host: every request may reach a server that has seen
// none before it. Here each one gets a new copy of the app, the hardest case,
// and only the stores in the database are shared. Whatever a copy keeps in
// memory is gone, so anything that must hold across requests fails here.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { admin } from '@pexis/admin';
import type { Model } from '@pexis/ai';
import { approvals } from '@pexis/approvals';
import { auth } from '@pexis/auth';
import { createApp, defineAction, definePage, definePlugin, field, type Context } from '@pexis/core';
import { models, text } from '@pexis/models';
import { sessions } from '@pexis/sessions';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { connect } from '../src/connect.js';
import { accountStore, answerStore, approvalStore, rateLimitStore, sessionStore, undoStore, usageStore } from '../src/index.js';

const ORIGIN = 'https://app.example';
const dir = mkdtempSync(join(tmpdir(), 'pexis-serverless-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());
let files = 0;

async function site() {
  const db = await connect(`file:${join(dir, `${files++}.sqlite`)}`);
  const seen = { calls: 0, questions: 0 };
  const model: Model = {
    provider: 'p',
    model: 'm',
    generate: async () => {
      seen.calls++;
      return { text: 'Fine.', usage: { inputTokens: 1, outputTokens: 1 }, incomplete: false };
    },
  };
  const whoami = definePage({ path: '/whoami', head: { title: 'Who', description: 'Who is signed in.' }, render: ({ ctx }) => <p>{ctx.user ? `user:${ctx.user.email}` : 'nobody'}</p> });
  const ask = definePage({
    path: '/ask',
    head: { title: 'Ask', description: 'Asks a model.' },
    load: (ctx: Context) => ctx.ai.answer({ task: 'ask', ask: { system: 'Answer briefly.', prompt: `Question ${seen.questions++}`, parse: text({ max: 50 }) }, fallback: () => 'Fallback.' }),
    render: ({ data }) => <p>{`${data.source}:${data.reason ?? ''}`}</p>,
  });
  const ping = defineAction({ name: 'models', title: 'Ping', description: 'Pings the site.', risk: 'write', input: { a: field.text({ label: 'A' }) }, permission: () => true, run: async () => ({ message: 'Pong.' }) });
  const fresh = () =>
    createApp({
      origin: ORIGIN,
      security: { rateLimit: { store: rateLimitStore(db) } },
      pages: [whoami, ask],
      actions: [ping],
      plugins: [
        sessions({ store: sessionStore(db) }),
        auth({ providers: [], passwords: { store: accountStore(db), sendResetLink: () => {} } }),
        models({ large: model, store: usageStore(db), answers: answerStore(db) }),
        approvals({ store: approvalStore(db), undoStore: undoStore(db) }),
        admin({ password: 'correct horse battery' }),
      ],
    });
  const get = (path: string, headers: Record<string, string> = {}, clientAddress = '203.0.113.5') => fresh().fetch(new Request(`${ORIGIN}${path}`, { headers }), { clientAddress });
  const post = (path: string, fields: Record<string, string>, clientAddress = '203.0.113.5') =>
    fresh().fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', body: new URLSearchParams(fields), headers: { origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } }), { clientAddress });
  return { db, seen, fresh, get, post };
}

describe('every request on a new server, with shared stores', () => {
  it('keeps people signed in', async () => {
    const { get, post } = await site();
    const signedUp = await post('/auth/password/sign-up', { email: 'ada@example.com', password: 'correct horse battery', name: 'Ada' });
    const cookie = signedUp.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.includes('pexis_session='))!;
    expect(await (await get('/whoami', { cookie })).text()).toContain('user:ada@example.com');
  });

  it('limits password guesses on an account, from any number of addresses', async () => {
    const { post } = await site();
    await post('/auth/password/sign-up', { email: 'ada@example.com', password: 'correct horse battery', name: 'Ada' });
    let checked = 0;
    for (let i = 0; i < 12; i++) {
      const res = await post('/auth/password/sign-in', { email: 'ada@example.com', password: `wrong password ${i}` }, `198.51.100.${i + 1}`);
      if (!res.headers.get('location')?.includes('error=limited')) checked++;
    }
    expect(checked).toBe(8);
  });

  it('limits guesses of the admin password', async () => {
    const { get } = await site();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) statuses.push((await get('/pexis/admin', { authorization: `Basic ${btoa(`a:wrong ${i}`)}` })).status);
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.at(-1)).toBe(429);
  });

  it('limits the model calls one visitor can cause, apart from an action of the same name', async () => {
    const { get, post, seen } = await site();
    for (let i = 0; i < 5; i++) expect((await post('/actions/models', { a: 'x' })).status).not.toBe(429);
    let last = '';
    for (let i = 0; i < 62; i++) last = await (await get('/ask')).text();
    expect(seen.calls).toBe(60);
    expect(last).toContain('fallback:budget');
    // Another visitor still gets answers.
    expect(await (await get('/ask', {}, '203.0.113.6')).text()).toContain('model:');
  });

  it('answers from the fallback when the shared counts cannot be read', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { seen } = await site();
    const broken = async () => {
      throw new Error('secret connection string');
    };
    const page = definePage({ path: '/', head: { title: 'Ask', description: 'Asks.' }, load: (ctx: Context) => ctx.ai.answer({ task: 'ask', ask: { system: 'Answer briefly.', prompt: 'Hi', parse: text({ max: 50 }) }, fallback: () => 'Fallback.' }), render: ({ data }) => <p>{data.value}</p> });
    const model: Model = { provider: 'p', model: 'm', generate: async () => (seen.calls++, { text: 'Fine.', usage: { inputTokens: 1, outputTokens: 1 }, incomplete: false }) };
    const app = createApp({ origin: ORIGIN, security: { rateLimit: { store: { hit: broken, get: broken } } }, pages: [page], plugins: [models({ large: model })] });
    const res = await app.fetch(new Request(`${ORIGIN}/`), { clientAddress: '203.0.113.5' });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('Fallback.');
    expect(seen.calls).toBe(0);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('secret');
  });

  it('has nothing left in memory to warn about, and names every plugin whose limits are', async () => {
    const { fresh } = await site();
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      fresh();
      expect(warn).not.toHaveBeenCalled();
      createApp({ origin: ORIGIN, plugins: [admin({ password: 'correct horse battery' })] });
      expect(String(warn.mock.calls[0]?.[0])).toContain('- rate limits (actions, admin): security: { rateLimit: { store: rateLimitStore(db) } }');
    } finally {
      process.env.NODE_ENV = was;
    }
  });
});

describe('api.rateLimiter()', () => {
  it('is for setup(), where the plugin asking is known', () => {
    let late: (() => unknown) | undefined;
    createApp({ origin: ORIGIN, plugins: [definePlugin({ name: 'late', setup: (api) => void (late = () => api.rateLimiter({ limit: 1, windowSeconds: 1 })) })] });
    expect(() => late!()).toThrow(/setup\(\)/);
  });
});
