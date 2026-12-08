// An agent acting for a person with a token: the core refuses what the token
// does not allow, whatever the request's headers say.
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { defineAction } from '../src/registry.js';
import type { AgentIdentity, CallResult } from '../src/types.js';

const origin = 'https://example.com';
const agent = (scopes: string[], grantId = 'g1'): AgentIdentity => ({ user: { id: 'u1' }, clientId: 'https://client.example/meta.json', scopes, grantId });

const lookup = defineAction({ name: 'lookup', title: 'Look up', description: 'Reads.', risk: 'read', input: {}, run: () => ({ message: 'found' }) });
const save = defineAction({
  name: 'save',
  title: 'Save',
  description: 'Writes, for the signed-in person.',
  risk: 'write',
  permission: (ctx) => ctx.agent?.user.id === 'u1',
  input: {},
  run: (_, ctx) => ({ message: `saved by ${ctx.agent?.clientId}` }),
});
const pay = defineAction({ name: 'pay', title: 'Pay', description: 'Needs approval.', risk: 'write', confirm: true, public: true, input: {}, run: () => ({ message: 'paid' }) });
const staff = defineAction({ name: 'staff', title: 'Staff', description: 'People only.', risk: 'read', agents: false, input: {}, run: () => ({ message: 'hello person' }) });

const app = createApp({ origin, actions: [lookup, save, pay, staff] });
const send = (name: string, method: 'GET' | 'POST', who: AgentIdentity | undefined, accept = 'application/json') =>
  app.fetch(
    new Request(`${origin}/actions/${name}`, method === 'POST' ? { method, headers: { accept, origin, 'content-type': 'application/json' }, body: '{}' } : { headers: { accept } }),
    who ? { agent: who } : {},
  );

describe('agent identity', () => {
  it('lets the agent act within its scopes, as the person', async () => {
    expect(await (await send('lookup', 'GET', agent(['actions:read']))).json()).toMatchObject({ ok: true });
    expect(await (await send('save', 'POST', agent(['actions:write']))).json()).toEqual({ ok: true, message: 'saved by https://client.example/meta.json' });
    // actions:write includes reading.
    expect((await send('lookup', 'GET', agent(['actions:write']))).status).toBe(200);
  });

  it('refuses actions outside the scopes', async () => {
    const res = await send('save', 'POST', agent(['actions:read']));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toContain('actions:write');
    expect((await send('lookup', 'GET', agent([]))).status).toBe(403);
  });

  it('refuses actions that need approval, even with every scope', async () => {
    const res = await send('pay', 'POST', agent(['actions:read', 'actions:write']));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toContain('approval');
    // Without an agent, the endpoint behaves as before.
    expect((await send('pay', 'POST', undefined)).status).toBe(200);
  });

  it('refuses people-only actions whatever the Accept header says', async () => {
    expect((await send('staff', 'GET', agent(['actions:write']), 'text/html')).status).toBe(403);
    expect((await send('staff', 'GET', undefined, 'text/html')).status).toBe(200);
  });

  it('refuses people-only actions reached through ctx.call', async () => {
    let result: CallResult | undefined;
    const caller = defineAction({
      name: 'caller',
      title: 'Caller',
      description: 'Calls a people-only action.',
      risk: 'read',
      input: {},
      async run(_, ctx) {
        result = await ctx.call(staff, {});
        return { message: 'done' };
      },
    });
    const withCaller = createApp({ origin, actions: [staff, caller] });
    await withCaller.fetch(new Request(`${origin}/actions/caller`, { headers: { accept: 'text/html' } }), { agent: agent(['actions:read']) });
    expect(result).toMatchObject({ ok: false, outcome: 'refused' });
  });

  // An HTML form cannot send application/json, so a JSON body is a script
  // or an agent, whatever Accept says (or when it says nothing).
  it('refuses a JSON body to a people-only action without an Accept header', async () => {
    const note = defineAction({ name: 'note', title: 'Note', description: 'People only.', risk: 'write', agents: false, input: {}, run: () => ({ message: 'noted' }) });
    const notes = createApp({ origin, actions: [note] });
    const post = (headers: Record<string, string>) => notes.fetch(new Request(`${origin}/actions/note`, { method: 'POST', headers: { origin, 'content-type': 'application/json; charset=utf-8', ...headers }, body: '{}' }));
    for (const headers of [{}, { accept: 'text/html' }, { accept: '*/*' }]) {
      const res = await post(headers);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ ok: false, message: 'This action is for people only. Use the form on the page.' });
    }
  });

  it('refuses a people-only action called from a request with a JSON body', async () => {
    let result: CallResult | undefined;
    const caller = defineAction({
      name: 'caller',
      title: 'Caller',
      description: 'Calls a people-only action.',
      risk: 'write',
      input: {},
      async run(_, ctx) {
        result = await ctx.call(staff, {});
        return { message: 'done' };
      },
    });
    const withCaller = createApp({ origin, actions: [staff, caller] });
    await withCaller.fetch(new Request(`${origin}/actions/caller`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' }));
    expect(result).toMatchObject({ ok: false, outcome: 'refused' });
  });

  it('counts rate limits per grant, not per address', async () => {
    const limited = createApp({ origin, actions: [lookup], security: { rateLimit: { actions: { limit: 1, windowSeconds: 60 } } } });
    const call = (grantId: string) => limited.fetch(new Request(`${origin}/actions/lookup`, { headers: { accept: 'application/json' } }), { clientAddress: '203.0.113.9', agent: agent(['actions:read'], grantId) });
    expect((await call('a')).status).toBe(200);
    expect((await call('b')).status).toBe(200);
    expect((await call('a')).status).toBe(429);
  });

  it('freezes the identity so plugin code cannot widen it mid-request', async () => {
    let frozen = false;
    const peek = defineAction({
      name: 'peek',
      title: 'Peek',
      description: 'Looks at ctx.agent.',
      risk: 'read',
      input: {},
      run: (_, ctx) => {
        frozen = Object.isFrozen(ctx.agent) && Object.isFrozen(ctx.agent?.scopes);
        return { message: 'ok' };
      },
    });
    const peeking = createApp({ origin, actions: [peek] });
    await peeking.fetch(new Request(`${origin}/actions/peek`, { headers: { accept: 'application/json' } }), { agent: agent(['actions:read']) });
    expect(frozen).toBe(true);
  });
});
