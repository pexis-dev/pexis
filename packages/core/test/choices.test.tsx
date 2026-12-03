// A group of checkboxes is one input whose value is a list: every checked box
// in form data, or an array in JSON.
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const order = defineAction({
  name: 'order',
  title: 'Order',
  description: 'Orders extras.',
  risk: 'write',
  public: true,
  input: {
    extras: field.choices({ label: 'Extras', options: [{ value: 'bread', label: 'Bread' }, { value: 'olives', label: 'Olives' }, { value: 'oil', label: 'Oil' }] }),
    table: field.integer({ label: 'Table', min: 1, max: 20 }),
  },
  run: (input) => ({ message: `Extras: ${input.extras.join(', ') || 'none'}.`, data: { extras: input.extras } }),
});
const app = createApp({ origin, actions: [order] });
const headers = { origin, 'sec-fetch-site': 'same-origin' };

describe('a group of checkboxes', () => {
  it('reads every checked box from a form, and the first value of other inputs', async () => {
    const body = 'extras=bread&extras=oil&table=4&table=9';
    const res = await app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body, headers: { ...headers, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(await res.json()).toEqual({ ok: true, message: 'Extras: bread, oil.', data: { extras: ['bread', 'oil'] } });
  });

  it('is an empty list when no box is checked', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body: 'table=4', headers: { ...headers, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(await res.json()).toMatchObject({ ok: true, message: 'Extras: none.' });
  });

  it('takes an array in JSON, and refuses a value that is not an option', async () => {
    const send = (extras: unknown) =>
      app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body: JSON.stringify({ extras, table: 2 }), headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' } }));
    expect(await (await send(['olives'])).json()).toMatchObject({ ok: true, data: { extras: ['olives'] } });
    const bad = await send(['cake']);
    expect(bad.status).toBe(422);
    expect(await bad.json()).toMatchObject({ ok: false, errors: { extras: 'Extras must be a list of: bread, olives, oil.' } });
  });

  it('keeps the checked boxes when the form comes back with an error', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body: 'extras=bread&extras=oil&table=99', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' } }));
    const html = await res.text();
    expect(html).toContain('<fieldset class="px-field"><legend>Extras</legend>');
    expect(html).toContain('<input type="checkbox" id="order-extras-0" name="extras" value="bread" checked>');
    expect(html).toContain('<input type="checkbox" id="order-extras-1" name="extras" value="olives">');
    expect(html).toContain('<input type="checkbox" id="order-extras-2" name="extras" value="oil" checked>');
  });
});
