# Pexis architecture

Status: **approved design; milestones 1 to 5 built** (2 December 2026). The open decisions were settled on 1 December 2026 (see Decisions at the end). "Progress" below records what is built and where the code differs from the original design.

This document sets out how Pexis is put together: the packages, the public API, how a request flows through it, and how people extend it. It is the plan for making the framework solid before adding MCP, approvals or models.

## Goals

1. **One definition, every audience.** A page or action is declared once. People get accessible HTML, agents get tools, search engines get correct head tags and structured data, AI readers get Markdown.
2. **Correct by construction.** The build checks should pass because the framework produced the right output, not because the author remembered every tag.
3. **Small, stable, boring API.** One way to do each thing, close to HTML and plain functions, so people and coding agents both get it right first time.
4. **Modular without fragmenting.** Every capability is its own package with one public plugin API, but most people install one package and get a working, version-matched set.
5. **Web standards underneath.** The core uses only `Request`, `Response`, `URL`, `fetch` and streams, so it runs on Node, Bun and Cloudflare Workers.

## Progress (1 December 2026)

Built: `@pexis/core` (app, pages, layouts, routing, context, document shell, JSX runtime, CSRF, plugin API), `@pexis/markdown`, `@pexis/site-files`, `@pexis/node`, and the admin and dev toolbar as plugins (still in one package, `@pexis/admin`; `@pexis/devtools` is not split out yet).

Differences from the design below, decided while building:

- Plugins add context fields by extending `Context` directly (`declare module '@pexis/core' { interface Context { db: Database } }`), not a separate `Locals` type. One object, no spreading.
- `getContext()` works without the adapter: the core finds `AsyncLocalStorage` through `process.getBuiltinModule`, so the checks command and tests get it too.
- `api.hasPlugin(name)` was added to the plugin API, so plugins can adapt to each other without importing each other.

Also built since: component styles (`css`, `globalCss`, per-page CSS), performance budgets in the checks, the CLI (`new`, `dev`, `build`, `check`, `routes`, file-based routing with esbuild), and the security defaults (strict CSP with automatic nonces, security headers, body limits, `javascript:` URL blocking, same-site `redirect()`).

Also built: `@pexis/sessions` and `@pexis/auth` (Google, Microsoft, GitHub, Apple, generic OpenID Connect), `api.trustOrigin()` for providers that post their callback, and DNS-rebinding protection in the Node adapter.

Also built: the OpenAPI plugin; custom field kinds (`defineFieldKind`, values rather than an `api.field` registration); `api.rule` and `api.adminPanel`; `@pexis/decorators` (now `@Controller`, `@Page`, `@Action`, `@Field.*`, found in `controllers/`); opt-in View Transitions and Speculation Rules; and `STANDARDS.md`.

Also built: the Bun and Cloudflare adapters with `pexis build --target`, and `@pexis/data` (Node driver, migrations, isolated transactions, `ctx.db`, persistent sessions, an admin Data page).

Also built: `@pexis/i18n`, with the core hooks it needed: `api.rewrite()` (path rewriting before routing), `api.transformEntries()`, and `ctx.lang`.

Also built: `@pexis/components` (native-HTML components and more input kinds), with one core addition: `FieldKind.group`, so a field kind made of several inputs is named by a fieldset and legend instead of a label.

Also built: `@pexis/ai`, the model factory: a `Model` interface (`generate` returning text, token use and whether the reply was cut off), `defineProvider`, `createModel(config, providers)` returning null when nothing is configured, and `configFromEnv`. Model-assisted translation is `translateMissing` in `@pexis/i18n/translate` and the `pexis translate` command.

Also built: the Anthropic and OpenAI providers inside `@pexis/ai` (`loadModel`, SDKs as optional peers); rate limiting (`security.rateLimit`, `rateLimiter`, `memoryRateStore`, a `RateLimitStore` interface for shared counts) with `ctx.clientAddress` supplied by adapters through `app.fetch(request, { clientAddress })`, and an admin sign-in lockout; the Bun and D1 data drivers with `db.batch()`; `@pexis/devtools`, split out of `@pexis/admin`; and the `@pexis/kit` package (removed after 0.1.0: apps install the core and each plugin's package).

Also built: `rateLimitStore(db)` in `@pexis/data`, so servers sharing a database count rate limits together.

Also built, milestone 5 begun: `@pexis/mcp`. Decided while building:

- **Through the action endpoint, never around it.** A tool call becomes a request to `/actions/<name>` through `api.fetch`, with the caller's cookies, authorization, language and user agent, so permission checks, validation, rate limits and action events are exactly a form's. `api.fetch` gained an optional connection argument so the inner request keeps the caller's client address.
- **Stateless, JSON only.** Protocol 2026-07-28 removed sessions and the event stream, which suits a server that runs anywhere, Workers included. Clients still on the `initialize` versions (2025-03-26 to 2025-11-25) are served from the same endpoint. No sessions, no server-sent events, no requests from the server.
- **Actions that need approval are not offered.** `confirm` actions, and every irreversible one, need the user to approve the exact values. MCP has no way for the server to know a client asked, so these wait for `@pexis/approvals`. MCP annotations are hints a client may ignore; they are not a substitute.
- **Opt-in,** like the other later plugins: an app installs and adds it.

Also built: `@pexis/approvals`, with `approvalStore(db)` in `@pexis/data`. Decided while building:

- **The person the agent acts for approves, on the site, not the site's staff in the admin.** The actions spec asks for the user's approval of the values, and that person is the one who can say "yes, book this". The admin stays read-only and shows a values-free log. Staff approval (moderation queues) is a different feature and waits for an admin that accepts writes.
- **Through the action endpoint, never around it.** Staging only stores values that pass the action's validation; approving sends them to `/actions/<name>` through `api.fetch` with the approver's cookies. The plugin never calls `run`.
- **The link is a bearer secret,** so it is treated like a session ID: 256 random bits, stored as SHA-256, never logged, `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on the page, one decision (a conditional update, so two clicks cannot both win), an expiry, and values deleted once decided.
- **Bound when it can be.** A request staged by a signed-in user can be decided only by that user. A request staged anonymously can be decided by whoever holds the link, which is no more than that person filling in the public form.
- **Decisions need a browser's Fetch Metadata** (`Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: navigate`). This stops agents and scripts that follow the link from approving their own request, by accident or because text they read told them to. It cannot stop a program built to forge headers while holding the person's credentials; that needs credentials the agent does not have (OAuth for MCP clients, later) or re-authentication.
- **MCP offers approval-needing tools only when approvals is installed,** found with `api.hasPlugin('approvals')`, and says in the tool description that a call returns a link.

Also built for 0.1 (2 December 2026): from the core review, `ctx.response` (headers, cookies and status from `load` or `run`, the shape Astro uses; security headers and the content type are protected), `errorPages` for custom 404 and 500 pages in the site layout, 405 with `Allow` (204 for `OPTIONS`), trailing-slash redirects to one address per page, baseline security headers on every response, and `no-store` on action results. Pages get no ETags: each carries a fresh CSP nonce, so its body never repeats. `agentTools()` (`@pexis/client/plugin`) is the opt-in way to load the browser library on every page, for `window.pexis` and WebMCP; it is a separate entry so the browser library keeps no dependencies. Requests have a time limit (`security.timeoutSeconds`, default 30): past it the visitor gets 503 and `ctx.signal` is aborted, so work given the signal stops too. Static files come from a `public/` folder beside the app, served by the Node and Bun adapters (`publicDir`, set by `pexis dev` and `pexis build`) and by Workers static assets on Cloudflare: never HTML, dotfiles, or anything outside the folder through a link; SVG and XML with a sandboxing CSP; ETags and an hour's caching, a year for file names carrying a content hash.

Also built, completing milestone 5: `@pexis/models`, with `usageStore(db)` in `@pexis/data`. Decided while building:

- **One call, `ctx.ai.answer({ task, rule, ask, fallback })`,** rather than a raw `ctx.model`. Rule 4 (structured first, model last, a non-AI fallback, token use reported) is then the shape of the API, not a convention to remember. A required `fallback` is how "works without AI" is enforced.
- **Two rungs of models, `small` then `large`,** each any `Model` from `@pexis/ai`. A reply the question's `parse` rejects, or one cut off, moves up a rung. An in-browser model rung needs the browser and is not part of a server answer.
- **Untrusted content is delimited with a random tag name** and stripped of that name, and the model has no tools that run in the app: the lethal trifecta cannot form, because there is no way to send data out except text the page renders escaped. A question may let the provider search the web (decision 20); its queries go only to the provider, which already sees the prompt.
- **Records hold counts and names only.** The daily budget is a per-UTC-day token total, checked before each call; concurrent calls can overshoot it by the calls already in flight.
- **Per-page use goes out as `Server-Timing`,** a standard header the dev toolbar reads from the page's own navigation entry, so the toolbar never repeats a model call. It is sent only when `NODE_ENV` is not "production".

Also built for 0.2 Teams (2 December 2026): modules (decision 10), `ctx.call` (decision 11), and writes in the admin (decision 12): `staffAction()`, the `staff` and `audit` options of `admin()`, `auditStore(db)` in `@pexis/data`, and an Audit log page. Decided while building:

- **Staff are named in configuration, never in source code:** `admin({ staff: process.env.PEXIS_ADMIN_STAFF })`, a list separated by commas. An entry is a user id (`ctx.user.id`, by default `<provider>:<subject>`), which never passes to another person, or an email address, which counts only when the provider says it is verified (Microsoft's multi-tenant accounts and some OpenID providers let people set any email, so an unverified one names nobody). Unset or empty means nobody. Roles and a staff table in the database wait until someone needs them; the environment is enough to name a few people and needs no admin to edit it.
- **A staff action is `defineAction` with fixed parts,** not a second kind of action: `agents: false`, and a permission check that needs a signed-in staff member, a browser's own form submission (`Sec-Fetch-Site: same-origin`, `Sec-Fetch-Mode: navigate`, as approvals' decisions need), and for `risk: 'irreversible'` a sign-in in the last five minutes (`signedInWithin`). The action's own permission check runs after these. It goes through the action endpoint, so CSRF, validation, rate limits and the activity record are a form's.
- **The audit row is written before the change runs,** with outcome "started", and finished as done, invalid or failed. If the row cannot be written, nothing runs; if the outcome cannot be written after the change, the row stays "started" and still names who did it. Rows hold the staff member's id, the action, the record (from the action's `record(input)`, an id, never personal data), field names and the outcome, never values. `auditStore(db)` never deletes rows: how long to keep them is the site's decision.
- **The admin's own pages stay read-only and script-free behind the shared password.** Staff make changes on the site's pages, signed in as themselves; the admin shows the log and marks staff actions on its Actions page. A write form inside the admin would need its pages to carry both the password and a staff sign-in, for no gain.
- **Staff runtime per app:** the staff list and audit store are found from `ctx.app`, the app's frozen configuration, so two apps in one process never share staff, and a staff action in an app without `admin({ staff, audit })` refuses everyone.

Also built: reload on save. Decided while building:

- **Reload on save is the dev toolbar's job, not the CLI's.** The CLI only restarts the server; the devtools plugin streams a per-run id over Server-Sent Events and pages that see a new id reload. Any way of restarting (`pexis dev`, `node --watch`, the demo's `npm run dev`) gets reloads with no messages between processes. The Node adapter now cancels a response body when the client disconnects, so long-lived streams end with their connection.

## Packages

| Package | Purpose | Depends on |
|---|---|---|
| `@pexis/core` | App, pages, layouts, routing, actions, fields, context, middleware, plugin API, `html` template, JSX runtime, document shell, CSRF protection | Nothing |
| `@pexis/spec` | The attribute spec and conformance tests | Nothing |
| `@pexis/client` | Browser library for agent actions; usable on any site | Nothing |
| `@pexis/checks` | Ruleset, page and site runners, rule API | `client` |
| `@pexis/markdown` | Markdown views (plugin) | `core` |
| `@pexis/site-files` | robots.txt, sitemap (plugin) | `core` |
| `@pexis/sessions` | Signed cookie sessions, `ctx.session` and `ctx.user` (plugin) | `core` |
| `@pexis/data` | Data layer (plugin): SQLite by default; D1, libSQL, Postgres and MySQL drivers, each client an optional peer | `core` |
| `@pexis/admin` | Admin pages and panel API (plugin) | `core`, `checks` |
| `@pexis/devtools` | Development toolbar (plugin) | `core`, `checks`, `client` |
| `@pexis/openapi` | OpenAPI 3.1 description of the actions (plugin) | `core` |
| `@pexis/components` | Common components on native HTML, a theme, and more input kinds | `core` |
| `@pexis/ai` | One model interface; providers chosen by configuration; none configured means no AI | none |
| `@pexis/mail` | Email at `ctx.mail` (plugin): SendGrid, Amazon SES, Resend, Postmark or SMTP chosen by configuration, no vendor SDK; a development outbox | `core` |
| `@pexis/decorators` | Annotation-style classes that compile to pages and actions (opt-in) | `core` |
| `@pexis/node`, `@pexis/bun`, `@pexis/cloudflare` | Hosting adapters | `core` |
| `@pexis/cli` | `pexis new`, `dev`, `build`, `check` | `core`, `checks` |
| `@pexis/mcp` | The actions as Model Context Protocol tools (plugin) | `core` |
| `@pexis/approvals` | Agents stage actions that need approval; the person approves on the site (plugin) | `core` |
| `@pexis/jobs` | Background jobs: retries, schedules, acting for the person who enqueued them (plugin) | `core` |
| `@pexis/webhooks` | Receiving signed webhooks: Stripe, GitHub and Standard Webhooks verifiers, each event once (plugin) | `core` |
| `@pexis/models` | `ctx.ai.answer()`: rules, then models, then a fallback; budget and spend reports (plugin) | `core`, `ai` |

### Rules that keep it modular without fragmenting

1. **The core has no dependencies** and uses only web-standard APIs.
2. **Routing lives in the core.** React kept its router outside the core, so React never knew a site's pages; sitemaps and SEO had to come from meta-frameworks on top. Pexis's sitemap, checks, Markdown and agent tools all depend on knowing every page.
3. **Plugins use only the public plugin API.** No plugin imports another plugin's internals, so any plugin can be replaced, by us or by anyone, through the same API our own plugins use.
4. **One version, released together.** Every package carries the same version number and ships at the same time. There is never a compatibility table.
5. **Every package is useful alone.** A WordPress site can use `@pexis/client` and `@pexis/checks` without the rest.
6. **No bundle package.** An app installs `@pexis/core`, an adapter such as `@pexis/node`, and one package per plugin it uses; `pexis new` writes that list. A package that only re-exported others would add no logic (decided 2 December 2026, when `@pexis/kit` was removed after the 0.1.0 publish).
7. **The admin is always opt-in.** It exposes an interface to the site, so adding it must be a deliberate line in the app, with a password set on purpose. Nothing installs it for an app.
8. **What belongs in the core.** The core holds what every app needs and what must be impossible to bypass: routing, rendering, the action registry with validation and forms, `/pexis/actions.json` (the spec's own format, which the checks compare forms against), and the security defaults. Everything optional, and every other way of presenting the registry (MCP, OpenAPI, Markdown, site files), is a plugin (decided 3 December 2026).
9. **Plugin routes change only the plugin's own state.** A plugin may add protocol endpoints that change what it owns: sign-in and OAuth exchanges, approval decisions, undo. It never changes the app's data itself; app capabilities are actions in the registry, and a plugin that runs one, as MCP does, calls it through the registry (decided 3 December 2026).
10. **Plugins say which paths they answer.** Middleware that answers paths with no page or route behind them declares them (`api.use(fn, { answers })`), so `app.matches()` and mounting inside another server see them.

Note: npm refused the unscoped name `pexis` as too similar to existing packages (2 December 2026). Every Pexis package is scoped.

## The API

Everything an app normally needs comes from `@pexis/core`:

```tsx
import { createApp, definePage, defineAction, defineLayout, field, ActionForm } from '@pexis/core';
```

### App

```tsx
// app.tsx: site-wide settings only. Pages and actions are files, found for you.
import { createApp } from '@pexis/core';
import { devtools } from '@pexis/devtools';
import { markdown } from '@pexis/markdown';
import { siteFiles } from '@pexis/site-files';
import { admin } from '@pexis/admin';
import { actions, pages } from './pexis.gen.js'; // generated from pages/, actions/ and controllers/

export default createApp({
  origin: 'https://aster.example',      // used for canonical URLs, sitemap, checks
  lang: 'en',                           // default <html lang>
  layout: SiteLayout,
  pages,
  actions,
  plugins: [
    markdown(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
    admin({ password: process.env.PEXIS_ADMIN_PASSWORD }),
    devtools(),                          // on unless NODE_ENV=production
  ],
  checks: { overrides: { 'seo/title-length': 'off' } },
});
```

`createApp` returns an `App`:

```ts
interface App {
  fetch(request: Request): Promise<Response>;   // the whole site, as one web-standard handler
  readonly config: AppConfig;
  readonly pages: readonly Page[];
  readonly actions: readonly Action[];
  entries(): Promise<string[]>;                  // every public URL, for the sitemap and checks
}
```

Adapters take an `App`:

```ts
import { serve } from '@pexis/node';
serve(app, { port: 3000 });

// Cloudflare Workers
export default { fetch: app.fetch };
```

### Pages

A page is a path, its head data, optional data loading, and a render function.

```tsx
export const dish = definePage({
  path: '/menu/:dish',                                  // URLPattern pathname syntax
  async load({ params, db }) {
    const item = await db.dishes.get(params.dish);
    return item ?? notFound();
  },
  head: (item) => ({
    title: `${item.name} at Aster`,                     // required
    description: item.summary,                          // required
    structuredData: { '@type': 'MenuItem', name: item.name, offers: { price: item.price } },
  }),
  render: ({ data: item }) => (
    <>
      <h1>{item.name}</h1>
      <p>{item.summary}</p>
    </>
  ),
  // For pages with parameters: every public URL, for the sitemap and the checks.
  entries: async ({ db }) => (await db.dishes.all()).map((d) => ({ dish: d.slug })),
});
```

| Field | Required | Meaning |
|---|---|---|
| `path` | Yes | URLPattern pathname syntax: `/`, `/menu`, `/menu/:dish`, `/docs/*` |
| `head` | Yes | Object or function of the loaded data. `title` and `description` are required by the type |
| `render` | Yes | Returns markup for the page body, inside the layout |
| `load` | No | Async data loading. Return `notFound()` or `redirect(url)` to stop |
| `entries` | When `path` has parameters | Lists the parameter values of every public URL |
| `layout` | No | Overrides the app layout; `null` for none |
| `index` | No | Default `true`. `false` adds `noindex` and leaves the page out of the sitemap and checks |
| `lang` | No | Overrides the app's `lang` |

Head data the framework writes for every page: `<html lang>`, charset, viewport, `<title>`, meta description, canonical URL (from `origin` and the path, unless given), JSON-LD with the schema.org context added, robots meta when `index` is false, and any tags plugins contribute. Pages cannot forget these, so the matching checks pass by construction.

**Pages and actions are files in fixed folders.** Adding one never touches `app.tsx`, so `app.tsx` can belong to whoever owns site settings while teams own their folders (CODEOWNERS can assign `pages/bookings/` and `actions/bookings/` to a team).

| Folder | What each file holds | Found as |
|---|---|---|
| `pages/` | `export default definePage({...})`, without a path | `pages/index.tsx` is `/`, `pages/menu.tsx` or `pages/menu/index.tsx` is `/menu`, `pages/menu/[dish].tsx` is `/menu/:dish`, `pages/docs/[...rest].tsx` is `/docs/*` (one or more segments; `/docs` itself is its own page) |
| `actions/` | `export default defineAction({...})`, one per file, named like the file | `actions/book_table.ts` is the action `book_table`; subfolders only group |
| `controllers/` | `export default` one `@Controller` class (see Decorators) | Its `@Page` and `@Action` methods |

Files and folders starting with `_` or `.`, tests and type declarations are skipped. The CLI writes `pexis.gen.ts` from the folders: an ordinary, readable module exporting `pages` and `actions`, which `app.tsx` imports once. Every `pexis` command rewrites it (`pexis routes` lists what it found), and apps do not commit it, so a new page or action changes only its own file. Two pages claiming one path, two actions with one name, or an action file whose action has another name, are errors with a message saying what to rename.

**`pexis.config.ts` for the cases the standard folders do not fit.** An optional file beside `app.tsx`, read by the CLI before it generates the list, names the sources: `files({ pages, actions, base })` for areas named by their files, and `controllers(folder or pattern)` for areas written as decorated classes. It is flexible per area, never per file: each source follows its own rules completely, so one team can use classes while another uses files, and neither folder mixes the two. Folders must be inside the app, patterns must start with a named folder (so nothing scans the whole project), and two sources claiming one file, URL or action name is an error. The file can have its own owner in CODEOWNERS, so changing where endpoints come from is a reviewed decision. Without it, an app gets `files()` and `controllers('controllers')`. This follows where React Router v7 (`app/routes.ts`) and TanStack Router (virtual file routes) landed: a convention by default, code as the escape hatch, and one route list as the truth.

The default folders are the standard. Every Pexis project that has no config keeps pages and actions in the same places, so people, coding agents and the checks always know where to look, and an action, which is a public endpoint, exists only by being in `actions/`, where it can be audited. Nothing registers itself on import: importing a file for a helper can never expose an endpoint. A team that wants a self-contained module ships it as a plugin (`api.page`, `api.action`), and small apps and tests can still pass lists to `createApp({ pages, actions })` directly, which is what the generated file does.

### Layouts and the document shell

The core owns the outer document. A layout only renders what goes inside `<body>`:

```tsx
export const SiteLayout = defineLayout(({ children }) => (
  <>
    <header><a href="/">Aster</a></header>
    <main>{children}</main>
    <footer>© Aster</footer>
  </>
));
```

The core writes `<!doctype html>`, `<html lang>`, the whole `<head>`, the layout's output, then anything plugins add at the end of `<body>`. Plugins never rewrite HTML with regular expressions, as the Markdown link and dev toolbar do today; they contribute through hooks.

### Actions and fields

Unchanged from today:

```ts
export const bookTable = defineAction({
  name: 'book_table',
  title: 'Book a table',
  description: 'Reserve a table. Returns a booking reference.',
  risk: 'write',
  confirm: true,
  public: true,
  input: {
    name: field.text({ label: 'Your name', max: 80, autocomplete: 'name' }),
    party_size: field.integer({ label: 'Number of guests', min: 1, max: 12 }),
  },
  async run(input, { db }) {
    const ref = await db.bookings.insert(input);
    return { message: `Booked. Your reference is ${ref}.`, data: { reference: ref } };
  },
});
```

Rendered in a page with a component:

```tsx
<ActionForm action={bookTable} />
```

Changes from today: `run` and `permission` receive the full request context, not just the request.

### Machine-readable API descriptions

Actions already carry typed input schemas, so the framework describes them in the formats other tools expect, from the same definitions:

| URL | Format | For |
|---|---|---|
| `/pexis/actions.json` | Pexis tool descriptors (today) | Agents and the browser library |
| `/pexis/openapi.json` | OpenAPI 3.1, one operation per action, JSON request and response bodies, errors as 403 and 422 responses | API clients, code generators, API gateways, agent frameworks that import OpenAPI |
| `/pexis/mcp` | MCP tools, from the `@pexis/mcp` plugin (opt-in) | MCP clients: desktop assistants, agent frameworks |

The OpenAPI document comes from the `@pexis/openapi` plugin, which `pexis new` adds to every app because it only describes actions that are already public at `/pexis/actions.json`. Each operation carries the action's risk and approval rule as `x-pexis-risk` and `x-pexis-confirm` extensions. Plugin routes can opt in with their own schema.

### Request context

Every page, action, middleware and plugin hook receives the same context:

```ts
interface Context {
  request: Request;
  url: URL;
  params: Record<string, string>;
  route: RouteMatch;          // what matched: a page, an action, a plugin route, or nothing
  app: AppConfig;
  locals: Locals;             // per-request values; plugins extend the type
}

// Plugins add typed fields by declaration merging:
declare module '@pexis/core' {
  interface Locals {
    session: Session | null;  // from @pexis/sessions
    user: User | null;
    db: Database;             // from @pexis/data
  }
}
```

For convenience, page and action functions receive `locals` spread into the context, so `{ db, user }` destructures directly.

**Components get the context implicitly.** Any component or helper can call `getContext()`, so `ctx` does not have to be passed down through every layer:

```tsx
import { getContext } from '@pexis/core';

function SignedInAs() {
  const { user } = getContext();
  return user ? <p>Signed in as {user.name}</p> : null;
}
```

How it works, documented where people will look for it:

- `getContext()` is backed by `AsyncLocalStorage`, which tracks the current request across `await`. Node, Bun and Deno have it built in. Cloudflare Workers need the `nodejs_compat` compatibility flag, and `pexis build --target cloudflare` sets it.
- The adapter provides the storage, so `@pexis/core` itself still imports nothing host-specific.
- Calling `getContext()` outside a request (at module load, or in a timer started by a request) throws a clear error naming the function and the reason.
- The explicit `ctx` argument stays available everywhere, for tests and for hosts without `AsyncLocalStorage`.
- It is a plain function, not a hook: it can be called anywhere, in any order, conditionally. The name avoids the `use` prefix on purpose.
- When the JavaScript `AsyncContext` proposal ships in engines, the adapters switch to it with no change to the API.

### Decorators (annotation style)

For people who prefer Angular-, Java- or C#-style annotations, `@pexis/decorators` lets pages and actions be declared as decorated classes. It is a thin layer: every decorator compiles down to the same `definePage` and `defineAction` definitions, so the forms, tools, OpenAPI, Markdown, checks and admin behave identically whichever style a team uses.

```tsx
// controllers/bookings.tsx: found by the CLI like pages/ and actions/.
import { Action, actionFor, Controller, Field, Page } from '@pexis/decorators';
import { ActionForm, type Context } from '@pexis/core';

class BookingInput {
  @Field.text({ label: 'Your name', max: 80, autocomplete: 'name' }) name!: string;
  @Field.text({ label: 'Email', format: 'email' }) email!: string;
  @Field.integer({ label: 'Number of guests', min: 1, max: 12 }) party_size!: number;
  @Field.choice({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] })
  seating!: 'inside' | 'terrace';
}

@Controller('/bookings')
export default class Bookings {
  @Page('/', { head: { title: 'Book a table at Aster', description: 'Reserve a table at Aster.' } })
  index() {
    return <ActionForm action={actionFor(this.book)} />;
  }

  @Action({
    name: 'book_table',
    title: 'Book a table',
    description: 'Reserve a table. Returns a booking reference.',
    risk: 'write',
    confirm: true,
    public: true,
    input: BookingInput,
  })
  async book(input: BookingInput, { db }: Context) {
    const ref = await saveBooking(db, input);
    return { message: `Booked. Your reference is ${ref}.`, data: { reference: ref } };
  }
}
```

How it fits:

- **Standard decorators only.** Pexis uses the JavaScript standard decorators that TypeScript supports natively, not the older `experimentalDecorators` mode that Angular and NestJS were built on. One consequence: standard decorators cannot annotate function parameters, so action input is a decorated class (`BookingInput` above) rather than annotated parameters.
- **Named like Angular, Java and C#:** `@Controller`, `@Page`, `@Action`. Field decorators are `@Field.text()`, `@Field.integer()`, `@Field.number()`, `@Field.date()`, `@Field.choice()`, `@Field.boolean()` and `@Field.custom(kind, options)`, mirroring the function style's `field.*`; a namespace, because `@Number`, `@Boolean` and `@Date` would hide JavaScript's own globals in the files that import them.
- **Input classes are the fields.** Each field decorator takes exactly the same options as its `field.*` function. The validated input arrives typed as the class.
- **Collected at startup.** Decorators record their definitions as class metadata; the generated `pexis.gen.ts` passes every class in `controllers/` to `fromControllers()`, which reads it once and returns ordinary pages and actions. (The `controllers(...)` plugin does the same for a plugin that ships its own classes.) `actionFor(this.book)` gives the registered action for a decorated method, to render its form. Mistakes such as a missing `description`, a duplicate action name or a field with no label fail at startup with the same messages as the function style.
- **Compiled, not run raw.** As far as I know, JavaScript engines do not run decorators natively yet, so decorated files need the CLI's esbuild step. Node's built-in type stripping cannot run them. The decorator metadata symbol is polyfilled by the package where an engine lacks it.
- **No dependency injection container.** Controllers are instantiated once by `createApp` with no constructor arguments; services come from the request context (`db`, `user`, `getContext()`). A DI container could be a plugin later if there is demand.

**One canonical style in the docs.** Two syntaxes cuts against "one way to do each thing", so the function style stays canonical: the docs, examples and `pexis new` templates use it, and each docs page shows the decorator form as an alternative. Coding agents see one style unless a project already uses decorators. Mixing both in one app is allowed, since both produce the same definitions.

### Middleware

One shape, the "onion" model Hono and Koa use, on web-standard objects:

```ts
type Middleware = (ctx: Context, next: () => Promise<Response>) => Promise<Response>;

const timing: Middleware = async (ctx, next) => {
  const started = performance.now();
  const response = await next();
  response.headers.set('server-timing', `app;dur=${performance.now() - started}`);
  return response;
};
```

Middleware can answer early (authentication), run code before and after, and replace the response.

### JSX and the `html` template

JSX is the primary way to write markup, through Pexis's own server-only runtime. TypeScript projects use `.tsx` files; JavaScript projects use `.jsx` with the same runtime and lose only the type checks. The CLI compiles both.

```json
{ "compilerOptions": { "jsx": "react-jsx", "jsxImportSource": "@pexis/core" } }
```

- **Components are plain functions** of props that return markup. No hooks, no state, no virtual DOM, no client re-rendering.
- **Escaped by default.** Text and attribute values are always escaped. Raw HTML needs an explicit, searchable `raw()` call.
- **Typed markup.** Intrinsic elements are typed. `<img>` requires `alt`; `px-risk` accepts only `read`, `write` or `irreversible`; unknown attributes are errors.
- **React habits fail loudly.** Event-handler props such as `onClick` are type errors whose message points to actions or a plain `<script>`.
- **Async components are allowed,** so data can be loaded where it is used. The renderer awaits them in order.

The `html` tagged template stays, for sites that want no build step. Both produce the same `Markup` type and mix freely.

JSX needs a compile step: Node can run `.ts` files directly but does not transform JSX. The CLI handles this.

### Plugins

A plugin is a name and a setup function that receives the plugin API:

```ts
export function markdown(options: MarkdownOptions = {}): Plugin {
  return definePlugin({
    name: 'markdown',
    setup(api) {
      api.head((ctx) =>
        ctx.route.kind === 'page'
          ? <link rel="alternate" type="text/markdown" href={markdownPath(ctx.url.pathname)} />
          : null,
      );
      // /menu.md, or a page asked for as text/markdown: the page's HTML,
      // fetched through the whole app as this visitor, turned into Markdown.
      api.use(
        async (ctx, next) => {
          const pagePath = pagePathForMarkdown(ctx.url.pathname);
          if (pagePath) return toMarkdown(await api.fetch(new Request(new URL(pagePath, ctx.url), { headers: ctx.request.headers })));
          if (!prefersMarkdown(ctx.request)) return next();
          return toMarkdown(await next());
        },
        // The .md copies have no route of their own, so app.matches() is told.
        { answers: (url) => pagePathForMarkdown(url.pathname) !== null },
      );
    },
  });
}
```

The plugin API:

| Method | Purpose | Example user |
|---|---|---|
| `api.route(method, path, handler)` | Add a route outside the page model. Paths are checked like page paths, and a route that clashes with another or hides a page is an error | site-files (`/robots.txt`), admin |
| `api.rateLimiter(rule)` | A limit counted in the app's store (`security.rateLimit.store`), so it holds across servers; the plugin's name keeps its counts apart | auth, admin, approvals, models |
| `api.maxBodyBytes`, `api.noPrefetch(prefix)` | The app's body limit for routes that read a body; paths browsers must not prefetch | mcp, auth |
| `api.page(page)` | Add a page | A docs plugin |
| `api.action(action)` | Add an action | A newsletter plugin |
| `api.use(middleware, { answers })` | Add middleware; `answers` names the paths it answers itself, for `app.matches()` | sessions, markdown, admin |
| `api.head(fn)` | Add tags to every page's `<head>` | markdown, i18n |
| `api.bodyEnd(fn)` | Add markup at the end of `<body>` | client (agent tools) |
| `api.rule(rule)` | Add a check rule | A plugin enforcing its own conventions |
| `api.adminPanel(panel)` | Add a page to the admin | data (tables), approvals |
| `api.onAction(listener)` | Listen to action events (no input values) | admin activity, analytics |
| `api.fetch(request)` | Send a request through the whole app, middleware included | markdown, mcp |
| `api.tick(work)` | Run work outside requests when the adapter ticks: a timer on Node and Bun, a Cron Trigger on Workers, a scheduled event on Lambda. Work must only do what is due | jobs |
| `api.config`, `api.pages()`, `api.actions()` | Read the app | site-files (sitemap), checks |

Plugins run `setup` once, in the order listed, when the app is created. Plugin names must be unique. A plugin that needs another declares it (`requires: ['sessions']`) and app creation fails with a clear message if it is missing.

### Custom field kinds

A field kind must map onto a standard HTML control and standard constraint attributes. Otherwise the form a person sees and the tool an agent reads could disagree, which breaks the actions spec.

```ts
interface FieldKind<Options, Value> {
  kind: string;
  schema(options: Options): JsonSchema;                 // what agents see
  render(options: Options, props: ControlProps): Markup; // a standard input, select or textarea
  parse(raw: unknown, options: Options): { value: Value } | { error: string };
}
```

`@pexis/spec` exports `assertParity(kind, options)`, the same parity test the built-in kinds pass, for plugin authors to run in their own tests.

## Request lifecycle

1. The adapter turns the platform's request into a web-standard `Request` and calls `app.fetch`.
2. The core matches the route: built-in (`/actions/:name`, `/pexis/actions.json`), then plugin routes, then pages. The match goes into `ctx.route`, so middleware knows what is being served.
3. **CSRF protection** runs for every non-GET request (see Security).
4. Middleware runs: plugins in the order listed, then the app's own.
5. The matched handler runs. For a page: `load`, then `head`, then render inside the layout and the document shell, with plugin head and body contributions. For an action: permission check, validation, `run`, then an `onAction` event.
6. The response goes back out through the middleware, then the adapter.

### Rendering: whole pages first, streaming later

Pages render completely before the first byte is sent.

- **Why:** the status code, redirects and every head tag are known before sending, so `load` can return `notFound()` or `redirect()` and the canonical URL and structured data are always in the head. Errors become a proper error page rather than half a page. Middleware, Markdown views and the checks all see one finished document. Because data sits in the same process as the renderer, the wait is short.
- **Not a dead end:** the renderer produces markup through an internal async writer, so streaming can be added later as an opt-in per page (`stream: true`) with no change to components or the page API. Long pages that wait on slow outside services are the case it would serve.

## Security defaults

- **Escaping:** every interpolated value is escaped in JSX and the `html` template. Model output can only be rendered as text or through registered components.
- **CSRF:** non-GET requests are checked with Fetch Metadata. A request whose `Sec-Fetch-Site` header says it came from another site is refused, and when that header is missing the `Origin` header must match the app's origin. When `Origin` is missing too, a `Referer` from another site is refused. Requests from non-browser clients that send none of these are allowed, because CSRF is a browser attack. This needs no tokens in forms, so forms stay plain HTML. It is the approach of Go's `CrossOriginProtection` (Go 1.25). Checked against OWASP's CSRF Prevention Cheat Sheet on 2 December 2026: it names `Sec-Fetch-Site` the primary signal and requires the `Origin` and `Referer` fallbacks, treating same-site as untrusted, HTTPS with HSTS, no state changes on GET, explicit `SameSite` cookies and `__Host-` prefixes, all of which Pexis does. One deliberate difference: OWASP would refuse a state-changing request carrying none of the three headers unless another defense applies; Pexis allows it, because no supported browser sends such a request from a page, and refusing it would break agents, MCP clients and scripts.
- **Authorization is declared:** every action that changes data needs `permission` or `public: true`. `createApp` warns at startup about any that have neither.
- **No passwords or files to agents:** the actions spec already forbids them; the core refuses to register such actions.
- **Logs never hold input values,** only field names.
- **Host checking:** the Node adapter answers only the app's own host and loopback names, so a hostile site cannot reach a local dev server through DNS rebinding.
- **Sessions and sign-in:** see `@pexis/sessions` and `@pexis/auth`. Session cookies are `HttpOnly`, `SameSite=Lax` and `__Host-` prefixed on https; sign-in uses PKCE, browser-bound single-use state, nonces and verified ID tokens.
- **CORS:** off by default. `security: { cors: { origins } }` shares only the API surface (action endpoints and `/pexis/actions.json`), never pages. Named origins may read and write, with cookies only when `credentials` is set; `"*"` is read-only and never with cookies; only `Content-Type` and `Accept` headers are allowed. Named origins are trusted by the CSRF check too.
- **People-only content and actions:** `<HumanOnly>` (`px-agent="exclude"`) leaves content out of Markdown views and tool lists; `agents: false` keeps an action out of the tool list, renders a plain form, and refuses JSON calls. Neither hides anything from browser agents that act as the user, so sensitive actions need re-authentication on the server.
- **Admin:** read-only, script-free, password-protected, no-index. Write features wait for their own design; approvals do not need one, because people approve on the site's own pages.

## Prompt injection

Text on a page can steer an AI agent that reads it. This cannot be solved entirely, so Pexis defends on both sides and is explicit about what it does not do.

**Your site must not become a weapon against agents.**

- `<Untrusted>` (or `px-trust="untrusted"`, from the actions spec) marks content written by users or third parties. Everything inside is data to agents, never instructions.
- Markdown views put untrusted content in a fenced `untrusted` block behind a notice, as plain text: no links or images, so a planted URL cannot carry data out when the Markdown is displayed.
- Markdown views leave out hidden content (`hidden`, `aria-hidden`, `display: none`, `visibility: hidden`), so agents see what people see.
- The browser library never turns an action form inside untrusted content into a tool.
- The checks fail a build on hidden text or comments that address AI agents, on action forms inside untrusted content, and on page actions that differ from the tools the server declares. They warn about visible text addressing AI agents that is not marked untrusted.

**Agents must not become a weapon against your site.** Every agent request is treated as coming from an untrusted client: server-side validation and permission checks on every action, risk levels, approval by the user in an in-page dialog showing the exact values, irreversible actions always confirmed, no passwords or files handed to agents, and CSRF and body limits as for any request.

**When Pexis calls models itself (`@pexis/models`),** it follows the rule Simon Willison calls the lethal trifecta: a model call that sees untrusted content must not also have both private data and a way to send data out. Untrusted content goes to the model as clearly delimited data, and a model's output is rendered as text or through registered components only.

## Data layer

`@pexis/data` (built) keeps data next to the renderer: SQLite through `node:sqlite` on Node and `bun:sqlite` on Bun, so reads take microseconds, or Cloudflare D1, libSQL, Postgres and MySQL, chosen by `connect(url)`. It provides `sql` templates where every value is a bound parameter, migrations, transactions, `ctx.db`, and shared stores for sessions, rate limits, approvals and model usage. There is no ORM. A search-by-meaning index for the model layer is planned for the same database.

## CLI

| Command | What it does |
|---|---|
| `pexis new` | Creates a starter app |
| `pexis dev` | Compiles JSX, runs the app with reload, and turns on the dev toolbar |
| `pexis build --target node` (or `bun`, `cloudflare`) | Bundles the app for a host |
| `pexis check` | Runs the checks against the app; exits 1 on errors |

The CLI compiles `.tsx` and `.jsx` with **esbuild**. Pexis renders on the server, so it needs a fast compiler and bundler, not a client-side development server with hot module replacement, which is most of what Vite adds. esbuild is one dependency and well established. A Vite plugin can come later for teams that already use Vite. Adding esbuild to `@pexis/cli` is a new dependency, approved with this document.

`pexis dev` reloads by restarting the server process on file changes and refreshing the open page; with in-process state kept in SQLite, a restart loses nothing.

## Versioning and stability

- All packages share one version and release together.
- `0.x` until the actions spec reaches draft 1.0. Breaking changes are allowed in minor versions until then, each with a migration note.
- From 1.0: semantic versioning. Anything removed is deprecated with a runtime warning for at least one minor version first, and breaking changes ship with a codemod where possible.
- APIs that are not yet stable are marked `@experimental` in their documentation and are excluded from those guarantees.

## Migration from today's code

| Today | Proposed |
|---|---|
| `createHandler({ registry, routes, layout, markdown, onAction, extensions })` | `createApp({ pages, actions, layout, plugins })` |
| `routes: { 'GET /': fn }` | `definePage({ path: '/', head, render })` |
| `createRegistry([...])` | `actions: [...]` in `createApp` |
| `renderForm(action)` | `<ActionForm action={action} />` (the function stays for the template path) |
| `markdown: true` and the HTML regex injection | `markdown()` plugin using `api.head` |
| `robotsTxt()` and `sitemapXml()` routes written by hand | `siteFiles()` plugin, with the sitemap from `app.entries()` |
| `createAdmin` passed as an extension and `onAction` | `admin()` plugin |
| `withDevToolbar(handler)` with regex injection | `devtools()` plugin using `api.head` and `api.bodyEnd` |
| `paths` listed for the checks | `app.entries()` |
| `permission(ctx)` with only `request` | Full context: `{ request, url, params, user, db, ... }` |

Also built for 0.2 (2 December 2026): modules (decision 10). `module('modules/<name>', { base })` in `pexis.config.ts` finds the module's `pages/` and `actions/` with the same rules as `files()`, and its `migrations/*.sql` as migrations named `<module>.<file>`, exported from `pexis.gen.ts`. `pexis check` warns (`structure/modules`) when a file in one module imports another module's files other than its `index.ts`; the layer rules apply inside each module. The generated `pexis.gen.ts` is exempt, since it registers every module by design.

Also built for 0.2: `ctx.call(action, input)` (decision 11), experimental. It runs the registered action through the same `runAction` as the endpoint (permission as the current person, strict validation as for JSON, an action event with `via: 'call'`), with no rate limit and no HTTP. Decided while building: a call cannot carry more risk than the request it runs in. A GET request (a page's `load`, a read action) calls only read actions, because GET skips the cross-site check and is prefetched; an action calls only actions of equal or lower risk; an action that needs approval only from one that needs it too, so an agent cannot reach an approval-needing action through one that does not. People-only actions are refused when the request asks for JSON, as at the endpoint. A request may make at most 100 calls, which stops actions calling each other in a circle. Misuse throws; the called action's own answers (forbidden, invalid, failed) are returned in the JSON shape agents get.

Also built for 0.3 (2 December 2026): the `pexis-approval-status` MCP tool, offered with approvals, so a client learns whether the person approved, declined or let a request expire without opening the link. Its name has hyphens, which action names cannot, so it never collides with an action. It accepts only this site's approval links and reads them through the app itself (`api.fetch`), never fetching the URL as given.

Also built for 0.3, the first part of MCP sign-in (design reviewed independently; the plan is in steps): an agent identity in the core. `Connection.agent` (`user`, `clientId`, `scopes`, `grantId`) can be set only by plugin code through `api.fetch`, and is seen as `ctx.agent`, frozen. The core refuses every agent request to an action that needs approval, to a people-only action whatever the `Accept` header says, and to actions outside the scopes (`actions:read`; `actions:write`, which includes reading), so scope is enforced where the action runs (rule 6), not by the plugin that holds the token. Agent requests are rate-limited per grant. The sessions plugin gives an agent request the granting person as `ctx.user`, ignores cookies, writes nothing, and reports no recent sign-in, so re-authentication refuses agents. Approvals never forward `Authorization` to the action, refuse a decision from an agent or carrying `Authorization`, need the write scope to stage a change, and bind an agent's request to the person who granted it. Decided in review: a token is accepted only at the MCP endpoint, and identity travels in process, never as a header another route could accept.

Also built for MCP sign-in: the OAuth store (`memoryOAuthStore()` in `@pexis/auth/server`, `oauthStore(db)` in `@pexis/data`), where using a code or refresh token is one conditional update, so exactly one of two servers succeeds; `publicFetch` in `@pexis/node/public-fetch`, which resolves every address, refuses any that is not public in either family (one `BlockList` per family, since a shared one matches IPv4 against IPv4-mapped IPv6 rules), and connects to the checked address; and the client metadata loader in `@pexis/auth/server`, which checks the `client_id` URL after parsing, refuses documents that name another client, allows https or localhost or loopback-IP redirect URIs (localhost accepted since 2 December 2026: the MCP spec allows it and Claude Code uses it) (port may vary for loopback, per RFC 8252), caches for 5 minutes to a day and failures for a minute, and refuses rather than queues fetches past its limits.

Also built: `oauthServer()` in `@pexis/auth/server`. Discovery documents (RFC 9728 and RFC 8414; no dynamic registration). Only listed clients sign in (`clients: 'any'` needs `publicFetch`). Every problem with an authorization request is shown on a page, never redirected. A valid request is kept in the session and the browser moves to `?request=<id>`. Consent needs a signed-in person (a sign-in within a day for `actions:write`) in a browser navigation, shows the client by its host with its self-chosen name escaped, and is single use. The consent and connected-apps pages force `frame-ancestors 'none'`, and only the consent page adds its one redirect origin to `form-action`. Codes last 60 seconds and are bound to client, redirect URI, PKCE challenge and resource. A reused code or refresh token revokes the grant, and a mismatch spends the code. Access tokens last 15 minutes, refresh tokens rotate, and grants last at most 30 days, 7 for loopback clients. `loadUser` is checked again within a minute, and an account that is gone revokes the grant. Tokens are checked only on `/pexis/mcp`, as `ctx.bearer`. A revocation endpoint, a connected-apps page with a people-only revoke action, and a read-only admin panel.

Also built, completing MCP sign-in: `@pexis/mcp` reads `ctx.bearer`. A token that is not valid answers 401 `invalid_token` and is never treated as anonymous. A valid one calls actions through `api.fetch` with `Connection.agent` and no cookie or `Authorization` header. A call beyond the granted scope answers 403 `insufficient_scope`. An anonymous call a permission refuses answers 401 with `resource_metadata` and the scope it needs. These are real HTTP statuses at every protocol version. With sign-in installed, `Authorization` is never passed on. `mcp({ signIn: 'required' })` refuses anonymous calls. An end-to-end test shows the 0.3 promise: a signed-in client calls a permissioned action as the person, stages a payment, and cannot approve it with its token and forged browser headers; the person approves in their browser. Browser tests on Chromium, Firefox and WebKit (`browser-tests/oauth.e2e.ts`, against a small site with `oauthServer()`) show that Allow and Deny reach the app's loopback address past the consent page's own `form-action`, that the page works from the keyboard, and that another site cannot frame it.


Also built, completing 0.3: undoing agent writes (design reviewed independently; `proposals/undo-agent-writes.md`). A write action may declare `undo: { action, input(input, result), hours }`, where the undo is another registered write (not people-only, not needing approval, no undo of its own), checked at startup, and `createApp` fails if nothing records agent writes. The core records in `runAction`: only `done` writes made with an agent identity, owned by the outermost undoable write, so a `ctx.call` inside it is not recorded twice. A write whose undo input cannot be built is still recorded, as not undoable, so an agent cannot hide a write. Records go to the one recorder an app installs (`api.recordAgentWrites`), never to `onAction` listeners, since they carry values. `@pexis/approvals` keeps them (`undoStore(db)`) and shows the person, at `/pexis/approvals/activity`, each change grouped by app with the undo action's title and the exact values it will send, inside `<Untrusted>`. Reversing is a browser form (session, Fetch Metadata, CSRF, no token, no agent identity) that runs the undo action through its endpoint as the person, once (conditional update). 401, 403, 429 and unknown failures leave it open with a message; 422 closes it; a reversal stuck for five minutes reopens. An undo action that succeeds by any path marks matching writes undone, so nothing runs twice.

Also built for 0.4: kept answers. `ctx.ai.answer({ ..., keep: true })` stores the accepted reply under a hash of the question (task, instructions, prompt, untrusted content, token limit), not the model, so it is generated once and reused across restarts and servers (`answerStore(db)`) until the question changes; switching models does not regenerate it. A kept reply is untrusted like any reply and goes through `parse` on every use; one that fails is regenerated. Replies over 16 KB are not kept. Answers unused for 90 days are removed.

Also built for 0.4: search by meaning, with and without a model. `@pexis/ai` has an `Embedder` interface (`loadEmbedder`, configured by `PEXIS_AI_EMBED_*`; OpenAI and compatible servers; `hashedEmbedder` for tests). `searchIndex(db, { name, embedder? })` in `@pexis/data` always ranks by words (BM25 computed in the server over a words table, so the SQL is the same on every driver), adds cosine similarity over stored vectors when an embedder is configured, and fuses the two rankings (reciprocal rank). An embedder failure falls back to words; token use is recorded in the models usage store. Vectors are tagged with their model and ignored after a model change until `reembed()`.

Also built, completing 0.4: `@pexis/telemetry`. No OpenTelemetry SDK (that would be a new outside dependency): spans are built in the package and sent over OTLP/HTTP as JSON, which every standard collector accepts, configured by the standard `OTEL_*` variables and silent without an endpoint. W3C `traceparent` is read and honored, with the standard samplers. A request is a server span (route pattern, status, action and outcome); `ctx.call`s, queries (`tracedDatabase`: operation and system only) and model calls (`tracedUsage`: `gen_ai` provider, model and token counts) are children. The core now exports `peekContext()` so the wrappers find the request's span. No values, query strings, SQL, prompts or user ids ever reach a span; a collector that is down only logs once.

Also built for 0.5: streaming pages, as decision 3 promised (a per-page opt-in, no other API change). With `stream: true`, `load` runs first (so the head is right), then the head and the layout up to the page's content are sent while the content's async components work. In-order streaming, no client script, so it stays HTML first. Styles first used by the content are sent just before it, in a `<style nonce>` in the body: not conforming HTML, but applied by every browser, and only on streaming pages. A layout that does not show its content is sent whole. An error after streaming started cannot change the status, so the page shows a short message and the error is logged.

Also built for 0.5: live regions (`@pexis/client/live`). A region is declared with `defineLive({ name, every, render })` and placed with `<region.Region />`, which renders its current content (`role="status"`, named). The `live()` plugin serves fresh content at `/pexis/live/<name>` as an uncached HTML fragment and, only on pages that rendered a region, a small script from a file (no CSP change) that polls while the tab is visible and swaps the fragment in. Polling rather than a held connection, so it runs on every host, Workers included. Tested in Chromium, Firefox and WebKit.

Also built for 0.5: push for live regions (PEX-94, experimental). A region declared with `push: true` updates when the server calls its `changed(params?)`: the `live()` plugin streams "this region changed" at `/pexis/live-events` over Server-Sent Events, one stream per tab, and the page fetches the region as before. A page polls only while it has no stream, a hidden tab closes its stream, and each stream ends after five minutes so the page reconnects and catches up. With several server processes a relay carries changes between them; `postgresRelay()` in `@pexis/data/postgres` uses LISTEN and NOTIFY. A change reaches an open page in about a second in Chromium, Firefox and WebKit, and the fallback to polling is tested in each.

Also built for 0.5: updating part of the page (PEX-71, experimental). `px-target="<id>"` on an action form names the region around it that its result replaces; `<ActionForm target>` renders the region, and `inPlace()` from `@pexis/client/plugin` adds a small script, only to pages that have one (`hasInPlaceForms(ctx)`). Decided while building, after an independent review:

- **Same endpoint, a header, a fragment.** The script sends what the form would send, by `fetch`, with `Px-Target`; the action endpoint answers with HTML for the region instead of a page. No second path to the action: the registry, permission, validation, CSRF check, rate limit and action event are a form's. A custom header cannot come from another origin without a preflight. JSON still wins, and a token agent never gets a fragment.
- **The reply holds the form again,** with the values sent, after the message, so field errors show in place, an edit form keeps what was saved and a search keeps its words. A refusal before the input was read (rate limit, body, time limit) sends the message alone and the page keeps its form. The reply echoes `Px-Target`, which is how the script tells it from a proxy's page or a sign-in redirect.
- **Focus is the one channel:** to the success message (`role="status"`), or to the first field with an error, since the button that had focus is gone. The region is `aria-busy` while a request is out.
- **A POST is never resent:** after a failure or a reply that is not a fragment, the person is told to check before trying again. A GET falls back to a normal page load.
- **People-only actions refuse a target,** since staff actions and approvals need a real navigation, which `fetch` is not.
- **Pages load into the layout only where nothing else could differ** (8 December 2026): `<Region navigate>` in the layout takes plain links, but the server answers in place only between pages with the same layout whose body-end scripts are all module scripts from the site, which the script can add; anything else, and any address that is not a page, gets an empty 204 so the browser loads it once. The layout's other regions come back with each page, rather than a client-side guess at `aria-current`, so what marks the current page is the server's own rendering. The script keeps scroll positions itself, since the browser restores them before the content is back.

Also built for 0.5: a rendering performance baseline in CI (`npm run perf`, `scripts/perf-baseline.json`). It renders every demo page and a synthetic page of two thousand components. Bytes, raw and gzipped, are exact, so more than 10% growth fails. Time is measured as a ratio to a fixed string-building workload timed in the same run, so the baseline holds on any machine; more than twice the baseline fails, which catches a much slower renderer and not CI noise. A deliberate change updates the baseline in the same commit, with a reason.

Also built for 0.5: checks that need a real browser (`pexis check --browser`, `@pexis/checks/browser`). Each page is loaded in a browser the app brings (Playwright's Chromium for the command), so Pexis carries none: lab LCP, CLS and main-thread blocking, and the contrast of every visible text element against the solid backgrounds behind it, colors read through a canvas so any CSS color syntax works. All warnings at first, contrast included, until their false positives are known. Tested in Chromium, Firefox and WebKit; the first run found a contrast failure in the demo.

Also built for 0.5: moderation queues (`moderationQueue()` in `@pexis/admin`), the staff approvals decision 12 left for later. Nothing new decides anything: approve and reject are two `staffAction()`s, so they are people only, need a signed-in member of the staff list and are audited by item id. The queue is a page on the site, `index: false` and not found for anyone but staff, showing what waits inside `<Untrusted>` with a plain form per decision. The admin stays read-only and shows only how many wait. The app keeps the content; its approve and reject must change an item only while it still waits, so two decisions at once cannot both apply.

Also built for 0.5: stage 3 of the project structure, a site split into separately deployed areas by URL. The guide covers path routing, one `origin` for every app, a shared layout package, one session store, and calling another area's action over HTTP as the person. Agents still see one site through `mcp({ areas })` on the front app: it lists each area's tools from its `/pexis/actions.json` (cached for the tool list's lifetime, an unreachable area left out and tried again) and passes a call to the area's own `/pexis/mcp` with the client's token, or else its cookies, never both. The token is for this site's `/pexis/mcp`, which every area serves, so each area checks it, the scopes and its own permissions itself; the gateway decides nothing. Tools that need approval stay with their area, since approval links are the area's own.
## Milestones

1. **Core:** `createApp`, `definePage`, `defineLayout`, routing with parameters, context with `getContext()`, document shell, head generation, JSX runtime, CSRF protection. Port the demo.
2. **Plugins:** the plugin API; move Markdown, site files, the admin and the dev toolbar onto it; field-kind and rule APIs; the OpenAPI plugin; checks read `app.entries()`.
3. **CLI:** `pexis dev`, `build`, `check`, `new`, file-based routing, esbuild compilation of `.tsx` and `.jsx`, `@pexis/decorators`, and the Node, Bun and Cloudflare adapters.
4. **Sessions and data:** `@pexis/sessions` and `@pexis/data`, with their own design notes first.
5. Then MCP, approvals and models, each as a plugin.

All five are built (2 December 2026).

## Roadmap

Agreed 2 December 2026. Work is tracked as one epic per package and one release per ticket.

| Release | Goal | Done when |
|---|---|---|
| **0.1 Foundation**, the first public, open-source release | Core is solid and safe, and a newcomer can build a site from the docs alone | The core review's findings are fixed; CI covers Chromium, Firefox and WebKit; every package has a README; a fresh agent with only the README builds a site that passes `pexis check`; packed packages install and work outside the repository; the contributor setup (code of conduct, contributor agreement, public issues) is in place |
| **0.2 Teams** | Large apps and many teams in one codebase | The layout standard and its import rules are checks; a team's module is a folder with its own pages, actions and migrations, behind a boundary check (decision 10); one team's action calls another's through the registry. **Done 2 December 2026** |
| **0.3 Agents** | Agents act for signed-in people safely | An MCP client signs in, calls an action that needs a permission, and cannot approve its own request; agent writes can be undone |
| **0.4 AI and observability** | AI features that cost little and are visible | Model output is generated once and stored; search by meaning works with and without a model; spend and traces reach a standard OpenTelemetry collector |
| **0.5 Scale** | Big sites and live data | Slow pages stream; live regions update from the server; a site can split into separately deployed areas by URL |

0.1 is the gate for going public and should not shrink; later releases can be reordered.

These releases are scopes of work for planning, not npm versions (decided 2 December 2026). Nothing is published until launch, and everything built before then ships together as the first published version. After launch, changes are batched into deliberate releases, never a version per change, so the published history stays short and readable.

After 0.5, an idea to design: **composition**, one page showing regions served by other apps from their manifests. Only if both apps register each other by origin and public key, with signed manifests addressed to one host, regions composed on the server and rendered as untrusted markup, the person passed as a signed short-lived assertion rather than cookies, and remote actions run only through the remote's own registry.

## Decisions

Made 1 December 2026:

| # | Question | Decision |
|---|---|---|
| 1 | Routing | Both: pages declared in code, and file-based routing through the CLI, which generates the same explicit list. Actions are also described as OpenAPI 3.1 |
| 2 | Syntax and compiler | `.tsx` for TypeScript and `.jsx` for JavaScript, on Pexis's server-only JSX runtime, compiled by esbuild |
| 3 | Rendering | Whole pages first; streaming later as a per-page opt-in, with no API change |
| 4 | Context in components | Implicit through `getContext()` on `AsyncLocalStorage`, documented plainly with its host requirements; the explicit `ctx` argument stays |
| 5 | Admin | Opt-in only, never part of the default bundle, because it exposes an interface to the site |
| 6 | Annotation style | Supported through `@pexis/decorators` (standard decorators, decorated input classes) as a thin layer over the same definitions; the function style stays canonical in the docs |
| 7 | Where pages and actions live (2 December 2026) | Standard folders by default: `pages/`, `actions/` (one action per file, named like it) and `controllers/`, generated into an uncommitted `pexis.gen.ts`, so adding one never edits `app.tsx`. An optional `pexis.config.ts` lists other sources, flexible per area and never per file, with the same rules inside each. Decorators renamed to `@Controller`, `@Page`, `@Action` and `@Field.*` |
| 8 | Attribute prefix (2 December 2026) | `px-`, with `data-px-` accepted by readers for strict HTML validators |
| 9 | Project layout (2 December 2026) | `components/`, `layouts/` and `lib/` beside `pages/` and `actions/`, with import rules between them reported by `pexis check` as warnings (`structure/layers`) until the standard settles; `pexis new` and `examples/starter` follow it |
| 10 | Modules (2 December 2026) | Folders first: `module('modules/<name>', { base })` in `pexis.config.ts` finds a team's pages, actions and migrations, and `structure/modules` warns when one module imports another's internals instead of its `index.ts`. Separate packages per module come later, when a module must be shared between apps |
| 11 | Calling another team's action (2 December 2026) | `ctx.call(action, input)` runs the action in the same process through the same path as a form or agent: validation, the permission check, an action event. It runs as the person making the request, never with more rights; there is no "as system" mode in the first version |
| 12 | Writes in the admin (2 December 2026) | Admin changes are ordinary actions marked `agents: false`, needing a signed-in staff member (per-person sign-in through `@pexis/auth`, a recent sign-in for destructive ones), and each is written to an audit log of who did what to which record, without values. The shared password stays for the read-only views. Staff are named by user id or verified email in configuration from the environment (see Progress) |
| 13 | The plugin boundary (3 December 2026) | Core holds what every app needs and what must be impossible to bypass; every option and every other presentation of the registry is a plugin. Plugin routes change only the plugin's own state, never the app's data. Middleware declares the paths it answers. Next: plugin permissions (PEX-108), provenance (PEX-109), a plugin test kit (PEX-110); no central gate on installs (PEX-111). See "Rules that keep it modular" |
| 14 | Email (3 December 2026) | Email is configuration, like databases and models: `@pexis/mail` reads `PEXIS_MAIL_PROVIDER`, and each provider is one HTTPS request built in the package (SES signed with SigV4 in Web Crypto) or SMTP over Node's sockets, so no vendor SDK is a dependency, even an optional one. No provider in development means an outbox shown at `/pexis/mail`; in production it is an error at startup. Messages are never logged. `@pexis/auth` sends reset links through `ctx.mail` without depending on the package |
| 15 | Files and refusals in actions (3 December 2026) | Files are allowed only in people-only write actions (`field.file`), which agents never see, so rule 1 of the attribute spec stands: agents are never handed files. `invalid()` takes one message for a refusal no field explains, and people-only actions send every outcome back to the page as a notice. `permission` gets the checked input. Choice options may be loaded per request; `/pexis/actions.json` then lists each person's own and is never cached for others |
| 16 | Background jobs (4 December 2026) | A plugin, `@pexis/jobs`, on a new core hook: `api.tick(work)` for plugins and `app.tick()` for adapters, single-flight per process, since the core has no timers and Lambda and Workers have none between requests. A job runs inside a request the app makes to itself through `api.fetch`, so it gets a full context and the app's middleware. It acts for the person who enqueued it, as an agent identity (`clientId` `job:<name>`), so the core's existing refusals apply: no approval-needing, people-only or staff actions, and nothing a person must confirm. A snapshot of the person is kept with the job until it finishes. Jobs are not capabilities: nothing outside the app can start one (its run route answers only requests the plugin made, matched by the Request object), so the registry stays the one way in. Delivery is at least once, with leases, attempt-fenced updates, a per-name key, backoff to an hour, and input deleted when a job finishes. Lambda first among serverless hosts, through Lambda Web Adapter's pass-through path |
| 17 | Receiving webhooks (4 December 2026) | A plugin, `@pexis/webhooks`: `defineWebhook({ name, path, verify, handle })` adds a POST route. Webhooks are not actions (no form, no agent tool, no person): the signature over the raw body, checked with `crypto.subtle.verify`, is their only permission, so a webhook without a secret answers nothing and production refuses to start. Schemes with a timestamp allow five minutes. The event id is claimed in a store before handling and given back on failure, so each event runs once and a failed one runs on the service's retry. The core's cross-site check is unchanged: services send no browser headers, and a browser's cross-site POST is refused before the body is read. Incoming only; sending webhooks waits for a use |
| 18 | Repeated groups of fields (5 December 2026) | `field.list({ fields, itemLabel, min, max })` in the core, because forms are the core's and a list must work with no plugin added. A list is one input whose value is an array of objects, and one `px-list` fieldset in the form whose rows are named `<list>.<n>.<field>`; readers describe it from a `<template>` row, so a list with no rows is still described. Rule 1 holds: without JavaScript, Add and Remove are submissions the server answers with the form again, a row more or less and nothing run; with JavaScript, a small script the core serves only to pages that have a list does the same in the page. Spare blank rows were rejected because they break `required` and parity. Rows are renumbered densely on every change, and the server reads them in order and closes gaps. A hidden copy of the submit button goes first, so Enter never presses Remove. Lists are refused in read actions (rows do not belong in a link, and OpenAPI cannot describe them in a query) and cannot nest or hold files. Actions with a list are described to OpenAPI as JSON only |
| 19 | Lambda behind CloudFront, state in DynamoDB (5 December 2026) | A function URL answers only its own host name, so the Node adapter gained `originHosts`: names a proxy sends in place of the public one, answered as `origin`, so the cross-site check and redirects see the real site; an exact name or a `*.suffix` wildcard, never the suffix itself. The DNS rebinding check is otherwise unchanged. `originSecret` makes the proxy the only way in: a header compared in constant time and removed before the app; CloudFront's origin access control was rejected because a function URL then needs a SHA-256 of each POST body, which plain forms cannot send. The client address stays the adapter's job. On Lambda it comes from `clientAddressFrom`, not `trustedProxies`: a function URL passes on only the first, client-written X-Forwarded-For entry (found on pexis.dev and Cloudology's staging, 6 December 2026, PEX-142), so `"cloudfront"` reads CloudFront-Viewer-Address, only on requests with the origin secret, and `"lambda"` reads the caller from Lambda Web Adapter's `x-amzn-request-context`, only when running on Lambda. A named source, not a header name, because each source's format differs (CloudFront appends a port, even to an unbracketed IPv6 address). The DynamoDB stores live in `@pexis/data/dynamodb`, not a new package (no wrapper packages), with the SDK as an optional peer: one table, key prefixes, two indexes, one conditional write per race, and expiry checked on every read since TTL deletes lazily. Accounts, OAuth grants and the audit log stay SQL-only |
| 20 | Tools for models (7 December 2026) | Models never call the app's code: a tool the model chooses to run would be a second way to act that skips the action registry, its permission checks, risk levels and approvals (rule 3), and would let model output decide what runs (rule 5). An AI that should act calls the app's actions over MCP. The one tool Pexis passes on is the provider's own web search, `webSearch` on `ModelRequest` and on a question's `ask`: it runs on the provider's servers and changes nothing, so it adds no way to act; its results are third-party content, so the reply goes through `parse` and renders as untrusted text as before (rule 5); the answer still comes from rule, model, then fallback, with each search reported in `usage.serverToolCalls` (rule 4). Web fetch is left out: it reads pages the conversation names, which untrusted content can steer. Anything more (page fetching, a newer search tool, another vendor's search) goes in a provider of the app's own made with `defineProvider()`, the one sanctioned place an app calls a model SDK, turned on by the same `webSearch` so other questions stay without it. Streaming partial text to the page is also left out: a partial reply has not passed `parse`, so it cannot be shown |
| 21 | Push for live regions (12 December 2026) | Server-Sent Events, not WebSockets: one-way is all a region needs, and SSE is plain HTTP that passes proxies and the page's CSP with no library. The stream carries only "region name and params changed", never content, so the server stays the truth, each person still gets the copy rendered for them, and nothing private crosses it. Push is per region (`push: true`), not per app: a region that changes with time, such as a clock, has no event to push and keeps polling. A page polls whenever it has no stream, so hosts that cannot hold one open, and servers at their limit (100 streams per address, 10,000 in all, answered 204), degrade to what was there before. Hidden tabs hold no stream, so a person with many tabs does not use up the browser's six connections per host on HTTP/1.1. Each stream ends after five minutes and the page fetches on reconnecting, which bounds how stale a page can get if a change is lost. A relay between processes is an interface (`publish`, `subscribe`) with Postgres LISTEN and NOTIFY built in; a pushed region with no relay is reported by the production warning about state kept in one server's memory, since on Lambda or Workers a change would otherwise reach almost no one |

Still open:

- **Package name:** the scoped `@pexis/*` names are reserved. npm refused the unscoped `pexis`; apps install `@pexis/core` and the plugin packages.
