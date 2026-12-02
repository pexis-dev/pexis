// OpenAI models for Pexis, through OpenAI's official SDK, and any server that
// speaks the same chat format: Ollama, Groq, Mistral, OpenRouter, vLLM.
//
// Configure with PEXIS_AI_PROVIDER=openai and PEXIS_AI_MODEL. The SDK reads
// OPENAI_API_KEY. For another server, set PEXIS_AI_BASE_URL to its address
// (for Ollama, http://localhost:11434/v1) and OPENAI_API_KEY to that server's
// key, or to any value if it needs none.

import OpenAI from 'openai';
import { defineProvider, type Model } from './index.js';

export const provider = defineProvider({
  name: 'openai',
  create(model, options): Model {
    const compatible = Boolean(options.baseUrl);
    const client = new OpenAI(compatible ? { baseURL: options.baseUrl } : {});
    return {
      provider: 'openai',
      model,
      async generate(request) {
        const response = await client.chat.completions.create({
          model,
          messages: [
            { role: 'system', content: request.system },
            { role: 'user', content: request.prompt },
          ],
          // OpenAI renamed max_tokens; most compatible servers still read the old name.
          ...(compatible ? { max_tokens: request.maxTokens } : { max_completion_tokens: request.maxTokens }),
        });
        const choice = response.choices[0];
        return {
          text: choice?.message.content ?? '',
          // Some compatible servers leave usage out; report zero rather than guess.
          usage: { inputTokens: response.usage?.prompt_tokens ?? 0, outputTokens: response.usage?.completion_tokens ?? 0 },
          incomplete: !choice || choice.finish_reason !== 'stop' || Boolean(choice.message.refusal),
        };
      },
    };
  },
});
