# @pexis/models

Pexis model layer: `ctx.ai.answer()`, rules first and models last, with a fallback always, a daily token budget and spend reports.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/models
```

```ts
import { models, text } from '@pexis/models';
createApp({ plugins: [models({ large: model, tokensPerDay: 200_000 })] });

const summary = await ctx.ai.answer({
  task: 'review-summary',
  rule: () => (reviews.length === 0 ? 'No reviews yet.' : undefined),
  ask: { system: 'Summarise reviews in one sentence.', prompt: 'Summarise these.', untrusted: reviews.map((r) => r.text), parse: text({ max: 240 }) },
  fallback: () => `${reviews.length} reviews.`,
});
```

User content goes to the model as marked-off data it is told never to follow, and replies are checked before use. Spend shows in the admin and, per page, in the dev toolbar. Prompts and replies are never stored.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
