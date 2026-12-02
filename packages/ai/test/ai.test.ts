import { describe, expect, it } from 'vitest';
import { configFromEnv, createModel, defineProvider, scriptedModel, type Model } from '../src/index.js';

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
