import type { Embedder } from '@pexis/ai';
import { memoryUsageStore } from '@pexis/models';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { connect } from '../src/connect.js';
import { searchIndex, words } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'pexis-search-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const fresh = () => connect(`file:${join(dir, `s${++n}.db`)}`);

/** Knows that soup is warm and cake is sweet, which shared words cannot tell. */
const meaningful = (model = 'concepts-v1'): Embedder & { calls: number } => {
  const e = {
    provider: 'test',
    model,
    calls: 0,
    async embed(texts: readonly string[]) {
      e.calls++;
      return {
        vectors: texts.map((t) => {
          const s = t.toLowerCase();
          return [/soup|broth|warm|stew/.test(s) ? 1 : 0, /cake|sweet|dessert|chocolate/.test(s) ? 1 : 0, /bread|loaf/.test(s) ? 1 : 0];
        }),
        usage: { inputTokens: texts.length * 5, outputTokens: 0 },
      };
    },
  };
  return e;
};

const menu = [
  ['leek-soup', 'Leek soup with potatoes and cream', { title: 'Leek soup' }],
  ['chocolate-cake', 'Dark chocolate cake with cherries', { title: 'Chocolate cake' }],
  ['sourdough', 'Sourdough loaf, baked every morning', { title: 'Sourdough' }],
] as const;

describe('words', () => {
  it('lowercases, drops accents, short and common words', () => {
    expect(words('The Crème Brûlée is a SWEET dessert!')).toEqual(['creme', 'brulee', 'sweet', 'dessert']);
  });
});

describe('searchIndex without a model', () => {
  it('finds documents by their words, ranked, with their meta', async () => {
    const db = await fresh();
    const index = searchIndex<{ title: string }>(db, { name: 'menu' });
    expect(await index.query('soup')).toEqual([]);
    for (const [id, text, meta] of menu) await index.put(id, text, meta);
    const hits = await index.query('chocolate cherries');
    expect(hits[0]).toMatchObject({ id: 'chocolate-cake', by: 'words', meta: { title: 'Chocolate cake' } });
    expect(hits).toHaveLength(1);
    expect(await index.query('something warm')).toEqual([]);
    // Replace and remove.
    await index.put('leek-soup', 'Tomato soup', { title: 'Tomato soup' });
    expect((await index.query('leek')).map((h) => h.id)).toEqual([]);
    expect((await index.query('tomato'))[0]!.meta).toEqual({ title: 'Tomato soup' });
    await index.remove('leek-soup');
    expect(await index.query('tomato')).toEqual([]);
    db.close();
  });

  it('keeps indexes apart by name', async () => {
    const db = await fresh();
    const a = searchIndex(db, { name: 'menu' });
    const b = searchIndex(db, { name: 'articles' });
    await a.put('x', 'leek soup');
    expect(await b.query('leek')).toEqual([]);
    expect(() => searchIndex(db, { name: 'Bad Name' })).toThrow('lowercase');
    db.close();
  });
});

describe('searchIndex with an embedder', () => {
  it('finds by meaning too, fuses both, and reports token use', async () => {
    const db = await fresh();
    const usage = memoryUsageStore();
    const embedder = meaningful();
    const index = searchIndex(db, { name: 'menu', embedder, usage });
    for (const [id, text, meta] of menu) await index.put(id, text, meta);
    const warm = await index.query('something warm');
    expect(warm[0]).toMatchObject({ id: 'leek-soup', by: 'meaning' });
    const both = await index.query('chocolate dessert');
    expect(both[0]).toMatchObject({ id: 'chocolate-cake', by: 'both' });
    const records = await usage.recent(100);
    expect(records.every((r) => r.kind === 'call' && r.task === 'search-menu' && r.outcome === 'accepted')).toBe(true);
    expect(records.length).toBe(menu.length + 2);
    db.close();
  });

  it('answers from words when the embedder fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const db = await fresh();
    const broken: Embedder = { provider: 'test', model: 'down', embed: async () => { throw new Error('provider down'); } };
    const index = searchIndex(db, { name: 'menu', embedder: broken });
    for (const [id, text, meta] of menu) await index.put(id, text, meta);
    expect((await index.query('sourdough'))[0]).toMatchObject({ id: 'sourdough', by: 'words' });
    vi.restoreAllMocks();
    db.close();
  });

  it('uses only vectors from the current model, until reembed()', async () => {
    const db = await fresh();
    const old = searchIndex(db, { name: 'menu', embedder: meaningful('v1') });
    for (const [id, text, meta] of menu) await old.put(id, text, meta);
    const next = searchIndex(db, { name: 'menu', embedder: meaningful('v2') });
    expect(await next.query('something warm')).toEqual([]);
    expect(await next.reembed()).toBe(3);
    expect((await next.query('something warm'))[0]).toMatchObject({ id: 'leek-soup', by: 'meaning' });
    db.close();
  });
});
