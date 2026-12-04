<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/spec

The Pexis attribute spec: HTML attributes that declare what a page can do, and its conformance tests.

```bash
npm install @pexis/spec
```

The spec is [`actions.md`](https://github.com/pexis-dev/pexis/blob/main/packages/spec/actions.md). It is language-neutral (HTML attributes and JSON Schema), so a PHP, Python or Go site can emit conforming pages without Pexis.

```html
<form method="post" action="/actions/book_table" px-action="book_table" px-description="Reserves a table." px-risk="write" px-confirm>
  <label for="guests">Guests</label>
  <input id="guests" name="guests" type="number" min="1" max="12" required>
  <button type="submit">Book a table</button>
</form>
```

Spec text is CC BY 4.0. Attributes use the `px-` prefix, and readers accept the same names with `data-px-`.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/spec
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
