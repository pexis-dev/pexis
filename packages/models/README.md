<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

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
  ask: { system: 'Summarize reviews in one sentence.', prompt: 'Summarize these.', untrusted: reviews.map((r) => r.text), parse: text({ max: 240 }) },
  fallback: () => `${reviews.length} reviews.`,
});
```

User content goes to the model as marked-off data it is told never to follow, and replies are checked before use. In an assistant, the signed-in person's own words go in `ask.request` (experimental): an instruction, marked off from yours, that cannot change them. `onText` (experimental) gets the reply so far while the model writes it; in an action updating its region in place, `onText: ctx.partial` shows it as it arrives, with the budget, usage records, `parse` and the fallback unchanged. Spend shows in the admin and, per page, in the dev toolbar, with prompt-cache tokens and the provider's own tools (such as web searches) counted apart. `tokensPerDay` counts input, output and prompt-cache tokens, one for one, cached or not; it is 1,000,000 unless you set it, so a site without one cannot spend without bound. `callsPerVisitor` (default 60 model calls an hour per client address, per process) keeps one visitor from spending the day's budget for everyone; past either, answers come from rules and fallbacks. A model whose calls fail five times in a row (down, rate-limited, or too slow to answer in time) is skipped for a minute, per server process, so pages answer from the next model or the fallback at once.

An answer from the fallback carries `reason`, so a page can tell missing credentials (`credentials`) from a rate limit (`rate-limit`), a refusal (`refused`) or a spent budget (`budget`). It is a name, never the error's text. Prompts are never stored, and replies only when a question asks to keep them.

To let people choose which AI answers them, give `models({ pick: (ctx, question) => [model] })` the models to try for each answer, built once at startup; `undefined` uses `small` and `large`. `await ctx.ai.status()` says whether a model can answer that person now, with no model call, or why not (`no-model`, `budget`, `credentials`, `unavailable`), from each model's optional `ready()` check.

The same question asked again within 10 minutes (the same task, instructions, prompt, request and untrusted content, on the same model) gets the same reply with no new call. Add `cache: false` when the answer must be fresh every time, such as a web search for new listings.

`ask.webSearch: { maxUses, allowedDomains }` (or `blockedDomains`, sites to leave out) lets the model search the web while it answers, with a search the provider runs (Anthropic's provider can). Results are third-party content: the reply still goes through `parse`, and the page renders it inside `<Untrusted>`. Searches show in the spend report.

For content that rarely changes, add `keep: true`: the answer is generated once and reused until the question (task, instructions, prompt or untrusted content) changes, across restarts and, with `models({ answers: answerStore(db) })` from `@pexis/data`, across servers. Switching models does not regenerate kept answers, and a kept reply is checked by `parse` again every time it is used.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/models
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
