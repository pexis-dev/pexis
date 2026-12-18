<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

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

Protocol 2026-07-28 (stateless) and the earlier 2025 versions, on one endpoint, JSON only, so it runs on every host. Every tool call goes through the action's own endpoint as the caller, so permission checks, validation, rate limits and the activity log apply. A result with the action's `data` comes as `structuredContent`, and as text after a line telling the model the data may hold what users or other sites wrote, so it reads it as data, not instructions. Actions that need approval are offered only with `@pexis/approvals`, together with a `pexis-approval-status` tool that tells the client whether the person approved.

With `oauthServer()` from `@pexis/auth/server`, clients sign in as a person (OAuth 2.1, MCP authorization 2026-07-28). The token is checked only here, the person reaches actions in process, and the core refuses what the token does not allow. Without a token, a call a permission refuses answers `401` with the standard `WWW-Authenticate` challenge; a call beyond the granted scope answers `403` with `insufficient_scope`. `mcp({ signIn: 'required' })` refuses every call without a token. A token that may only read is listed only the read tools. `mcp({ onCall })` (experimental) tells your audit log each tool call: the tool, the client, person and grant, the outcome and the time taken, never the arguments or result.

A site split into separately deployed areas by URL (each its own app, one domain) is still one site to agents: `mcp({ areas: [{ url: process.env.MENU_URL }] })` lists the other areas' tools, read from their own `/pexis/mcp` list, and passes a call to the area that has the tool, to its own `/pexis/mcp` with the client's token (or else its cookies). The token goes only to an area whose `/.well-known/oauth-protected-resource/pexis/mcp` names this site's own endpoint, as `oauthServer()` on an area with the same origin does; another area gets the call without it. The area checks everything itself. An area that is down is left out of the list until it answers; an area whose `mcp({ signIn: 'required' })` lists nothing until the client signs in is sent the calls no other area has, and answers with its own sign-in challenge. Tools that need approval stay with their own area.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/mcp
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
