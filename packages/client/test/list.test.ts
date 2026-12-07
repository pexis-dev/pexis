// @vitest-environment happy-dom
// A list in a hand-written form, as the actions spec describes it (with the
// data-px- spellings): the reader describes its rows from the template, and a
// call builds exactly the rows it gives, so the person sees what is sent.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callTool, confirmDialog, formToTool } from '../src/index.js';

const row = (n: string) => `<fieldset data-px-item>
  <legend id="o-lines-${n}-legend">Line <span class="px-n">${n === '#' ? '#' : Number(n) + 1}</span></legend>
  <input type="hidden" name="lines.${n}" value="">
  <label for="o-lines-${n}-product">Product</label>
  <select id="o-lines-${n}-product" name="lines.${n}.product" required><option value="">Choose…</option><option value="tea">Tea</option><option value="cake">Cake</option></select>
  <label for="o-lines-${n}-quantity">Quantity</label>
  <input type="number" id="o-lines-${n}-quantity" name="lines.${n}.quantity" min="1" max="9" required>
  <fieldset><legend>Extras</legend>
    <label><input type="checkbox" name="lines.${n}.extras" value="card"> Card</label>
    <label><input type="checkbox" name="lines.${n}.extras" value="bow"> Bow</label>
  </fieldset>
  <button type="submit" name="px-remove" value="lines.${n}" formnovalidate id="o-lines-${n}-remove" aria-labelledby="o-lines-${n}-remove o-lines-${n}-legend">Remove</button>
</fieldset>`;

const markup = `
<form method="post" action="/actions/order" aria-label="Place order" px-action="order" px-description="Orders products." px-confirm>
  <label for="o-name">Name</label><input id="o-name" name="name" required>
  <fieldset id="o-lines" data-px-list="lines" data-px-description="One per product." data-px-max-items="3">
    <legend>Order lines</legend>
    ${row('0')}
    <template>${row('#')}</template>
    <button type="submit" name="px-add" value="lines" formnovalidate>Add line</button>
  </fieldset>
  <label for="o-note">Note</label><input id="o-note" name="note">
  <button type="submit">Place order</button>
</form>`;

beforeEach(() => {
  document.body.innerHTML = markup;
});

const ok = () => vi.fn(async (_url: URL | RequestInfo, init?: RequestInit) => new Response(JSON.stringify({ ok: true, message: 'Ordered.', data: String(init?.body) }), { status: 200 }));

describe('a list in a form', () => {
  it('is an array of objects, in document order, read from the template', () => {
    const tool = formToTool(document.querySelector('form')!);
    expect(Object.keys(tool.inputSchema.properties)).toEqual(['name', 'lines', 'note']);
    expect(tool.inputSchema.properties.lines).toEqual({
      title: 'Order lines',
      description: 'One per product.',
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        properties: {
          product: { title: 'Product', type: 'string', enum: ['tea', 'cake'] },
          quantity: { title: 'Quantity', type: 'integer', minimum: 1, maximum: 9 },
          extras: { title: 'Extras', type: 'array', items: { type: 'string', enum: ['card', 'bow'] }, uniqueItems: true },
        },
        required: ['product', 'quantity'],
        additionalProperties: false,
      },
    });
    // No px-min-items: the list may be empty, so it is not required.
    expect(tool.inputSchema.required).toEqual(['name']);
  });

  it('is not a valid action when its template is missing or misnamed', () => {
    document.querySelector('template')!.remove();
    expect(() => formToTool(document.querySelector('form')!)).toThrow(/no <template> row/);
    document.body.innerHTML = markup.replace('name="lines.#.quantity"', 'name="quantity"');
    expect(() => formToTool(document.querySelector('form')!)).toThrow(/must be named lines\.#\.<field>/);
  });

  it('builds the rows a call gives, fills them, and sends them numbered in order', async () => {
    const fetch = ok();
    const result = await callTool('order', { name: 'Ada', lines: [{ product: 'tea', quantity: 2, extras: ['bow'] }, { product: 'cake', quantity: 1 }] }, { fetch, confirm: () => true });
    expect(result).toMatchObject({ ok: true });
    expect(new URLSearchParams(String(fetch.mock.calls[0]![1]!.body)).toString()).toBe(
      'name=Ada&lines.0=&lines.0.product=tea&lines.0.quantity=2&lines.0.extras=bow&lines.1=&lines.1.product=cake&lines.1.quantity=1&note=',
    );
    // The person sees both rows, labeled and numbered.
    const rows = document.querySelectorAll('[data-px-item]:not(template [data-px-item])');
    expect(Array.from(rows).map((r) => r.querySelector('legend')!.textContent)).toEqual(['Line 1', 'Line 2']);
    expect(document.querySelector('label[for="o-lines-1-quantity"]')).not.toBeNull();
  });

  it('sends no rows when a call gives none, even ones a person added', async () => {
    const fetch = ok();
    await callTool('order', { name: 'Ada' }, { fetch, confirm: () => true });
    expect(String(fetch.mock.calls[0]![1]!.body)).toBe('name=Ada&note=');
  });

  it('refuses rows over the limit, unknown row fields and rows that are not objects, by their names', async () => {
    const fetch = ok();
    const four = Array.from({ length: 4 }, () => ({ product: 'tea', quantity: 1 }));
    expect(await callTool('order', { name: 'Ada', lines: four }, { fetch, confirm: () => true })).toMatchObject({ ok: false, reason: 'invalid', errors: { lines: 'Send at most 3 rows.' } });
    const bad = await callTool('order', { name: 'Ada', lines: [{ product: 'tea', quantity: 1, colour: 'red' }, 'x'] }, { fetch, confirm: () => true });
    expect(bad).toMatchObject({ ok: false, errors: { 'lines.0.colour': 'This action has no input with that name.', 'lines.1': 'Send each row as an object of its fields.' } });
    // The browser's own checks, by the name the row's control sends.
    const empty = await callTool('order', { name: 'Ada', lines: [{ product: 'tea' }] }, { fetch, confirm: () => true });
    expect(empty).toMatchObject({ ok: false, reason: 'invalid' });
    expect(Object.keys((empty as { errors: Record<string, string> }).errors)).toEqual(['lines.0.quantity']);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks with the rows the form will send', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, message: 'Ordered.' }), { status: 200 }));
    const confirm = vi.fn(() => true);
    await callTool('order', { name: 'Ada', lines: [{ product: 'tea', quantity: 2, extras: ['bow'] }] }, { fetch, confirm });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ name: 'order' }), { name: 'Ada', lines: [{ product: 'tea', quantity: '2', extras: ['bow'] }], note: '' });
  });

  it('shows each row the person approves, by its labels', async () => {
    const tool = formToTool(document.querySelector('form')!);
    const decided = confirmDialog(tool, { name: 'Ada', lines: [{ product: 'tea', quantity: 2, extras: ['card', 'bow'] }] });
    const dialog = document.querySelector('dialog')!;
    expect(dialog.querySelector('dd ol li')!.textContent).toBe('Product: tea, Quantity: 2, Extras: card, bow');
    dialog.close('cancel');
    expect(await decided).toBe(false);
  });
});
