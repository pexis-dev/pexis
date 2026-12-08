<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/ai

Pexis model providers: one interface for any model, chosen by configuration. No configuration means no AI.

```bash
npm install @pexis/ai
```

```ts
import { configFromEnv, loadModel } from '@pexis/ai';

// PEXIS_AI_PROVIDER=anthropic PEXIS_AI_MODEL=claude-opus-5-5 (or openai, or any OpenAI-compatible server with PEXIS_AI_BASE_URL)
const model = await loadModel(configFromEnv(process.env)); // null when nothing is configured
```

Anthropic and OpenAI are built in, each on its vendor's SDK, which you install only if you configure that provider. API keys stay in each provider's own environment variable. Add others with `defineProvider()`. A failed call throws a `ModelError` (experimental) whose `failure` names the reason: `credentials`, `rate-limit`, `unavailable`, `canceled` or `error`; a provider of your own throws one too. A request's `onText` (experimental) gets the reply so far while the model writes it; both built-in providers stream when it is set. A model may also have `ready()` (experimental), which says without a call whether it can answer now, by throwing a `ModelError` when it cannot.

A request can let the model search the web (`webSearch: { maxUses, allowedDomains }`, or `blockedDomains` in place of `allowedDomains`, experimental), with a search the provider runs: the Anthropic provider can, the OpenAI provider cannot. Models never call your app's code. For other vendor tools, such as fetching pages, call the SDK inside a provider made with `defineProvider()`, the one place an app calls a model SDK itself; the guide shows how. Most apps use models through `@pexis/models`, not directly.

Embeddings, experimental: `loadEmbedder(configFromEnv(process.env, 'PEXIS_AI_EMBED'))` builds an embedding model from `PEXIS_AI_EMBED_PROVIDER` and `PEXIS_AI_EMBED_MODEL` (OpenAI, or a compatible server such as Ollama through `PEXIS_AI_EMBED_BASE_URL`; Anthropic has no embedding models). `hashedEmbedder()` needs no model, for tests. Used by `searchIndex` in `@pexis/data`.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/ai
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
