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
};

function check(fields: Fields, risk: 'read' | 'write' | 'irreversible' = 'write', confirm = false, target?: string): void {
  const action = defineAction({
    name: 'test_action',
    title: 'Test & check',
    description: 'An action used by the conformance tests.',
    risk,
    confirm,
    input: fields,
    run: () => ({ message: 'ok' }),
  });
  document.body.innerHTML = renderForm(action, {}, target ? { target } : {}).value;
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

  it('read actions', () => check(cases.integer!, 'read'));
  // A single button: a form whose only input is the button that sends it.
  it('actions with no input', () => check({}));
  it('confirmed writes', () => check(cases.email!, 'write', true));
  it('irreversible actions', () => check(cases.email!, 'irreversible'));
  // px-target changes how a person's submission comes back, never the tool.
  it('forms that update in place', () => check(Object.assign({}, ...Object.values(cases)), 'write', true, 'booking'));
});
