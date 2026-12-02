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

export interface ModelRequest {
  /** Standing instructions: the task and its rules. Never put user content here. */
  system: string;
  /** The material to work on. */
  prompt: string;
  /** Upper limit on the reply's length, in tokens. */
  maxTokens: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelResult {
  /** The reply as plain text. Untrusted: validate before use. */
  text: string;
  usage: Usage;
  /** The reply was cut off at maxTokens or declined, so it may be incomplete. */
  incomplete: boolean;
}

export interface Model {
  /** The provider's name, such as "anthropic". */
  readonly provider: string;
  /** The model's id, such as "claude-opus-5-5". */
  readonly model: string;
  generate(request: ModelRequest): Promise<ModelResult>;
}

/** Turns texts into vectors for search by meaning. Experimental. */
export interface Embedder {
  readonly provider: string;
  readonly model: string;
  /** One vector per text, in order, and the tokens used. */
  embed(texts: readonly string[]): Promise<{ vectors: number[][]; usage: Usage }>;
}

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

export interface Provider {
  readonly name: string;
  create(model: string, options: Record<string, string>): Model;
  /** Builds an embedding model, for providers that have them. Experimental. */
  createEmbedder?(model: string, options: Record<string, string>): Embedder;
}

/** Declares a provider. Its create() builds a Model for one model id. */
export function defineProvider(provider: Provider): Provider {
  if (!/^[a-z][a-z0-9-]*$/.test(provider.name)) throw new Error(`defineProvider: "${provider.name}" must be lowercase letters, digits and hyphens.`);
  return provider;
}

const SECRET_KEY = /key|token|secret|password/i;

/**
 * Builds the configured model from the given providers, or returns null when
 * no model is configured. Fails loudly when a model is configured but its
 * provider is not available, so a typo never silently turns AI off.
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
 * Null when nothing is configured. Experimental.
 *
 *   const embedder = await loadEmbedder(configFromEnv(process.env, 'PEXIS_AI_EMBED'));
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
 * built-in ones.
 *
 *   const model = await loadModel(configFromEnv(process.env));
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
 */
export function configFromEnv(env: Record<string, string | undefined>, prefix: 'PEXIS_AI' | 'PEXIS_AI_EMBED' = 'PEXIS_AI'): ModelConfig | null {
  const provider = env[`${prefix}_PROVIDER`]?.trim();
  if (!provider) return null;
  const model = env[`${prefix}_MODEL`]?.trim();
  if (!model) throw new Error(`${prefix}_PROVIDER is set but ${prefix}_MODEL is not. Name the model to use.`);
  const baseUrl = env[`${prefix}_BASE_URL`]?.trim();
  return { provider, model, ...(baseUrl ? { options: { baseUrl } } : {}) };
}

/** Adds up token use across calls, for reporting. */
export function addUsage(total: Usage, more: Usage): Usage {
  return { inputTokens: total.inputTokens + more.inputTokens, outputTokens: total.outputTokens + more.outputTokens };
}

export const noUsage: Usage = { inputTokens: 0, outputTokens: 0 };

/**
 * An embedder with no model, for tests and for trying search by meaning
 * offline: words hashed into a fixed number of dimensions, so texts sharing
 * words are close. Not a real embedding model. Experimental.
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
 * without calling a real model. Each call takes the next reply.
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
      if (reply === undefined) throw new Error('scriptedModel: no reply left for this call.');
      const text = typeof reply === 'function' ? reply(request) : reply;
      return { text, usage: { inputTokens: Math.ceil((request.system.length + request.prompt.length) / 4), outputTokens: Math.ceil(text.length / 4) }, incomplete: false };
    },
  };
}
