// OpenAI models for Pexis, through OpenAI's official SDK, and any server that
// speaks the same chat format: Ollama, Groq, Mistral, OpenRouter, vLLM.
//
// Configure with PEXIS_AI_PROVIDER=openai and PEXIS_AI_MODEL. The SDK reads
// OPENAI_API_KEY. For another server, set PEXIS_AI_BASE_URL to its address
// (for Ollama, http://localhost:11434/v1) and OPENAI_API_KEY to that server's
// key, or to any value if it needs none.

import OpenAI from 'openai';
import { defineProvider, ModelError, type Embedder, type Model, type ModelResult, type Usage } from './index.js';

/** The SDK's error as a ModelError when its reason has a name, or the error itself. */
function failure(error: unknown): unknown {
  // The SDK's own message can quote what was sent, so the message says only why
  // and the HTTP status; the SDK's error stays the cause, for a debugger.
  const status = (error as { status?: unknown }).status;
  const named = (reason: ConstructorParameters<typeof ModelError>[0]) => new ModelError(reason, `The OpenAI call failed: ${reason}${typeof status === 'number' ? ` (HTTP ${status})` : ''}.`, { cause: error });
  if (error instanceof OpenAI.APIUserAbortError) return named('canceled');
  if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) return named('credentials');
  if (error instanceof OpenAI.RateLimitError) return named('rate-limit');
  // Connection errors include timeouts.
  if (error instanceof OpenAI.APIConnectionError || error instanceof OpenAI.InternalServerError) return named('unavailable');
  return error;
}

/** A reply as Pexis reports it, whether it came whole or in pieces. */
function result(text: string, finish: string | null | undefined, refusal: boolean, raw: OpenAI.CompletionUsage | null | undefined): ModelResult {
  // Some compatible servers leave usage out; report zero rather than guess.
  // OpenAI counts cached tokens inside prompt_tokens; Pexis reports them apart.
  const cached = raw?.prompt_tokens_details?.cached_tokens ?? 0;
  const usage: Usage = { inputTokens: (raw?.prompt_tokens ?? 0) - cached, outputTokens: raw?.completion_tokens ?? 0 };
  if (cached) usage.cacheReadTokens = cached;
  const refused = refusal || finish === 'content_filter';
  if (finish === 'stop' && !refused) return { text, usage, incomplete: false };
  return { text, usage, incomplete: true, stopped: refused ? 'refusal' : finish === 'length' ? 'max-tokens' : 'other' };
}

/**
 * OpenAI models, through the official `openai` SDK, which the app installs, and any server that speaks the same chat format, such as Ollama.
 *
 * loadModel() uses it when PEXIS_AI_PROVIDER is "openai"; import it yourself
 * only to pass it to createModel(). The SDK reads OPENAI_API_KEY. The
 * `baseUrl` option (PEXIS_AI_BASE_URL) points it at another server. It also
 * has embedding models, for loadEmbedder() (experimental). Servers that
 * report no usage are counted as zero tokens. A refusal or a content filter
 * marks the reply incomplete with `stopped: 'refusal'`. The request's signal is passed
 * on, so aborting it cancels a call still running. Refused credentials, rate
 * limits, outages and cancellations are thrown as a ModelError that names them.
 * With `onText`, the reply is streamed (asking the server to include usage),
 * and the text so far is passed on as it arrives.
 * It cannot search the web: a request with `webSearch` throws.
 *
 * @category plugins
 */
export const provider = defineProvider({
  name: 'openai',
  createEmbedder(model, options): Embedder {
    const client = new OpenAI(options.baseUrl ? { baseURL: options.baseUrl } : {});
    return {
      provider: 'openai',
      model,
      async embed(texts) {
        if (texts.length === 0) return { vectors: [], usage: { inputTokens: 0, outputTokens: 0 } };
        const response = await client.embeddings.create({ model, input: [...texts] });
        // Returned with an index; order by it rather than trusting the order.
        const vectors = [...response.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
        return { vectors, usage: { inputTokens: response.usage?.prompt_tokens ?? 0, outputTokens: 0 } };
      },
    };
  },
  create(model, options): Model {
    const compatible = Boolean(options.baseUrl);
    const client = new OpenAI(compatible ? { baseURL: options.baseUrl } : {});
    return {
      provider: 'openai',
      model,
      async generate(request) {
        // Chat completions search only with special models and options; a provider of your own can do that.
        if (request.webSearch) throw new Error('The openai provider cannot search the web. Use the anthropic provider, or a provider of your own made with defineProvider().');
        const params = {
          model,
          messages: [
            { role: 'system' as const, content: request.system },
            { role: 'user' as const, content: request.prompt },
          ],
          // OpenAI renamed max_tokens; most compatible servers still read the old name.
          ...(compatible ? { max_tokens: request.maxTokens } : { max_completion_tokens: request.maxTokens }),
        };
        const options = request.signal ? { signal: request.signal } : undefined;
        const onText = request.onText;
        if (!onText) {
          const response = await client.chat.completions.create(params, options).catch((error: unknown) => {
            throw failure(error);
          });
          const choice = response.choices[0];
          return result(choice?.message.content ?? '', choice?.finish_reason, Boolean(choice?.message.refusal), response.usage);
        }
        // Streamed: the same reply in pieces, with usage in a last chunk of its own.
        let text = '';
        let finish: string | undefined;
        let refusal = false;
        let usage: OpenAI.CompletionUsage | undefined;
        try {
          const stream = await client.chat.completions.create({ ...params, stream: true, stream_options: { include_usage: true } }, options);
          for await (const chunk of stream) {
            const choice = chunk.choices[0];
            if (choice?.delta.content) onText((text += choice.delta.content));
            if (choice?.delta.refusal) refusal = true;
            if (choice?.finish_reason) finish = choice.finish_reason;
            if (chunk.usage) usage = chunk.usage;
          }
        } catch (error) {
          throw failure(error);
        }
        return result(text, finish, refusal, usage);
      },
    };
  },
});
