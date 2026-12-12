<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/approvals

Pexis plugin: an agent asks for an action that needs approval, and the person approves the exact values on a page of the site.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/approvals
```

```ts
import { approvals } from '@pexis/approvals';
import { approvalStore } from '@pexis/data';
createApp({ plugins: [mcp(), approvals({ store: approvalStore(db) })] });
```

The agent gets a link; nothing runs until the person opens it, checks every value and approves. Approval runs the action as that person. The link is a 256-bit secret stored as a hash, good for one decision, expiring after an hour; values are deleted once decided. Staging is checked as the one asking: the action's permission must allow them (their session, or the token's person), and without anyone signed in only actions declared `public: true` can be staged, so nobody can put a request they could not make themselves in front of someone who can. A request made while signed in, or by an agent with a token the person granted, can be approved only by that account. A request made without signing in runs as a visitor who is not signed in, never with the session of whoever approves it, so a link sent to someone cannot act as them. The page shows each value isolated, with direction-changing characters made visible, cannot be framed, and takes a decision only from a button pressed on it in a browser. Agents never decide: a decision carrying a token is refused, and the person's approval runs the action with their own session, never a token.

Undo, experimental: every write an app with a token makes is listed for the person at `/pexis/approvals/activity` for a day. When the action declares an `undo`, they see the exact values reversing will send, and can reverse it with one button, as themselves. Pass `undoStore: undoStore(db)` from `@pexis/data` for several servers.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/approvals
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
