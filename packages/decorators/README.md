<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/decorators

Annotation-style pages and actions for Pexis: `@Controller`, `@Page`, `@Action` and `@Field`.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/decorators
```

```tsx
// controllers/bookings.tsx (found by the pexis command)
import { Action, actionFor, Controller, Field, Page } from '@pexis/decorators';
import { ActionForm } from '@pexis/core';

class BookingInput {
  @Field.text({ label: 'Your name', max: 80 }) name!: string;
  @Field.integer({ label: 'Guests', min: 1, max: 12 }) guests!: number;
}

@Controller('/bookings')
export default class Bookings {
  @Page('/', { head: { title: 'Book a table', description: 'Reserve a table.' } })
  home() {
    return <ActionForm action={actionFor(this.book)} />;
  }

  @Action({ name: 'book_table', title: 'Book a table', description: 'Reserves a table.', risk: 'write', confirm: true, public: true, input: BookingInput })
  book(input: BookingInput) {
    return { message: `Booked for ${input.guests}.` };
  }
}
```

Every field kind has a decorator: `@Field.text`, `integer`, `number`, `date`, `choice`, `choices`, `boolean`, `file`, `list` and `custom`. A list's rows are a class of their own: `@Field.list({ label: 'Order lines', itemLabel: 'Line', row: LineInput }) lines!: LineInput[];`.

JavaScript's standard decorators, compiled by `pexis dev` and `pexis build`. They become the same definitions as the function style, so forms, tools, checks and the admin behave the same.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/decorators
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
