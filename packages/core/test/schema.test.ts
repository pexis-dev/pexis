import { describe, expect, it } from 'vitest';
import { field, toJsonSchema, validate } from '../src/schema.js';

const fields = {
  name: field.text({ label: 'Name', min: 2, max: 10 }),
  email: field.text({ label: 'Email', format: 'email' }),
  code: field.text({ label: 'Code', pattern: '[A-Z]{3}' }),
  guests: field.integer({ label: 'Guests', min: 1, max: 12 }),
  tip: field.number({ label: 'Tip', min: 0 }),
  date: field.date({ label: 'Date', min: '2026-12-01' }),
  seating: field.choice({ label: 'Seating', options: [{ value: 'in', label: 'Inside' }] }),
  newsletter: field.boolean({ label: 'Newsletter' }),
  notes: field.text({ label: 'Notes', optional: true }),
};

const good = {
  name: 'Ada',
  email: 'ada@example.com',
  code: 'ABC',
  guests: '4',
  tip: '2.5',
  date: '2026-12-24',
  seating: 'in',
  newsletter: 'on',
};

describe('validate', () => {
  it('accepts and coerces valid form input', () => {
    const result = validate(fields, good);
    expect(result).toEqual({
      ok: true,
      value: { ...good, guests: 4, tip: 2.5, newsletter: true },
    });
  });

  it('reads a checkbox sent as on, true or 1, and refuses other values (PEX-129)', () => {
    for (const sent of ['on', 'true', '1', true]) expect(validate(fields, { ...good, newsletter: sent })).toMatchObject({ ok: true, value: { newsletter: true } });
    for (const sent of ['false', '', false]) expect(validate(fields, { ...good, newsletter: sent })).toMatchObject({ ok: true, value: { newsletter: false } });
    for (const sent of ['yes', '0', 1]) expect(validate(fields, { ...good, newsletter: sent })).toMatchObject({ ok: false, errors: { newsletter: 'Newsletter must be true or false.' } });
  });

  it('drops unknown keys such as CSRF tokens', () => {
    const result = validate(fields, { ...good, csrf: 'secret' });
    expect(result.ok && 'csrf' in result.value).toBe(false);
  });

  it('treats a missing checkbox as false and a missing optional field as absent', () => {
    const { newsletter: _, ...rest } = good;
    const result = validate(fields, rest);
    expect(result.ok && result.value.newsletter).toBe(false);
    expect(result.ok && 'notes' in result.value).toBe(false);
  });

  it('reports one message per invalid field', () => {
    const result = validate(fields, {
      name: 'A',
      email: 'not-an-email',
      code: 'ABCD',
      guests: '2.5',
      tip: 'lots',
      date: '2026-11-30',
      seating: 'roof',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(Object.keys(result.errors).sort()).toEqual(
        ['code', 'date', 'email', 'guests', 'name', 'seating', 'tip'].sort(),
      );
    }
  });

  it('anchors patterns the way HTML does', () => {
    const result = validate({ code: field.text({ label: 'Code', pattern: '[A-Z]{3}' }) }, { code: 'xABCx' });
    expect(result.ok).toBe(false);
  });

  it('publishes patterns anchored, since JSON Schema patterns match anywhere', () => {
    const schema = toJsonSchema({ code: field.text({ label: 'Code', pattern: '[A-Z]{3}' }) });
    expect(schema.properties.code!.pattern).toBe('^(?:[A-Z]{3})$');
    // What an agent reading the schema checks agrees with what the server accepts.
    expect(new RegExp(String(schema.properties.code!.pattern), 'v').test('xABCx')).toBe(false);
  });

  it('rejects impossible dates', () => {
    const result = validate({ d: field.date({ label: 'D' }) }, { d: '2026-02-30' });
    expect(result.ok).toBe(false);
  });
});

describe('toJsonSchema', () => {
  it('lists required fields and omits booleans and optional fields', () => {
    const schema = toJsonSchema(fields);
    expect(schema.required).toEqual(['name', 'email', 'code', 'guests', 'tip', 'date', 'seating']);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.guests).toEqual({ title: 'Guests', type: 'integer', minimum: 1, maximum: 12 });
  });
});

describe('validation edge cases from the review', () => {
  it('accepts numbers only in the form a browser sends', () => {
    const fields = { n: field.integer({ label: 'N' }), x: field.number({ label: 'X', optional: true }) };
    for (const bad of ['   ', '0x10', 'Infinity', '1e', '+1', '1.']) expect(validate(fields, { n: bad }).ok, bad).toBe(false);
    expect(validate(fields, { n: '100', x: '-0.5' })).toEqual({ ok: true, value: { n: 100, x: -0.5 } });
    expect(validate(fields, { n: '1e2' })).toEqual({ ok: true, value: { n: 100 } });
    expect(validate(fields, { n: 7 })).toEqual({ ok: true, value: { n: 7 } });
  });

  it('reads only the input’s own keys', () => {
    const fields = { constructor: field.text({ label: 'C', optional: true }), toString: field.text({ label: 'S' }) };
    expect(validate(fields, { toString: 'ok' })).toEqual({ ok: true, value: { toString: 'ok' } });
    expect(validate(fields, {}).ok).toBe(false);
  });
});

describe('actionFile', () => {
  it('accepts an action named like its file, and explains anything else', async () => {
    const { actionFile, defineAction } = await import('../src/registry.js');
    const book = defineAction({ name: 'book_table', title: 'Book', description: 'Books.', risk: 'write', public: true, input: {}, run: () => ({ message: 'ok' }) });
    expect(actionFile('actions/book_table.ts', 'book_table', book)).toBe(book);
    expect(() => actionFile('actions/booking.ts', 'booking', book)).toThrow(/defines the action "book_table". Rename the file to book_table/);
    expect(() => actionFile('actions/helper.ts', 'helper', { name: 'helper' })).toThrow(/must default-export defineAction/);
    expect(() => actionFile('actions/nothing.ts', 'nothing', undefined)).toThrow(/must default-export defineAction/);
  });
});

describe('url fields', () => {
  it('accept web addresses only', () => {
    const fields = { site: field.text({ label: 'Website', format: 'url' }) };
    for (const ok of ['https://example.com', 'http://example.com/a?b=c', 'HTTPS://EXAMPLE.COM']) expect(validate(fields, { site: ok }).ok, ok).toBe(true);
    for (const bad of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'ftp://example.com', 'mailto:a@example.com', 'example.com', 'https://', 'file:///etc/passwd']) {
      const result = validate(fields, { site: bad });
      expect(result.ok, bad).toBe(false);
    }
    expect(validate(fields, { site: 'javascript:x' })).toEqual({ ok: false, errors: { site: 'Website must be a full web address starting with http:// or https://.' } });
  });
});

describe('actions never take passwords or files', () => {
  it('refuses them when the action is defined', async () => {
    const { defineAction } = await import('../src/registry.js');
    const { defineFieldKind } = await import('../src/schema.js');
    const { html } = await import('../src/html.js');
    const kind = (type: string) =>
      defineFieldKind({ name: `k-${type.toLowerCase()}`, schema: () => ({ type: 'string' }), control: (_f, p) => html`<input type="${type}"${p.attributes}>`, parse: (raw) => ({ value: String(raw) }) });
    const make = (input: Record<string, never>) => () => defineAction({ name: 'sign_up', title: 'Sign up', description: 'Signs up.', risk: 'write', public: true, input, run: () => ({ message: '' }) });
    expect(make({ secret: kind('password')({ label: 'Password' }) } as never)).toThrow(/Field "secret" in action "sign_up" asks for a password/);
    expect(make({ photo: kind('FILE')({ label: 'Photo' }) } as never)).toThrow(/asks for a file/);
    expect(make({ pin: field.text({ label: 'PIN', autocomplete: 'one-time-code' }) } as never)).toThrow(/asks for a password/);
    expect(make({ old: field.text({ label: 'Old', autocomplete: 'section-a current-password' }) } as never)).toThrow(/asks for a password/);
    // Ordinary controls and hints are fine.
    expect(make({ color: kind('color')({ label: 'Color' }), email: field.text({ label: 'Email', autocomplete: 'email' }) } as never)).not.toThrow();
  });
});

describe('smaller validation fixes', () => {
  it('counts characters as people do, and keeps integers exact', () => {
    const fields = { name: field.text({ label: 'Name', min: 2, max: 3 }), count: field.integer({ label: 'Count' }) };
    expect(validate(fields, { name: '😀😀', count: 1 }).ok).toBe(true);
    expect(validate(fields, { name: '😀😀😀😀', count: 1 }).ok).toBe(false);
    expect(validate(fields, { name: 'ab', count: 1e30 })).toEqual({ ok: false, errors: { count: 'Count is too large.' } });
    expect(validate(fields, { name: 'ab', count: Number.MAX_SAFE_INTEGER }).ok).toBe(true);
  });
});

describe('lists of choices', () => {
  const extras = field.choices({ label: 'Extras', options: [{ value: 'bread', label: 'Bread' }, { value: 'olives', label: 'Olives' }] });

  it('takes none, one or several of the options, as a list', () => {
    expect(validate({ extras }, {})).toEqual({ ok: true, value: { extras: [] } });
    expect(validate({ extras }, { extras: 'bread' })).toEqual({ ok: true, value: { extras: ['bread'] } });
    expect(validate({ extras }, { extras: ['bread', 'olives'] })).toEqual({ ok: true, value: { extras: ['bread', 'olives'] } });
  });

  it('refuses values that are not options, repeats and other types', () => {
    for (const bad of [['cake'], ['bread', 'bread'], 3, [1]]) expect(validate({ extras }, { extras: bad }).ok, JSON.stringify(bad)).toBe(false);
  });

  it('is an array of the option values, never required', () => {
    expect(toJsonSchema({ extras })).toEqual({
      type: 'object',
      properties: { extras: { title: 'Extras', type: 'array', items: { type: 'string', enum: ['bread', 'olives'] }, uniqueItems: true } },
      required: [],
      additionalProperties: false,
    });
  });

  it('needs two options at least', () => {
    expect(() => field.choices({ label: 'One', options: [{ value: 'a', label: 'A' }] })).toThrow(/field.boolean/);
  });
});

describe('defaults', () => {
  const fields = {
    results: field.integer({ label: 'Results', min: 1, max: 50, default: 10 }),
    sort: field.choice({ label: 'Sort', options: [{ value: 'price', label: 'Price' }, { value: 'yield', label: 'Yield' }], default: 'yield' }),
    city: field.text({ label: 'City' }),
  };

  it('fill a field left out or left empty, and are checked like a value sent', () => {
    expect(validate(fields, { city: 'Austin' })).toEqual({ ok: true, value: { results: 10, sort: 'yield', city: 'Austin' } });
    expect(validate(fields, { city: 'Austin', results: '', sort: '' })).toEqual({ ok: true, value: { results: 10, sort: 'yield', city: 'Austin' } });
    expect(validate(fields, { city: 'Austin', results: 3 })).toEqual({ ok: true, value: { results: 3, sort: 'yield', city: 'Austin' } });
  });

  it('are listed in the schema, and make the field not required', () => {
    const schema = toJsonSchema(fields);
    expect(schema.properties.results).toEqual({ title: 'Results', type: 'integer', minimum: 1, maximum: 50, default: 10 });
    expect(schema.properties.sort).toMatchObject({ default: 'yield' });
    expect(schema.required).toEqual(['city']);
  });

  it('must pass their own field, and cannot be optional too', () => {
    expect(() => field.integer({ label: 'Results', max: 50, default: 100 })).toThrow('field.integer "Results": the default 100 is refused: Results must be at most 50.');
    expect(() => field.choice({ label: 'Sort', options: [{ value: 'a', label: 'A' }], default: 'b' as 'a' })).toThrow('is refused');
    expect(() => field.text({ label: 'City', default: 'Austin', optional: true })).toThrow('leave out optional');
  });
});
