import { describe, expect, it } from 'vitest';
import { addUsage, configFromEnv, createModel, defineProvider, hashedEmbedder, loadEmbedder, noUsage, scriptedModel, type Model } from '../src/index.js';

const fake = defineProvider({
  name: 'fake',
  create: (model, options): Model => ({
    provider: 'fake',
    model,
    generate: async () => ({ text: `${model} ${options.baseUrl ?? ''}`.trim(), usage: { inputTokens: 1, outputTokens: 1 }, incomplete: false }),
  }),
});

describe('createModel', () => {
  it('returns null when nothing is configured, so callers take their non-AI path', () => {
    expect(createModel(null, [fake])).toBeNull();
    expect(createModel(configFromEnv({}), [fake])).toBeNull();
  });

  it('builds the configured provider’s model', async () => {
    const model = createModel({ provider: 'fake', model: 'small', options: { baseUrl: 'http://localhost:11434/v1' } }, [fake])!;
    expect(model.model).toBe('small');
    expect((await model.generate({ system: '', prompt: '', maxTokens: 10 })).text).toBe('small http://localhost:11434/v1');
  });

  it('fails loudly on a provider that is not installed, rather than silently turning AI off', () => {
    expect(() => createModel({ provider: 'anthropic', model: 'x' }, [fake])).toThrow(/Unknown model provider "anthropic". Available: fake/);
    expect(() => createModel({ provider: 'fake', model: '' }, [fake])).toThrow(/No model id/);
  });

  it('refuses secrets in configuration', () => {
    expect(() => createModel({ provider: 'fake', model: 'x', options: { apiKey: 'sk-123' } }, [fake])).toThrow(/looks like a secret/);
  });

  it('reads PEXIS_AI_PROVIDER, PEXIS_AI_MODEL and PEXIS_AI_BASE_URL', () => {
    expect(configFromEnv({ PEXIS_AI_PROVIDER: 'openai', PEXIS_AI_MODEL: 'some-model' })).toEqual({ provider: 'openai', model: 'some-model' });
    expect(configFromEnv({ PEXIS_AI_PROVIDER: 'openai', PEXIS_AI_MODEL: 'llama', PEXIS_AI_BASE_URL: 'http://localhost:11434/v1' })).toEqual({
      provider: 'openai',
      model: 'llama',
      options: { baseUrl: 'http://localhost:11434/v1' },
    });
    expect(() => configFromEnv({ PEXIS_AI_PROVIDER: 'openai' })).toThrow(/PEXIS_AI_MODEL/);
  });

  it('rejects provider names that are not plain identifiers', () => {
    expect(() => defineProvider({ name: '../evil', create: () => ({}) as Model })).toThrow();
  });
});

describe('scriptedModel', () => {
  it('replays replies in order, records requests and reports usage', async () => {
    const model = scriptedModel(['one', (r) => r.prompt.toUpperCase()]);
    expect((await model.generate({ system: 's', prompt: 'p', maxTokens: 5 })).text).toBe('one');
    const second = await model.generate({ system: 's', prompt: 'hi', maxTokens: 5 });
    expect(second.text).toBe('HI');
    expect(second.usage.outputTokens).toBeGreaterThan(0);
    expect(model.requests).toHaveLength(2);
    await expect(model.generate({ system: '', prompt: '', maxTokens: 1 })).rejects.toThrow(/no reply left/);
  });
});

describe('addUsage', () => {
  it('adds the prompt-cache and server-tool counts, and leaves them out when no call had any', () => {
    expect(addUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 })).toStrictEqual({ inputTokens: 4, outputTokens: 6 });
    const searched = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, serverToolCalls: 2 };
    expect(addUsage(addUsage(noUsage, searched), { inputTokens: 1, outputTokens: 1, cacheWriteTokens: 7, serverToolCalls: 1 })).toStrictEqual({
      inputTokens: 11,
      outputTokens: 6,
      cacheReadTokens: 100,
      cacheWriteTokens: 7,
      serverToolCalls: 3,
    });
  });
});

describe('embeddings', () => {
  it('reads the embedding model from its own environment variables', () => {
    expect(configFromEnv({ PEXIS_AI_EMBED_PROVIDER: 'openai', PEXIS_AI_EMBED_MODEL: 'text-embedding-3-small' }, 'PEXIS_AI_EMBED')).toEqual({ provider: 'openai', model: 'text-embedding-3-small' });
    expect(configFromEnv({ PEXIS_AI_PROVIDER: 'openai', PEXIS_AI_MODEL: 'gpt' }, 'PEXIS_AI_EMBED')).toBeNull();
    expect(() => configFromEnv({ PEXIS_AI_EMBED_PROVIDER: 'openai' }, 'PEXIS_AI_EMBED')).toThrow('PEXIS_AI_EMBED_MODEL');
  });

  it('builds an embedder from a provider that has one, and says so when it has none', async () => {
    expect(await loadEmbedder(null)).toBeNull();
    const withOne = defineProvider({
      name: 'local',
      create: () => scriptedModel([]),
      createEmbedder: (model) => ({ provider: 'local', model, embed: async (texts) => ({ vectors: texts.map(() => [1, 0]), usage: { inputTokens: texts.length, outputTokens: 0 } }) }),
    });
    const embedder = await loadEmbedder({ provider: 'local', model: 'tiny' }, [withOne]);
    expect(await embedder!.embed(['a', 'b'])).toEqual({ vectors: [[1, 0], [1, 0]], usage: { inputTokens: 2, outputTokens: 0 } });
    const without = defineProvider({ name: 'chatonly', create: () => scriptedModel([]) });
    await expect(loadEmbedder({ provider: 'chatonly', model: 'x' }, [without])).rejects.toThrow('has no embedding models');
    await expect(loadEmbedder({ provider: 'local', model: 'tiny', options: { apiKey: 'sk-x' } }, [withOne])).rejects.toThrow('looks like a secret');
  });

  it('offers a hashed embedder for tests, where shared words mean closer vectors', async () => {
    const e = hashedEmbedder(64);
    const { vectors } = await e.embed(['leek soup with potatoes', 'potato and leek soup', 'chocolate cake']);
    const cos = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);
    expect(cos(vectors[0]!, vectors[1]!)).toBeGreaterThan(cos(vectors[0]!, vectors[2]!));
    expect(e.calls).toHaveLength(1);
  });
});
