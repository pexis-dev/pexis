import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createModel, loadModel } from '../src/index.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { provider } from '../src/anthropic.js';

// A local stand-in for the Messages API, so the real SDK runs end to end
// without a network call or a real key.
let server: Server;
let baseUrl: string;
const seen: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
let reply: Record<string, unknown>;

beforeAll(async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'test-key');
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ path: req.url ?? '', auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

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

  it('is loaded from configuration alone', async () => {
    const model = await loadModel({ provider: 'anthropic', model: 'claude-opus-5-5' });
    expect([model?.provider, model?.model]).toEqual(['anthropic', 'claude-opus-5-5']);
  });
});
