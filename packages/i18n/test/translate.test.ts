import { scriptedModel } from '@pexis/ai';
import { describe, expect, it } from 'vitest';
import { signature, translateMissing } from '../src/translate.js';

const source = {
  menu: {
    title: 'Menu',
    intro: 'Hello, {name}.',
    dishes: '{count, plural, =0 {No dishes} one {# dish} other {# dishes}}',
    total: '{count}',
  },
  book: 'Book a table',
};

describe('translateMissing', () => {
  it('without a model, translates nothing and lists what is missing', async () => {
    const result = await translateMissing({ model: null, from: 'en', to: 'fr', source, existing: { menu: { title: 'Carte' } } });
    // A message with no words is copied, since there is nothing to translate.
    expect(result.messages).toEqual({ menu: { total: '{count}' } });
    expect(result.missing).toEqual(['menu.intro', 'menu.dishes', 'book']);
    expect(result.calls).toBe(0);
    expect(result.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('sends only missing keys, keeps valid translations and reports token use', async () => {
    const model = scriptedModel([
      JSON.stringify({
        'menu.intro': 'Bonjour, {name}.',
        'menu.dishes': '{count, plural, =0 {Aucun plat} one {# plat} other {# plats}}',
        book: 'Réserver une table',
      }),
    ]);
    const result = await translateMissing({ model, from: 'en', to: 'fr', source, existing: { menu: { title: 'Carte' } } });
    const sent = JSON.parse(model.requests[0]!.prompt) as Record<string, string>;
    expect(Object.keys(sent)).toEqual(['menu.intro', 'menu.dishes', 'book']);
    expect(model.requests[0]!.system).toContain('French (fr)');
    expect(result.messages).toEqual({
      menu: { intro: 'Bonjour, {name}.', dishes: '{count, plural, =0 {Aucun plat} one {# plat} other {# plats}}', total: '{count}' },
      book: 'Réserver une table',
    });
    expect(result.rejected).toEqual([]);
    expect(result.missing).toEqual([]);
    expect(result.calls).toBe(1);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
  });

  it('treats the reply as untrusted and rejects anything that breaks a message', async () => {
    const model = scriptedModel([
      '```json\n' +
        JSON.stringify({
          'menu.intro': 'Bonjour, {nom}.', // renamed placeholder
          'menu.dishes': '{count, plural, one {# plat}}', // no "other"
          book: 'Réserver\u202e une table', // text-direction override
          extra: 'not asked for',
        }) +
        '\n```',
    ]);
    const result = await translateMissing({ model, from: 'en', to: 'fr', source });
    expect(result.messages).toEqual({ menu: { total: '{count}' } });
    expect(result.rejected.map((r) => r.key)).toEqual(['menu.title', 'menu.intro', 'menu.dishes', 'book']);
    expect(result.rejected[1]!.reason).toMatch(/changed the placeholders/);
    expect(result.rejected[2]!.reason).toMatch(/changed the placeholders/);
    expect(result.rejected[3]!.reason).toMatch(/control or text-direction/);
    expect(result.missing).toHaveLength(4);
  });

  it('rejects a whole batch when the reply is not JSON, and carries on with the next batch', async () => {
    const model = scriptedModel(['Sure! Here are your translations: ...', JSON.stringify({ book: 'Réserver une table' })]);
    const result = await translateMissing({ model, from: 'en', to: 'fr', source, existing: { menu: { title: 'Carte', intro: 'Bonjour, {name}.' } }, batchSize: 1 });
    expect(result.rejected).toEqual([{ key: 'menu.dishes', reason: 'the reply was not a JSON object' }]);
    expect(result.messages).toEqual({ menu: { total: '{count}' }, book: 'Réserver une table' });
    expect(result.calls).toBe(2);
  });

  it('reports a failed model call without throwing', async () => {
    const model = { provider: 'x', model: 'x', generate: async () => Promise.reject(new Error('rate limited')) };
    const result = await translateMissing({ model, from: 'en', to: 'de', source: { book: 'Book' } });
    expect(result.rejected).toEqual([{ key: 'book', reason: 'the model call failed: rate limited' }]);
  });

  it('says when the model declined rather than calling the reply cut off', async () => {
    const reply = (stopped: 'refusal' | 'max-tokens') => ({ provider: 'x', model: 'x', generate: async () => ({ text: '', usage: { inputTokens: 1, outputTokens: 0 }, incomplete: true, stopped }) });
    expect((await translateMissing({ model: reply('refusal'), from: 'en', to: 'de', source: { book: 'Book' } })).rejected).toEqual([{ key: 'book', reason: 'the model declined' }]);
    expect((await translateMissing({ model: reply('max-tokens'), from: 'en', to: 'de', source: { book: 'Book' } })).rejected).toEqual([{ key: 'book', reason: 'the reply was cut off' }]);
  });
});

describe('signature', () => {
  it('collects placeholders and plural variables, and flags stray braces', () => {
    expect(signature('Hi {name}, {count, plural, one {# new} other {# new}} for {name}')).toEqual({ placeholders: ['name', 'name'], plurals: ['count'] });
    expect(signature('Broken {name')).toEqual({ error: 'has a brace that is not part of a {placeholder} or a plural' });
  });
});

describe('nest', () => {
  it('refuses keys that would reach built-in objects', async () => {
    const { nest } = await import('../src/messages.js');
    for (const key of ['__proto__.polluted', 'a.constructor.prototype.polluted', 'prototype']) {
      expect(() => nest([[key, 'x']])).toThrow(/reserved name/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(nest([['menu.title', 'Menu'], ['menu.intro', 'Hi']])).toEqual({ menu: { title: 'Menu', intro: 'Hi' } });
  });
});
