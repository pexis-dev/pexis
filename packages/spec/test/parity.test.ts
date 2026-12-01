// @vitest-environment happy-dom
// Conformance: the form a person sees and the tool an agent sees must describe
// the same action. For every field kind, render the form on the server, read it
// back with the browser reader, and require an identical descriptor.

import { describe, expect, it } from 'vitest';
import { formToTool } from '../../client/src/index.js';
import { defineAction, describeAction, field, renderForm, type Fields } from '../../server/src/index.js';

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
  'labels that need escaping': { a: field.text({ label: 'Rock & "roll" <now>' }) },
};

function check(fields: Fields, risk: 'read' | 'write' | 'irreversible' = 'write', confirm = false): void {
  const action = defineAction({
    name: 'test_action',
    title: 'Test & check',
    description: 'An action used by the conformance tests.',
    risk,
    confirm,
    input: fields,
    run: () => ({ message: 'ok' }),
  });
  document.body.innerHTML = renderForm(action).value;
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
  it('confirmed writes', () => check(cases.email!, 'write', true));
  it('irreversible actions', () => check(cases.email!, 'irreversible'));
});
