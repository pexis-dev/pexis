// Model providers behind one interface.
//
// Pexis answers from structure first and calls a model only where structure
// cannot answer. When a model is used, which one is configuration, not code:
// the app or the command names a provider and a model, and a factory builds a
// Model from the providers that are installed. Nothing configured means no
// model, and every feature that could use one falls back to its non-AI path.
//
// Pexis has providers for Anthropic and OpenAI (and every server that speaks
// OpenAI's format). Each uses its vendor's official SDK, which the app installs
// only if it configures that provider: loadModel() imports just the one named.
// Anyone can add another with defineProvider() and createModel().
//
// Model output is untrusted: callers validate it before using it, and every
// call reports its token use.

/** One call to a model: the instructions, the material and a length limit. */
export interface ModelRequest {
  /** Standing instructions: the task and its rules. Never put user content here. */
  system: string;
  /** The material to work on. */
  prompt: string;
  /** Upper limit on the reply's length, in tokens. */
  maxTokens: number;
  /**
   * Cancels the call when aborted, such as ctx.signal, which is aborted when
   * the request runs out of time. Providers pass it on to their SDK, so a call
   * still running stops, and generate() throws.
   *
   * @experimental
   */
  signal?: AbortSignal;
  /**
   * Lets the model search the web while it answers, with a search the
   * provider runs on its own servers: nothing runs in the app, and nothing
   * changes. Results are written by third parties, so the reply is even less
   * trusted than usual. A provider that cannot search throws. Unset: no search.
   *
   * @experimental
   */
  webSearch?: WebSearch;
  /**
   * Called with the reply so far, the whole text each time, while the model
   * writes it, for showing an answer as it arrives. A provider that can
   * stream calls it; one that cannot never does, and the caller has the
   * whole text in the result. The text may start again from "" (after a web
   * search, the text before it is not the answer). It is the model's raw
   * reply, unchecked: show it only as escaped text. Unset: no streaming.
   *
   * @experimental
   */
  onText?: (text: string) => void;
}

/**
 * Web search for one model call, run by the provider. Each search is billed
 * per use and reported in Usage.serverToolCalls.
 *
 * @experimental
 */
export interface WebSearch {
  /** The most searches the model may run in this call: a whole number, 1 or more. */
  maxUses: number;
  /** Only results from these sites, such as "example.com" (its subdomains included). Default: any site. */
  allowedDomains?: readonly string[];
  /**
   * No results from these sites (their subdomains included), such as a
   * listings aggregator that copies others. Give this or `allowedDomains`,
   * not both: the providers take one or the other.
   *
   * @experimental
   */
  blockedDomains?: readonly string[];
}

/** Tokens used by one or more model calls. Every model call reports this. */
export interface Usage {
  /** Tokens read: the system text and the prompt, apart from any read from or written to the provider's prompt cache. */
  inputTokens: number;
  /** Tokens written in the reply. */
  outputTokens: number;
  /**
   * Input tokens read from the provider's prompt cache, which costs less per
   * token. Not counted in inputTokens. Unset when there were none.
   *
   * The daily budget of @pexis/models (`tokensPerDay`) counts them one for
   * one, like every other token, whatever they cost: prices differ by vendor,
   * and a subscription has none per token, so a token count is what compares
   * across providers. A command-line tool that reads 8,000 tokens of its own
   * fixed instructions from cache on every call spends 8,000 of the budget
   * each time.
   *
   * @experimental
   */
  cacheReadTokens?: number;
  /**
   * Input tokens written to the provider's prompt cache, which costs more per
   * token. Not counted in inputTokens, and counted one for one in
   * `tokensPerDay`. Unset when there were none.
   *
   * @experimental
   */
  cacheWriteTokens?: number;
  /**
   * How many times the provider ran one of its own tools during the call,
   * such as a web search. These are billed per use, not per token. Unset
   * when there were none.
   *
   * @experimental
   */
  serverToolCalls?: number;
}

/** What a model answered, with the tokens it used. */
export interface ModelResult {
  /** The reply as plain text. Untrusted: validate before use. */
  text: string;
  /** The tokens this call used, for reporting. Some OpenAI-compatible servers leave usage out, and then it is zero. */
  usage: Usage;
  /** The reply was cut off at maxTokens or declined, so it may be incomplete. */
  incomplete: boolean;
  /**
   * Why an incomplete reply stopped: "max-tokens" when it was cut off at
   * maxTokens or the model's context window, "refusal" when the model
   * declined, "pause" when the provider paused a long turn that was never
   * resumed, and "other" for any other reason. Unset when the reply is complete.
   *
   * @experimental
   */
  stopped?: 'max-tokens' | 'refusal' | 'pause' | 'other';
}

/**
 * Why a model call failed: "credentials" when the provider found no key or
 * refused it, "rate-limit" when it asked to slow down, "unavailable" when it
 * could not be reached, timed out or was overloaded, "canceled" when the
 * request's signal was aborted, and "error" for anything else.
 *
 * @experimental
 */
export type ModelFailure = 'credentials' | 'rate-limit' | 'unavailable' | 'canceled' | 'error';

/**
 * What a provider throws when a call fails, so callers can tell missing
 * credentials from a rate limit without reading the message. The built-in
 * providers throw it for every failure they can name, with the SDK's error
 * as the cause; anything else they throw counts as "error". The message is
 * for logs: never put the prompt, the reply or a key in it.
 *
 * @experimental
 * @category plugins
 * @example
 * ```ts
 * if (response.status === 429) throw new ModelError('rate-limit', 'The model server is rate limiting this app.');
 * ```
 */
export class ModelError extends Error {
  /** Why the call failed. */
  readonly failure: ModelFailure;
  /**
   * Names why a model call failed.
   *
   * @param failure Why the call failed.
   * @param message What happened, for logs. Never the prompt, the reply or a key.
   * @param options The error that caused it, if any.
   */
  constructor(failure: ModelFailure, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ModelError';
    this.failure = failure;
  }
}

/**
 * A configured model, from loadModel() or createModel(). Its replies are
 * untrusted: validate them before use.
 */
export interface Model {
  /** The provider's name, such as "anthropic". */
  readonly provider: string;
  /** The model's id, such as "claude-opus-5-5". */
  readonly model: string;
  /**
   * Sends one request and returns the reply, its token use and whether it
   * was cut off. Throws a ModelError when the call fails for a reason it can
   * name, such as missing credentials or a rate limit.
   */
  generate(request: ModelRequest): Promise<ModelResult>;
  /**
   * Whether the model can take a call now, found without making one: an API
   * key is set, a command-line tool is installed and signed in. Resolves when
   * it can; throws a ModelError naming why not, such as "credentials" (no key,
   * not signed in) or "unavailable" (not installed, not reachable). Keep it
   * cheap, and keep its answer for a while if finding out is slow: pages ask
   * through ctx.ai.status(). A model without it counts as ready, and its
   * calls still fall back if it is not.
   *
   * @experimental
   * @param options A signal that cancels the check, such as ctx.signal.
   */
  ready?(options?: { signal?: AbortSignal }): Promise<void>;
}

/**
 * Turns texts into vectors for search by meaning.
 *
 * @experimental
 */
export interface Embedder {
  /** The provider's name, such as "openai". */
  readonly provider: string;
  /** The embedding model's id, as the provider names it. */
  readonly model: string;
  /** One vector per text, in order, and the tokens used. */
  embed(texts: readonly string[]): Promise<{ vectors: number[][]; usage: Usage }>;
}

/** Which model to use: a provider name, a model id and optional provider settings. */
export interface ModelConfig {
  /** Which provider to use, by its name. */
  provider: string;
  /** The model id, as the provider names it. */
  model: string;
  /**
   * Provider settings, such as an OpenAI-compatible server's base URL. Never
   * API keys: providers read those from their own environment variables.
   */
  options?: Record<string, string>;
}

/**
 * A model provider: a name and a way to build a Model for one model id.
 * Declare one with defineProvider().
 *
 * @category plugins
 */
export interface Provider {
  /** The name configuration uses to pick it, such as "anthropic": lowercase letters, digits and hyphens. */
  readonly name: string;
  /** Builds a Model for one model id, with the settings from ModelConfig.options. */
  create(model: string, options: Record<string, string>): Model;
  /**
   * Builds an embedding model, for providers that have them.
   *
   * @experimental
   */
  createEmbedder?(model: string, options: Record<string, string>): Embedder;
}

/**
 * Declares a provider. Its create() builds a Model for one model id.
 *
 * @param provider The provider. Its name must be lowercase letters, digits and hyphens, or this throws.
 * @returns The same provider, checked.
 * @category plugins
 */
export function defineProvider(provider: Provider): Provider {
  if (!/^[a-z][a-z0-9-]*$/.test(provider.name)) throw new Error(`defineProvider: "${provider.name}" must be lowercase letters, digits and hyphens.`);
  return provider;
}

const SECRET_KEY = /key|token|secret|password/i;

/**
 * Builds the configured model from the given providers, or returns null when
 * no model is configured. Fails loudly when a model is configured but its
 * provider is not available, so a typo never silently turns AI off.
 *
 * Unlike loadModel(), it never imports a built-in provider: pass every
 * provider it may use. It throws when an option's name looks like a secret
 * (key, token, secret, password); API keys belong in the provider's own
 * environment variable.
 *
 * @param config The model to build, or null or undefined for none.
 * @param providers The providers to choose from, by name.
 * @returns The model, or null when config is null or undefined.
 * @category plugins
 */
export function createModel(config: ModelConfig | null | undefined, providers: readonly Provider[]): Model | null {
  if (!config) return null;
  if (!config.model) throw new Error(`No model id given for the "${config.provider}" provider.`);
  const options = config.options ?? {};
  const secret = Object.keys(options).find((k) => SECRET_KEY.test(k));
  if (secret) throw new Error(`Model option "${secret}" looks like a secret. Set API keys in the provider's environment variable, never in configuration.`);
  const provider = providers.find((p) => p.name === config.provider);
  if (!provider) {
    const known = providers.map((p) => p.name).join(', ') || 'none installed';
    throw new Error(`Unknown model provider "${config.provider}". Available: ${known}.`);
  }
  return provider.create(config.model, options);
}

function checkedProvider(config: ModelConfig, providers: readonly Provider[]): Provider {
  if (!config.model) throw new Error(`No model id given for the "${config.provider}" provider.`);
  const secret = Object.keys(config.options ?? {}).find((k) => SECRET_KEY.test(k));
  if (secret) throw new Error(`Model option "${secret}" looks like a secret. Set API keys in the provider's environment variable, never in configuration.`);
  const provider = providers.find((p) => p.name === config.provider);
  if (!provider) throw new Error(`Unknown model provider "${config.provider}". Available: ${providers.map((p) => p.name).join(', ') || 'none installed'}.`);
  return provider;
}

/**
 * Builds the configured embedding model, loading only that provider's SDK.
 * Null when nothing is configured. Throws when the provider has no embedding
 * models (Anthropic has none; use openai or an OpenAI-compatible server).
 *
 * @param config The embedding model to build, usually from configFromEnv(env, 'PEXIS_AI_EMBED').
 * @param providers Custom providers, used before the built-in ones. Default: none.
 * @returns The embedder, or null when config is null or undefined.
 * @experimental
 * @example
 * ```ts
 * const embedder = await loadEmbedder(configFromEnv(process.env, 'PEXIS_AI_EMBED'));
 * ```
 */
export async function loadEmbedder(config: ModelConfig | null | undefined, providers: readonly Provider[] = []): Promise<Embedder | null> {
  if (!config) return null;
  const provider = providers.find((p) => p.name === config.provider) ?? (await builtIn(config.provider));
  if (!provider) throw new Error(`Unknown model provider "${config.provider}". Available: ${[...providers.map((p) => p.name), ...Object.keys(SDKS)].join(', ')}.`);
  const checked = checkedProvider(config, [provider]);
  if (!checked.createEmbedder) {
    throw new Error(`The "${config.provider}" provider has no embedding models. Use openai, or an OpenAI-compatible server such as Ollama (PEXIS_AI_EMBED_BASE_URL).`);
  }
  return checked.createEmbedder(config.model, config.options ?? {});
}

// The SDK each built-in provider needs, named in the error when it is missing.
const SDKS: Record<string, string> = { anthropic: '@anthropic-ai/sdk', openai: 'openai' };

async function builtIn(name: string): Promise<Provider | null> {
  try {
    if (name === 'anthropic') return (await import('./anthropic.js')).provider;
    if (name === 'openai') return (await import('./openai.js')).provider;
    return null;
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND') {
      throw new Error(`The "${name}" model provider needs its SDK. Run: npm install ${SDKS[name]}`);
    }
    throw error;
  }
}

/**
 * Builds the configured model, loading only that provider's SDK. Null when
 * nothing is configured. Custom providers passed in are used before the
 * built-in ones. The built-in providers are "anthropic" and "openai"; the app
 * installs the SDK of the one it uses (`@anthropic-ai/sdk` or `openai`).
 *
 * Model output is untrusted, and every call reports its token use. A feature
 * that uses a model must also work when this returns null.
 *
 * @param config The model to build, usually from configFromEnv(process.env).
 * @param providers Custom providers, used before the built-in ones. Default: none.
 * @returns The model, or null when config is null or undefined.
 * @example
 * ```ts
 * const model = await loadModel(configFromEnv(process.env));
 * if (model) {
 *   const result = await model.generate({ system: 'Summarize the text in one sentence.', prompt: text, maxTokens: 200 });
 *   console.log(result.text, result.usage);
 * }
 * ```
 */
export async function loadModel(config: ModelConfig | null | undefined, providers: readonly Provider[] = []): Promise<Model | null> {
  if (!config) return null;
  if (providers.some((p) => p.name === config.provider)) return createModel(config, providers);
  const provider = await builtIn(config.provider);
  if (!provider) {
    const known = [...providers.map((p) => p.name), ...Object.keys(SDKS)].join(', ');
    throw new Error(`Unknown model provider "${config.provider}". Available: ${known}.`);
  }
  return createModel(config, [provider]);
}

/**
 * Reads the model configuration from environment variables:
 * PEXIS_AI_PROVIDER and PEXIS_AI_MODEL, plus PEXIS_AI_BASE_URL for
 * OpenAI-compatible servers. Returns null when PEXIS_AI_PROVIDER is unset.
 * With the prefix "PEXIS_AI_EMBED", reads the embedding model's
 * PEXIS_AI_EMBED_PROVIDER, PEXIS_AI_EMBED_MODEL and PEXIS_AI_EMBED_BASE_URL.
 * Throws when the provider is set but the model is not.
 *
 * API keys are not read here: each provider's SDK reads its own, such as
 * ANTHROPIC_API_KEY or OPENAI_API_KEY.
 *
 * @param env The environment variables, usually process.env.
 * @param prefix Which set of variables to read. Default: 'PEXIS_AI'.
 * @returns The configuration, or null when no provider is set.
 * @example
 * ```ts
 * // PEXIS_AI_PROVIDER=anthropic PEXIS_AI_MODEL=claude-opus-5-5
 * const config = configFromEnv(process.env);
 * ```
 */
export function configFromEnv(env: Record<string, string | undefined>, prefix: 'PEXIS_AI' | 'PEXIS_AI_EMBED' = 'PEXIS_AI'): ModelConfig | null {
  const provider = env[`${prefix}_PROVIDER`]?.trim();
  if (!provider) return null;
  const model = env[`${prefix}_MODEL`]?.trim();
  if (!model) throw new Error(`${prefix}_PROVIDER is set but ${prefix}_MODEL is not. Name the model to use.`);
  const baseUrl = env[`${prefix}_BASE_URL`]?.trim();
  return { provider, model, ...(baseUrl ? { options: { baseUrl } } : {}) };
}

/**
 * Adds up token use across calls, for reporting.
 *
 * @param total The use so far.
 * @param more The use to add.
 * @returns A new total; neither argument is changed.
 */
export function addUsage(total: Usage, more: Usage): Usage {
  const sum: Usage = { inputTokens: total.inputTokens + more.inputTokens, outputTokens: total.outputTokens + more.outputTokens };
  // The optional counts stay unset unless a call reported one, so plain usage stays plain.
  for (const key of ['cacheReadTokens', 'cacheWriteTokens', 'serverToolCalls'] as const) {
    if (total[key] !== undefined || more[key] !== undefined) sum[key] = (total[key] ?? 0) + (more[key] ?? 0);
  }
  return sum;
}

/** Zero token use: the starting total for addUsage(). */
export const noUsage: Usage = { inputTokens: 0, outputTokens: 0 };

/**
 * An embedder with no model, for tests and for trying search by meaning
 * offline: words hashed into a fixed number of dimensions, so texts sharing
 * words are close. Not a real embedding model. Its usage estimates input
 * tokens as one per four characters. `calls` records the texts of each call.
 *
 * @param dimensions The length of each vector. Default: 256.
 * @experimental
 */
export function hashedEmbedder(dimensions = 256): Embedder & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    provider: 'hashed',
    model: `hashed-${dimensions}`,
    calls,
    async embed(texts) {
      calls.push([...texts]);
      const vectors = texts.map((text) => {
        const v = new Array<number>(dimensions).fill(0);
        for (const word of text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
          let h = 2166136261;
          for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
          v[(h >>> 0) % dimensions]! += 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      });
      return { vectors, usage: { inputTokens: texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0), outputTokens: 0 } };
    },
  };
}

/**
 * A model that returns fixed replies, for tests and for trying a feature
 * without calling a real model. Each call takes the next reply, and throws
 * when none is left, or when the request's signal is aborted. `requests`
 * records every request it received. Its usage
 * estimates tokens as one per four characters.
 *
 * @param replies The replies in order: a text, or a function that builds one from the request.
 */
export function scriptedModel(replies: readonly (string | ((request: ModelRequest) => string))[]): Model & { requests: ModelRequest[] } {
  const requests: ModelRequest[] = [];
  return {
    provider: 'scripted',
    model: 'scripted',
    requests,
    async generate(request) {
      const reply = replies[requests.length];
      requests.push(request);
      request.signal?.throwIfAborted();
      if (reply === undefined) throw new Error('scriptedModel: no reply left for this call.');
      const text = typeof reply === 'function' ? reply(request) : reply;
      return { text, usage: { inputTokens: Math.ceil((request.system.length + request.prompt.length) / 4), outputTokens: Math.ceil(text.length / 4) }, incomplete: false };
    },
  };
}
