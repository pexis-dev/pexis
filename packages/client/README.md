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

Agents fill and submit the same form a person would use. Forms inside untrusted content (`px-trust="untrusted"`) are never turned into tools, and actions marked `px-confirm` ask the person to approve the values in an in-page `<dialog>`, never `confirm()`.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
