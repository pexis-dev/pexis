// @vitest-environment happy-dom
// Conformance: three things make a list's rows (the server rendering the form,
// the rows script after Add, and the browser reader filling rows for a call).
// Each must give the same names, ids and references, so the server reads the
// same rows and assistive technology hears the same labels whichever made them.
import { describe, expect, it, vi } from 'vitest';
import { callTool } from '../../client/src/index.js';
import { defineAction, field, renderForm } from '../../core/src/index.js';
import { updateRows } from '../../core/src/rows.js';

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
      max: 3,
      fields: {
        product: field.text({ label: 'Product', description: 'As on the menu.', optional: true }),
        extras: field.choices({ label: 'Extras', options: [{ value: 'card', label: 'Card' }, { value: 'bow', label: 'Bow' }] }),
      },
    }),
  },
  run: () => ({ message: 'ok' }),
});

/** What a row's markup refers to: every name, id and reference, and what is shown. */
function shape(): string[] {
  const list = document.querySelector('[px-list]')!;
  return Array.from(list.querySelectorAll('*')).map((el) =>
    [
      el.tagName,
      ...['id', 'name', 'for', 'aria-describedby', 'aria-labelledby', 'hidden'].map((a) => `${a}=${el.getAttribute(a) ?? ''}`),
      el.getAttribute('name') === 'px-remove' ? `value=${el.getAttribute('value')}` : '',
      el.classList.contains('px-n') ? `n=${el.textContent}` : '',
    ].join(' '),
  );
}

const render = (rows: number) => {
  document.body.innerHTML = renderForm(order, { values: { lines: Array.from({ length: rows }, () => ({})) } }).value;
};

describe('rows made by the server, the rows script and the reader agree', () => {
  render(2);
  const server = shape();

  it('the server renders two numbered rows', () => {
    expect(server.filter((line) => line.includes('name=lines.1.product'))).toHaveLength(1);
    expect(server.filter((line) => line.includes('n=2'))).toHaveLength(1);
  });

  it('the rows script after Add', () => {
    render(0);
    updateRows(document);
    const add = () => document.querySelector<HTMLButtonElement>('button[name="px-add"]')!.click();
    add();
    add();
    expect(shape()).toEqual(server);
  });

  it('the reader filling rows for a call', async () => {
    render(0);
    const fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, message: 'ok' })));
    await callTool('order', { lines: [{}, {}] }, { fetch, confirm: () => true });
    expect(fetch).toHaveBeenCalled();
    expect(shape()).toEqual(server);
  });
});
