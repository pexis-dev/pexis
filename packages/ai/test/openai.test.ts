import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createModel, loadModel } from '../src/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/openai.js';

// A local stand-in for an OpenAI-compatible server (as Ollama or vLLM would
// be), so the real SDK runs end to end without a network call or a real key.
let server: Server;
let baseUrl: string;
const seen: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
let reply: Record<string, unknown>;

beforeAll(async () => {
  vi.stubEnv('OPENAI_API_KEY', 'test-key');
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

const completion = (content: string | null, finish_reason: string, usage?: object) => ({
  id: 'c1', object: 'chat.completion', created: 0, model: 'llama3',
  choices: [{ index: 0, finish_reason, message: { role: 'assistant', content, refusal: null } }],
  ...(usage ? { usage } : {}),
});

describe('openai provider', () => {
  it('talks to an OpenAI-compatible server and reports token use', async () => {
    reply = completion('{"book":"Buchen"}', 'stop', { prompt_tokens: 80, completion_tokens: 12, total_tokens: 92 });
    const model = createModel({ provider: 'openai', model: 'llama3', options: { baseUrl } }, [provider])!;
    const result = await model.generate({ system: 'Translate.', prompt: '{"book":"Book"}', maxTokens: 300 });
    expect(result).toEqual({ text: '{"book":"Buchen"}', usage: { inputTokens: 80, outputTokens: 12 }, incomplete: false });
    expect(seen[0]!.path).toBe('/v1/chat/completions');
    expect(seen[0]!.auth).toBe('Bearer test-key');
    expect(seen[0]!.body).toMatchObject({
      model: 'llama3',
      max_tokens: 300,
      messages: [
        { role: 'system', content: 'Translate.' },
        { role: 'user', content: '{"book":"Book"}' },
      ],
    });
  });

  it('reports zero tokens when a server leaves usage out, and flags cut-off replies', async () => {
    const model = createModel({ provider: 'openai', model: 'llama3', options: { baseUrl } }, [provider])!;
    reply = completion('{"bo', 'length');
    expect(await model.generate({ system: '', prompt: 'x', maxTokens: 5 })).toEqual({ text: '{"bo', usage: { inputTokens: 0, outputTokens: 0 }, incomplete: true, stopped: 'max-tokens' });
  });

  it('reports cached prompt tokens apart from plain input', async () => {
    reply = completion('Hi', 'stop', { prompt_tokens: 80, completion_tokens: 2, total_tokens: 82, prompt_tokens_details: { cached_tokens: 64 } });
    const model = createModel({ provider: 'openai', model: 'llama3', options: { baseUrl } }, [provider])!;
    expect((await model.generate({ system: '', prompt: 'x', maxTokens: 5 })).usage).toStrictEqual({ inputTokens: 16, outputTokens: 2, cacheReadTokens: 64 });
  });

  it('tells a refusal or a content filter from a cut-off reply', async () => {
    const model = createModel({ provider: 'openai', model: 'llama3', options: { baseUrl } }, [provider])!;
    reply = completion(null, 'content_filter');
    expect(await model.generate({ system: '', prompt: 'x', maxTokens: 5 })).toMatchObject({ incomplete: true, stopped: 'refusal' });
    reply = { ...completion(null, 'stop'), choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: null, refusal: 'I can’t help with that.' } }] };
    expect(await model.generate({ system: '', prompt: 'x', maxTokens: 5 })).toMatchObject({ text: '', incomplete: true, stopped: 'refusal' });
  });

  it('passes the request\'s signal on, so an aborted call is never sent', async () => {
    const model = createModel({ provider: 'openai', model: 'llama3', options: { baseUrl } }, [provider])!;
    const before = seen.length;
    const controller = new AbortController();
    controller.abort();
    await expect(model.generate({ system: '', prompt: 'x', maxTokens: 5, signal: controller.signal })).rejects.toThrow();
    expect(seen.length).toBe(before);
  });

  it('is loaded from configuration alone', async () => {
    const model = await loadModel({ provider: 'openai', model: 'gpt-model', options: { baseUrl } });
    expect(model?.provider).toBe('openai');
  });
});

describe('openai embeddings', () => {
  it('embeds through an OpenAI-compatible server, in input order, and reports token use', async () => {
    reply = {
      object: 'list',
      model: 'nomic-embed',
      // Out of order on purpose: the provider sorts by index.
      data: [
        { object: 'embedding', index: 1, embedding: [0, 1] },
        { object: 'embedding', index: 0, embedding: [1, 0] },
      ],
      usage: { prompt_tokens: 7, total_tokens: 7 },
    };
    const embedder = provider.createEmbedder!('nomic-embed', { baseUrl });
    const result = await embedder.embed(['first', 'second']);
    expect(result).toEqual({ vectors: [[1, 0], [0, 1]], usage: { inputTokens: 7, outputTokens: 0 } });
    expect(seen.at(-1)).toMatchObject({ path: '/v1/embeddings', body: { model: 'nomic-embed', input: ['first', 'second'] } });
    expect(await embedder.embed([])).toEqual({ vectors: [], usage: { inputTokens: 0, outputTokens: 0 } });
  });
});
