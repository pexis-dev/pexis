<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/markdown

Pexis plugin: a Markdown version of every page, for AI readers.

```bash
npm install @pexis/markdown
```

```ts
import { markdown } from '@pexis/markdown';
createApp({ plugins: [markdown()] });
```

`/menu.md` (or `/menu` asked for as `text/markdown`) is the page's own HTML, fetched through the app as that visitor, turned into Markdown. Each page links it with `<link rel="alternate" type="text/markdown">`. Hidden content, people-only content and invisible Unicode tag characters are left out, and content inside `<Untrusted>` is fenced off as plain text behind a notice, with no links or images, so planted text cannot steer an agent or carry data out. Inside a sentence, a heading or a table cell it becomes a code span, and the block holding it starts with a notice saying what code spans hold; a pipe in it cannot add a table column.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/markdown
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
