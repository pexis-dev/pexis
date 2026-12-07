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
});
