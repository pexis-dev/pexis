// @vitest-environment happy-dom
// The rows script: Add and Remove change a list's rows in the page, keep the
// names the form sends numbered in order, and move focus somewhere sensible.
import { beforeEach, describe, expect, it } from 'vitest';
import { renderForm } from '../src/form.js';
import { defineAction } from '../src/registry.js';
import { updateRows } from '../src/rows.js';
import { field } from '../src/schema.js';

const order = defineAction({
  name: 'order',
  title: 'Place order',
  description: 'Orders products.',
  risk: 'write',
  public: true,
  input: {
    lines: field.list({
      label: 'Order lines',
      itemLabel: 'Line',
      min: 1,
      max: 3,
      fields: {
        product: field.text({ label: 'Product', description: 'As on the menu.' }),
        quantity: field.integer({ label: 'Quantity', min: 1 }),
      },
    }),
  },
  run: () => ({ message: 'ok' }),
});

// One listener for the whole test file, as on a page.
updateRows(document);
let submitted = 0;
document.addEventListener('submit', (e) => {
  submitted++;
  e.preventDefault();
});

beforeEach(() => {
  submitted = 0;
  document.body.innerHTML = renderForm(order, { values: { lines: [{ product: 'Tea', quantity: '2' }] } }).value;
});

const list = () => document.querySelector('[px-list]')!;
const rows = () => Array.from(list().querySelectorAll('[px-item]'));
const add = () => list().querySelector<HTMLButtonElement>('button[name="px-add"]')!;
const removeIn = (i: number) => rows()[i]!.querySelector<HTMLButtonElement>('button[name="px-remove"]')!;
const sent = () => [...new FormData(document.querySelector('form')!)].map(([k, v]) => `${k}=${String(v)}`);

describe('the rows script', () => {
  it('adds a row from the template, numbered next, and focuses its first field', () => {
    add().click();
    expect(submitted).toBe(0);
    expect(rows()).toHaveLength(2);
    const row = rows()[1]!;
    expect(row.querySelector('legend')!.textContent).toBe('Line 2');
    expect(row.querySelector('input[name="lines.1.product"]')!.id).toBe('order-lines-1-product');
    expect(row.querySelector('label[for="order-lines-1-product"]')).not.toBeNull();
    expect(row.querySelector('#order-lines-1-product')!.getAttribute('aria-describedby')).toBe('order-lines-1-product-hint');
    expect(row.querySelector('#order-lines-1-product-hint')).not.toBeNull();
    expect(row.querySelector('button[name="px-remove"]')!.getAttribute('aria-labelledby')).toBe('order-lines-1-remove order-lines-1-legend');
    expect(document.activeElement).toBe(row.querySelector('input[name="lines.1.product"]'));
    // Two rows: each can go now. The template keeps its placeholder.
    expect(removeIn(0).hidden).toBe(false);
    expect(list().querySelector('template')!.content.querySelector('[name="lines.#.product"]')).not.toBeNull();
  });

  it('hides Add at the most rows, and Remove at the fewest', () => {
    add().click();
    add().click();
    expect(rows()).toHaveLength(3);
    expect(add().hidden).toBe(true);
    removeIn(2).click();
    removeIn(1).click();
    expect(rows()).toHaveLength(1);
    expect(removeIn(0).hidden).toBe(true);
    expect(add().hidden).toBe(false);
  });

  it('numbers the rows again after a removal, so the form sends them in order', () => {
    add().click();
    add().click();
    rows()[1]!.querySelector<HTMLInputElement>('[name="lines.1.product"]')!.value = 'Cake';
    rows()[2]!.querySelector<HTMLInputElement>('[name="lines.2.product"]')!.value = 'Scone';
    removeIn(0).click();
    expect(submitted).toBe(0);
    expect(rows().map((r) => r.querySelector('legend')!.textContent)).toEqual(['Line 1', 'Line 2']);
    expect(sent()).toEqual(['lines.0=', 'lines.0.product=Cake', 'lines.0.quantity=', 'lines.1=', 'lines.1.product=Scone', 'lines.1.quantity=']);
    expect(removeIn(1).value).toBe('lines.1');
    expect(rows()[1]!.querySelector('legend')!.id).toBe('order-lines-1-legend');
    // Focus goes to the row that took the removed one's place.
    expect(document.activeElement).toBe(rows()[0]!.querySelector('[name="lines.0.product"]'));
  });

  it('works on a list swapped into the page later', () => {
    document.body.innerHTML = renderForm(order, {}, { target: 'region' }).value;
    add().click();
    expect(rows()).toHaveLength(2);
    expect(rows()[1]!.querySelector('[name="lines.1.product"]')!.id).toBe('region-lines-1-product');
  });
});
