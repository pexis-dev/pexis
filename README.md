# Pexis

An open-source web framework and markup convention that makes a site usable by people and by AI agents from one definition. Built by Intelligant AI.

Status: first milestone built (1 December 2026). Nothing is published yet. This file records the decisions made so far.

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

## Parts

This repository is open source, TypeScript, with npm workspaces. It is meant for the public GitHub organization `pexis-dev`:

- `packages/spec`: the attribute spec (`actions.md`) and its conformance tests
- `packages/client`: the browser library that reads the attributes
- `packages/core`: `createApp`, pages, layouts, routing with parameters, actions, fields, request context (`getContext()`), the document shell with automatic head tags, CSRF protection, the plugin API, and the server-only JSX runtime
- `packages/markdown`: plugin serving a Markdown version of every indexed page
- `packages/site-files`: plugin serving robots.txt (with AI-use preferences) and a sitemap built from the app's pages
- `packages/node`: Node adapter (`serve(app)`)
- `packages/checks`: the build checks and their published ruleset (`RULES.md`), with a command-line runner
- `packages/admin`: the admin plugin (checks, actions, recent activity) and the development toolbar plugin
- `packages/cli`: the `pexis` command (`new`, `dev`, `build`, `check`, `routes`) and file-based routing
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

## Open source and paid

Proposed split, not yet decided:

- **Free and open:** the spec, the framework, the admin, and all build-time checks and rules.
- **Paid, hosted by Intelligant AI:** monitoring over time. How AI crawlers and agents actually visit the site, regressions and alerts, history, and multi-site and team views.

## Hosting

Default: host-neutral. The server is a standard web request-and-response handler that runs on Node, Bun and Cloudflare Workers. The docs site can be static. Anything with form submissions, the agent endpoint, live pages or the admin needs a running server. The in-process data layer needs a host with a persistent disk or an equivalent.

Site: `pexis.intelligant.ai` for now.

## Milestones

First milestone, done: workspace scaffold, the actions draft (`packages/spec/actions.md`), the browser library, the server registry, and a demo where one form works for a person and an agent. A parity test renders every field kind on the server, reads it back with the browser library, and requires identical tool descriptions.

Second milestone, done: the build checks. 28 rules across search, answer engines, generative engines, agents and accessibility, graded by evidence, with per-project overrides. `npm run check` fails on errors.

Third milestone, done: Markdown views. Every GET page route automatically gets a Markdown version, converted from its own rendered HTML:

- served at `/path.md` (`/` becomes `/index.md`), and at the page's own URL when a client prefers `text/markdown`;
- advertised on the HTML page with a `<link rel="alternate">` element and a `Link` header;
- marked with the HTML page as canonical, so search engines do not index it twice;
- forms marked as Pexis actions become a short description with the endpoint, not a list of inputs.

A parity check compares each page with its Markdown version. The demo passes every check with no errors or warnings. Turn the feature off with `createHandler({ markdown: false })`.

Fourth milestone, done: the dev toolbar and the admin.

- **Dev toolbar** (`withDevToolbar` from `@pexis/admin/dev`): in development, every HTML page gets a small panel. It re-fetches the page's server HTML, runs the same page checks as the build in the browser, and lists the page's agent actions, with links to the Markdown version and the admin. Off when `NODE_ENV=production`.
- **Admin** (`createAdmin` from `@pexis/admin`, at `/pexis/admin`): server-rendered, no JavaScript, behind a password (HTTP Basic; serve over HTTPS outside local development). Pages:
  - Checks: runs the site checks on demand.
  - Actions: every action with its risk, approval rule and who may call it, and its inputs.
  - Activity: recent action calls in memory, with field names only, never values.
  - Overview: flags write actions that have no permission check and are not declared `public: true`.
- The admin is read-only for now. Approvals, model providers and token spend come with the model layer.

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
- **CLI:** `pexis new` (a starter that passes every check), `pexis dev` (rebuild and restart on save, new page files become routes), `pexis build` (production bundle, dev toolbar off), `pexis check`, and file-based routing from `pages/` into a generated, readable `pages.gen.ts`.
- **Security defaults:** a strict Content Security Policy with a per-request nonce added automatically to every `<script>` and `<style>`; `nosniff`, referrer policy, framing protection and HSTS; a 1 MB request body limit; only URL-encoded and JSON bodies accepted; CSRF protection; `javascript:` URLs blocked in JSX; `redirect()` refuses other sites unless allowed; parsed JSON can never pass as trusted HTML. `npm audit`: no known vulnerabilities.

Prompt-injection defences, done: `<Untrusted>` marks user and third-party content; Markdown views fence it as plain text and drop hidden content; the browser library ignores action forms inside it; and four checks catch hidden instructions to AI, planted action forms, tools that differ from the server's, and unmarked instruction-like text. See "Prompt injection" in `ARCHITECTURE.md`.

Also: a CORS allowlist for the API (off by default; `"*"` is read-only), and people-only controls: `<HumanOnly>` keeps content out of agent views, and `agents: false` keeps an action from being offered to agents.

Next: the OpenAPI plugin, the field-kind and check-rule APIs, decorators, the Bun and Cloudflare adapters, then sessions with SSO and social sign-in, the data layer, translations, and a library of inputs and common components.

Later:

- An MCP endpoint generated from the registry.
- Approvals: staging agent writes for a person to approve in the admin.
- The model layer (structured first, model last) with token spend in the toolbar and admin.
- Trust annotations for untrusted regions of a page.
- The in-process data layer.

## Open items

- npm: the organization `pexis` exists (created 1 December 2026). A placeholder package named `pexis` is not published yet, so the unscoped name is not reserved.
- GitHub: the organization `pexis-dev` exists, owned by Intelligant AI. No repository pushed yet.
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
