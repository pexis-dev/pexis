// ctx.call: one action using another through the registry, as the same person.
import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { field } from '../src/schema.js';
import type { ActionEvent, CallResult } from '../src/types.js';

const origin = 'https://example.com';
const fetchApp = (app: { fetch(r: Request): Promise<Response> }, path: string, init: RequestInit = {}) => app.fetch(new Request(`${origin}${path}`, init));
const post = (app: { fetch(r: Request): Promise<Response> }, name: string, body: unknown = {}, headers: Record<string, string> = {}) =>
  fetchApp(app, `/actions/${name}`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
// Read actions answer GET.
const read = (app: { fetch(r: Request): Promise<Response> }, name: string, headers: Record<string, string> = {}) =>
  fetchApp(app, `/actions/${name}`, { headers: { accept: 'application/json', ...headers } });

// Menu team's action: is a dish on today's menu? Members only.
const checkDish = defineAction({
  name: 'check_dish',
  title: 'Check a dish',
  description: 'Says whether a dish is on the menu today.',
  risk: 'read',
  permission: (ctx) => ctx.request.headers.get('cookie') === 'member=1',
  input: { dish: field.text({ label: 'Dish', required: true, maxLength: 40 }) },
  run: ({ dish }) => (dish === 'soup' ? { message: 'Soup is on.', data: { available: true } } : invalid({ dish: 'Not on the menu today.' })),
});

describe('ctx.call', () => {
  it('runs the other action as the same person and returns what an agent would get', async () => {
    const results: CallResult[] = [];
    const book = defineAction({
      name: 'book',
      title: 'Book',
      description: 'Books a dish.',
      risk: 'write',
      public: true,
      input: { dish: field.text({ label: 'Dish', required: true }) },
      async run({ dish }, ctx) {
        const found = await ctx.call(checkDish, { dish });
        results.push(found);
        if (!found.ok) return found.outcome === 'invalid' ? invalid({ dish: found.errors.dish ?? found.message }) : { message: found.message };
        return { message: `Booked ${dish}.` };
      },
    });
    const events: ActionEvent[] = [];
    const app = createApp({ origin, actions: [checkDish, book], plugins: [definePlugin({ name: 'events', setup: (api) => api.onAction((e) => events.push(e)) })] });

    const ok = await post(app, 'book', { dish: 'soup' }, { cookie: 'member=1' });
    expect(await ok.json()).toMatchObject({ ok: true, message: 'Booked soup.' });
    expect(results[0]).toEqual({ ok: true, message: 'Soup is on.', data: { available: true } });

    // invalid() from the called action comes back with its field errors.
    const no = await post(app, 'book', { dish: 'cake' }, { cookie: 'member=1' });
    expect(no.status).toBe(422);
    expect(results[1]).toEqual({ ok: false, outcome: 'invalid', message: 'Some values need fixing.', errors: { dish: 'Not on the menu today.' } });

    // Not a member: the called action's own permission check refuses, never the caller's rights.
    await post(app, 'book', { dish: 'soup' });
    expect(results[2]).toEqual({ ok: false, outcome: 'forbidden', message: 'You are not allowed to do this.' });

    const calls = events.filter((e) => e.via === 'call');
    expect(calls.map((e) => [e.action, e.outcome, e.status])).toEqual([
      ['check_dish', 'done', 200],
      ['check_dish', 'invalid', 422],
      ['check_dish', 'forbidden', 403],
    ]);
    expect(calls[0]!.fields).toEqual(['dish']);
    // Field names only, never values.
    expect(JSON.stringify(events)).not.toContain('soup');
  });

  it('validates the input like a JSON call: unknown fields and bad values are refused', async () => {
    let result: CallResult | undefined;
    const caller = defineAction({
      name: 'caller',
      title: 'Caller',
      description: 'Calls check_dish with bad input.',
      risk: 'read',
      input: {},
      async run(_, ctx) {
        result = await ctx.call(checkDish, { dish: 'soup', extra: 1 } as never);
        return { message: 'done' };
      },
    });
    const app = createApp({ origin, actions: [checkDish, caller] });
    await read(app, 'caller', { cookie: 'member=1' });
    expect(result).toMatchObject({ ok: false, outcome: 'invalid', errors: { extra: 'Not a field of this action.' } });
  });

  it('works from a page, which may call read actions only', async () => {
    const write = defineAction({ name: 'write_it', title: 'Write', description: 'Changes something.', risk: 'write', public: true, input: {}, run: () => ({ message: 'written' }) });
    const reads = definePage({
      path: '/menu',
      head: { title: 'Menu', description: 'Today.' },
      load: async (ctx) => (await ctx.call(checkDish, { dish: 'soup' })).message,
      render: ({ data }) => <p>{data}</p>,
    });
    const writes = definePage({
      path: '/sneaky',
      head: { title: 'Sneaky', description: 'Writes on a GET.' },
      load: async (ctx) => (await ctx.call(write, {})).message,
      render: ({ data }) => <p>{data}</p>,
    });
    const app = createApp({ origin, actions: [checkDish, write], pages: [reads, writes] });
    expect(await (await fetchApp(app, '/menu', { headers: { cookie: 'member=1' } })).text()).toContain('<p>Soup is on.</p>');

    const error = console.error;
    console.error = () => {};
    try {
      // A GET request skips the cross-site check, so a write from it would be a CSRF hole.
      expect((await fetchApp(app, '/sneaky')).status).toBe(500);
    } finally {
      console.error = error;
    }
  });

  it('refuses calls that carry more risk or skip an approval, and unregistered actions', async () => {
    const thrown: string[] = [];
    const tryCall = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (error) {
        thrown.push((error as Error).message);
      }
    };
    const write = defineAction({ name: 'write_it', title: 'Write', description: 'Changes something.', risk: 'write', public: true, input: {}, run: () => ({ message: 'written' }) });
    const confirmed = defineAction({ name: 'pay', title: 'Pay', description: 'Takes a payment.', risk: 'write', confirm: true, public: true, input: {}, run: () => ({ message: 'paid' }) });
    const stranger = defineAction({ name: 'stranger', title: 'Stranger', description: 'Not registered.', risk: 'read', input: {}, run: () => ({ message: 'hi' }) });
    const reader = defineAction({
      name: 'reader',
      title: 'Reader',
      description: 'A read action trying to write.',
      risk: 'read',
      input: {},
      async run(_, ctx) {
        await tryCall(() => ctx.call(write, {}));
        return { message: 'read' };
      },
    });
    const writer = defineAction({
      name: 'writer',
      title: 'Writer',
      description: 'A write action calling one that needs approval, and one not registered.',
      risk: 'write',
      public: true,
      input: {},
      async run(_, ctx) {
        await tryCall(() => ctx.call(confirmed, {}));
        await tryCall(() => ctx.call(stranger, {}));
        const fine = await ctx.call(write, {});
        return { message: fine.message };
      },
    });
    const app = createApp({ origin, actions: [write, confirmed, reader, writer] });
    await read(app, 'reader');
    expect(await (await post(app, 'writer')).json()).toMatchObject({ ok: true, message: 'written' });
    expect(thrown).toHaveLength(3);
    expect(thrown[0]).toContain('cannot call "write_it" (risk "write")');
    expect(thrown[1]).toContain('needs approval');
    expect(thrown[2]).toContain('not an action of this app');
  });

  it('refuses a people-only action when the request is an agent asking for JSON', async () => {
    const staffOnly = defineAction({ name: 'staff_only', title: 'Staff only', description: 'For people.', risk: 'read', agents: false, input: {}, run: () => ({ message: 'hello person' }) });
    let result: CallResult | undefined;
    const caller = defineAction({
      name: 'caller',
      title: 'Caller',
      description: 'Calls a people-only action.',
      risk: 'read',
      input: {},
      async run(_, ctx) {
        result = await ctx.call(staffOnly, {});
        return { message: result.message };
      },
    });
    const app = createApp({ origin, actions: [staffOnly, caller] });
    await read(app, 'caller');
    expect(result).toEqual({ ok: false, outcome: 'refused', message: 'This action is for people only.' });
    await read(app, 'caller', { accept: 'text/html' });
    expect(result).toEqual({ ok: true, message: 'hello person', data: undefined });
  });

  it('stops actions that call each other in a circle', async () => {
    const loop: ReturnType<typeof defineAction> = defineAction({
      name: 'loop',
      title: 'Loop',
      description: 'Calls itself.',
      risk: 'read',
      input: {},
      run: async (_, ctx) => {
        const again = await ctx.call(loop, {});
        return { message: again.message };
      },
    });
    const app = createApp({ origin, actions: [loop] });
    const error = console.error;
    console.error = () => {};
    try {
      // Each level's run() throws past the limit; runAction turns that into "failed".
      const res = await read(app, 'loop');
      expect(await res.json()).toMatchObject({ ok: true, message: 'Something went wrong. Nothing was changed.' });
    } finally {
      console.error = error;
    }
  });
});
