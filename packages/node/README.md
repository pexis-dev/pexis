<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/node

Pexis adapter for Node: serves an app with `node:http`, with Host checking, client addresses and public files.

```bash
npm install @pexis/node
```

```ts
import { serve } from '@pexis/node'; // also pexis/node
import app from './app.js';

serve(app, { port: 3000, trustedProxies: 1, publicDir: './public' });
```

Answers only the app's own host and loopback names (stops DNS rebinding). `trustedProxies` reads the client address from that many `X-Forwarded-For` entries from the right, for rate limiting. On AWS Lambda, where only the first, client-written entry gets through, `clientAddressFrom: 'lambda'` reads the caller from Lambda Web Adapter instead, and `clientAddressFrom: 'cloudfront'` reads CloudFront's `CloudFront-Viewer-Address`, only on requests with the origin secret (experimental). `publicDir` serves files as they are, never HTML or dotfiles, and sends text files of 1 KB or more brotli or gzip compressed when the client accepts it. Behind a proxy that sends its own host name, such as CloudFront in front of a Lambda function URL, `originHosts: ['*.on.aws']` answers those names as the app's public origin, and `originSecret` refuses any request without that value in the `x-pexis-origin-secret` header, so nothing reaches the server around the proxy (experimental; the guide's "AWS Lambda behind CloudFront" shows the setup). `pexis build` writes a server that sets all of this from `PORT`, `HOST`, `PEXIS_TRUSTED_PROXIES`, `PEXIS_ORIGIN_HOSTS` (comma-separated), `PEXIS_ORIGIN_SECRET` and `PEXIS_CLIENT_ADDRESS_FROM`. On SIGTERM or SIGINT it stops listening and calls `app.stop()` (experimental), which aborts `ctx.signal` on running requests and lets plugins record work cut off, waiting at most two seconds, then exits as the signal would have; `stopOnSignals: false` (experimental) leaves that to an app that handles the signals itself, such as one that keeps answering while its load balancer moves to the new server, and then closes the server and calls `app.stop()`. It also runs the app's background work (`app.tick()`, such as due jobs) every 30 seconds, and lets work started by a request go on after its response (`ctx.waitUntil`, experimental), so a job starts at once; on AWS Lambda behind Lambda Web Adapter, it runs it when a scheduled event arrives at `AWS_LWA_PASS_THROUGH_PATH` (`/events`) instead.

To add Pexis to a site you already run, mount it as middleware instead. It answers its own pages, actions and files, and passes everything else on:

```ts
import { toNodeHandler } from '@pexis/node';
import app from './app.js';

server.use(toNodeHandler(app, { publicDir: './public' })); // Express or Connect, before body parsers
```

`publicFetch` from `@pexis/node/public-fetch` (experimental, also works on Bun) fetches URLs that other people choose, such as an OAuth client's metadata, and reaches only the public internet: every address the name resolves to must be public, and the connection goes to the checked address, so DNS rebinding cannot steer it inside your network. No redirects, no proxies, no compressed bodies, and a byte limit.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/node
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
