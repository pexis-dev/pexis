# @pexis/devtools

The Pexis development toolbar: page checks, agent actions and AI use on every page, and reload on save. Development only.

```bash
npm install @pexis/devtools
```

```ts
import { devtools } from '@pexis/devtools'; // also in pexis/plugins
createApp({ plugins: [devtools()] });
```

Off when `NODE_ENV` is `production`. Runs the same checks as the build against the HTML your server sent, lists the page's agent actions, shows its AI answers and token use, and reloads open pages when `pexis dev` restarts the server.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
