# Pexis

An open-source web framework and markup convention that makes a site usable by people and by AI agents from one definition. Built by Intelligant AI.

Status: milestones 1 to 5 of `ARCHITECTURE.md` built (2 December 2026). Nothing is published to npm yet. This file records the decisions made so far.

## What it is

Two things that ship together:

1. **A small set of HTML attributes** that declare what a page can do, which content is trusted, and which actions need a person's approval. They work today through a JavaScript library, with no browser changes, and they degrade to plain HTML.
2. **A framework** that lets a developer define each capability once and emits everything from it: the accessible form for a person, the callable tool for an agent, structured data for search, and a Markdown view of the page.

The attribute spec is language-neutral (HTML attributes plus JSON Schema), so a PHP, Python or Go backend can emit conforming pages without this framework.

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

## Parts

This repository is open source, TypeScript, with npm workspaces. It is meant for the public GitHub organization `pexis-dev`:

- `packages/spec`: the attribute spec (`actions.md`) and its conformance tests
- `packages/client`: the browser library that reads the attributes
- `packages/core`: `createApp`, pages, layouts, routing with parameters, actions, fields, request context (`getContext()`), the document shell with automatic head tags, CSRF protection, the plugin API, and the server-only JSX runtime
- `packages/markdown`: plugin serving a Markdown version of every indexed page
- `packages/site-files`: plugin serving robots.txt (with AI-use preferences) and a sitemap built from the app's pages
- `packages/node`: Node adapter (`serve(app)`), with DNS-rebinding protection
- `packages/bun`, `packages/cloudflare`: adapters for Bun and Cloudflare Workers
- `packages/data`: the data layer (`sql` queries with bound parameters, migrations, `ctx.db`, persistent sessions and rate limits) on SQLite built into Node and Bun, Cloudflare D1, libSQL/Turso, Postgres or MySQL
- `packages/sessions`: cookie sessions with a server-side store; `ctx.session`, `ctx.user`, `signedIn`
- `packages/auth`: sign in with Google, Microsoft, GitHub, Apple or any OpenID Connect provider
- `packages/checks`: the build checks and their published ruleset (`RULES.md`), with a command-line runner
- `packages/admin`: the admin plugin (checks, actions, recent activity, plugin panels), with sign-in lockout
- `packages/devtools`: the development toolbar plugin
- `packages/i18n`: translations, with one URL per language, `hreflang`, `t()` with plurals, and locale-aware formatting
- `packages/components`: common components on native HTML (dialog, popover menu, accordion, tabs, notice, image, button, card, theme), and more input kinds (time, date and time, colour, slider, money amount, radio buttons), none of which ship JavaScript
- `packages/ai`: one interface for any model provider, chosen by configuration (Anthropic, OpenAI and OpenAI-compatible servers built in, each SDK installed only when configured); no configuration means no AI
- `packages/pexis`: the package apps install: the core and the default plugins at one version
- `packages/openapi`: plugin publishing an OpenAPI 3.1 description of the actions
- `packages/mcp`: plugin serving the actions as Model Context Protocol tools at `/pexis/mcp`
- `packages/approvals`: plugin letting agents stage actions that need approval, for the person to approve on the site
- `packages/models`: plugin adding `ctx.ai.answer()`: rules first, then a small model, then a large one, with a fallback always, a daily token budget and spend reports
- `packages/decorators`: annotation-style pages and actions (`@Controller`, `@Page`, `@Action`, and `@Field.text()` and the other field decorators)
- `packages/cli`: the `pexis` command (`new`, `dev`, `build`, `check`, `routes`, `translate`) and file-based routing
- `examples/basic`: the restaurant demo; `examples/starter`: what `pexis new` creates, plus a blog post page
- `examples`: runnable demos

Kept in Intelligant AI's private repositories instead:

- The docs and marketing site, served at `pexis.intelligant.ai`. The source is private; the site is public.
- The paid hosted app (monitoring), when it is built.

Likely to split out later: a WordPress plugin (thin PHP adapter), and the spec if it moves to a W3C Community Group.

## Running it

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

Every build runs a published, versioned ruleset and reports warnings and errors. The full list is in `packages/checks/RULES.md`. Results will also appear in the dev toolbar and the admin once those exist.

- **Errors (standards, or a direct documented effect on search):** title, meta description, canonical URL, viewport, language, image alt text, labels on controls and buttons, duplicate ids, valid JSON-LD, crawlable links, a sitemap, pages answering 200, and valid Pexis actions.
- **Warnings:** title and description length, one `<h1>`, heading order, `noindex`, links without `href`, structured data present, a `<main>` region, pages missing from the sitemap, a robots.txt, and the emerging practices: a Markdown version of each page, AI-use preferences in robots.txt, forms declared as agent actions, and text present without JavaScript.

Rules are graded by evidence. A check is an error only where a real standard or measured effect backs it. Practices that no major AI platform has committed to reading stay warnings and are labelled as such. `llms.txt` is deliberately not checked.

Not checked yet: Core Web Vitals (needs a real browser run), colour contrast, and trust annotations.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Report security problems privately, as [SECURITY.md](SECURITY.md) describes.

## Open source and paid

Proposed split, not yet decided:

- **Free and open:** the spec, the framework, the admin, and all build-time checks and rules.
- **Paid, hosted by Intelligant AI:** monitoring over time. How AI crawlers and agents actually visit the site, regressions and alerts, history, and multi-site and team views.

## Hosting

Default: host-neutral. The server is a standard web request-and-response handler that runs on Node, Bun and Cloudflare Workers. The docs site can be static. Anything with form submissions, the agent endpoint, live pages or the admin needs a running server. The in-process data layer needs a host with a persistent disk or an equivalent.

Site: `pexis.intelligant.ai` for now.

## Milestones

First milestone, done: workspace scaffold, the actions draft (`packages/spec/actions.md`), the browser library, the server registry, and a demo where one form works for a person and an agent. A parity test renders every field kind on the server, reads it back with the browser library, and requires identical tool descriptions.

Second milestone, done: the build checks. Now 38 rules across search, answer engines, generative engines, agents and accessibility, graded by evidence, with per-project overrides. `npm run check` fails on errors.

Third milestone, done: Markdown views. Every GET page route automatically gets a Markdown version, converted from its own rendered HTML:

- served at `/path.md` (`/` becomes `/index.md`), and at the page's own URL when a client prefers `text/markdown`;
- advertised on the HTML page with a `<link rel="alternate">` element and a `Link` header;
- marked with the HTML page as canonical, so search engines do not index it twice;
- forms marked as Pexis actions become a short description with the endpoint, not a list of inputs.

A parity check compares each page with its Markdown version. The demo passes every check with no errors or warnings. Turn the feature off with `createHandler({ markdown: false })`.

Fourth milestone, done: the dev toolbar and the admin.

- **Dev toolbar** (`devtools()` from `@pexis/devtools`): in development, every HTML page gets a small panel. It re-fetches the page's server HTML, runs the same page checks as the build in the browser, and lists the page's agent actions, with links to the Markdown version and the admin. Off when `NODE_ENV=production`.
- **Admin** (`createAdmin` from `@pexis/admin`, at `/pexis/admin`): server-rendered, no JavaScript, behind a password (HTTP Basic; serve over HTTPS outside local development). Pages:
  - Checks: runs the site checks on demand.
  - Actions: every action with its risk, approval rule and who may call it, and its inputs.
  - Activity: recent action calls in memory, with field names only, never values.
  - Overview: flags write actions that have no permission check and are not declared `public: true`.
- The admin is read-only. With `@pexis/approvals` it shows a log of approval requests; people approve on the site itself. With `@pexis/models` it shows models, the daily token budget and spend by task.

The demo prints a one-run admin password at startup unless `PEXIS_ADMIN_PASSWORD` is set.

Fifth milestone, done: the core architecture from `ARCHITECTURE.md`, milestone 1, plus most of milestone 2.

- `createApp`, `definePage` (route parameters, `load`, `notFound()`, `redirect()`, `entries()` for the sitemap and checks), `defineLayout`, and `<ActionForm>`.
- Every page gets `lang`, charset, viewport, title, description, canonical URL and JSON-LD from its declared head data, so the SEO checks pass by construction.
- A server-only JSX runtime: typed elements (`<img>` requires `alt`, unknown attributes are errors), escaping by default, async components, and clear errors for React habits such as `onClick` and `className`.
- `getContext()` in any component, on `AsyncLocalStorage`, detected without host-specific imports.
- CSRF protection on every state-changing request, with Fetch Metadata and no form tokens.
- A plugin API (routes, pages, actions, middleware, head and body contributions, action events, `renderPage`). Markdown, site files, the admin and the dev toolbar are now plugins built on it.
- The demo is written in TSX, with a menu and a dish page per menu item.

Sixth milestone, done: usable base.

- **Component styles:** `css` next to a component gives it scoped CSS (a generated class with native nesting); `globalCss` for site-wide rules. Each page inlines only the CSS of the components it rendered.
- **Bundle checks:** JavaScript (100 KB), CSS (50 KB) and page-size (1,400 elements) budgets, measured from each page and its same-origin files.
- **No native dialogs:** `@pexis/client` asks the user to approve agent actions in an accessible in-page `<dialog>`; a new check flags `alert()`, `confirm()` and `prompt()`.
- **CLI:** `pexis new` (a starter that passes every check), `pexis dev` (rebuild and restart on save, new page files become routes), `pexis build` (production bundle, dev toolbar off), `pexis check`, and file-based routing from `pages/` into a generated, readable list. Since 2 December 2026 this covers `actions/` and `controllers/` too, in `pexis.gen.ts`, which apps do not commit, so adding a page or an action never edits `app.tsx`. An optional `pexis.config.ts` lets different areas of an app keep pages and actions elsewhere, or write them as decorated classes, each area following one set of rules.
- **Security defaults:** a strict Content Security Policy with a per-request nonce added automatically to every `<script>` and `<style>`; `nosniff`, referrer policy, framing protection and HSTS; a 1 MB request body limit; only URL-encoded and JSON bodies accepted; CSRF protection; `javascript:` URLs blocked in JSX; `redirect()` refuses other sites unless allowed; parsed JSON can never pass as trusted HTML. `npm audit`: no known vulnerabilities.

Prompt-injection defences, done: `<Untrusted>` marks user and third-party content; Markdown views fence it as plain text and drop hidden content; the browser library ignores action forms inside it; and four checks catch hidden instructions to AI, planted action forms, tools that differ from the server's, and unmarked instruction-like text. See "Prompt injection" in `ARCHITECTURE.md`.

Also: a CORS allowlist for the API (off by default; `"*"` is read-only), and people-only controls: `<HumanOnly>` keeps content out of agent views, and `agents: false` keeps an action from being offered to agents.

Sessions and sign-in, done:

```tsx
createApp({
  plugins: [
    sessions(),
    auth({
      providers: [
        google({ clientId: env.GOOGLE_ID, clientSecret: env.GOOGLE_SECRET }),
        github({ clientId: env.GITHUB_ID, clientSecret: env.GITHUB_SECRET }),
      ],
    }),
  ],
});
```

- **Sessions:** the cookie holds only a random 256-bit ID (`HttpOnly`, `SameSite=Lax`, and `Secure` with the `__Host-` prefix on https). The store is keyed by a hash of the ID, so a leaked store holds no usable cookies. The ID changes on sign-in and sign-out, sessions expire after 7 days idle and 30 days total, anonymous visitors get no cookie, and personal responses are never cached.
- **Sign-in:** authorization code with PKCE, single-use state bound to the browser, nonce, and ID tokens verified against the provider's keys (RS256 and ES256 only; issuer, audience, expiry and nonce checked). Return addresses must be on this site. `/auth/sign-in` lists the providers; `requireUser(ctx)` protects pages; `permission: signedIn` protects actions; sign-out is a POST.
- **Host checking:** the Node adapter refuses requests for host names it does not serve, which stops DNS rebinding against a local dev server.

The in-memory session store is for development and single servers; production needs a shared store, which comes with the data layer.

Also: an OpenAPI 3.1 description of the actions (`@pexis/openapi`); extension points for custom field kinds (`defineFieldKind`), check rules (`api.rule`) and admin pages (`api.adminPanel`); and opt-in cross-document View Transitions and Speculation Rules (`navigation: { viewTransitions, prefetch }`).

Decorators, done: see `examples/decorators`, a site written entirely as decorated classes, built and checked by the CLI.

Adapters, done: `pexis build --target node|bun|cloudflare`. The Cloudflare target bundles one Worker file and prints the Wrangler settings (`nodejs_compat` is required); `cloudflare()` exposes bindings as `ctx.cloudflare`. The Bun adapter checks hosts like the Node one. Neither has run on its real runtime yet: they are tested against stand-ins, and the Worker bundle was exercised by calling its `fetch` the way Workers do.

Data layer, done (`@pexis/data`, `@pexis/data/node`):

```ts
const db = sqlite({ file: 'data.sqlite' });
createApp({ plugins: [data({ db, migrations }), sessions({ store: sessionStore(db) })] });
// in a page or action:
const dish = await ctx.db.get(sql`SELECT * FROM dishes WHERE slug = ${slug}`);
```

Every value in a `sql` query is a bound parameter; table names go through `sql.id()`. Migrations run once each, atomically. Transactions on Node's single connection are isolated per request, so one request's rollback never discards another's writes. Sessions persist across restarts. `db.batch([...])` runs writes atomically on every driver. D1 has no transactions that wait on other work, so there `db.transaction()` explains that and points to `db.batch()`; migrations on D1 run as one atomic batch each.

The database is configuration. `connect(url)` picks the driver from the URL and loads only that one, so an app installs just the client it uses:

```ts
import { connect } from '@pexis/data/connect';
const db = await connect(process.env.DATABASE_URL);
```

| `DATABASE_URL` | Database | Install |
|---|---|---|
| `file:data.db`, `data.sqlite` or `:memory:` | SQLite built into Node or Bun | nothing |
| `postgres://…` | PostgreSQL: RDS, Aurora, Supabase, Neon, Railway, or Workers through Hyperdrive | `pg` |
| `mysql://…` | MySQL or MariaDB | `mysql2` |
| `libsql://…` | Turso (token in `DATABASE_AUTH_TOKEN`) | `@libsql/client` |

Cloudflare D1 is a Worker binding, not a URL: use `d1(() => env.DB)` from `@pexis/data/d1`. Each driver can also be imported directly (`@pexis/data/postgres`, `/mysql`, `/libsql`, `/node`, `/bun`). Queries are written once: placeholders (`?` or `$1`) and identifier quotes (`"name"` or `` `name` ``) are written out for each database, and the session and rate-limit stores use each database's own upsert. Migrations are plain SQL you write for your database. MySQL commits schema changes as it runs them, so a failing migration there can leave earlier statements applied.

The same conformance suite runs on every driver. SQLite and libSQL always run; to include real Postgres and MySQL servers, set `PEXIS_TEST_POSTGRES_URL` and `PEXIS_TEST_MYSQL_URL` before `npm test`.

Translations, done (`@pexis/i18n`): `/menu` in the default language and `/fr/menu` in French, with no language redirects; `<html lang>` per request; `hreflang` alternates with `x-default` on every page; every language in the sitemap and in Markdown; `t('key', { name, count })` with ICU-style plurals using each language's rules; `formatNumber`, `formatCurrency`, `formatDate`; and `<LanguageLinks />`. A new `seo/hreflang` check keeps alternates valid. Model-assisted translation of missing messages is next.

Components, done (`@pexis/components`): each one is the browser's own element. `<Dialog>` is a native modal `<dialog>` opened by invoker commands (`commandfor`), so it traps focus, closes on Escape and makes the page behind it inert with no script. `<Menu>` and `<Popover>` use the `popover` attribute. `<Accordion>` is exclusive `<details name>`, so search engines and agents read every answer. `<Tabs>` are links to real URLs. `<Notice>` uses `role="status"` or `role="alert"`. `<Image>` requires alt text, width and height, and lazy-loads. `theme()` sets colours and radius once as CSS custom properties. Each component brings only its own CSS, on the pages that use it.

```tsx
import { Dialog, inputs } from '@pexis/components';

<Dialog title="Allergen information" trigger="Allergens"><p>The tart contains almonds.</p></Dialog>

input: {
  time: inputs.time({ label: 'Time' }),
  seating: inputs.radio({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] }),
  tip: inputs.amount({ label: 'Tip', currency: 'USD', optional: true }),
}
```

The input kinds are built on `defineFieldKind`, and each has a parity test: the form a person sees and the tool an agent reads describe the same input, and the server checks it again. Field kinds that are groups (radio buttons) render as a `<fieldset>` with a `<legend>`. There is no password input: the actions spec forbids agents from filling one; use sign-in through `@pexis/auth`. Markdown views now include the content of closed dialogs, as they already did for closed `<details>`.

Model-assisted translation, done (`@pexis/ai` and `pexis translate`): which model to use is configuration, never code. Set `PEXIS_AI_PROVIDER` and `PEXIS_AI_MODEL` (and `PEXIS_AI_BASE_URL` for an OpenAI-compatible server such as Ollama); API keys stay in each provider's own environment variable. With nothing set, there is no AI: `pexis translate` lists the missing messages and the site falls back to the default language. With a model set, it sends only the missing messages, checks every reply (same placeholders and plural variables, plausible length, no control or text-direction characters), writes what passes to `messages/<lang>.review.json` for a person to check, and reports the tokens used. It never edits the catalogs the site serves.

```bash
PEXIS_AI_PROVIDER=anthropic PEXIS_AI_MODEL=claude-opus-5-5 npx pexis translate --from en
```

Two providers are built into `@pexis/ai`, each on its vendor's official SDK, which is an optional peer dependency: `anthropic` (Claude; install `@anthropic-ai/sdk`; reads `ANTHROPIC_API_KEY` or an `ant auth login` profile) and `openai` (install `openai`; also any server that speaks its chat format through `PEXIS_AI_BASE_URL`: Ollama, Groq, Mistral, OpenRouter, vLLM). `loadModel(configFromEnv(process.env))` imports only the configured provider; a missing SDK is an error that names the package to install. Anyone can add another with `defineProvider()`.

Rate limiting, on by default: each client address can call actions 60 times a minute, then gets `429 Too Many Requests` with `Retry-After` (a page for people, JSON for agents). Change it with `security: { rateLimit: { actions: { limit, windowSeconds } } }`, share counts across servers with `store: rateLimitStore(db)` from `@pexis/data` (any driver, including D1), or turn it off with `false`. IPv6 clients are counted by their /64, since one client can rotate addresses inside it. The admin locks an address out for 15 minutes after 10 wrong passwords, and refuses a locked-out address before looking at the password, so the reply never shows whether a guess was right.

The client address comes from the adapter, never from a header the app reads: the socket on Node and Bun, `CF-Connecting-IP` on Cloudflare. Behind a load balancer, tell the adapter how many proxies append to `X-Forwarded-For` (`serve(app, { trustedProxies: 1 })`, or `PEXIS_TRUSTED_PROXIES=1` for `pexis build` output); only that many entries from the right are trusted, because anything further left can be forged.

`pexis` is now the one package apps install: `pexis` for the core, `pexis/plugins` for the default plugins (`markdown`, `siteFiles`, `openapi`, `sessions`, `devtools`), `pexis/node` for the server, and `"jsxImportSource": "pexis"`. `pexis new` uses it, and the CLI follows it for JSX and the server. The admin, data, translations, components and AI packages stay opt-in under `@pexis/*`. The dev toolbar moved to its own package, `@pexis/devtools`.

MCP, done (`@pexis/mcp`): the same actions as Model Context Protocol tools, for desktop assistants and agent frameworks.

```tsx
import { mcp } from '@pexis/mcp';
createApp({ actions, plugins: [mcp({ name: 'Aster' })] });
// MCP clients connect to https://your.site/pexis/mcp
```

- **One registry.** The tools are the actions agents already see at `/pexis/actions.json`. A tool call is sent to the action's own endpoint as the caller, with their cookies, so permission checks, validation, the rate limit and the admin's activity log treat it exactly like a form.
- **Current and older clients.** Protocol 2026-07-28, which is stateless, and the `initialize`-era versions 2025-03-26 to 2025-11-25, on one endpoint. Replies are plain JSON; there are no sessions and no event stream, so it runs on every host, Cloudflare Workers included.
- **Approval stays with people.** Actions with `confirm`, and every irreversible action, are offered only when `@pexis/approvals` is installed: the call returns a link, and the person approves the exact values on the site. Without it they are left out, because the server cannot know that a client asked the user.
- **Safe by default.** Cross-site browser posts are refused by the CSRF check (MCP's required Origin validation), bodies are limited to 1 MB, batches are refused, and input values are never logged.

Sign-in for MCP clients (OAuth, as the MCP authorization spec describes) is not built yet: a client without the site's cookies can call only public actions.

The demo has a menu search (`find_dishes`, a read action) on `/menu`, which works as a plain GET form, as an agent tool and over MCP. Its booking action needs confirmation, so over MCP it goes through approvals.

Approvals, done (`@pexis/approvals`): an agent outside the person's browser, such as an MCP client, asks for an action that needs approval, and the person approves the exact values on a page of your site.

```tsx
import { approvals } from '@pexis/approvals';
import { approvalStore } from '@pexis/data';
createApp({ actions, plugins: [mcp(), approvals({ store: approvalStore(db) })] });
```

1. The agent posts `{ "action": "book_table", "input": { ... } }` to `/pexis/approvals` (MCP clients just call the tool). The values are checked against the action's fields first, and the agent gets back a link. Nothing has run.
2. The person opens the link and sees the action, every value and when the request expires, then presses Approve or Decline. The page works without JavaScript.
3. Approve sends the values to the action's own endpoint as the person, with their cookies, so the permission check, validation, rate limit and activity log are a form's. The page then shows the action's reply. An agent can read the outcome by fetching the link with `Accept: application/json`.

- **Only actions that need approval.** Others are called directly, and people-only actions are refused.
- **The link is the key.** 256 random bits, stored only as a hash, kept out of `Referer` headers and caches, good for one decision, expiring after an hour (`expiresInMinutes`). The values are deleted once the request is decided or expires.
- **Bound to the account that asked.** If the agent asked while signed in, only that person can approve. If the action needs a permission, the person approving needs it.
- **Decided in a browser.** A decision must come from a button press on the page; the browser's Fetch Metadata headers say so, and scripts or agents posting to the link are refused. A program that forges those headers while holding the person's credentials is not stopped by this, so keep re-authentication for actions where that matters.
- **The admin shows a log** of requests (action, status, when), never the values. It stays read-only.
- **Stores:** memory by default, for one server; `approvalStore(db)` from `@pexis/data` when several servers or Cloudflare Workers share the work.

The model layer, done (`@pexis/models`): structured first, model last, as one call.

```tsx
import { configFromEnv, loadModel } from '@pexis/ai';
import { models, text } from '@pexis/models';

const model = await loadModel(configFromEnv(process.env)); // null when nothing is configured
createApp({ plugins: [models({ large: model, tokensPerDay: 200_000 })] });

// In a page's load or an action's run:
const summary = await ctx.ai.answer({
  task: 'review-summary',
  rule: () => (reviews.length === 0 ? 'No reviews yet.' : undefined),
  ask: {
    system: 'Summarise restaurant reviews in one plain sentence.',
    prompt: 'Summarise what these guests say.',
    untrusted: reviews.map((r) => r.text),
    parse: text({ max: 240 }),
  },
  fallback: () => `${reviews.length} guests have left a review.`,
});
// summary.value, and summary.source: "rule", "cache", "model" or "fallback"
```

- **Cheapest answer first.** The rule answers if it can. Then the small model (`small`), then the large one (`large`) if the small one's reply was rejected or cut off, then the fallback. The fallback is required, so every feature works with no model, with the budget spent or with the provider down.
- **Replies are untrusted.** Each goes through `parse`; `text({ max })` rejects empty or overlong replies and hidden control or text-reordering characters, `choice([...])` accepts only the given words. Render model text inside `<Untrusted>`, as the demo does.
- **User content stays data.** `untrusted` items are sent between tags with a random name the content cannot guess, so it cannot close the tag, and the model is told never to follow them. The model gets no tools, so it cannot act or send anything anywhere.
- **Cost.** `tokensPerDay` caps spend across all calls (checked before each call); identical questions within 10 minutes reuse the reply.
- **Spend you can see.** Every call is recorded with its task, model, outcome and tokens, never its prompt or reply. The admin's AI page shows today's tokens against the budget, answers by task and source, and the latest calls; in development, each page's AI use is in its `Server-Timing` header and in the dev toolbar. `usageStore(db)` from `@pexis/data` shares the budget and the records across servers.

The demo's home page summarises its guest reviews this way, including the review that tries to give AI assistants orders. With no model configured it says how many reviews there are.

Reload on save, done: with `pexis dev` (or `npm run dev` for the demo), saving a file rebuilds the app, restarts the server and reloads every open page. The dev toolbar plugin streams the name of each server run over Server-Sent Events (`/pexis/dev/reload`); a page that sees a new name reloads, and the browser keeps its scroll position. It works with JavaScript-free pages too, since only the dev script listens, and is off in production with the rest of the toolbar. Pages reload rather than patch in place: Pexis renders on the server, so a full reload is the one way to be sure the page matches the new code.

Later:

- Approvals by the site's own staff in the admin, such as a moderation queue (needs the admin to accept writes, with its own design).
- Sign-in for MCP clients (OAuth, as the MCP authorization spec describes).
- Generate once, store: stable model output (summaries, image descriptions) made at publish time and reused, rather than per request.
- Token spend as OpenTelemetry output, beside the admin and toolbar.
- Search by meaning, with its index in the same database.
- Live pages updated by HTML pushed from the server.
- Rolling back agent writes.
- Streaming page rendering, as a per-page opt-in.

## Open items

- npm: the organization `pexis` exists (created 1 December 2026). A placeholder package named `pexis` is not published yet, so the unscoped name is not reserved.
- GitHub: the organization `pexis-dev` exists, owned by Intelligant AI. The code is at github.com/pexis-dev/pexis.
- Attribute prefix: the draft uses `px-`, with `data-px-` accepted. Not final.
- Trademark clearance by a lawyer. Only US records for the exact spelling were searched (none found, 1 December 2026).
- The GitHub username `pexis`, and the domains `pexis.com`, `.ai`, `.org` and `.app`, are held by others. `pexis.dev` and `pexis.io` were unregistered on 1 December 2026.
- The name is taken from an ancient Greek word for fastening together or construction. That meaning should be confirmed by someone who reads Greek.
- Hosting target for the reference deployment.
- The paid split above.

## Background

- Logo files: `logos/pexis-logo-sheet.svg`, `logos/pexis-mark.svg`, `logos/pexis-favicon.svg`
- The market and standards research behind these decisions is kept privately by Intelligant AI.

## License

Code: MIT. Spec text: CC BY 4.0. See `LICENSE`.
