// OpenAI models for Pexis, through OpenAI's official SDK, and any server that
// speaks the same chat format: Ollama, Groq, Mistral, OpenRouter, vLLM.
//
// Configure with PEXIS_AI_PROVIDER=openai and PEXIS_AI_MODEL. The SDK reads
// OPENAI_API_KEY. For another server, set PEXIS_AI_BASE_URL to its address
// (for Ollama, http://localhost:11434/v1) and OPENAI_API_KEY to that server's
// key, or to any value if it needs none.

import OpenAI from 'openai';
import { defineProvider, ModelError, type Embedder, type Model, type Usage } from './index.js';

/** The SDK's error as a ModelError when its reason has a name, or the error itself. */
function failure(error: unknown): unknown {
  const named = (reason: ConstructorParameters<typeof ModelError>[0]) => new ModelError(reason, (error as Error).message, { cause: error });
  if (error instanceof OpenAI.APIUserAbortError) return named('canceled');
  if (error instanceof OpenAI.AuthenticationError || error instanceof OpenAI.PermissionDeniedError) return named('credentials');
  if (error instanceof OpenAI.RateLimitError) return named('rate-limit');
  // Connection errors include timeouts.
  if (error instanceof OpenAI.APIConnectionError || error instanceof OpenAI.InternalServerError) return named('unavailable');
  return error;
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
        const response = await client.chat.completions
          .create(
            {
              model,
              messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: request.prompt },
              ],
              // OpenAI renamed max_tokens; most compatible servers still read the old name.
              ...(compatible ? { max_tokens: request.maxTokens } : { max_completion_tokens: request.maxTokens }),
            },
            request.signal ? { signal: request.signal } : undefined,
          )
          .catch((error: unknown) => {
            throw failure(error);
          });
        const choice = response.choices[0];
        const text = choice?.message.content ?? '';
        // Some compatible servers leave usage out; report zero rather than guess.
        // OpenAI counts cached tokens inside prompt_tokens; Pexis reports them apart.
        const cached = response.usage?.prompt_tokens_details?.cached_tokens ?? 0;
        const usage: Usage = { inputTokens: (response.usage?.prompt_tokens ?? 0) - cached, outputTokens: response.usage?.completion_tokens ?? 0 };
        if (cached) usage.cacheReadTokens = cached;
        const refused = Boolean(choice?.message.refusal) || choice?.finish_reason === 'content_filter';
        if (choice?.finish_reason === 'stop' && !refused) return { text, usage, incomplete: false };
        return { text, usage, incomplete: true, stopped: refused ? 'refusal' : choice?.finish_reason === 'length' ? 'max-tokens' : 'other' };
      },
    };
  },
});
