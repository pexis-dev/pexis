import { createApp, defineAction, field } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { openapi } from '../src/index.js';

const book = defineAction({
  name: 'book',
  title: 'Book a table',
  description: 'Books a table.',
  risk: 'write',
  confirm: true,
  public: true,
  input: { name: field.text({ label: 'Name', max: 80 }), guests: field.integer({ label: 'Guests', min: 1, max: 12 }) },
  run: () => ({ message: 'ok' }),
});
const search = defineAction({ name: 'search', title: 'Search', description: 'Searches the menu.', risk: 'read', input: { q: field.text({ label: 'Query', description: 'Words to find.' }) }, run: () => ({ message: 'ok' }) });
const remove = defineAction({ name: 'remove', title: 'Remove', description: 'People only.', risk: 'irreversible', agents: false, permission: () => true, input: {}, run: () => ({ message: 'ok' }) });

describe('openapi plugin', () => {
  const app = createApp({ origin: 'https://shop.example', actions: [book, search, remove], plugins: [openapi({ title: 'Shop', version: '2.1.0' })] });

  it('describes each agent-callable action from its definition', async () => {
    const res = await app.fetch(new Request('https://shop.example/pexis/openapi.json'));
    expect(res.headers.get('content-type')).toContain('application/json');
    const doc = await res.json();
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info).toEqual({ title: 'Shop', version: '2.1.0' });
    expect(doc.servers).toEqual([{ url: 'https://shop.example' }]);
    expect(Object.keys(doc.paths)).toEqual(['/actions/book', '/actions/search']);

    const post = doc.paths['/actions/book'].post;
    expect(post).toMatchObject({ operationId: 'book', summary: 'Book a table', 'x-pexis-risk': 'write', 'x-pexis-confirm': true, 'x-pexis-permission': 'public' });
    expect(post.requestBody.content['application/json'].schema.properties.guests).toEqual({ title: 'Guests', type: 'integer', minimum: 1, maximum: 12 });
    expect(Object.keys(post.responses).sort()).toEqual(['200', '400', '403', '413', '415', '422']);

    const get = doc.paths['/actions/search'].get;
    expect(get.parameters).toEqual([{ name: 'q', in: 'query', required: true, schema: { title: 'Query', type: 'string', description: 'Words to find.' }, description: 'Words to find.' }]);
  });

  it('describes an action with a list as JSON only, since forms send rows as lines.0.product', async () => {
    const order = defineAction({
      name: 'order',
      title: 'Order',
      description: 'Orders.',
      risk: 'write',
      public: true,
      input: { lines: field.list({ label: 'Lines', itemLabel: 'Line', fields: { product: field.text({ label: 'Product' }) } }) },
      run: () => ({ message: 'ok' }),
    });
    const other = createApp({ origin: 'https://shop.example', actions: [book, order], plugins: [openapi({ title: 'Shop', version: '1.0.0' })] });
    const doc = await (await other.fetch(new Request('https://shop.example/pexis/openapi.json'))).json();
    expect(Object.keys(doc.paths['/actions/order'].post.requestBody.content)).toEqual(['application/json']);
    expect(doc.paths['/actions/order'].post.requestBody.content['application/json'].schema.properties.lines).toMatchObject({ type: 'array', maxItems: 50, items: { type: 'object' } });
    expect(Object.keys(doc.paths['/actions/book'].post.requestBody.content)).toEqual(['application/json', 'application/x-www-form-urlencoded']);
  });

  it('leaves people-only actions out', async () => {
    const doc = await (await app.fetch(new Request('https://shop.example/pexis/openapi.json'))).json();
    expect(JSON.stringify(doc)).not.toContain('remove');
  });
});

describe('defaults', () => {
  it('are listed, and a JSON call that leaves the field out gets them', async () => {
    let seen: unknown;
    const find = defineAction({
      name: 'find',
      title: 'Find',
      description: 'Finds listings.',
      risk: 'read',
      public: true,
      input: { city: field.text({ label: 'City' }), results: field.integer({ label: 'Results', min: 1, max: 50, default: 10 }) },
      run: (input) => ((seen = input), { message: 'ok' }),
    });
    const app = createApp({ origin: 'https://shop.example', actions: [find], plugins: [openapi({ title: 'Shop', version: '1.0.0' })] });
    const doc = await (await app.fetch(new Request('https://shop.example/pexis/openapi.json'))).json();
    expect(doc.paths['/actions/find'].get.parameters[1]).toEqual({ name: 'results', in: 'query', required: false, schema: { title: 'Results', type: 'integer', minimum: 1, maximum: 50, default: 10 } });
    const res = await app.fetch(new Request('https://shop.example/actions/find?city=Austin', { headers: { accept: 'application/json' } }));
    expect(res.status).toBe(200);
    expect(seen).toEqual({ city: 'Austin', results: 10 });
  });
});

describe('a field the page supplies (hidden: true)', () => {
  // The product comes from the page's route, so people never see a box for
  // it; the server checks it like any value, and agents still see the field.
  const calls: unknown[] = [];
  const allowed: unknown[] = [];
  const setAccess = defineAction({
    name: 'set_access',
    title: 'Save access',
    description: 'Sets what one product may do.',
    risk: 'write',
    permission: (_ctx, input) => (allowed.push(input), true),
    input: {
      product: field.choice({ label: 'Product', hidden: true, options: async () => [{ value: 'petros', label: 'PETROS' }, { value: 'tiphys', label: 'Tiphys' }] }),
      access: field.choice({ label: 'Access', options: [{ value: 'off', label: 'Off' }, { value: 'read', label: 'Read' }] }),
    },
    run: (input) => (calls.push(input), { message: 'Saved.' }),
  });
  const app = createApp({ origin: 'https://shop.example', actions: [setAccess], plugins: [openapi({ title: 'Shop', version: '1.0.0' })] });
  const send = (body: Record<string, string>) =>
    app.fetch(new Request('https://shop.example/actions/set_access', { method: 'POST', body: new URLSearchParams(body), headers: { origin: 'https://shop.example', accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));

  it('is described in actions.json and OpenAPI like any field', async () => {
    // actions.json loads the options for the caller; OpenAPI is one cached
    // document for everyone, so it names the field without them.
    const tools = await (await app.fetch(new Request('https://shop.example/pexis/actions.json'))).json();
    expect(tools.tools[0].inputSchema.properties.product).toMatchObject({ title: 'Product', enum: ['petros', 'tiphys'] });
    expect(tools.tools[0].inputSchema.required).toContain('product');
    const doc = await (await app.fetch(new Request('https://shop.example/pexis/openapi.json'))).json();
    const schema = doc.paths['/actions/set_access'].post.requestBody.content['application/json'].schema;
    expect(schema.properties.product).toEqual({ title: 'Product', type: 'string' });
    expect(schema.required).toContain('product');
  });

  it('is validated and permission-checked on the server: a value edited in the page is refused', async () => {
    const res = await send({ product: 'someone-elses', access: 'read' });
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toHaveProperty('product');
    expect(calls).toEqual([]);
    expect((await send({ product: 'petros', access: 'read' })).status).toBe(200);
    expect(allowed.at(-1)).toEqual({ product: 'petros', access: 'read' });
    expect(calls).toEqual([{ product: 'petros', access: 'read' }]);
  });
});

// PEX-162: once installed, the document described every staff action to anyone.
describe('the document for a caller', () => {
  it('describes only the actions whose permission allows this caller, and is not shared by caches', async () => {
    const origin = 'https://shop.example';
    const refund = defineAction({ name: 'refund', title: 'Refund', description: 'Refunds an order.', risk: 'write', permission: (ctx) => (ctx.request.headers.get('cookie') ?? '').includes('staff=1'), input: { order: field.text({ label: 'Order' }) }, run: () => ({ message: 'Refunded.' }) });
    const hours = defineAction({ name: 'hours', title: 'Hours', description: 'Opening hours.', risk: 'read', public: true, input: {}, run: () => ({ message: 'Nine to five.' }) });
    const app = createApp({ origin, actions: [refund, hours], plugins: [openapi()] });
    const doc = async (cookie?: string) => {
      const res = await app.fetch(new Request(`${origin}/pexis/openapi.json`, { headers: cookie ? { cookie } : {} }));
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return Object.keys((await res.json()).paths);
    };
    expect(await doc()).toEqual(['/actions/hours']);
    expect(await doc('staff=1')).toEqual(['/actions/refund', '/actions/hours']);
  });
});
