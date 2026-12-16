// Choice options loaded per request, such as "one of your cars" (PEX-121).
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field, toJsonSchema } from '../src/schema.js';

const origin = 'https://example.com';
const cars: Record<string, { value: string; label: string }[]> = {
  ada: [{ value: 'car1', label: '2019 Civic' }, { value: 'car2', label: '2021 Golf' }],
  grace: [{ value: 'car3', label: '2020 Corolla' }],
};
const who = (ctx: { request: Request }) => ctx.request.headers.get('x-test-user') ?? '';
const feature = defineAction({
  name: 'feature_car',
  title: 'Feature a car',
  description: 'Puts one of your cars on the front page.',
  risk: 'write',
  public: true,
  input: { car: field.choice({ label: 'Car', options: (ctx) => cars[who(ctx)] ?? [] }) },
  run: (input) => ({ message: `Featured ${input.car}.` }),
});
const page = definePage({ path: '/cars', head: { title: 'Cars', description: 'Your cars.' }, render: () => <><h1>Cars</h1><ActionForm action={feature} /></> });
const app = createApp({ origin, pages: [page], actions: [feature] });
const as = (user: string, path: string, init: RequestInit = {}) => app.fetch(new Request(`${origin}${path}`, { ...init, headers: { 'x-test-user': user, ...(init.headers as Record<string, string>) } }));
const send = (user: string, car: string) =>
  as(user, '/actions/feature_car', { method: 'POST', body: JSON.stringify({ car }), headers: { origin, accept: 'application/json', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } });

describe('options loaded per request', () => {
  it('shows each person their own options', async () => {
    const ada = await (await as('ada', '/cars')).text();
    expect(ada).toContain('<option value="car1">2019 Civic</option>');
    expect(ada).not.toContain('car3');
    expect(await (await as('grace', '/cars')).text()).toContain('<option value="car3">2020 Corolla</option>');
  });

  it('accepts only a value offered to this person now', async () => {
    expect((await send('ada', 'car2')).status).toBe(200);
    const refused = await send('ada', 'car3');
    expect(refused.status).toBe(422);
    expect((await refused.json()).errors.car).toBe('Car must be one of: car1, car2.');
  });

  it('lists them in actions.json for whoever asks, never cached for others; shared lists leave them out', async () => {
    const res = await as('grace', '/pexis/actions.json');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const tool = (await res.json()).tools.find((t: { name: string }) => t.name === 'feature_car');
    expect(tool.inputSchema.properties.car.enum).toEqual(['car3']);
    expect(toJsonSchema(feature.input).properties.car).not.toHaveProperty('enum');
  });

  // PEX-155: a loaded choice only inside a list's rows.
  it('loads them inside the rows of a list too, so the form renders instead of throwing', async () => {
    const order = defineAction({
      name: 'order_parts',
      title: 'Order parts',
      description: 'Orders parts for your cars.',
      risk: 'write',
      public: true,
      input: { lines: field.list({ label: 'Parts', itemLabel: 'Part', min: 1, max: 5, fields: { car: field.choice({ label: 'For car', options: (ctx) => cars[who(ctx)] ?? [] }) } }) },
      run: () => ({ message: 'Ordered.' }),
    });
    const parts = definePage({ path: '/parts', head: { title: 'Parts', description: 'Parts for your cars.' }, render: () => <><h1>Parts</h1><ActionForm action={order} /></> });
    const shop = createApp({ origin, pages: [parts], actions: [order] });
    const res = await shop.fetch(new Request(`${origin}/parts`, { headers: { 'x-test-user': 'ada' } }));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('2019 Civic');
    expect(body).not.toContain('2020 Corolla');
  });
});
