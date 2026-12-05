<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# Pexis

An open-source web framework and markup convention that makes a site usable by people and by AI agents from one definition. Built by Intelligant AI.

Status: 0.1, released 2 December 2026 (the latest is on npm). Start with `npx @pexis/cli new my-site`; APIs marked experimental may still change.

## What it is

Two things that ship together:

1. **A small set of HTML attributes** that declare what a page can do, which content is trusted, and which actions need a person's approval. They work today through a JavaScript library, with no browser changes, and they degrade to plain HTML.
2. **A framework** that lets a developer define each capability once and emits everything from it: the accessible form for a person, the callable tool for an agent, structured data for search, and a Markdown view of the page.

The attribute spec is language-neutral (HTML attributes plus JSON Schema), so a PHP, Python or Go backend can emit conforming pages without this framework.

## Is it right for your project?

Pexis is for **sites that do things**: people, and AI agents acting for them, book, buy, sign up, search, apply or manage an account. The server renders every page as HTML, and each action is defined once, with its permissions, so people and agents use it the same way, safely.

**A good fit:**

- **Sites with actions:** bookings, stores and checkouts, sign-ups and applications, account areas, customer portals.
- **Content that people act on:** marketing sites, docs and blogs with forms, searches and sign-ups.
- **Internal tools and dashboards:** admin panels, reports, order queues and monitoring screens. Tables and charts render on the server, filters update their part of the page in place (and the address bar follows, so a view can be shared), live regions keep data current, and every row action is also safe for an agent to call, with permissions and an audit log.

**Not a good fit:** apps where the browser holds the state. That means design tools and canvases, rich document editors, spreadsheets edited cell by cell, real-time collaboration, offline-first apps, and heavy maps or 3D. Pexis keeps state on the server and ships little JavaScript, which is the wrong trade for those. A Pexis site can link to such a tool, but it shouldn't be one.

Pexis is not a better React or Angular. Those are made for apps that live in the browser, and they are good at it. Pexis is a different solution to a different problem: sites the server renders, which people and AI agents use the same way.

## Where Pexis sits

For about a decade the usual shape has been a browser app talking to a separate backend API. That split was made for good reasons: several clients (web, mobile, partners) needed the same data, frontend and backend teams wanted to deploy on their own, and single-page apps needed JSON rather than HTML. It also had costs: validation and types written twice and drifting apart, two deployments, tokens and CORS between them, loading spinners, and server rendering added back on top so search engines could read the pages. That last cost is why the newer frameworks recombine the two: Next.js server actions, Remix, Rails with Hotwire, Laravel with Livewire, htmx.

Pexis combines them too, but it does not give up the API. **It produces it.** Each action is defined once and comes out four ways:

- the **form** people fill in, working with JavaScript off;
- a **JSON endpoint**, `POST /actions/<name>`, for scripts, mobile apps and partners;
- an **OpenAPI** description, with `openapi()`;
- an **MCP tool**, with `mcp()`, for AI agents acting for a person.

So many clients still share one API, which is what decoupling was for. What goes away is writing the frontend and the API separately and keeping them in step.

**Three ways to use it:**

1. **All in one.** Pages, actions, logic and data in one Pexis app. The right shape for most small and mid-size sites and products.
2. **In front of services you already have.** Pexis is the web and agent layer, and a page's `load()` or an action's `run()` calls your existing API or services over HTTP, in any language. Pexis can also be mounted inside an existing Node server (`toNodeHandler()` from `@pexis/node`, or `app.matches()` for other servers).
3. **API first.** Other clients, such as a mobile app or a separate browser app, call the JSON endpoints and read the OpenAPI description, with `security.cors` naming their origins. The HTML is one client among several.

Full decoupling still wins for browser-heavy apps (see "Not a good fit" above) and for large organizations where separate teams own the frontend and many backend services. Shape 2 is usually the way in there.

## Quick start

Needs Node 24 or later.

```bash
npx @pexis/cli new my-site   # creates the site, installs it, and offers to start it
cd my-site
npx pexis dev     # http://localhost:3000; saving a file reloads the page
npx pexis check   # search, AI-agent and accessibility checks on every page
```

`pexis new` installs with the package manager you ran it from (npm, pnpm, Yarn or Bun); `--no-install` skips that.

To work on Pexis itself, or to try the starter app that `pexis new` creates from this repository:

```bash
git clone https://github.com/pexis-dev/pexis.git
cd pexis
npm install
npm run build
cd examples/starter
npx pexis dev
```

A page is a file in `pages/`, and an action, anything that changes data, is a file in `actions/`:

```tsx
// actions/book_table.ts
import { defineAction, field } from '@pexis/core';

export default defineAction({
  name: 'book_table',
  title: 'Book a table',
  description: 'Reserves a table. Returns a booking reference.',
  risk: 'write',
  confirm: true, // an agent shows the person the values before sending
  public: true,
  input: {
    name: field.text({ label: 'Your name', max: 80 }),
    guests: field.integer({ label: 'Guests', min: 1, max: 12 }),
  },
  run: (input) => ({ message: `Booked for ${input.guests}.` }),
});
```

```tsx
// pages/index.tsx
import { ActionForm, definePage } from '@pexis/core';
import bookTable from '../actions/book_table.js';

export default definePage({
  head: { title: 'Aster', description: 'A small restaurant. Book a table.' },
  render: () => (
    <>
      <h1>Aster</h1>
      <ActionForm action={bookTable} />
    </>
  ),
});
```

That one action is the form people fill in (with no JavaScript needed), a tool AI agents in the browser can call, an MCP tool, a JSON endpoint and an OpenAPI operation, all with the same validation, permission check and rate limit. The page gets its title, description, canonical link, structured data and a Markdown copy for AI readers without extra work.

Every export of the core is listed in the [API reference](packages/core/API.md), with what is stable and what is experimental.

**The guide** for building with Pexis, for people and coding agents alike, is [`packages/core/AGENTS.md`](packages/core/AGENTS.md) in this repository. It ships inside the `@pexis/core` package, so in an app it is at `node_modules/@pexis/core/AGENTS.md`, matching the installed version, and `pexis new` points each app's own `AGENTS.md` at it.

## What you get

- **Pages and actions** defined once, as files ([`@pexis/core`](packages/core/README.md)); or as decorated classes ([`@pexis/decorators`](packages/decorators/README.md)).
- **Secure by default:** escaping, a nonce-based Content Security Policy, CSRF protection with Fetch Metadata, body limits, rate limits, time limits, no `javascript:` URLs, same-site redirects.
- **Found and understood:** head tags, structured data, a sitemap and robots.txt with AI-use preferences ([`@pexis/site-files`](packages/site-files/README.md)), Markdown copies ([`@pexis/markdown`](packages/markdown/README.md)), OpenAPI ([`@pexis/openapi`](packages/openapi/README.md)), and checks that fail the build when any would come out wrong ([`@pexis/checks`](packages/checks/README.md)).
- **Agents, safely:** browser agents ([`@pexis/client`](packages/client/README.md)), MCP ([`@pexis/mcp`](packages/mcp/README.md)), and the person approving what an agent asks for ([`@pexis/approvals`](packages/approvals/README.md)). Content written by users is marked untrusted, so it cannot steer an agent.
- **AI, structured first:** rules, then models, with a fallback always, a token budget and spend reports ([`@pexis/models`](packages/models/README.md), [`@pexis/ai`](packages/ai/README.md)).
- **The rest of a site:** sessions and sign-in ([`@pexis/sessions`](packages/sessions/README.md), [`@pexis/auth`](packages/auth/README.md)), email through SendGrid, Amazon SES, Resend, Postmark or SMTP ([`@pexis/mail`](packages/mail/README.md)), background jobs with retries and schedules ([`@pexis/jobs`](packages/jobs/README.md)), signed webhooks from Stripe, GitHub and others ([`@pexis/webhooks`](packages/webhooks/README.md)), a data layer on SQLite, Postgres, MySQL, libSQL or D1 ([`@pexis/data`](packages/data/README.md)), translations ([`@pexis/i18n`](packages/i18n/README.md)), components on native HTML ([`@pexis/components`](packages/components/README.md)), a read-only admin with an audit log of staff changes ([`@pexis/admin`](packages/admin/README.md)), a dev toolbar ([`@pexis/devtools`](packages/devtools/README.md)).
- **Runs anywhere:** Node, Bun and Cloudflare Workers ([`@pexis/node`](packages/node/README.md), [`@pexis/bun`](packages/bun/README.md), [`@pexis/cloudflare`](packages/cloudflare/README.md)), built with the `pexis` command ([`@pexis/cli`](packages/cli/README.md)).

## Versions and upgrades

Every Pexis package shares one version and ships together, so there is never a table of which versions work together.

**While Pexis is being built (0.1.x),** every release is a patch, and a patch may still change an API, stable or not, when the design needs it. Each such change is listed under "Upgrading" in the release's changelog with the exact change to make. Pin an exact version if you need nothing to move.

**From 0.2,** once the API has settled, the rules are:

- **Patch releases (0.2.0 to 0.2.1)** fix bugs and add features. They do not break stable APIs. An API marked *experimental* in its doc comment and in the [API reference](packages/core/API.md) may change in any release.
- **Minor releases (0.2 to 0.3)** may break stable APIs. Where possible, the old way keeps working for one minor release, with a warning saying what to change.
- **Every breaking change**, stable or experimental, is listed under "Upgrading" in that release's [changelog](CHANGELOG.md) entry, with the exact change to make.
- **Security fixes** go into the latest release first, and the changelog says so plainly.

From 1.0, Pexis follows semantic versioning strictly: breaking changes only in major releases.

## Design principles

- **HTML first.** The server sends HTML. Pages work without client-side JavaScript wherever possible.
- **No hook-like primitive.** State that mirrors the server stays on the server. Local interactive state is plain importable values.
- **One capability registry.** Each action is declared once with a name, typed input and output, a permission check and a risk level. People, visiting agents and the site's own assistant all go through it.
- **Structured first, model last.** Known and structured things are answered from data with no model call. A model is used only for what structure cannot answer. Escalate by cost: rules, then a small or in-browser model, then a large cloud model.
- **Generate once, store.** Stable AI output (summaries, translations, image descriptions, embeddings) is produced at publish time and reused.
- **Token spend is visible.** Reported per page and per request, in a dev toolbar, in the admin, and as OpenTelemetry output.
- **Data next to the renderer.** The default data layer runs in the same process as the server renderer for fast reads. Live pages are updated by pushing HTML from the server.
- **Safe by default.** Model output renders only through registered components or as untrusted content. Agent writes can be staged, approved, logged and rolled back.
- **Friendly.** A small API with one way to do each thing, close to plain HTML, usable by someone who is not a developer and easy for coding agents to write.

Intended fit: content, commerce and form-driven sites. Not a fit for highly interactive apps such as a design tool.

## Standards

Pexis builds on web standards rather than around them, and adopts newer ones early as progressive enhancements. [STANDARDS.md](STANDARDS.md) lists every standard it uses, why, and what that gives a site that other frameworks do not by default.

## Roadmap

[ARCHITECTURE.md](ARCHITECTURE.md#roadmap) has the plan: 0.1 Foundation (a solid core, and docs a newcomer can build from) is the first public release, then 0.2 Teams, 0.3 Agents, 0.4 AI and observability, and 0.5 Scale. What has been built so far, in order, is in [CHANGELOG.md](CHANGELOG.md).

## Packages

This repository is open source, TypeScript, with npm workspaces. It is meant for the public GitHub organization `pexis-dev`:

- `packages/spec`: the attribute spec (`actions.md`) and its conformance tests
- `packages/client`: the browser library that reads the attributes
- `packages/core`: `createApp`, pages, layouts, routing with parameters, actions, fields, request context (`getContext()`), the document shell with automatic head tags, CSRF protection, the plugin API, and the server-only JSX runtime
- `packages/markdown`: plugin serving a Markdown version of every indexed page
- `packages/site-files`: plugin serving robots.txt (with AI-use preferences) and a sitemap built from the app's pages
- `packages/telemetry`: OpenTelemetry traces for requests, actions, queries and model calls, over OTLP with no SDK
- `packages/node`: Node adapter (`serve(app)`), with DNS-rebinding protection
- `packages/bun`, `packages/cloudflare`: adapters for Bun and Cloudflare Workers
- `packages/data`: the data layer (`sql` queries with bound parameters, migrations, `ctx.db`, persistent sessions and rate limits) on SQLite built into Node and Bun, Cloudflare D1, libSQL/Turso, Postgres or MySQL
- `packages/sessions`: cookie sessions with a server-side store; `ctx.session`, `ctx.user`, `signedIn`
- `packages/auth`: sign in with Google, Microsoft, GitHub, Apple or any OpenID Connect provider
- `packages/mail`: email through SendGrid, Amazon SES, Resend, Postmark or SMTP, chosen by configuration, with no vendor SDK
- `packages/checks`: the build checks and their published ruleset (`RULES.md`), with a command-line runner
- `packages/admin`: the admin plugin (checks, actions, recent activity, the staff audit log, plugin panels), with sign-in lockout, and `staffAction()` for changes by named staff
- `packages/devtools`: the development toolbar plugin
- `packages/i18n`: translations, with one URL per language, `hreflang`, `t()` with plurals, and locale-aware formatting
- `packages/components`: common components on native HTML (dialog, popover menu, accordion, tabs, notice, image, button, card, theme), and more input kinds (time, date and time, color, slider, money amount, radio buttons), none of which ship JavaScript
- `packages/ai`: one interface for any model provider, chosen by configuration (Anthropic, OpenAI and OpenAI-compatible servers built in, each SDK installed only when configured); no configuration means no AI
- `packages/openapi`: plugin publishing an OpenAPI 3.1 description of the actions
- `packages/mcp`: plugin serving the actions as Model Context Protocol tools at `/pexis/mcp`
- `packages/approvals`: plugin letting agents stage actions that need approval, for the person to approve on the site
- `packages/jobs`: plugin for background jobs that retry, run on a schedule, and act for the person who enqueued them
- `packages/webhooks`: plugin receiving signed webhooks (Stripe, GitHub, Standard Webhooks), each event once
- `packages/models`: plugin adding `ctx.ai.answer()`: rules first, then a small model, then a large one, with a fallback always, a daily token budget and spend reports
- `packages/decorators`: annotation-style pages and actions (`@Controller`, `@Page`, `@Action`, and `@Field.text()` and the other field decorators)
- `packages/cli`: the `pexis` command (`new`, `dev`, `build`, `check`, `routes`, `translate`) and file-based routing
- `examples/basic`: the restaurant demo; `examples/starter`: what `pexis new` creates, plus a blog post page
- `examples`: runnable demos

Kept in Intelligant AI's private repositories instead:

- The docs and marketing site, served at https://pexis.dev (the first address, `pexis.intelligant.ai`, redirects there). The source is private; the site is public.
- The paid hosted app (monitoring), when it is built.

Likely to split out later: a WordPress plugin (thin PHP adapter), and the spec if it moves to a W3C Community Group.

## Working on Pexis itself

For people changing Pexis, not building a site with it (for that, see the quick start above).


Needs Node 24 or later.

```bash
npm install
npm test
npm run check
npm run demo
```

To start a new site with the CLI (inside this repository until the packages are published):

```bash
node packages/cli/dist/cli.js new examples/my-site
```

The demo serves a restaurant booking page at http://localhost:3000. The form works for a person, and the "Let an agent book a table" button calls the same form as an agent would.

## Built-in checks: search, answer engines and agents

Every build runs a published, versioned ruleset and reports warnings and errors. The full list is in `packages/checks/RULES.md`. Results also show in the dev toolbar and the admin.

- **Errors (standards, or a direct documented effect on search):** title, meta description, canonical URL, viewport, language, image alt text, labels on controls and buttons, duplicate ids, valid JSON-LD, crawlable links, a sitemap, pages answering 200, and valid Pexis actions.
- **Warnings:** title and description length, one `<h1>`, heading order, `noindex`, links without `href`, structured data present, a `<main>` region, pages missing from the sitemap, a robots.txt, and the emerging practices: a Markdown version of each page, AI-use preferences in robots.txt, forms declared as agent actions, and text present without JavaScript.

Rules are graded by evidence. A check is an error only where a real standard or measured effect backs it. Practices that no major AI platform has committed to reading stay warnings and are labeled as such. `llms.txt` is deliberately not checked.

Not checked yet: Core Web Vitals (needs a real browser run), color contrast, and trust annotations.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md): commits are signed off under the Developer Certificate of Origin, and everyone follows the [code of conduct](CODE_OF_CONDUCT.md). Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Open source and paid

Proposed split, not yet decided:

- **Free and open:** the spec, the framework, the admin, and all build-time checks and rules.
- **Paid, hosted by Intelligant AI:** monitoring over time. How AI crawlers and agents actually visit the site, regressions and alerts, history, and multi-site and team views.

## Hosting

Default: host-neutral. The server is a standard web request-and-response handler that runs on Node, Bun and Cloudflare Workers. The docs site can be static. Anything with form submissions, the agent endpoint, live pages or the admin needs a running server. The in-process data layer needs a host with a persistent disk or an equivalent.

Site: https://pexis.dev, registered by Intelligant AI on 4 December 2026.

## Open items

- npm: the organization `pexis` exists (created 1 December 2026), so every `@pexis/*` name is ours. npm refused the unscoped `pexis` as too similar to existing names (2 December 2026), so every package is scoped.
- GitHub: the organization `pexis-dev` exists, owned by Intelligant AI. The code is at github.com/pexis-dev/pexis.
- Trademark: nothing is filed yet (2 December 2026); Pexis is a prototype with its logo. Only US records for the exact spelling were searched (none found, 1 December 2026). Filing can come later: the license (MIT, decided 2 December 2026) grants no rights to the name or logo, so a trademark needs no license change.
- The GitHub username `pexis`, and the domains `pexis.com`, `.ai`, `.org` and `.app`, are held by others. `pexis.dev` is Pexis's (registered 4 December 2026); `pexis.io` was still unregistered then.
- The name is taken from an ancient Greek word for fastening together or construction. That meaning should be confirmed by someone who reads Greek.
- Hosting target for the reference deployment.
- The paid split above.

## Background

- Logo files: `logos/pexis-logo-sheet.svg`, `logos/pexis-mark.svg`, `logos/pexis-favicon.svg`
- The market and standards research behind these decisions is kept privately by Intelligant AI.

## License

Code: MIT. Spec text: CC BY 4.0. See `LICENSE`; every package carries its own copy. The license covers the code only, not the Pexis name or logo.
