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
