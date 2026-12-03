// Search by meaning, with and without a model. Structured first, model last:
// every index answers from its words (BM25, computed here so it works the same
// on every database); with an embedder it also ranks by meaning, and the two
// rankings are fused. If the embedder fails or is not configured, search still
// answers from words.
//
// Vectors are compared in this process, one row per document, which suits
// sites with up to tens of thousands of documents. Larger indexes want a
// database with vector search; that would be a driver feature, not this.

import type { Embedder } from '@pexis/ai';
import type { UsageStore } from '@pexis/models';
import type { Database } from './index.js';
import { sql } from './sql.js';

/**
 * One result of a search.
 *
 * @experimental
 */
export interface SearchHit<M = Record<string, unknown>> {
  /** The document's id. */
  id: string;
  /** Higher is better. Comparable only within one query. */
  score: number;
  /** The meta given with the document, or null. */
  meta: M | null;
  /** What matched: the words, the meaning, or both. */
  by: 'words' | 'meaning' | 'both';
}

/**
 * A search index: put documents in, query them by words and, with an embedder, by meaning.
 *
 * @experimental
 */
export interface SearchIndex<M = Record<string, unknown>> {
  /** Adds or replaces a document. meta is returned with hits (titles, links), never searched. */
  put(id: string, text: string, meta?: M): Promise<void>;
  /** Removes a document. */
  remove(id: string): Promise<void>;
  /** The best matches for the text, best first. */
  query(text: string, options?: { limit?: number }): Promise<SearchHit<M>[]>;
  /** Embeds every document again, after the embedding model changes. Reports token use. */
  reembed(): Promise<number>;
}

/**
 * What searchIndex() takes.
 *
 * @experimental
 */
export interface SearchOptions {
  /** Names this index, so several can share the tables: "menu", "articles". */
  name: string;
  /** Ranks by meaning too. Without one, search is by words only. */
  embedder?: Embedder | null;
  /** Records the embedder's token use with the model layer's other calls. */
  usage?: UsageStore;
}

const MAX_TEXT = 20_000;
const STOP = new Set('a an and are as at be but by for from has have in is it its of on or that the this to was were will with'.split(' '));

/**
 * Lowercase words without accents, two characters or more, common English words left out.
 *
 * @param text Any text.
 */
export function words(text: string): string[] {
  return (text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 1 && !STOP.has(w));
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/**
 * A search index stored in the database: words always, meaning when an
 * embedder is given.
 *
 * @experimental
 * @param db The database.
 * @param options The index's name, and an embedder for meaning.
 * @example
 * ```ts
 * const menu = searchIndex(db, { name: 'menu', embedder: await loadEmbedder(configFromEnv(process.env, 'PEXIS_AI_EMBED')) });
 * await menu.put('leek-soup', 'Leek soup with potatoes', { title: 'Leek soup', url: '/menu/leek-soup' });
 * const hits = await menu.query('something warm with vegetables');
 * ```
 */
export function searchIndex<M = Record<string, unknown>>(db: Database, options: SearchOptions): SearchIndex<M> {
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(options.name)) throw new Error(`searchIndex({ name: "${options.name}" }): use lowercase letters, digits and hyphens.`);
  const index = options.name;
  const embedder = options.embedder ?? null;
  const label = embedder ? `${embedder.provider}/${embedder.model}` : null;
  let ready: Promise<unknown> | undefined;
  const init = () =>
    (ready ??= db
      .migrate([
        {
          id: 'pexis-search-001',
          sql: `CREATE TABLE pexis_search_docs (index_name VARCHAR(64) NOT NULL, doc_id VARCHAR(255) NOT NULL, body TEXT NOT NULL, body_words INTEGER NOT NULL, meta TEXT, vector TEXT, vector_model VARCHAR(200), PRIMARY KEY (index_name, doc_id)); CREATE TABLE pexis_search_words (index_name VARCHAR(64) NOT NULL, word VARCHAR(100) NOT NULL, doc_id VARCHAR(255) NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY (index_name, word, doc_id));`,
        },
      ])
      .catch((error) => {
        ready = undefined;
        throw error;
      }));

  /** Embeds texts, reporting token use; null when there is no embedder or it failed. */
  async function embed(texts: string[], task: string): Promise<number[][] | null> {
    if (!embedder || texts.length === 0) return null;
    const started = performance.now();
    try {
      const { vectors, usage } = await embedder.embed(texts);
      await options.usage
        ?.record({ kind: 'call', at: Date.now(), task, provider: embedder.provider, model: embedder.model, outcome: 'accepted', inputTokens: usage.inputTokens, outputTokens: usage.outputTokens, durationMs: Math.round(performance.now() - started) })
        .catch(() => {});
      return vectors.length === texts.length ? vectors : null;
    } catch (error) {
      // Meaning is a bonus: without it, search answers from words.
      console.error(`[pexis] Embedding for search "${index}" failed:`, (error as Error).message);
      await options.usage
        ?.record({ kind: 'call', at: Date.now(), task, provider: embedder.provider, model: embedder.model, outcome: 'failed', inputTokens: 0, outputTokens: 0, durationMs: Math.round(performance.now() - started) })
        .catch(() => {});
      return null;
    }
  }

  return {
    async put(id, text, meta) {
      await init();
      if (id.length === 0 || id.length > 255) throw new Error('searchIndex.put: the id must be 1 to 255 characters.');
      const body = text.slice(0, MAX_TEXT);
      const counts = new Map<string, number>();
      for (const w of words(body)) if (w.length <= 100) counts.set(w, (counts.get(w) ?? 0) + 1);
      const vector = (await embed([body], `search-${index}`))?.[0] ?? null;
      await db.batch([
        sql`DELETE FROM pexis_search_words WHERE index_name = ${index} AND doc_id = ${id}`,
        sql`DELETE FROM pexis_search_docs WHERE index_name = ${index} AND doc_id = ${id}`,
        sql`INSERT INTO pexis_search_docs (index_name, doc_id, body, body_words, meta, vector, vector_model) VALUES (${index}, ${id}, ${body}, ${[...counts.values()].reduce((a, b) => a + b, 0)}, ${meta === undefined ? null : JSON.stringify(meta)}, ${vector ? JSON.stringify(vector) : null}, ${vector ? label : null})`,
        ...[...counts].map(([word, hits]) => sql`INSERT INTO pexis_search_words (index_name, word, doc_id, hits) VALUES (${index}, ${word}, ${id}, ${hits})`),
      ]);
    },

    async remove(id) {
      await init();
      await db.batch([sql`DELETE FROM pexis_search_words WHERE index_name = ${index} AND doc_id = ${id}`, sql`DELETE FROM pexis_search_docs WHERE index_name = ${index} AND doc_id = ${id}`]);
    },

    async query(text, opts = {}) {
      await init();
      const limit = Math.min(Math.max(opts.limit ?? 10, 1), 100);
      const terms = [...new Set(words(text.slice(0, 1000)))].slice(0, 32);
      const stats = await db.get<{ n: number; avg: number | null }>(sql`SELECT COUNT(*) AS n, AVG(body_words) AS avg FROM pexis_search_docs WHERE index_name = ${index}`);
      const n = Number(stats?.n ?? 0);
      if (n === 0) return [];
      const avg = Number(stats?.avg ?? 1) || 1;

      // Words: BM25.
      const byWords = new Map<string, number>();
      if (terms.length) {
        const rows = await db.all<{ word: string; doc_id: string; hits: number; body_words: number }>(
          sql`SELECT w.word, w.doc_id, w.hits, d.body_words FROM pexis_search_words w JOIN pexis_search_docs d ON d.index_name = w.index_name AND d.doc_id = w.doc_id WHERE w.index_name = ${index} AND w.word IN (${sql.list(terms)})`,
        );
        const df = new Map<string, number>();
        for (const r of rows) df.set(r.word, (df.get(r.word) ?? 0) + 1);
        const k1 = 1.2;
        const b = 0.75;
        for (const r of rows) {
          const idf = Math.log(1 + (n - df.get(r.word)! + 0.5) / (df.get(r.word)! + 0.5));
          const tf = Number(r.hits);
          const score = (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * Number(r.body_words)) / avg));
          byWords.set(r.doc_id, (byWords.get(r.doc_id) ?? 0) + score);
        }
      }

      // Meaning: cosine against this model's vectors.
      const byMeaning = new Map<string, number>();
      const queryVector = (await embed([text.slice(0, 1000)], `search-${index}`))?.[0];
      if (queryVector && label) {
        const rows = await db.all<{ doc_id: string; vector: string }>(sql`SELECT doc_id, vector FROM pexis_search_docs WHERE index_name = ${index} AND vector_model = ${label}`);
        for (const r of rows) {
          const similarity = cosine(queryVector, JSON.parse(r.vector) as number[]);
          if (similarity > 0.2) byMeaning.set(r.doc_id, similarity);
        }
      }

      // Reciprocal rank fusion: robust to the two scores being on different scales.
      const rank = (m: Map<string, number>) => new Map([...m].sort((x, y) => y[1] - x[1]).map(([id], i) => [id, i + 1]));
      const wordRank = rank(byWords);
      const meaningRank = rank(byMeaning);
      const ids = new Set([...wordRank.keys(), ...meaningRank.keys()]);
      const fused = [...ids]
        .map((id) => {
          const w = wordRank.get(id);
          const m = meaningRank.get(id);
          const score = (w ? 1 / (60 + w) : 0) + (m ? 1 / (60 + m) : 0);
          return { id, score, by: (w && m ? 'both' : w ? 'words' : 'meaning') as SearchHit['by'] };
        })
        .sort((x, y) => y.score - x.score)
        .slice(0, limit);
      if (fused.length === 0) return [];
      const metas = await db.all<{ doc_id: string; meta: string | null }>(sql`SELECT doc_id, meta FROM pexis_search_docs WHERE index_name = ${index} AND doc_id IN (${sql.list(fused.map((f) => f.id))})`);
      const metaOf = new Map(metas.map((r) => [r.doc_id, r.meta === null ? null : (JSON.parse(r.meta) as M)]));
      return fused.map((f) => ({ ...f, meta: metaOf.get(f.id) ?? null }));
    },

    async reembed() {
      await init();
      if (!embedder) return 0;
      const docs = await db.all<{ doc_id: string; body: string }>(sql`SELECT doc_id, body FROM pexis_search_docs WHERE index_name = ${index}`);
      let done = 0;
      for (let i = 0; i < docs.length; i += 64) {
        const batch = docs.slice(i, i + 64);
        const vectors = await embed(
          batch.map((d) => d.body),
          `search-${index}`,
        );
        if (!vectors) break;
        await db.batch(batch.map((d, j) => sql`UPDATE pexis_search_docs SET vector = ${JSON.stringify(vectors[j])}, vector_model = ${label} WHERE index_name = ${index} AND doc_id = ${d.doc_id}`));
        done += batch.length;
      }
      return done;
    },
  };
}
