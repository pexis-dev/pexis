// Model providers behind one interface.
//
// Pexis answers from structure first and calls a model only where structure
// cannot answer. When a model is used, which one is configuration, not code:
// the app or the command names a provider and a model, and a factory builds a
// Model from the providers that are installed. Nothing configured means no
// model, and every feature that could use one falls back to its non-AI path.
//
// Providers are separate packages that wrap each vendor's official SDK, so an
// app only installs the vendor it uses. Anyone can write one with
// defineProvider().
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

/**
 * Reads the model configuration from environment variables:
 * PEXIS_AI_PROVIDER and PEXIS_AI_MODEL, plus PEXIS_AI_BASE_URL for
 * OpenAI-compatible servers. Returns null when PEXIS_AI_PROVIDER is unset.
 */
export function configFromEnv(env: Record<string, string | undefined>): ModelConfig | null {
  const provider = env.PEXIS_AI_PROVIDER?.trim();
  if (!provider) return null;
  const model = env.PEXIS_AI_MODEL?.trim();
  if (!model) throw new Error('PEXIS_AI_PROVIDER is set but PEXIS_AI_MODEL is not. Name the model to use.');
  const baseUrl = env.PEXIS_AI_BASE_URL?.trim();
  return { provider, model, ...(baseUrl ? { options: { baseUrl } } : {}) };
}

/** Adds up token use across calls, for reporting. */
export function addUsage(total: Usage, more: Usage): Usage {
  return { inputTokens: total.inputTokens + more.inputTokens, outputTokens: total.outputTokens + more.outputTokens };
}

export const noUsage: Usage = { inputTokens: 0, outputTokens: 0 };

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
