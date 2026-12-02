# @pexis/mcp

Pexis plugin: the app's actions as Model Context Protocol tools at `/pexis/mcp`.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/mcp
```

```ts
import { mcp } from '@pexis/mcp';
createApp({ plugins: [mcp({ name: 'Aster' })] });
// MCP clients connect to https://your.site/pexis/mcp
```

Protocol 2026-07-28 (stateless) and the earlier 2025 versions, on one endpoint, JSON only, so it runs on every host. Every tool call goes through the action's own endpoint as the caller, so permission checks, validation, rate limits and the activity log apply. Actions that need approval are offered only with `@pexis/approvals`, together with a `pexis-approval-status` tool that tells the client whether the person approved.

With `oauthServer()` from `@pexis/auth/server`, clients sign in as a person (OAuth 2.1, MCP authorization 2026-07-28). The token is checked only here, the person reaches actions in process, and the core refuses what the token does not allow. Without a token, a call a permission refuses answers `401` with the standard `WWW-Authenticate` challenge; a call beyond the granted scope answers `403` with `insufficient_scope`. `mcp({ signIn: 'required' })` refuses every call without a token.

## More

- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/kit` package](https://github.com/pexis-dev/pexis/blob/main/packages/pexis/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI. Not published to npm yet.
