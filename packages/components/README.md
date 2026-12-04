<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/components

Pexis components on native HTML: dialog, popover, accordion, tabs, notices, images, buttons and cards, plus more input kinds. No JavaScript.

```bash
npm install @pexis/components
```

```tsx
import { Accordion, Dialog, inputs } from '@pexis/components';

<Dialog title="Opening hours" trigger="See hours">
  <p>Tuesday to Sunday, 12:00 to 22:00.</p>
</Dialog>

// More input kinds for actions: inputs.time, inputs.radio, inputs.amount, inputs.color, inputs.range
```

Built on `<dialog>`, `<details>`, the popover attribute and invoker commands, so they work without JavaScript and are accessible from the keyboard.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/components
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
