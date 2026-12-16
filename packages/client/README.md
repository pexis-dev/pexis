<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/client

The Pexis browser library: reads `px-` action attributes on any site and offers them to AI agents as tools. No dependencies.

```bash
npm install @pexis/client
```

Works on any site whose forms carry the [actions spec](https://github.com/pexis-dev/pexis/blob/main/packages/spec/actions.md) attributes, whatever renders them.

```ts
import { exposeTools, readTools } from '@pexis/client';

const tools = readTools(document); // the tools the page declares
exposeTools(); // as window.pexis, and through WebMCP where the browser provides it
```

In a Pexis app, `agentTools()` loads it on every page (opt-in, since it is JavaScript on every page):

```ts
import { agentTools } from '@pexis/client/plugin';
createApp({ plugins: [agentTools()] });
```

Node and Bun serve the library from the installed package; `pexis build --target cloudflare` puts it in the static assets. The main entry has no dependencies; the plugin entry uses `@pexis/core`, an optional peer.

Agents fill and submit the same form a person would use. Forms inside untrusted content (`px-trust="untrusted"`) are never turned into tools, nor are forms that a control inside it joins with `form=`, and a label inside it never names a field outside it, and actions marked `px-confirm` ask the person to approve the values in an in-page `<dialog>`, never `confirm()`.

Live regions, experimental: `@pexis/client/live` has `defineLive({ name, every, render })` and the `live([...])` plugin. A region renders its current content in the page and is refreshed from the server as HTML by a tiny script sent only to pages that have one; it is replaced only when the server's HTML changed, keeping open `<details>` open and focus where it was. Nothing changes with JavaScript off. A region with `push: true` updates as soon as the server calls its `changed()`, told over one Server-Sent Events stream per tab that carries only the region's name, and polls only while it has no stream; with several server processes, give `live()` a relay such as `postgresRelay()` from `@pexis/data/postgres`. To tell a person the rest of the page is out of date, a region compares what the page was rendered from (in its `params`) with the data now and shows a link to the same page; the core guide has the example.

Updating part of the page, experimental: give `<ActionForm>` a `target` and add `inPlace()`, and with JavaScript on the form's result replaces its region instead of loading a new page. The server renders the region's new HTML through the same action endpoint; focus moves to the message or the first field with an error. With JavaScript off the form posts as always. A link with `px-target` inside its region, such as a list's next page, updates the region the same way and adds a history entry, so Back works; with JavaScript off it loads its page. An action that calls `ctx.partial(text)` while it runs, such as an assistant passing `onText: ctx.partial` to `ctx.ai.answer()`, shows that text in the region as plain text as it arrives, then its result.

```tsx
import { inPlace } from '@pexis/client/plugin';
import { ActionForm, createApp } from '@pexis/core';

// createApp({ ..., plugins: [inPlace()] })
// <ActionForm action={bookTable} target="booking" />
```

Emailed links with the token in the fragment (`#token=…`), experimental: `<FragmentToken action={verifyEmail} field="token">` with `fragmentTokens()` takes the token out of the address bar and history and posts it to a people-only action; its children show with JavaScript off. See the guide's "Links with a token in the fragment".

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/client
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
