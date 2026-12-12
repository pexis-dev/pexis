# Working on Pexis

Instructions for coding agents and people working in this repository. The guide for people building apps with Pexis is `packages/core/AGENTS.md`, which ships in the `@pexis/core` package and is tested by `packages/core/test/guide.test.tsx`; a change to the public API updates it in the same change, along with the doc comments on every public export and member and the package's generated `api.json` (`npm run build` writes it; see `scripts/api-json.md`), the package's `README.md` (what npm shows; `packages/core/test/readmes.test.ts` checks every name its examples import) and, for the core, `packages/core/API.md` (a test checks it names every export and nothing else). Mark an API still being designed `@experimental` in its doc comment and in API.md. Read `README.md` first, and `STANDARDS.md` before adding anything the platform might already do: it holds what Pexis is and every design decision made so far. `ARCHITECTURE.md` is the approved target design (packages, API, plugins, decisions); new work moves the code toward it, milestone by milestone. This file is how to work here.

## Current state

Built: see `ARCHITECTURE.md`, "Progress", and `CHANGELOG.md` for the history. The admin's pages must stay read-only, script-free and behind its password. Staff changes are `staffAction()`s on the site's own pages, made by staff signed in one by one and recorded in the audit log without values (ARCHITECTURE decision 12); approvals also happen on the site's own pages. Never log action input values anywhere; field names only. The ruleset the checks enforce is `packages/checks/RULES.md`; a rule change updates that file in the same change, and an emerging practice is never an error by default. Public repository: github.com/pexis-dev/pexis, default branch `main`. Whoever adds a command adds it to the commands section in the same change.

The docs site and the paid hosted app do not belong in this repository. They live in Intelligant AI's private repositories.

## Rules that do not bend

These come from the design. A change that breaks one is wrong even if it works.

1. **HTML first.** The server sends HTML. Every page and form must work with JavaScript turned off unless the feature is impossible without it.
2. **No hook-like primitive.** Do not add `useX` functions, a client state library, or anything that ties logic to a render cycle. Server state stays on the server. Local state is plain importable values.
3. **One capability registry.** Every action is declared once, with a name, typed input and output, a permission check and a risk level. Never add a second path that performs an action without going through it.
4. **Structured first, model last.** If data or a rule can answer, no model is called. Any model call must have a non-AI fallback and must report its token use.
5. **Model output is untrusted.** It renders only through registered components or as escaped text. It never reaches a URL, a script, a style or an HTML sink directly.
6. **Authorization is declared, not scattered.** Permission checks live on the capability. Do not put them only in a page or a handler.
7. **The checks are the product.** Never loosen, skip or special-case a build check to make a build pass. Fix the page, or change the rule openly with a reason.
8. **Small API, one way to do each thing.** Do not add a second way to do something that already has one. Do not add options nobody asked for.

## Defaults

Chosen so work can start. Change them only by agreement, and update this file when you do.

- TypeScript 7 in strict mode, ES modules only, erasable syntax only (no enums or namespaces), so Node can run `.ts` files directly.
- npm workspaces. Packages live in `packages/` (`core`, `client`, `spec`, `checks`, `markdown`, `site-files`, `node`, `admin`, and the others listed in `README.md`), with `examples/` beside them.
- Markup is TSX on Pexis's own JSX runtime (`jsxImportSource: "@pexis/core"`). No React. Components are plain functions; never add hooks or client state.
- New capabilities go in plugins built on the public plugin API (`definePlugin`), never as special cases in `createApp`. What belongs in the core instead, and what plugin routes may change, is in ARCHITECTURE.md, "Rules that keep it modular".
- Vitest for tests, with happy-dom for tests that need a DOM. Behavior only a real browser shows (native validation such as an empty required radio group, dialogs, invoker commands, Fetch Metadata, the CSP) goes in `browser-tests/`, run by Playwright on Chromium, Firefox and WebKit. Each browser test is its own client address (see `browser-tests/fixtures.ts`), so rate limits apply per test.
- Source imports use `.js` extensions; `tsc -b` builds each package to `dist/`.
- The parity test in `packages/spec/test/` must keep passing: a form rendered by the server and read back by the client must produce the same tool description. Any new field kind needs a parity case.
- The server core uses only web-standard APIs (`Request`, `Response`, `fetch`, streams), so it runs on Node, Bun and Cloudflare Workers. Host-specific code goes in an adapter, never in the core.
- The browser library has no runtime dependencies.
- The attribute prefix is `px-*`, with `data-px-*` accepted as an equivalent for strict HTML validators (decided 2 December 2026).
- No new dependency without asking first. Say what it is for and what it costs in size.
- Databases are configuration too. `connect(url)` from `@pexis/data/connect` picks the driver from the URL (`postgres://`, `mysql://`, `libsql://`, `file:`), and an app installs only that database's client; the clients are optional peer dependencies of `@pexis/data`. SQLite built into Node and Bun needs nothing installed and stays the default. Drivers stay thin: no ORM, no query builder beyond `sql`.
- Models are configuration, never code. A feature that can use a model gets it from `@pexis/ai` (`loadModel(configFromEnv(env))`), works without one, and reports token use. Vendor SDKs are optional peer dependencies, loaded only for the configured provider.
- No wrapper packages. A package must add real logic. Code specific to one vendor or client library lives inside the package that does the work (`@pexis/ai/anthropic`, `@pexis/data/postgres`), with the vendor's library as an optional peer dependency that the app installs only when its configuration names it.

## Not decided yet: ask before building on these

- **The paid split** described in `README.md`.

## How to work

- **Stay inside the milestone.** Build what the current milestone lists. Note other ideas in your summary; do not build them.
- **Small changes.** One concern per change. If a change touches the spec, the client and the server, say why in one line.
- **Tests with the change.** New behavior comes with a test. A spec change comes with a conformance test. A bug fix comes with a test that fails without the fix.
- **Run it before you say it works.** Type-check, test and, for anything visible, load the page. Report what you ran and what you could not run.
- **Accessibility is part of done.** Every control has a label, every image has alt text, headings are in order, and everything works from the keyboard. This applies to docs and examples too.
- **Explain the why in code comments, not the what.** No comments that restate the code.
- **Docs in plain language.** Sentence-case headings. Write for someone who knows HTML and not much else.
- **American English spelling** everywhere: code, comments, docs, messages and tests (color, behavior, organization, canceled, labeled, gray, summarize). Leave fixed names as they are: HTML and ARIA attributes (`aria-labelledby`), protocol names (MCP's `notifications/cancelled`) and quoted text.

## Keeping sessions cheap

- Read `README.md` and this file. If `research_notes/` and `reports/` exist locally (they are not in the repository), read them only when the task needs a specific fact from them. They are large.
- Do not start broad web research or multi-agent runs unless asked.
- Prefer one targeted lookup to a sweep.

## Which model and effort to use

For the person starting a session:

| Work | Model | Effort |
|---|---|---|
| Scaffolding, implementing packages, writing tests | Opus | High |
| The attribute spec, the registry API, the trust and security model, and reviews of those | Fable | High |
| A hard bug, or a decision that is expensive to reverse | Fable | Extra |
| Renames, formatting, small doc edits | Sonnet | Medium |

Start a fresh session for each milestone step. Long sessions cost more per message.

## Security rules

- Never weaken the defaults to make something work: the Content Security Policy, CSRF protection, body limits, escaping, `javascript:` URL blocking, same-site redirects. Fix the code instead, or make an exception explicit and narrow.
- Inline `<script>` and `<style>` written outside JSX must carry `nonce={ctx.nonce}`.
- Never use `alert()`, `confirm()` or `prompt()`; use an in-page `<dialog>`.
- Render anything written by users or third parties (reviews, comments, posts, feeds) inside `<Untrusted>`. Never put user content in an action's title or description.
- Provider secrets and the admin password come from environment variables, never source code. Never log tokens, codes or session IDs.
- Never widen CORS to make something work: name the origins, never combine `"*"` with credentials.
- Never read `X-Forwarded-For` or similar headers to identify a client. Use `ctx.clientAddress`, which the adapter sets, and configure `trustedProxies` there.
- Do not rely on `<HumanOnly>` or `agents: false` for security; browser agents act as the user. Protect sensitive actions on the server.
- Run `npm audit` after adding or updating a dependency.

## Do not

- Publish packages, register names or domains, or create accounts. The owner does those, through the release workflow (RELEASING.md).
- Commit or push unless asked. Never commit secrets or `.env` files.
- Edit or delete anything in `logos/`, `reports/` or `research_notes/` unless asked.
- Add analytics, tracking or any call to an outside service without asking.

## Commands

Run from the repository root. Needs Node 24 or later.

| Command | What it does |
|---|---|
| `npm install` | Installs dev tools and links the workspace packages |
| `npm run build` | Builds every package to `dist/`, then writes `api.json` for the documented packages |
| `node scripts/api-json.mjs --report [--list]` | How many exports and members in each package still have no doc comment (`--list` names them) |
| `npm run typecheck` | Type-checks the packages, the tests and the examples |
| `npm test` | Builds, then runs all tests once |
| `npm run check` | Runs the search, answer-engine, agent and accessibility checks on the demo; exits 1 on any error |
| `npm run demo` | Builds, runs the checks, then serves the demo at http://localhost:3000 with the dev toolbar; the admin is at /pexis/admin and the password is printed at startup. `PORT` and `SITE_ORIGIN` change the port and public origin |
| `npm run test:browsers` | After `npm run build`: the browser tests in `browser-tests/` on Chromium, Firefox and WebKit, against the demo (first time: `npx playwright install chromium firefox webkit`). CI runs them |
| `npm run test:screen-readers` | After `npm run build`: what a screen-reader user hears when a form updates in place, with real VoiceOver (macOS) or NVDA (Windows) through Guidepup. CI runs it on GitHub's macOS and Windows runners. Locally it needs `npx @guidepup/setup setup` once, speaks aloud and takes over the keyboard |
| `npm run test:safari` | macOS only, after `npm run build`: the same checks in real Safari through `safaridriver` (once: Safari > Settings > Advanced > Show features for web developers, then Develop > Allow Remote Automation) |
| `npm run release:check` | After `npm run build`: every package could be published (fields, versions, files in the tarball); see RELEASING.md |
| `npm run perf` | After `npm run build`: renders each demo page and a large synthetic page, and compares bytes and render time with `scripts/perf-baseline.json`; exits 1 on a large regression. `node scripts/perf.mjs --update` writes a new baseline, committed with a reason; its ratios are CI's, so replace this machine's with the median of CI's recent runs (CI runs it) |
| `node scripts/mcp-sign-in-trial.mjs` | After `npm run build`: a local site at http://localhost:3995/pexis/mcp whose MCP tools need sign-in, with a one-click test user, for trying a real MCP client's OAuth sign-in. Logs each request's path, never values |
| `node scripts/smoke.mjs <url> [--database]` | Checks a deployed copy of `examples/deploy-trial` from outside: pages, security headers, static files, Markdown, the CSRF check, MCP, live regions, streaming and, with `--database`, that saved data is read back. Exits 1 on any failure. How to deploy the trial: `examples/deploy-trial/README.md` |
| `npm run install-test` | Packs every package, creates an app outside the repository from the tarballs, and checks it type-checks, passes `pexis check`, builds and serves (CI runs it) |
| `npm run gen` | Writes `pexis.gen.ts` for the example apps (run by `typecheck` and `test`; the file is never committed) |
| `npm run dev` | Serves the demo for development: rebuilds on every save, restarts the server, and reloads open pages. One admin password for the session, printed at startup |

The `pexis` command (from `@pexis/cli`), run inside an app folder such as `examples/starter`:

| Command | What it does |
|---|---|
| `npx pexis dev [--port 3000]` | Builds, runs, and rebuilds and restarts on every save, and open pages reload; new files in `pages/`, `actions/` and `controllers/` are picked up |
| `npx pexis build [--minify]` | Production bundle in `.pexis/build`; run with `NODE_ENV=production node .pexis/build/server.js` |
| `npx pexis check [--json] [--browser]` | Builds, then runs every check on every page; exits 1 on errors. `--browser` also loads each page in Playwright's Chromium (installed by the app) for Core Web Vitals, contrast, and pages wider than a phone's screen |
| `npx pexis routes` | Lists the pages and actions found in `pages/`, `actions/` and `controllers/`, and writes `pexis.gen.ts` |
| `npx pexis ci [--platform github\|gitlab\|bitbucket\|azure\|circleci\|jenkins\|travis]` | Asks which CI service the app uses (offering one already set up) and writes its workflow: install from the lockfile, type-check, test, `pexis check`, build and audit, plus Dependabot on GitHub. Running it again replaces only the steps between its marker lines; a file it did not write is replaced only after asking, kept as `.bak` |
| `npx pexis infra [--target docker\|cloudflare\|aws-ec2\|aws-lambda\|cloud-run\|azure-container-apps] [--tool terraform\|cdk\|pulumi\|cloudformation\|sam\|bicep\|wrangler\|docker]` | Asks where the app runs and which IaC tool the team uses, then writes a Dockerfile (or `wrangler.toml`) and the infrastructure around it, with least-privilege roles, IMDSv2, encrypted disks, image scanning and secrets kept out of files, and for an app with `@pexis/jobs` a schedule that wakes it every minute on Lambda and Workers; offers to add the tool's packages as dev dependencies and prints the deploy steps. Same marker lines as `pexis ci` |
| `npx pexis translate --from en [--dir messages]` | Fills missing messages in each `messages/<lang>.json` with the model named by `PEXIS_AI_PROVIDER` and `PEXIS_AI_MODEL`, into `<lang>.review.json` files for a person to check. Without a model, lists what is missing. Reports token use |
| `node packages/cli/dist/cli.js new <folder> [--agent claude\|gemini\|none] [--no-install]` | Creates a starter app with an AGENTS.md for coding agents; asks which assistant you use and adds its bridge file (CLAUDE.md, or Gemini CLI settings) only if it needs one; installs it with the package manager that ran it and offers to start it (`--no-install` skips both) |

To check another app: `node packages/checks/dist/cli.js path/to/app.js [--json]`, where the module default-exports an app from `createApp()`.

No linter is set up yet.
