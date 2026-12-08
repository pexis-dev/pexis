import { describe, expect, it } from 'vitest';
import { defineAction, field, renderForm, type Fields } from '../src/index.js';

const run = async () => ({ message: 'Done.' });
const make = (extra: Record<string, unknown>, input: Fields = {}) =>
  defineAction({ name: 'sign_out', title: 'Sign out', description: 'Signs the person out.', risk: 'write', input, run, ...extra } as never);

describe('confirming on the page', () => {
  it('an irreversible action says it cannot be undone, by default', () => {
    const form = String(renderForm(make({ risk: 'irreversible' })));
    expect(form).toContain('<details class="px-confirm">');
    expect(form).toContain('<p id="sign_out-confirm">This cannot be undone. Check the values above before you go on.</p>');
    expect(form).toContain('<button type="submit" aria-describedby="sign_out-confirm">Yes, sign out</button>');
  });

  it('an action can say something else, or nothing', () => {
    const own = String(renderForm(make({ risk: 'irreversible', confirm: { text: 'The email goes out at once.' } })));
    expect(own).toContain('<p id="sign_out-confirm">The email goes out at once.</p>');
    expect(own).not.toContain('cannot be undone');
    const none = String(renderForm(make({ risk: 'irreversible', confirm: { text: '' } })));
    expect(none).toContain('<details class="px-confirm">');
    expect(none).not.toContain('sign_out-confirm');
    expect(none).toContain('<button type="submit">Yes, sign out</button>');
  });

  it('a write action asks people only when it sets its text', () => {
    const plain = make({ confirm: true });
    expect(plain.confirm).toBe(true);
    expect(String(renderForm(plain))).not.toContain('<details');
    const asks = make({ confirm: { text: 'You can sign in again at any time.' } });
    expect(asks.confirm).toBe(true);
    expect(asks.confirmText).toBe('You can sign in again at any time.');
    const form = String(renderForm(asks));
    expect(form).toContain('px-risk="write" px-confirm');
    expect(form).toContain('<p id="sign_out-confirm">You can sign in again at any time.</p>');
    // Enter in a field sends nothing: the first submit button is disabled.
    expect(form.indexOf('<button type="submit" disabled hidden>Sign out</button>')).toBeLessThan(form.indexOf('<details'));
  });

  it('the text is escaped like any other text', () => {
    const form = String(renderForm(make({ confirm: { text: '<b>Sure?</b>' } })));
    expect(form).toContain('&lt;b&gt;Sure?&lt;/b&gt;');
  });

  it('refuses a text on a read, and a confirm that is not true, false or { text }', () => {
    expect(() => make({ risk: 'read', confirm: { text: 'Sure?' } })).toThrow(/nothing for people to confirm/);
    expect(() => make({ confirm: 'yes' })).toThrow(/true, false or \{ text/);
    expect(() => make({ confirm: { text: 1 } })).toThrow(/true, false or \{ text/);
  });
});

describe('placeholders', () => {
  it('show on one-line and multi-line text fields, escaped', () => {
    const form = String(renderForm(make({}, {
      email: field.text({ label: 'Email', format: 'email', placeholder: 'name@example.com' }),
      notes: field.text({ label: 'Notes', multiline: true, placeholder: 'Say "hi"' }),
      plain: field.text({ label: 'Plain' }),
    })));
    expect(form).toMatch(/<input type="email" id="sign_out-email"[^>]* placeholder="name@example.com" value="">/);
    expect(form).toMatch(/<textarea id="sign_out-notes"[^>]* placeholder="Say &quot;hi&quot;"><\/textarea>/);
    expect(form).not.toMatch(/id="sign_out-plain"[^>]*placeholder/);
  });

  it('show on whole and decimal number fields', () => {
    const form = String(renderForm(make({}, {
      price: field.integer({ label: 'Most you would pay', min: 0, placeholder: '350000' }),
      rate: field.number({ label: 'Interest rate', placeholder: '6.5' }),
    })));
    expect(form).toMatch(/<input type="number" inputmode="numeric" id="sign_out-price"[^>]* min="0" placeholder="350000" value="">/);
    expect(form).toMatch(/<input type="number" step="any" inputmode="decimal" id="sign_out-rate"[^>]* placeholder="6.5" value="">/);
  });
});

describe('a choice already made', () => {
  const seating = field.choice({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] });

  it('leaves out the blank option when the field is required and has a value', () => {
    const form = String(renderForm(make({}, { seating }), { values: { seating: 'terrace' } }));
    expect(form).toContain('required><option value="inside">Inside</option><option value="terrace" selected>Terrace</option></select>');
    expect(form).not.toContain('Choose…');
  });

  it('keeps it with no value, a value not offered, or an optional field', () => {
    expect(String(renderForm(make({}, { seating })))).toContain('<option value="">Choose…</option>');
    expect(String(renderForm(make({}, { seating }), { values: { seating: 'roof' } }))).toContain('<option value="">Choose…</option>');
    const optional = field.choice({ label: 'Seating', optional: true, options: [{ value: 'inside', label: 'Inside' }] });
    expect(String(renderForm(make({}, { seating: optional }), { values: { seating: 'inside' } }))).toContain('<option value="">Choose…</option>');
  });

  it('names the blank option with emptyLabel, escaped', () => {
    const inspected = field.choice({ label: 'Roof', optional: true, emptyLabel: 'Not checked', options: [{ value: 'good', label: 'Good' }, { value: 'poor', label: 'Poor' }] });
    const form = String(renderForm(make({}, { inspected })));
    expect(form).toContain('<option value="">Not checked</option><option value="good">Good</option>');
    expect(form).not.toContain('Choose…');
    const required = field.choice({ label: 'Seating', emptyLabel: 'Pick <one>', options: [{ value: 'inside', label: 'Inside' }] });
    expect(String(renderForm(make({}, { seating: required })))).toContain('<option value="">Pick &lt;one&gt;</option>');
    expect(String(renderForm(make({}, { seating: required }), { values: { seating: 'inside' } }))).not.toContain('Pick');
  });

  it('refuses an emptyLabel with no text', () => {
    expect(() => field.choice({ label: 'Roof', optional: true, emptyLabel: ' ', options: [{ value: 'good', label: 'Good' }] })).toThrow(/empty emptyLabel/);
  });
});

describe('fields the page supplies', () => {
  const update = make({}, { deal: field.integer({ label: 'Deal', min: 1, hidden: true }), note: field.text({ label: 'Note' }) });

  it('are sent from inside a hidden element, label and all', () => {
    const form = String(renderForm(update, { values: { deal: 42 } }));
    expect(form).toContain('<div hidden><div class="px-field"><label for="sign_out-deal">Deal</label><input type="number" inputmode="numeric" id="sign_out-deal" name="deal" required min="1" value="42"></div></div>');
    expect(form).toContain('<label for="sign_out-note">Note</label>');
  });

  it('show their error where people can read it, without marking the unseen control', () => {
    const form = String(renderForm(update, { values: { deal: 42 }, errors: { deal: 'That deal is gone.' } }));
    expect(form).toContain('</div></div>\n<p class="px-error" id="sign_out-deal-error">That deal is gone.</p>');
    expect(form).not.toContain('aria-invalid');
  });

  it('need a value from the page unless they are optional', () => {
    expect(() => renderForm(update)).toThrow('The field "deal" is hidden, so the page must give its value');
    const optional = make({}, { deal: field.integer({ label: 'Deal', hidden: true, optional: true }) });
    expect(String(renderForm(optional))).toContain('<div hidden>');
  });

  it('cannot be files, lists or the fields of a row', () => {
    expect(() => field.file({ label: 'Photo', accept: ['image/png'], maxBytes: 1000, hidden: true })).toThrow('cannot be hidden');
    expect(() => field.list({ label: 'Lines', itemLabel: 'Line', hidden: true, fields: { name: field.text({ label: 'Name' }) } })).toThrow('cannot be hidden');
    expect(() => field.list({ label: 'Lines', itemLabel: 'Line', fields: { id: field.text({ label: 'Id', hidden: true }) } })).toThrow('is hidden, which rows cannot be');
  });
});

describe('a submit label for one form', () => {
  it('replaces the button text, never the form name', async () => {
    const search = make({ name: 'search', title: 'Search listings', risk: 'read' });
    const form = String(renderForm(search, {}, { submitLabel: 'Search again' }));
    expect(form).toContain('aria-label="Search listings"');
    expect(form).toContain('<button type="submit">Search again</button>');
    const { ActionForm } = await import('../src/index.js');
    expect(String(<ActionForm action={search} submitLabel="Search again" />)).toBe(form);
  });

  it('is used on the confirmation step too', () => {
    const form = String(renderForm(make({ risk: 'irreversible' }), {}, { submitLabel: 'Sign out everywhere' }));
    expect(form).toContain('<summary>Sign out everywhere</summary>');
    expect(form).toContain('>Yes, sign out everywhere</button>');
  });

  it('cannot be empty', () => {
    expect(() => renderForm(make({}), {}, { submitLabel: ' ' })).toThrow('The submit label for "sign_out" is empty');
  });
});

describe('sections', () => {
  const listing = make({}, {
    address: field.text({ label: 'Address', section: 'Property' }),
    beds: field.integer({ label: 'Bedrooms', section: 'Property' }),
    price: field.integer({ label: 'Price', section: 'Money' }),
    notes: field.text({ label: 'Notes', optional: true }),
  });

  it('group fields next to each other under a legend, in order', () => {
    const form = String(renderForm(listing));
    expect(form).toMatch(/<fieldset class="px-section"><legend>Property<\/legend>\n<div class="px-field"><label for="sign_out-address">Address<\/label>.*<label for="sign_out-beds">Bedrooms<\/label>.*<\/fieldset><fieldset class="px-section"><legend>Money<\/legend>\n<div class="px-field"><label for="sign_out-price">Price<\/label>.*<\/fieldset><div class="px-field"><label for="sign_out-notes">/s);
  });

  it('cannot be split in two, be empty, or group the fields of a row', () => {
    const split = make({}, { a: field.text({ label: 'A', section: 'One' }), b: field.text({ label: 'B', section: 'Two' }), c: field.text({ label: 'C', section: 'One' }) });
    expect(() => renderForm(split)).toThrow('The fields of the section "One" in "sign_out" must be next to each other; "c" comes after another section.');
    expect(() => renderForm(make({}, { a: field.text({ label: 'A', section: ' ' }) }))).toThrow('has an empty section');
    expect(() => field.list({ label: 'Lines', itemLabel: 'Line', fields: { a: field.text({ label: 'A', section: 'One' }) } })).toThrow('has a section');
  });
});

describe('defaults in the form', () => {
  const search = make({ risk: 'read' }, { results: field.integer({ label: 'Results', default: 10 }), sort: field.choice({ label: 'Sort', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }], default: 'b' }) });

  it('start the field, marked for agents, and the field is not required', () => {
    const form = String(renderForm(search));
    expect(form).toContain('<input type="number" inputmode="numeric" id="sign_out-results" name="results" px-default="10" value="10">');
    expect(form).toContain('<option value="b" selected>B</option>');
  });

  it('give way to the value sent, even an empty one', () => {
    expect(String(renderForm(search, { values: { results: '3' } }))).toContain('value="3"');
    expect(String(renderForm(search, { values: { results: '' } }))).toContain('px-default="10" value="">');
  });
});
