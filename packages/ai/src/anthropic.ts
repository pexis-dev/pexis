// Claude models for Pexis, through Anthropic's official SDK.
//
// Configure with PEXIS_AI_PROVIDER=anthropic and PEXIS_AI_MODEL, for example
// claude-opus-5-5. The SDK finds credentials itself: ANTHROPIC_API_KEY, or a
// profile from `ant auth login`. PEXIS_AI_BASE_URL points it at a gateway or
// proxy instead of the Anthropic API.

import Anthropic from '@anthropic-ai/sdk';
import { addUsage, defineProvider, ModelError, type Model, type ModelResult, type Usage } from './index.js';

// A turn the API paused (pause_turn, after many searches) is resumed this many times at most.
const MAX_RESUMES = 4;

// Every reason other than finishing, named the way ModelResult says it.
const STOPPED: Partial<Record<Anthropic.StopReason, ModelResult['stopped']>> = {
  max_tokens: 'max-tokens',
  model_context_window_exceeded: 'max-tokens',
  refusal: 'refusal',
  pause_turn: 'pause',
};

/** The SDK's error as a ModelError when its reason has a name, or the error itself. */
function failure(error: unknown): unknown {
  // The SDK's own message can quote what was sent, so the message says only why
  // and the HTTP status; the SDK's error stays the cause, for a debugger.
  const status = (error as { status?: unknown }).status;
  const named = (reason: ConstructorParameters<typeof ModelError>[0]) => new ModelError(reason, `The Anthropic call failed: ${reason}${typeof status === 'number' ? ` (HTTP ${status})` : ''}.`, { cause: error });
  if (error instanceof Anthropic.APIUserAbortError) return named('canceled');
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return named('credentials');
  if (error instanceof Anthropic.RateLimitError) return named('rate-limit');
  // Connection errors include timeouts; server errors include 529, overloaded.
  if (error instanceof Anthropic.APIConnectionError || error instanceof Anthropic.InternalServerError) return named('unavailable');
  // The SDK throws a plain Error, before sending anything, when it finds no key or profile.
  if (error instanceof Error && error.message.startsWith('Could not resolve authentication method')) return named('credentials');
  return error;
}

/** The SDK's usage as Pexis reports it, leaving out the counts that are zero. */
function usageOf(u: Anthropic.Usage): Usage {
  const usage: Usage = { inputTokens: u.input_tokens, outputTokens: u.output_tokens };
  if (u.cache_read_input_tokens) usage.cacheReadTokens = u.cache_read_input_tokens;
  if (u.cache_creation_input_tokens) usage.cacheWriteTokens = u.cache_creation_input_tokens;
  const tools = (u.server_tool_use?.web_search_requests ?? 0) + (u.server_tool_use?.web_fetch_requests ?? 0);
  if (tools) usage.serverToolCalls = tools;
  return usage;
}

/**
 * Anthropic models (Claude), through the official `@anthropic-ai/sdk`, which the app installs.
 *
 * loadModel() uses it when PEXIS_AI_PROVIDER is "anthropic"; import it
 * yourself only to pass it to createModel(). The SDK reads ANTHROPIC_API_KEY.
 * The `baseUrl` option (PEXIS_AI_BASE_URL) points it at a gateway or proxy.
 * A reply that stopped for any reason other than finishing is marked
 * incomplete, with `stopped` saying why: cut off, declined or paused.
 * The request's signal is passed on, so aborting it cancels a call still running.
 * Missing or refused credentials, rate limits, outages and cancellations are
 * thrown as a ModelError that names them. With `onText`, the reply is
 * streamed, and the text so far is passed on as it arrives. A request's `webSearch` turns on
 * Anthropic's web search tool (`web_search_20250305`, which every Claude
 * model has); a turn the API pauses during searches is resumed up to four
 * times, and the reply is the text after the last search.
 *
 * @category plugins
 */
export const provider = defineProvider({
  name: 'anthropic',
  create(model, options): Model {
    const client = new Anthropic(options.baseUrl ? { baseURL: options.baseUrl } : {});
    return {
      provider: 'anthropic',
      model,
      async generate(request) {
        const search = request.webSearch;
        const tools: Anthropic.ToolUnion[] | undefined = search
          ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: search.maxUses, ...(search.allowedDomains ? { allowed_domains: [...search.allowedDomains] } : {}), ...(search.blockedDomains ? { blocked_domains: [...search.blockedDomains] } : {}) }]
          : undefined;
        const messages: Anthropic.MessageParam[] = [{ role: 'user', content: request.prompt }];
        let usage: Usage | undefined;
        let response: Anthropic.Message;
        const onText = request.onText;
        // The text shown so far: only what follows the last search, as in the final text.
        let shown = '';
        const send = (params: Anthropic.MessageCreateParamsNonStreaming): Promise<Anthropic.Message> => {
          const options = request.signal ? { signal: request.signal } : undefined;
          if (!onText) return client.messages.create(params, options);
          const stream = client.messages.stream(params, options);
          stream.on('streamEvent', (event) => {
            if (event.type === 'content_block_start' && event.content_block.type !== 'text' && shown) onText((shown = ''));
            else if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') onText((shown += event.delta.text));
          });
          return stream.finalMessage();
        };
        for (let resumes = 0; ; resumes++) {
          response = await send({ model, max_tokens: request.maxTokens, system: request.system, messages, ...(tools ? { tools } : {}) }).catch((error: unknown) => {
            throw failure(error);
          });
          usage = usage ? addUsage(usage, usageOf(response.usage)) : usageOf(response.usage);
          if (response.stop_reason !== 'pause_turn' || resumes === MAX_RESUMES) break;
          // Sending the paused turn back resumes it where it stopped; the API joins consecutive assistant messages.
          messages.push({ role: 'assistant', content: response.content });
        }
        // Text written before or between searches ("I'll search for…") is not the answer.
        const last = response.content.findLastIndex((block) => block.type !== 'text');
        const text = response.content
          .slice(last + 1)
          .filter((block): block is Anthropic.TextBlock => block.type === 'text')
          .map((block) => block.text)
          .join('');
        if (response.stop_reason === 'end_turn' || response.stop_reason === 'stop_sequence') return { text, usage, incomplete: false };
        // Cut off, declined or paused: the text may be partial.
        return { text, usage, incomplete: true, stopped: (response.stop_reason && STOPPED[response.stop_reason]) || 'other' };
      },
    };
  },
});
