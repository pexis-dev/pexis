// A list field: rows of the same fields, such as the lines of an order. One
// definition gives agents an array of objects, people a fieldset per row with
// Add and Remove, and the server one set of checks for both.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction, describeAction, invalid } from '../src/registry.js';
import { field, fromForm, validate, type Infer } from '../src/schema.js';

const origin = 'https://shop.example';
const headers = { origin, 'sec-fetch-site': 'same-origin' };
const form = { ...headers, 'content-type': 'application/x-www-form-urlencoded' };
const asJson = { ...headers, accept: 'application/json', 'content-type': 'application/json' };

const lineFields = {
  product: field.choice({ label: 'Product', options: [{ value: 'tea', label: 'Tea' }, { value: 'cake', label: 'Cake' }] }),
  quantity: field.integer({ label: 'Quantity', min: 1, max: 99 }),
  gift: field.boolean({ label: 'Gift wrap' }),
  extras: field.choices({ label: 'Extras', options: [{ value: 'card', label: 'Card' }, { value: 'bow', label: 'Bow' }] }),
};
const input = {
  name: field.text({ label: 'Name', max: 80 }),
  lines: field.list({ label: 'Order lines', itemLabel: 'Line', min: 1, max: 3, fields: lineFields }),
};

let ran: Infer<typeof input>[] = [];
const order = defineAction({
  name: 'order',
  title: 'Place order',
  description: 'Orders products.',
  risk: 'write',
  public: true,
  input,
  run: (value) => {
    ran.push(value);
    if (value.lines.some((l) => l.product === 'cake' && l.quantity > 5)) return invalid({ 'lines.0.quantity': 'Only five cakes a day.' });
    return { message: `Ordered ${value.lines.length} lines.`, data: value };
  },
});
const page = definePage({ path: '/order', head: { title: 'Order', description: 'Order tea and cake.' }, render: () => <main><h1>Order</h1><ActionForm action={order} /></main> });
const plain = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <main><h1>Home</h1></main> });
const app = createApp({ origin, actions: [order], pages: [page, plain] });

afterEach(() => {
  ran = [];
  vi.restoreAllMocks();
});

const post = (body: string, extra: Record<string, string> = {}) => app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body, headers: { ...form, ...extra } }));
const call = (body: unknown) => app.fetch(new Request(`${origin}/actions/order`, { method: 'POST', body: JSON.stringify(body), headers: asJson }));

describe('field.list', () => {
  it('describes an array of objects to agents', () => {
    expect(describeAction(order).inputSchema.properties.lines).toEqual({
      title: 'Order lines',
      type: 'array',
      minItems: 1,
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          product: { title: 'Product', type: 'string', enum: ['tea', 'cake'] },
          quantity: { title: 'Quantity', type: 'integer', minimum: 1, maximum: 99 },
          gift: { title: 'Gift wrap', type: 'boolean' },
          extras: { title: 'Extras', type: 'array', items: { type: 'string', enum: ['card', 'bow'] }, uniqueItems: true },
        },
        required: ['product', 'quantity'],
        additionalProperties: false,
      },
    });
    expect(describeAction(order).inputSchema.required).toEqual(['name', 'lines']);
  });

  it('refuses definitions it cannot serve', () => {
    const one = { a: field.text({ label: 'A' }) };
    expect(() => field.list({ label: 'L', itemLabel: '', fields: one })).toThrow(/itemLabel/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', fields: {} })).toThrow(/at least one field/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', fields: { Bad: field.text({ label: 'B' }) } })).toThrow(/lowercase/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', fields: { f: field.file({ label: 'F', accept: ['image/png'], maxBytes: 10 }) } })).toThrow(/file, which rows cannot hold/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', fields: { l: field.list({ label: 'In', itemLabel: 'R', fields: one }) } })).toThrow(/list, which rows cannot hold/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', max: 501, fields: one })).toThrow(/max must be/);
    expect(() => field.list({ label: 'L', itemLabel: 'Row', min: 4, max: 3, fields: one })).toThrow(/min must be/);
    const list = field.list({ label: 'L', itemLabel: 'Row', fields: one });
    expect(() => defineAction({ name: 'find', title: 'Find', description: 'Finds.', risk: 'read', public: true, input: { list }, run: () => ({ message: '' }) })).toThrow(/only write actions take/);
    // A row's fields get the same checks as the action's own.
    const secret = field.list({ label: 'L', itemLabel: 'Row', fields: { pin: field.text({ label: 'PIN', autocomplete: 'current-password' }) } });
    expect(() => defineAction({ name: 'w', title: 'W', description: 'W.', risk: 'write', public: true, input: { secret }, run: () => ({ message: '' }) })).toThrow(/"secret.pin".*a password/);
  });

  it('checks every row, and says which row each error is in', () => {
    const result = validate(input, { name: 'Ada', lines: [{ product: 'tea', quantity: 2 }, { product: 'pie', quantity: 0 }, 'x'] });
    expect(result).toEqual({
      ok: false,
      errors: {
        'lines.1.product': 'Line 2: Product must be one of: tea, cake.',
        'lines.1.quantity': 'Line 2: Quantity must be at least 1.',
        'lines.2': 'Line 3 must be an object with its fields.',
      },
    });
    expect(validate(input, { name: 'Ada' })).toEqual({ ok: false, errors: { lines: 'Add at least 1 to Order lines.' } });
    expect(validate(input, { name: 'Ada', lines: 'tea' })).toMatchObject({ ok: false, errors: { lines: 'Order lines must be a list of line rows.' } });
    const four = Array.from({ length: 4 }, () => ({ product: 'tea', quantity: 1 }));
    expect(validate(input, { name: 'Ada', lines: four })).toEqual({ ok: false, errors: { lines: 'Order lines takes at most 3.' } });
    expect(validate(input, { name: 'Ada', lines: [{ product: 'cake', quantity: '3', gift: 'on' }] })).toEqual({
      ok: true,
      value: { name: 'Ada', lines: [{ product: 'cake', quantity: 3, gift: true, extras: [] }] },
    });
  });

  it('reads rows from form names, in the order of their numbers, gaps and all', () => {
    const body = new URLSearchParams('name=Ada&lines.5.product=cake&lines.0.product=tea&lines.0.extras=card&lines.0.extras=bow&lines.5.quantity=1&lines.0.quantity=2&lines.7=&lines.07.product=x&lines.x.product=y&lines=z&px-add=lines');
    expect(fromForm(body, input)).toEqual({
      name: 'Ada',
      lines: [{ product: 'tea', extras: ['card', 'bow'], quantity: '2' }, { product: 'cake', quantity: '1' }, {}],
      'px-add': 'lines',
    });
  });

  it('runs with rows from a form, and from JSON', async () => {
    const res = await post('name=Ada&lines.0=&lines.0.product=tea&lines.0.quantity=2&lines.1=&lines.1.product=cake&lines.1.quantity=1&lines.1.gift=on', { accept: 'application/json' });
    expect(await res.json()).toMatchObject({ ok: true, message: 'Ordered 2 lines.' });
    expect(ran[0]!.lines).toEqual([{ product: 'tea', quantity: 2, gift: false, extras: [] }, { product: 'cake', quantity: 1, gift: true, extras: [] }]);
    const json = await call({ name: 'Ada', lines: [{ product: 'tea', quantity: 1, extras: ['card'] }] });
    expect(await json.json()).toMatchObject({ ok: true, data: { lines: [{ product: 'tea', quantity: 1, gift: false, extras: ['card'] }] } });
  });

  it('refuses a misspelled field in a JSON row, as it does at the top', async () => {
    const res = await call({ name: 'Ada', lines: [{ product: 'tea', quantity: 1, colour: 'red' }] });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ errors: { 'lines.0.colour': 'Not a field of this action.' } });
    expect(ran).toEqual([]);
  });

  it('lets an action name a field in one row', async () => {
    const res = await call({ name: 'Ada', lines: [{ product: 'cake', quantity: 6 }] });
    expect(await res.json()).toMatchObject({ ok: false, errors: { 'lines.0.quantity': 'Only five cakes a day.' } });
    const wrong = defineAction({ name: 'wrong', title: 'W', description: 'W.', risk: 'write', public: true, input, run: () => invalid({ 'lines.0.colour': 'x' }) });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const other = createApp({ origin, actions: [wrong] });
    const res2 = await other.fetch(new Request(`${origin}/actions/wrong`, { method: 'POST', body: JSON.stringify({ name: 'A', lines: [{ product: 'tea', quantity: 1 }] }), headers: asJson }));
    expect(res2.status).toBe(500);
    expect(String(error.mock.calls[0])).toMatch(/not one of its fields, or a field in one row/);
  });

  it('keeps row values out of the log when an action fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const failing = defineAction({ name: 'fail', title: 'F', description: 'F.', risk: 'write', public: true, input, run: (v) => {
      throw new Error(`no stock for ${v.lines[0]!.product} for ${v.name}`);
    } });
    const other = createApp({ origin, actions: [failing] });
    await other.fetch(new Request(`${origin}/actions/fail`, { method: 'POST', body: JSON.stringify({ name: 'Ada Lovelace', lines: [{ product: 'cake', quantity: 1 }] }), headers: asJson }));
    const logged = error.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('[value removed]');
    expect(logged).not.toContain('cake');
    expect(logged).not.toContain('Ada Lovelace');
  });
});

describe('a list in a form', () => {
  it('shows min rows, a template row, and Add, with Remove hidden at the minimum', async () => {
    const html = await (await app.fetch(new Request(`${origin}/order`))).text();
    expect(html).toContain('<fieldset class="px-field px-list" id="order-lines" px-list="lines" px-min-items="1" px-max-items="3">');
    expect(html).toContain('<legend id="order-lines-0-legend">Line <span class="px-n">1</span></legend>');
    expect(html).toContain('<input type="hidden" name="lines.0" value="">');
    expect(html).toContain('name="lines.0.quantity"');
    expect(html).toContain('<button type="submit" name="px-remove" value="lines.0" formnovalidate formaction="/actions/order#order-lines" id="order-lines-0-remove" aria-labelledby="order-lines-0-remove order-lines-0-legend" hidden>Remove</button>');
    expect(html).toMatch(/<template><fieldset class="px-item" px-item>[\s\S]*name="lines\.#\.product"[\s\S]*<\/template>/);
    expect(html).toContain('<button type="submit" name="px-add" value="lines" formnovalidate formaction="/actions/order#order-lines">Add line</button>');
    // Enter in a field sends the form, never a row's Remove: a hidden copy of the real button comes first.
    expect(html.indexOf('<button type="submit" hidden>Place order</button>')).toBeLessThan(html.indexOf('name="px-remove"'));
    // And the page loads the script that adds and removes rows in place.
    expect(html).toMatch(/<script type="module" src="\/pexis\/rows\.js\?v=[0-9a-f]{8}" nonce="[^"]+"><\/script>\n<\/body>/);
  });

  it('leaves pages without a list script-free', async () => {
    expect(await (await app.fetch(new Request(`${origin}/`))).text()).not.toContain('<script');
  });

  it('serves the rows script at an address that changes with it, kept a year only at the current one', async () => {
    const page = await (await app.fetch(new Request(`${origin}/order`))).text();
    const src = /src="(\/pexis\/rows\.js\?v=[0-9a-f]{8})"/.exec(page)![1]!;
    const res = await app.fetch(new Request(`${origin}${src}`));
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(await res.text()).toMatch(/^\(function updateRows\(doc\)/);
    // A page cached before an upgrade names an old version, or none: never kept.
    for (const old of ['/pexis/rows.js', '/pexis/rows.js?v=00000000']) {
      expect((await app.fetch(new Request(`${origin}${old}`))).headers.get('cache-control')).toBe('no-cache');
    }
  });

  it('without JavaScript, Add sends the form back with a row more, and runs nothing', async () => {
    const res = await post('name=Ada&lines.0=&lines.0.product=tea&lines.0.quantity=2&px-add=lines');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const html = await res.text();
    expect(ran).toEqual([]);
    expect(html).toContain('value="Ada"');
    expect(html).toContain('<option value="tea" selected>Tea</option>');
    expect(html).toContain('name="lines.1.product"');
    expect(html).not.toContain('name="lines.2.product"');
    // Two rows: both can be removed now.
    expect(html).toContain('value="lines.1" formnovalidate formaction="/actions/order#order-lines" id="order-lines-1-remove" aria-labelledby="order-lines-1-remove order-lines-1-legend">Remove</button>');
    expect(html).toContain('/pexis/rows.js');
  });

  it('without JavaScript, Remove takes that row out, keeping the minimum', async () => {
    const two = 'name=Ada&lines.0=&lines.0.product=tea&lines.0.quantity=2&lines.1=&lines.1.product=cake&lines.1.quantity=4';
    const html = await (await post(`${two}&px-remove=lines.0`)).text();
    expect(html).toContain('<option value="cake" selected>Cake</option>');
    expect(html).not.toContain('<option value="tea" selected>');
    expect(html).not.toContain('name="lines.1.product"');
    const one = await (await post('name=Ada&lines.0=&lines.0.product=tea&px-remove=lines.0')).text();
    expect(one).toContain('<option value="tea" selected>Tea</option>');
    // At the limit, Add is not offered.
    const three = await (await post(`${two}&lines.2=&px-add=lines`)).text();
    expect(three).toContain('name="lines.2.product"');
    expect(three).not.toContain('name="lines.3.product"');
    expect(three).toContain('formaction="/actions/order#order-lines" hidden>Add line</button>');
    expect(ran).toEqual([]);
  });

  it('shows each row’s errors at its own field', async () => {
    const res = await post('name=Ada&lines.0=&lines.0.product=tea&lines.1=&lines.1.product=cake&lines.1.quantity=0');
    expect(res.status).toBe(422);
    const html = await res.text();
    expect(html).toContain('<p class="px-error" id="order-lines-0-quantity-error">Line 1: Quantity is required.</p>');
    expect(html).toMatch(/id="order-lines-1-quantity" name="lines\.1\.quantity" aria-describedby="order-lines-1-quantity-error" aria-invalid="true" required/);
  });

  it('agents never press the buttons: px-add in a JSON call is just an extra name', async () => {
    const res = await post('name=Ada&lines.0.product=tea&lines.0.quantity=1&px-add=lines', { accept: 'application/json' });
    expect(await res.json()).toMatchObject({ ok: true });
    expect(ran).toHaveLength(1);
  });
});
