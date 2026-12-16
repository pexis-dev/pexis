<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/telemetry

Pexis plugin: OpenTelemetry traces for requests, actions, database queries and model calls, sent to any standard collector.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/telemetry
```

```ts
import { telemetry, tracedDatabase, tracedUsage } from '@pexis/telemetry';
import { data, usageStore } from '@pexis/data';
import { models } from '@pexis/models';

const traced = tracedDatabase(db);
createApp({
  plugins: [telemetry(), data({ db: traced }), models({ large: model, store: tracedUsage(usageStore(traced)) })],
});
```

Configured by the standard variables: `OTEL_EXPORTER_OTLP_ENDPOINT` (or `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`), `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_SERVICE_NAME`, and `OTEL_TRACES_SAMPLER` with `OTEL_TRACES_SAMPLER_ARG`. Without an endpoint it sends nothing. Spans go over OTLP/HTTP as JSON, with no SDK to install, and incoming `traceparent` headers link each request to its callers.

Each request is a span with its route pattern, status and action outcome. Each query is a child span with its operation, and each model call is a child span with its token counts (OpenTelemetry's `gen_ai` attributes), so spend reaches the collector. Never recorded: paths (only the route pattern, such as `/menu/:dish`), query strings, form or JSON values, cookies, SQL text or values, prompts, replies, user ids. A collector that is down never affects the site: spans that fail to send are tried once more, then dropped.

A page that gets its data from another service traces each call with `tracedFetch(name, url, init)` (experimental), used like `fetch`: `await tracedFetch('GET /me', apiUrl + '/me', { headers })`. Each call is a client span with the name you give, the method, the host and the status, never the path or the query, and it sends `traceparent`, so the other service's spans join the same trace. Calls made one after another show as a staircase. A page's `load()` and each async component are child spans too, named `load /path/:pattern` and `render ComponentName`, so a trace shows which part of a page was slow; nothing is timed when telemetry has nowhere to send. A streamed page's request span ends when its first bytes go out, which is what the person waited for, and a `stream body` child span covers the rest. With `NODE_ENV=development`, every page's queries, model calls, traced calls, loads and async components also go in a `Server-Timing` header, so devtools' timing view shows them without a collector.

Sending never holds up a response. A Node or Bun server sends every few seconds and once more when it stops. On AWS Lambda, which freezes the server once it has answered, each request's spans go out beside the next request and the last ones when Lambda stops the server, so they can arrive late. On Cloudflare Workers they go out just after the response, through the `cloudflare()` plugin from `@pexis/cloudflare`: add it to `plugins`.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/telemetry
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
