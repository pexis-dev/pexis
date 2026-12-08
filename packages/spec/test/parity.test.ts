// @vitest-environment happy-dom
// Conformance: the form a person sees and the tool an agent sees must describe
// the same action. For every field kind, render the form on the server, read it
// back with the browser reader, and require an identical descriptor.

import { describe, expect, it } from 'vitest';
import { formToTool } from '../../client/src/index.js';
import { inputs } from '../../components/src/index.js';
import { defineAction, describeAction, field, renderForm, type Fields } from '../../core/src/index.js';

const cases: Record<string, Fields> = {
  'plain text with length limits': { name: field.text({ label: 'Name', min: 1, max: 80 }) },
  email: { email: field.text({ label: 'Email', format: 'email', description: 'For the receipt.' }) },
  url: { site: field.text({ label: 'Website', format: 'url' }) },
  telephone: { phone: field.text({ label: 'Phone', format: 'tel' }) },
  pattern: { code: field.text({ label: 'Code', pattern: '[A-Z]{3}' }) },
  'multi-line text': { notes: field.text({ label: 'Notes', multiline: true, max: 500, optional: true }) },
  'text with placeholders': {
    email: field.text({ label: 'Email', format: 'email', placeholder: 'name@example.com' }),
    notes: field.text({ label: 'Notes', multiline: true, optional: true, placeholder: 'Anything we should know' }),
  },
  'numbers with placeholders': {
    price: field.integer({ label: 'Most you would pay', min: 0, placeholder: '350000' }),
    rate: field.number({ label: 'Interest rate', optional: true, placeholder: '6.5' }),
  },
  integer: { guests: field.integer({ label: 'Guests', min: 1, max: 12 }) },
  'decimal number': { tip: field.number({ label: 'Tip', min: 0, max: 100 }) },
  date: { date: field.date({ label: 'Date', min: '2026-12-01', max: '2027-12-01' }) },
  choice: {
    seating: field.choice({
      label: 'Seating',
      options: [
        { value: 'inside', label: 'Inside' },
        { value: 'terrace', label: 'Terrace' },
      ],
    }),
  },
  // The empty option's text is for people: it is never one of the values.
  'choice with a named empty option': {
    roof: field.choice({
      label: 'Roof',
      optional: true,
      emptyLabel: 'Not checked',
      options: [
        { value: 'good', label: 'Good' },
        { value: 'poor', label: 'Poor' },
      ],
    }),
  },
  checkbox: { newsletter: field.boolean({ label: 'Send me news' }) },
  'group of checkboxes': {
    allergies: field.choices({
      label: 'Allergies',
      description: 'Tick all that apply.',
      options: [
        { value: 'nuts', label: 'Nuts' },
        { value: 'gluten', label: 'Gluten' },
        { value: 'dairy', label: 'Dairy' },
      ],
    }),
  },
  // px-default: the value the server uses when none is sent, typed like the input.
  defaults: {
    results: field.integer({ label: 'Results', min: 1, max: 50, default: 10 }),
    ratio: field.number({ label: 'Down payment', default: 0.25 }),
    city: field.text({ label: 'City', default: 'Austin' }),
    from: field.date({ label: 'From', default: '2026-12-01' }),
    sort: field.choice({ label: 'Sort', options: [{ value: 'price', label: 'Price' }, { value: 'yield', label: 'Yield' }], default: 'yield' }),
  },
  'labels that need escaping': { a: field.text({ label: 'Rock & "roll" <now>' }) },
  // Field kinds from @pexis/components, built on defineFieldKind.
  time: { arrival: inputs.time({ label: 'Arrival time', description: 'Local time.' }) },
  'date and time': { starts: inputs.dateTime({ label: 'Starts', optional: true }) },
  color: { brand: inputs.color({ label: 'Brand color' }) },
  range: { spice: inputs.range({ label: 'Spice level', min: 0, max: 5 }) },
  amount: { budget: inputs.amount({ label: 'Budget', currency: 'USD', min: 5, max: 500 }) },
  'radio group': {
    size: inputs.radio({
      label: 'Size',
      description: 'Pick one.',
      options: [
        { value: 's', label: 'Small' },
        { value: 'l', label: 'Large' },
      ],
    }),
  },
  'optional radio group': {
    side: inputs.radio({ label: 'Side', optional: true, options: [{ value: 'fries', label: 'Fries' }, { value: 'salad', label: 'Salad' }] }),
  },
  // Repeated groups: the reader takes a row's fields from the list's template.
  'list of rows': {
    lines: field.list({
      label: 'Order lines',
      itemLabel: 'Line',
      description: 'One line per product.',
      min: 1,
      max: 20,
      fields: {
        product: field.choice({ label: 'Product', options: [{ value: 'tea', label: 'Tea' }, { value: 'cake', label: 'Cake' }] }),
        quantity: field.integer({ label: 'Quantity', min: 1, max: 99 }),
        code: field.text({ label: 'Code', pattern: '[A-Z]{3}', optional: true }),
        gift: field.boolean({ label: 'Gift wrap' }),
        extras: field.choices({ label: 'Extras', options: [{ value: 'card', label: 'Card' }, { value: 'bow', label: 'Bow' }] }),
        size: inputs.radio({ label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] }),
      },
    }),
  },
  'optional list': {
    guests: field.list({ label: 'Other guests', itemLabel: 'Guest', fields: { name: field.text({ label: 'Name', max: 80 }) } }),
  },
};

function check(fields: Fields, risk: 'read' | 'write' | 'irreversible' = 'write', confirm = false, target?: string, state: Parameters<typeof renderForm>[1] = {}, submitLabel?: string): void {
  const action = defineAction({
    name: 'test_action',
    title: 'Test & check',
    description: 'An action used by the conformance tests.',
    risk,
    confirm,
    input: fields,
    run: () => ({ message: 'ok' }),
  });
  document.body.innerHTML = renderForm(action, state, { ...(target ? { target } : {}), ...(submitLabel ? { submitLabel } : {}) }).value;
  const form = document.querySelector('form')!;
  expect(formToTool(form)).toEqual(describeAction(action));
}

describe('server form and browser reader agree', () => {
  for (const [name, fields] of Object.entries(cases)) {
    it(name, () => check(fields));
  }

  it('all field kinds together, in order', () => {
    check(Object.assign({}, ...Object.values(cases)));
  });

  // A field the page supplies sits inside a hidden element: still read, with its label.
  it('fields the page supplies', () =>
    check(
      { deal: field.integer({ label: 'Deal', description: 'The deal to update.', min: 1, hidden: true }), note: field.text({ label: 'Note', hidden: true, optional: true }), ...cases.email! },
      'write',
      false,
      undefined,
      { values: { deal: 42 }, errors: { deal: 'That deal is gone.' } },
    ));
  // Sections are fieldsets around fields; a radio group or a list inside one is read as before.
  it('fields grouped in sections', () =>
    check({
      name: field.text({ label: 'Name', section: 'About you' }),
      size: inputs.radio({ label: 'Size', section: 'About you', options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] }),
      lines: field.list({ label: 'Lines', itemLabel: 'Line', section: 'Order', fields: { qty: field.integer({ label: 'Quantity' }) } }),
      gift: field.boolean({ label: 'Gift', section: 'Order' }),
      notes: field.text({ label: 'Notes', optional: true }),
    }));
  // The button's text changes for people; the tool keeps the action's title.
  it('forms with their own submit label', () => {
    check(cases.integer!, 'read', false, undefined, {}, 'Search again');
    check(cases['list of rows']!, 'irreversible', false, undefined, {}, 'Place the order');
  });
  // A required choice that already has a value shows no blank option; the reader skips that option anyway.
  it('a required choice already made', () => check({ ...cases.choice!, ...cases.defaults! }, 'write', false, undefined, { values: { seating: 'terrace' } }));
  it('read actions', () => check(cases.integer!, 'read'));
  // A single button: a form whose only input is the button that sends it.
  it('actions with no input', () => check({}));
  it('confirmed writes', () => check(cases.email!, 'write', true));
  it('irreversible actions', () => check(cases.email!, 'irreversible'));
  // px-target changes how a person's submission comes back, never the tool.
  it('forms that update in place', () => check(Object.assign({}, ...Object.values(cases)), 'write', true, 'booking'));
  // Rows already filled in, with errors, are read the same: the template describes a row.
  it('lists with rows and errors', () =>
    check(cases['list of rows']!, 'irreversible', false, undefined, {
      values: { lines: [{ product: 'tea', quantity: '2', extras: ['bow'] }, { product: 'cake', gift: 'on' }, {}] },
      errors: { 'lines.1.quantity': 'Line 2: Quantity is required.', lines: 'Lines takes at most 2.' },
    }));
  // One copy per card in a list: each with its own ids and the card's own
  // record, which the page supplies. Every copy is the same tool.
  it('copies of one action on the same page', () => {
    const action = defineAction({
      name: 'shortlist_deal',
      title: 'Shortlist',
      description: 'Adds a deal to the shortlist.',
      risk: 'write',
      public: true,
      input: { listing: field.integer({ label: 'Listing', min: 1, hidden: true }), ...cases.choice! },
      run: () => ({ message: 'ok' }),
    });
    document.body.innerHTML = [7, 8].map((id) => renderForm(action, { values: { listing: id, seating: id === 8 ? 'terrace' : undefined } }, { idPrefix: `deal-${id}`, target: 'deals' }).value).join('');
    const [first, second] = Array.from(document.querySelectorAll('form'));
    expect(formToTool(first!)).toEqual(describeAction(action));
    expect(formToTool(second!)).toEqual(formToTool(first!));
  });
});
