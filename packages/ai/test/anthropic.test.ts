import Anthropic from '@anthropic-ai/sdk';
import { createServer, type Server } from 'node:http';
import { mkdtempSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModel, defineProvider, loadModel, ModelError, type Model } from '../src/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/anthropic.js';

// A local stand-in for the Messages API, so the real SDK runs end to end
// without a network call or a real key.
let server: Server;
let baseUrl: string;
const seen: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
let reply: Record<string, unknown>;
// Replies to send before falling back to `reply`, one per request.
let queue: Record<string, unknown>[] = [];
// Set to answer with an error instead; retry-after-ms keeps the SDK's retries quick.
let status = 200;

beforeAll(async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = JSON.parse(raw);
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body });
      if (status === 200 && body.stream === true) {
        res.writeHead(200, { 'content-type': 'text/event-stream' }).end(events(queue.shift() ?? reply));
        return;
      }
      res.writeHead(status, { 'content-type': 'application/json', 'retry-after-ms': '1' }).end(JSON.stringify(status === 200 ? (queue.shift() ?? reply) : { type: 'error', error: { type: 'x', message: 'no: you sent the secret recipe' } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

// A message as the streaming API sends it: each text block in two pieces.
function events(message: Record<string, unknown>): string {
  const { content, stop_reason, usage, ...rest } = message as { content: { type: string; text?: string }[]; stop_reason: string; usage: Record<string, unknown> };
  const out: [string, unknown][] = [['message_start', { type: 'message_start', message: { ...rest, content: [], stop_reason: null, usage: { ...usage, output_tokens: 0 } } }]];
  content.forEach((block, index) => {
    if (block.type === 'text') {
      out.push(['content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }]);
      const half = Math.ceil(block.text!.length / 2);
      for (const piece of [block.text!.slice(0, half), block.text!.slice(half)]) out.push(['content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: piece } }]);
    } else out.push(['content_block_start', { type: 'content_block_start', index, content_block: block }]);
    out.push(['content_block_stop', { type: 'content_block_stop', index }]);
  });
  out.push(['message_delta', { type: 'message_delta', delta: { stop_reason, stop_sequence: null }, usage }], ['message_stop', { type: 'message_stop' }]);
  return out.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
}

const message = (text: string, stop_reason: string) => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason, stop_sequence: null,
  content: [{ type: 'text', text }], usage: { input_tokens: 120, output_tokens: 30 },
});

describe('anthropic provider', () => {
  it('sends the system prompt and material, and returns text with token use', async () => {
    reply = message('{"book":"Réserver"}', 'end_turn');
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const result = await model.generate({ system: 'Translate.', prompt: '{"book":"Book"}', maxTokens: 500 });
    expect(result).toEqual({ text: '{"book":"Réserver"}', usage: { inputTokens: 120, outputTokens: 30 }, incomplete: false });
    expect(seen[0]!.path).toBe('/v1/messages');
    expect(seen[0]!.auth).toBe('Bearer test-key');
    expect(seen[0]!.body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 500, system: 'Translate.', messages: [{ role: 'user', content: '{"book":"Book"}' }] });
    expect(seen[0]!.body).not.toHaveProperty('tools');
  });

  const searched = (stop_reason: string, content: unknown[], webSearches = 1) => ({
    ...message('', stop_reason),
    content,
    usage: { input_tokens: 100, output_tokens: 20, server_tool_use: { web_search_requests: webSearches, web_fetch_requests: 0 } },
  });
  const search = [
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'web_search', input: { query: 'two-bedroom rentals' } },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [{ type: 'web_search_result', url: 'https://listings.example/1', title: 'A flat', encrypted_content: 'e', page_age: null }] },
  ];

  it('searches the web when asked, and keeps only the text after the last search', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    reply = searched('end_turn', [{ type: 'text', text: 'I will search for listings.' }, ...search, { type: 'text', text: 'Found ' }, { type: 'text', text: 'one flat.' }]);
    const result = await model.generate({ system: 'Find rentals.', prompt: 'Two bedrooms.', maxTokens: 500, webSearch: { maxUses: 3, allowedDomains: ['listings.example'] } });
    expect(result).toEqual({ text: 'Found one flat.', usage: { inputTokens: 100, outputTokens: 20, serverToolCalls: 1 }, incomplete: false });
    expect(seen.at(-1)!.body.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 3, allowed_domains: ['listings.example'] }]);
  });

  it('leaves out the sites a search is told to skip', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    reply = searched('end_turn', [...search, { type: 'text', text: 'One flat.' }]);
    await model.generate({ system: 'Find rentals.', prompt: 'Two bedrooms.', maxTokens: 500, webSearch: { maxUses: 2, blockedDomains: ['spam.example'] } });
    expect(seen.at(-1)!.body.tools).toEqual([{ type: 'web_search_20250305', name: 'web_search', max_uses: 2, blocked_domains: ['spam.example'] }]);
  });

  it('resumes a turn the API paused during searches, adding up its usage', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const before = seen.length;
    queue = [searched('pause_turn', [{ type: 'text', text: 'Searching.' }, ...search])];
    reply = searched('end_turn', [{ type: 'text', text: 'Three flats.' }]);
    const result = await model.generate({ system: 'Find rentals.', prompt: 'Two bedrooms.', maxTokens: 500, webSearch: { maxUses: 5 } });
    expect(result).toEqual({ text: 'Three flats.', usage: { inputTokens: 200, outputTokens: 40, serverToolCalls: 2 }, incomplete: false });
    expect(seen.length - before).toBe(2);
    // The paused turn goes back as it was, with no extra "continue" message.
    expect(seen.at(-1)!.body.messages).toEqual([
      { role: 'user', content: 'Two bedrooms.' },
      { role: 'assistant', content: [{ type: 'text', text: 'Searching.' }, ...search] },
    ]);

    // A turn that keeps pausing is given up after four resumes.
    const start = seen.length;
    reply = searched('pause_turn', search);
    expect(await model.generate({ system: '', prompt: 'x', maxTokens: 50, webSearch: { maxUses: 50 } })).toMatchObject({ incomplete: true, stopped: 'pause', usage: { serverToolCalls: 5 } });
    expect(seen.length - start).toBe(5);
  });

  it('marks cut-off, declined and paused replies as incomplete, and says which', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const stopped = async (stop_reason: string) => {
      reply = message('{"bo', stop_reason);
      const result = await model.generate({ system: '', prompt: 'x', maxTokens: 5 });
      return [result.incomplete, result.stopped];
    };
    expect(await stopped('max_tokens')).toEqual([true, 'max-tokens']);
    expect(await stopped('model_context_window_exceeded')).toEqual([true, 'max-tokens']);
    expect(await stopped('refusal')).toEqual([true, 'refusal']);
    expect(await stopped('pause_turn')).toEqual([true, 'pause']);
    expect(await stopped('tool_use')).toEqual([true, 'other']);
    expect(await stopped('stop_sequence')).toEqual([false, undefined]);
  });

  it('reports prompt-cache tokens and web searches apart from plain input', async () => {
    reply = { ...message('Found three.', 'end_turn'), usage: { input_tokens: 120, output_tokens: 30, cache_read_input_tokens: 500, cache_creation_input_tokens: 40, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } } };
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    expect((await model.generate({ system: '', prompt: 'x', maxTokens: 50 })).usage).toStrictEqual({ inputTokens: 120, outputTokens: 30, cacheReadTokens: 500, cacheWriteTokens: 40, serverToolCalls: 3 });
  });

  it('passes the request\'s signal on, so an aborted call is never sent', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const before = seen.length;
    const controller = new AbortController();
    controller.abort();
    await expect(model.generate({ system: '', prompt: 'x', maxTokens: 5, signal: controller.signal })).rejects.toThrow();
    expect(seen.length).toBe(before);
  });

  it('names why a call failed: credentials, rate limit, outage or cancellation', async () => {
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const failureFor = async (code: number) => {
      status = code;
      try {
        await model.generate({ system: '', prompt: 'x', maxTokens: 5 });
        return 'none';
      } catch (error) {
        return error instanceof ModelError ? error.failure : 'not a ModelError';
      } finally {
        status = 200;
      }
    };
    expect(await failureFor(401)).toBe('credentials');
    // The provider's message can quote what was sent, so it is left out of the error's.
    status = 429;
    const error = await model.generate({ system: '', prompt: 'x', maxTokens: 5 }).catch((e: unknown) => e);
    status = 200;
    expect((error as Error).message).not.toContain('secret recipe');
    expect((error as Error).message).toMatch(/failed: rate-limit \(HTTP 429\)\.$/);
    expect(await failureFor(403)).toBe('credentials');
    expect(await failureFor(429)).toBe('rate-limit');
    expect(await failureFor(500)).toBe('unavailable');
    expect(await failureFor(400)).toBe('not a ModelError');
    const controller = new AbortController();
    controller.abort();
    await expect(model.generate({ system: '', prompt: 'x', maxTokens: 5, signal: controller.signal })).rejects.toMatchObject({ name: 'ModelError', failure: 'canceled' });
    const unreachable = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl: 'http://127.0.0.1:9' } }, [provider])!;
    await expect(unreachable.generate({ system: '', prompt: 'x', maxTokens: 5 })).rejects.toMatchObject({ failure: 'unavailable' });
  }, 20_000);

  it('names missing credentials before sending anything', async () => {
    // No key and no profile: an empty home, so a profile from `ant auth login` on this machine is not found.
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('ANTHROPIC_AUTH_TOKEN', '');
    vi.stubEnv('HOME', mkdtempSync(join(tmpdir(), 'pexis-no-key-')));
    try {
      const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
      const before = seen.length;
      await expect(model.generate({ system: '', prompt: 'x', maxTokens: 5 })).rejects.toMatchObject({ name: 'ModelError', failure: 'credentials' });
      expect(seen.length).toBe(before);
    } finally {
      vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
    }
  });

  it('runs the guide’s provider of your own as written, with tools only for a question that searches', async () => {
    vi.stubEnv('ANTHROPIC_BASE_URL', baseUrl);
    // Copied from "Searching the web" in packages/core/AGENTS.md.

    const research = defineProvider({
      name: 'research',
      create(model): Model {
        const client = new Anthropic();
        return {
          provider: 'research',
          model,
          async generate(request) {
            const search = request.webSearch;
            const tools: Anthropic.ToolUnion[] = search
              ? [
                  { type: 'web_search_20260209', name: 'web_search', max_uses: search.maxUses },
                  { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: search.maxUses },
                ]
              : [];
            const response = await client.messages
              .create({ model, max_tokens: request.maxTokens, system: request.system, messages: [{ role: 'user', content: request.prompt }], ...(search ? { tools } : {}) }, { signal: request.signal })
              .catch((error) => {
                throw error instanceof Anthropic.RateLimitError ? new ModelError('rate-limit', error.message, { cause: error }) : error;
              });
            const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
            const searches = (response.usage.server_tool_use?.web_search_requests ?? 0) + (response.usage.server_tool_use?.web_fetch_requests ?? 0);
            const usage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens, serverToolCalls: searches };
            return response.stop_reason === 'end_turn' ? { text, usage, incomplete: false } : { text, usage, incomplete: true, stopped: response.stop_reason === 'refusal' ? 'refusal' : 'other' };
          },
        };
      },
    });
    const model = createModel({ provider: 'research', model: 'claude-opus-5-5' }, [research])!;
    reply = message('Plain.', 'end_turn');
    expect((await model.generate({ system: 's', prompt: 'p', maxTokens: 50 })).text).toBe('Plain.');
    expect(seen.at(-1)!.body).not.toHaveProperty('tools');
    reply = { ...message('Two flats.', 'end_turn'), usage: { input_tokens: 9, output_tokens: 3, server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 } } };
    expect(await model.generate({ system: 's', prompt: 'p', maxTokens: 50, webSearch: { maxUses: 4 } })).toEqual({ text: 'Two flats.', usage: { inputTokens: 9, outputTokens: 3, serverToolCalls: 3 }, incomplete: false });
    expect((seen.at(-1)!.body.tools as { type: string }[]).map((t) => t.type)).toEqual(['web_search_20260209', 'web_fetch_20260209']);
    status = 429;
    await expect(model.generate({ system: 's', prompt: 'p', maxTokens: 50 })).rejects.toMatchObject({ failure: 'rate-limit' });
    status = 200;
  });

  it('is loaded from configuration alone', async () => {
    const model = await loadModel({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect([model?.provider, model?.model]).toEqual(['anthropic', 'claude-opus-5-5']);
  });
});

describe('anthropic provider, streaming', () => {
  it('passes the text so far as it arrives, and returns the same result', async () => {
    reply = message('Maple Street yields most.', 'end_turn');
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const shown: string[] = [];
    const result = await model.generate({ system: 'S.', prompt: 'P.', maxTokens: 100, onText: (text) => shown.push(text) });
    expect(seen.at(-1)!.body.stream).toBe(true);
    expect(shown).toEqual(['Maple Street ', 'Maple Street yields most.']);
    expect(result).toEqual({ text: 'Maple Street yields most.', usage: { inputTokens: 120, outputTokens: 30 }, incomplete: false });
  });

  it('starts again after a search, as the final text does', async () => {
    reply = {
      ...message('', 'end_turn'),
      content: [{ type: 'text', text: 'I will search.' }, { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [] }, { type: 'text', text: 'One flat.' }],
    };
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    const shown: string[] = [];
    const result = await model.generate({ system: 'S.', prompt: 'P.', maxTokens: 100, onText: (text) => shown.push(text) });
    expect(shown).toEqual(['I will ', 'I will search.', '', 'One f', 'One flat.']);
    expect(result.text).toBe('One flat.');
  });

  it('does not stream without onText', async () => {
    reply = message('Plain.', 'end_turn');
    const model = createModel({ provider: 'anthropic', model: 'claude-opus-5-5', options: { baseUrl } }, [provider])!;
    await model.generate({ system: 'S.', prompt: 'P.', maxTokens: 100 });
    expect(seen.at(-1)!.body.stream).toBeUndefined();
  });
});

