# Building a site with Pexis

For coding agents and people building an app on Pexis. This file ships inside the `@pexis/core` package, so it always matches the version installed: `node_modules/@pexis/core/AGENTS.md`. An app installs `@pexis/core`, `@pexis/node` to serve it, and one package per plugin it uses, all at the same version. Read it before writing code; it is short on purpose. If the app has a `pexis.config.ts`, read that first: it says where this app's pages and actions live.

Pexis is a server-rendered web framework. You define each page and each action once, and Pexis produces the HTML a person uses, the tool an AI agent calls, the head tags and structured data search engines read, and a Markdown copy for AI readers. Build checks fail when one of those would come out wrong.

## Rules

These keep a Pexis site correct for people, search engines and agents at once. Code that breaks one is wrong even if it works.

1. **HTML first.** The server sends HTML, and every page and form works with JavaScript turned off. Reach for a link, a form, `<details>`, `<dialog>` or the popover attribute before a script. `@pexis/components` has accessible ones ready.
2. **No React-style state.** There are no hooks, no `useState`, no client state library, and components are plain functions that return markup. Data lives on the server and is loaded in a page's `load`.
3. **Every change goes through an action.** Anything that writes data or has an effect is a `defineAction`, in its own file in `actions/`, and shown with `<ActionForm>`. Never handle a form post in a custom route: actions are what agents, MCP clients, the OpenAPI description, rate limits and the admin's log all see.
4. **Permissions live on the action.** Give every action that changes data either `permission: (ctx) => ...` or `public: true`. A read action without `permission` can be called by anyone, which suits a search; give it a permission if what it returns is private. Hiding a button is not a permission check.
5. **Say how risky an action is.** `risk: 'read'` (safe to repeat; a GET form), `'write'`, or `'irreversible'` (always needs the person's approval; its form asks people too: the button opens a "cannot be undone" step holding the real submit button, with no script, and Enter in a field cannot skip it). Add `confirm: true` when an agent must show the person the values before sending. `confirm: { text }` also asks people on the page, with that line in the step (on a write action, such as signing out, this adds the step; on an irreversible one it replaces "cannot be undone"; `''` shows no line). Keep `'irreversible'` for what truly cannot be taken back, since agents and the approval page treat it so. Know what that guarantees: browser agents using the Pexis client show an approval dialog, and MCP clients can only reach the action through `@pexis/approvals`, but the JSON endpoint itself cannot tell whether a person approved, so a script can call it directly, as it could submit the form. Where approval must be certain, give the action a permission that needs the signed-in person, so only their own browser session can call it. On an app where every change must be a person's, such as a staff app, set `security: { writes: 'people' }` (experimental): a JSON call to a write or irreversible action made with a person's cookie (a script or an assistant in their browser, the browser library's tools included) is refused with 403, while the page's forms, in place or not, and actions approved through `@pexis/approvals` still run. Agents with a token are governed by the scopes the person granted. It stops callers that use the JSON endpoint, not a script injected into the page, which could send the form itself; the Content Security Policy guards against that.
6. **Content written by users is untrusted.** Render reviews, comments, posts, support threads, notes written by customers or staff, and anything from another site inside `<Untrusted>`. Never put it in an action's title or description. `pexis check` warns (`agents/untrusted-content`) when pages load data and none marks anything untrusted. `<Untrusted as="p">`, `"li"`, `"span"` and the inline `"b"`, `"strong"`, `"em"`, `"s"` and `"code"` (a listing's name inside a sentence) hold text and inline markup only; content with its own paragraphs, lists or headings goes in the default `div` (or `section`, `article`, `aside`, `blockquote`), since the browser would end a `p` before them. Text that belongs in a description list or a table goes straight in its `dd`, `td` or `th` (experimental): `<Untrusted as="td">{review.text}</Untrusted>` inside a `<tr>`. These take blocks too, but throw on a stray `<dd>`, `<dt>`, row or cell, which would end them early.
7. **Never `alert()`, `confirm()` or `prompt()`.** Use `<Dialog>` from `@pexis/components`.
8. **Styles with `css` and `globalCss`.** They carry the Content Security Policy nonce for you. An inline `<script>` or `<style>` written another way needs `nonce={ctx.nonce}`.
9. **Secrets come from environment variables,** never source code. Never log form values, tokens or session IDs.
10. **AI is optional and last.** Answer from data and rules first. When a model can help, use `ctx.ai.answer()` from `@pexis/models`, which needs a fallback that works without AI. Do not call a model SDK directly, except inside a provider made with `defineProvider()` from `@pexis/ai`. Render model text inside `<Untrusted>`.
11. **Accessible by default.** Every control has a label (fields do this for you), every image has alt text, headings go in order from one `<h1>`, and everything works from the keyboard.
12. **Fix the page, not the check.** When `pexis check` reports an error, change the page. Turning a rule off needs a reason a person agreed to.

## The project

```
app.tsx          createApp(): site-wide settings, layout and plugins
pages/           one page per file; the file name is the URL
actions/         one action per file, named like the action: actions/book_table.ts
controllers/     only if you use @pexis/decorators: one @Controller class per file
components/      how pages are drawn: plain functions that return markup
layouts/         page shells: header, navigation, footer
jobs/            background work, if you use @pexis/jobs: one job per file
lib/             domain logic and data, with no markup: used by pages and actions alike
public/          files served as they are: images, fonts, icons (/logo.svg is public/logo.svg)
pexis.gen.ts     generated from the three folders by every pexis command; never edit or commit it
.pexis/          build output; never edit it
```

Page files map to URLs:

| File | URL |
|---|---|
| `pages/index.tsx` | `/` |
| `pages/menu.tsx` or `pages/menu/index.tsx` | `/menu` |
| `pages/menu/[dish].tsx` | `/menu/:dish` |
| `pages/docs/[...rest].tsx` | `/docs/*`: one or more segments, so `/docs` itself needs its own page |

Files and folders starting with `_` or `.` are ignored, as are `*.test.tsx` files. In a fresh clone, `pexis.gen.ts` does not exist until a `pexis` command runs: `npx pexis routes` writes it (new apps run it on `npm install`), so the type checker can see it. Adding a page or an action is adding its file: never edit `app.tsx` for it. `public/` never serves HTML (make a page instead, so it gets head tags, the security policy and the checks) or dotfiles. Subfolders such as `pages/bookings/` and `actions/bookings/` group work by team or area.

### Which folder may import which

| From | May import | Never |
|---|---|---|
| `pages/` | components, layouts, actions (to show their forms), lib | other pages |
| `actions/` | lib, jobs (to enqueue them) | pages, components, layouts: agents and MCP call actions with no page at all |
| `components/` | components, actions (to render a form), lib | pages |
| `layouts/` | components, lib | pages, actions |
| `jobs/` | lib, actions (to call one with `ctx.call`) | pages, components, layouts: a job runs with no page |
| `lib/` | lib | anything that renders, actions and jobs |

`pexis check` lists imports that break these as warnings under "Project structure". A Pexis app is built from what it can do: actions first, then the pages that present them, then the components pages are drawn with.

### When the standard folders do not fit

An optional `pexis.config.ts` beside `app.tsx` lists where pages and actions come from instead. Each source keeps its own rules completely: in a `files()` source the file name is the route and the action name; in a `controllers()` source the decorators are.

```ts
// pexis.config.ts
import { controllers, defineConfig, files } from '@pexis/cli/config';

export default defineConfig({
  sources: [
    files(), // pages/ and actions/
    files({ pages: 'modules/marketing/pages', actions: 'modules/marketing/actions', base: '/marketing' }),
    controllers('modules/billing/**/*.controller.tsx'), // a team that prefers classes
  ],
});
```

Folders must be inside the app, and a pattern must start with a folder (`*` matches within a name, `**` across folders). Two sources may not claim the same file, URL or action name. Without a config the app uses `files()` and `controllers('controllers')`.

### Modules: one folder per team

When several teams share an app, each can own a module: a folder laid out like a small app, listed with `module()`. Experimental.

```
modules/bookings/
  index.ts       what other modules may import
  pages/  actions/  components/  layouts/  lib/  migrations/
```

```ts
// pexis.config.ts
import { defineConfig, files, module } from '@pexis/cli/config';

export default defineConfig({
  sources: [files(), module('modules/bookings', { base: '/bookings' }), module('modules/menu')],
});
```

- The module's pages are served under `base` (`modules/bookings/pages/index.tsx` is `/bookings`), and its actions are registered like any other.
- The same import rules apply inside a module.
- Another module is used only through its `index.ts`. `pexis check` warns (`structure/modules`) when one module imports another's files directly. To use another team's action, export it from their `index.ts` and run it with `ctx.call` (see "Using another team's action" below).
- Each `.sql` file in a module's `migrations/` becomes a migration with the id `<module>.<file name>`. `pexis.gen.ts` exports them with the app's own, after them, as `migrations`; pass them on with `data({ db, migrations })`.

Give each module folder an owner in CODEOWNERS, and `pexis.config.ts` to whoever owns the app.

## Commands

| Command | What it does |
|---|---|
| `npx pexis dev` | Runs the site at http://localhost:3000 with the dev toolbar (`@pexis/devtools`, a dev dependency). Saving a file rebuilds, restarts and reloads open pages |
| `npx pexis check` | Builds, then runs every check on every page; exits 1 on errors, or when no page could be read. It visits as someone on this machine (`127.0.0.1`) who is not signed in; a page with parameters and no `entries()` is checked through the first link to it on the pages read |
| `npx pexis check --browser` | Also loads each page in Chromium for Core Web Vitals, color contrast, and a page wider than a phone's screen at 375 CSS pixels, naming the element that reaches farthest past the edge (warnings). Needs `npm install --save-dev playwright` and `npx playwright install chromium` |
| `npx pexis build` | Production build in `.pexis/build` (`--target bun` or `--target cloudflare` for other hosts) |
| `npx pexis routes` | Lists the pages and actions found, and writes `pexis.gen.ts` |
| `npx pexis ci` | Writes a CI workflow for GitHub Actions, GitLab CI, Bitbucket, Azure Pipelines, CircleCI, Jenkins or Travis CI that installs from the lockfile, type-checks, tests, runs `pexis check`, builds and audits on every push. Asks before replacing a file it did not write; running it again updates only its own steps. `--platform github` skips the question |
| `npx pexis infra` | Writes what it takes to run the app on a host: a Dockerfile, plus Terraform or OpenTofu, AWS CDK, Pulumi, CloudFormation, SAM or Bicep for AWS EC2, AWS Lambda, Google Cloud Run or Azure Container Apps (or `wrangler.toml` for Cloudflare Workers). Least-privilege roles, encrypted disks, image scanning, secrets in the cloud's secret store, nothing public but the app. For an app with `@pexis/jobs`, wakes it every minute on Lambda and Workers to run due jobs. Prints the deploy steps. Same rules as `pexis ci` for files it did not write. `--target aws-ec2 --tool terraform` skips the questions |

## Pages

```tsx
// pages/menu/[dish].tsx
import { definePage, notFound } from '@pexis/core';
import { dishes } from '../../data.js';

export default definePage({
  // Runs on the server before rendering. Return notFound() or redirect(url) to stop.
  load: (ctx) => dishes.find((d) => d.slug === ctx.params.dish) ?? notFound(),
  // Title, description, canonical link and structured data come from here.
  head: (dish) => ({
    title: dish.name,
    description: dish.summary,
    structuredData: { '@type': 'MenuItem', name: dish.name },
  }),
  render: ({ data: dish }) => (
    <>
      <h1>{dish.name}</h1>
      <p>{dish.summary}</p>
    </>
  ),
  // Pages with parameters list their public URLs, for the sitemap and the checks.
  // A page with index: false lists example addresses, for the checks only.
  entries: () => dishes.map((d) => ({ dish: d.slug })),
});
```

- Every page needs a title and a description. The checks fail without them.
- `index: false` keeps a page out of search results and the sitemap (account pages, drafts). The checks still read it, with every rule but the search ones; one that needs a signed-in person is listed as not checked. A page with parameters is read at the addresses `entries()` lists, else through the first link to one on the pages read, so a private page can list example parameters for the checks. The checks are not signed in: to check a console, run `pexis check` against a stand-in that signs in a test person, configured through environment variables. When no page is public, the checks do not ask for robots.txt or a sitemap.
- Values in JSX are escaped. Never build HTML from strings; `raw()` is for markup you wrote yourself, never for user input.
- Charts and icons can be inline SVG in JSX, drawn on the server: `svg`, `g`, `line`, `rect`, `circle`, `ellipse`, `path`, `polyline`, `polygon`, `text`, `tspan`, `title`, `desc`, `defs`, `use` and `symbol` are typed, with attributes spelled as in SVG (`viewBox`, `stroke-width`, `text-anchor`). Give a chart `role="img"` and a `<title>` first inside it, so it has a name. For an element that is not listed, add it to `JSX.IntrinsicElements` in a `declare module '@pexis/core/jsx-runtime'` block.
- `redirect('/somewhere')` only goes to this site; another site needs `redirect(url, 303, { external: true })`, and never with a URL a visitor supplied.
- Inside a component, `getContext()` returns the current request's `ctx` without passing it down.
- Headers, cookies and status go on `ctx.response` in `load` or `run`: `ctx.response.headers.set('cache-control', 'public, max-age=300')`, `ctx.response.headers.append('set-cookie', '...')`, `ctx.response.status = 410`, or `403` for a page this person may not open (the page still renders, so say why on it). Security headers and the content type cannot be set there, and redirects use `redirect()`.
- An answer to a request that carried a cookie or an `Authorization` header, or that sets a cookie, is sent `Cache-Control: private, no-store` unless `load`, `run` or middleware set `Cache-Control`, so Back after signing out never shows the last person's page from the browser's cache. A page that is the same for everyone, signed in or not, can set its own (`public, max-age=300`).
- Your own "not found" and "something went wrong" pages: `createApp({ errorPages: { notFound: { head, render }, serverError: { head, render } } })`. Keep the error page simple; if it fails, the built-in one is shown.
- `stream: true` (experimental) sends the head and the top of the layout as soon as `load` finishes, while slow async components on the page are still working. Put slow data in an async component, not in `load`, to benefit. The page's content then goes out in document order, each part as soon as it and everything before it is ready, with no script: a slow section holds up only what comes after it, so put the slowest sections last. Styles a part first uses go just before it. Once streaming starts the status is 200, so an error after that shows a short message in the page and is logged. A section that should not hold up what follows it goes in `<Later fallback={…}>` (experimental): the fallback is sent in its place, the rest of the page carries on, and the content follows at the end of the same response and is moved into place by a short inline script. Without JavaScript it shows at the end of the page, so make the fallback say where it is, or link to a page with it. Only a browser's own navigation gets this: search engines, the Markdown copies, agents and in-place updates get the content in place, and on a page without `stream: true` it does nothing.
- A page or action that takes more than 30 seconds gets 503 (`security.timeoutSeconds` changes it for the whole app). An action that does slow work inside the request, such as rendering a video, sets its own `timeoutSeconds: 300` instead, and a plugin route takes it as an option: `api.route('POST', '/render', handler, { timeoutSeconds: 300 })`. The limit ends when a response is returned, so a streamed response (server-sent events) is never cut off. Pass `ctx.signal` to `fetch()` and database calls, so they stop when the request does.
- Each page has one address: `/menu/` redirects to `/menu`, and a wrong method gets 405 with the methods that work in `Allow`. An action is the same: a read is called with GET (input in the query string) and a write with POST, and a caller sending `Accept: application/json` gets `{ ok: false, message: 'Use GET or HEAD for this address.' }`.
- Middleware (`createApp({ middleware })`) that guards part of the site checks `ctx.route`, which is what the request reaches: `ctx.route.kind === 'page' && ctx.route.page.path.startsWith('/account')`. Never `ctx.url.pathname`, the address as sent: with translations, `/fr/account` reaches the `/account` page too.
- Typed links: `import { to } from '../pexis.gen.js'` and write `<a href={to('/menu/:dish', { dish: d.slug })}>`. A link to a page that was renamed or removed, or one missing a parameter, fails to compile; values are encoded for you. `to` covers pages in `pages/` and modules; links in layouts stay plain strings, since layouts never import pages.

## Layout and styles

```tsx
// app.tsx
import { createApp, css, defineLayout, globalCss } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
// Every file in pages/ and actions/, found by the pexis command.
import { actions, pages } from './pexis.gen.js';

const base = globalCss`body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }`;
const shell = css`max-width: 40rem; margin: 0 auto; padding: 1rem;`;

const links = [
  { href: '/', label: 'Home' },
  { href: '/menu', label: 'Menu' },
];

const layout = defineLayout(({ children, ctx }) => (
  <>
    <header>
      <nav aria-label="Main">
        {links.map((link) => (
          // aria-current tells screen readers which page this is.
          <a href={link.href} aria-current={ctx.url.pathname === link.href ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
      </nav>
    </header>
    {/* A custom layout must include the <main> element. */}
    <main class={shell}>{children}</main>
  </>
));

export default createApp({
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  layout,
  styles: [base],
  pages,
  actions,
  plugins: [markdown(), openapi(), siteFiles()],
});
```

`css` styles are scoped to where they are used and only sent with pages that use them.

The scope is the element that carries the class and everything inside it, components rendered there included. A sheet's rules sit under one generated class with native CSS nesting, so `.note { color: gray }` in a page's sheet means "any `.note` inside this page's element", and it also matches a `.note` in a component the page renders. Class names are not renamed. To keep a rule to the page's own markup, write `& > .note` for a direct child, give the element its own `css` sheet instead of a plain class name, or give the component's class a more specific name. A component's own sheet does not reach out: it applies only inside the component's elements.

Values placed in a sheet with `${}` are for tokens, such as colors, sizes and other `css` classes. A value with a quote, a backslash, `url(`, a brace, a semicolon, `<` or `>` could end a string, load an address or change the rules, so it is refused: a type error when the code spells it out, and an error when the sheet is made otherwise. Write strings and `url()` in the template itself. An attribute selector needs no quotes when its value is a plain word:

```ts
const field = 'email';
const form = css`
  [name=${field}] { font-weight: 600; }
  [name='${field}.confirm'] { font-weight: 400; }
`;
```

The second rule's value has a dot, so its quotes are in the template, around the value.

### Tailwind, or any stylesheet

`css` is one way to style, not the only one. Any CSS you build into a file in `public/` works, Tailwind included, and the Content Security Policy already allows stylesheets from your own site. Link it from every page with a three-line plugin:

```tsx
import { definePlugin, html } from '@pexis/core';

// In plugins: [stylesheet('/app.css'), ...]
const stylesheet = (href: string) => definePlugin({ name: 'stylesheet', setup: (api) => api.head(() => html`<link rel="stylesheet" href="${href}">`) });
```

With Tailwind, build `public/app.css` with its command, in a second terminal beside `pexis dev`, and use its classes in `class`: `npx @tailwindcss/cli -i styles/app.css -o public/app.css --watch`. Before deploying, build it once without `--watch`, so the file exists when `pexis build` copies `public/`. Inline `style="…"` attributes work too.

Do not read a stylesheet, or any file, from beside your source with `import.meta.url`: `pexis dev`, `check` and `build` run the app from a bundle in `.pexis/`, so `new URL('./styles/app.css', import.meta.url)` looks in `.pexis/dev/styles/`, which does not exist. Serve the file from `public/` and link it as above, or keep the styles in a `.ts` module as a `globalCss` template. The commands warn where the app uses `import.meta` (`structure/source-paths`).

A file the server reads rather than serves, such as a script it injects into another page or a long SQL query, goes into the bundle as text: `import fill from './fill.js?raw'` gives its contents as a string, in `pexis dev`, `check` and `build`, and in Vitest. Add `"@pexis/cli/raw"` to `compilerOptions.types` in `tsconfig.json` (new apps have it) so TypeScript knows the import.

## Actions

```tsx
// actions/book_table.ts: the file is named after the action.
import { defineAction, field, invalid } from '@pexis/core';

export default defineAction({
  name: 'book_table', // the tool name agents see: lowercase, digits, underscores
  title: 'Book a table', // the form's name and button text
  description: 'Reserves a table. Needs a name, an email, a date and the number of guests. Returns a booking reference.',
  risk: 'write',
  confirm: true, // agents show the person the values first
  public: true, // anyone may book; otherwise give permission: (ctx) => ...
  input: {
    name: field.text({ label: 'Your name', min: 1, max: 80, autocomplete: 'name' }),
    email: field.text({ label: 'Email', format: 'email' }),
    date: field.date({ label: 'Date' }),
    guests: field.integer({ label: 'Guests', min: 1, max: 12 }),
    seating: field.choice({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] }),
    notes: field.text({ label: 'Notes', multiline: true, optional: true }),
  },
  // input is validated and typed before run() is called.
  async run(input, ctx) {
    // Rules the fields cannot express: refuse with invalid(), naming the field.
    if (input.date < new Date().toISOString().slice(0, 10)) return invalid({ date: 'Choose today or a later date.' });
    return { message: `Booked for ${input.guests} on ${input.date}.`, data: { reference: 'AST-0001' } };
  },
});
```

(`invalid` is imported from `@pexis/core` too.) A refused call gets 422 with the errors; a person sees the form again with each message under its field. A JSON call with a field the action does not have is refused the same way, so a misspelled optional field is never silently dropped.

When no single field is at fault, refuse with one message: `return invalid('That car was sold an hour ago. Nothing was changed.')`. Agents get it as the reply's `message`; a person sees it on the page. Return `invalid()` only when nothing changed. A thrown error is a failure (500) whose details are logged and never shown.

`permission` gets the checked values too, so a check about the record itself lives on the action: `permission: async (ctx, input) => !input || (await cars.ownerOf(input.car)) === ctx.user?.id`. `input` is undefined when the values fail the field checks; decide from `ctx` alone then. Someone refused learns nothing about which values would pass.

A result can carry one link with its message, such as the page for what was just made: `return { message: 'Launched.', link: { href: `/launches/${id}`, text: 'See the launch report' } }`. People see it with the message, in place too; agents get it as an absolute URL. Only a path or a URL on the site's own origin is kept; anything else is dropped and logged. Add `redirect: true` to send a person straight to the link instead, with the message shown there once: `return { message: 'Your browser is ready.', link: { href: `/browser?id=${id}`, text: 'Open your browser' }, redirect: true }`. Agents still get the link. A form sent in place (`target`) stays on the page whatever the result says, with the link in the message, so the same action can serve a card that updates in place and a form that moves on; the action never needs to know which one sent it.

A link to another site, such as the address a payment or sign-in provider returned for this person, needs `external: true` (experimental), as `redirect()` does: `return { message: 'Finish on GitHub.', link: { href: install.url, text: 'Install on GitHub', external: true }, redirect: true }`. A plain form post then answers with a short page of this site, titled with the link's text, that goes on to that address by itself and holds a plain link for when it does not, with no message left waiting on this site. It is not a 303 because browsers apply the Content Security Policy's `form-action` to a form's redirects, and a person's own sign-in or ticketing host cannot be listed in advance; this way `form-action` stays `'self'`, and Back skips the page; a form sent in place stays on the page with the link in the message; agents get the URL in `link.href`. Only write and irreversible actions may return one, since they are POSTs that the cross-site check lets only the site's own pages and agents send, whereas a read is a GET anyone can link to. The href must be a full `https:` or `http:` URL with no user name or password. Take it only from your server or a provider, never from the action's input: an action that copies a value it was sent into `href` is an open redirect, and Pexis cannot tell where the string came from. A people-only action (`agents: false`) that sends the person back to its page shows only links on this site, so it needs `redirect: true` for an external one.

By default a submitted form loads a new page: a simple page with the action's `message` and a link back to the page the form was on. That is deliberate, so every form works without JavaScript. For the result to appear in place, without leaving the page, wrap the form in a `<Region>`, give the form a `target` naming it, and add `inPlace()` (see [Updating part of the page](#updating-part-of-the-page)). The `agents/target-region` and `agents/in-place-script` checks warn when a target has no region around it, or the page has no script to use it.

| Field | Options (all take `label`, `description` for people and agents, and `optional`) |
|---|---|
| `field.text` | `min`, `max` (characters), `format: 'email' \| 'url' \| 'tel'` (url means http or https), `pattern`, `multiline`, `autocomplete`, `placeholder` (an example value, never instead of the label) |
| `field.integer`, `field.number` | `min`, `max`, `placeholder` (experimental; an example value such as `'350000'`, never instead of the label) |
| `field.date` | `min`, `max` as `YYYY-MM-DD` |
| `field.choice` | `options: [{ value, label }]`, or `options: (ctx) => …` to load them for each request ("one of your cars"); agents send the value. A select starts with a blank "Choose…" option, left out when the field is required and its value is already one of the options (a saved setting), so there is nothing to choose by mistake. `emptyLabel: 'Not checked'` (experimental) names that blank option, for an optional field whose empty answer means something; don't add an option of your own for it |
| `field.choices` | any number of `options: [{ value, label }]` (or a function of the request), as checkboxes; the value is a list of the checked values, `[]` when none is checked, so it is never required |
| `field.boolean` | a checkbox: unchecked is `false`, so it is never required. A form sends `on`; `true`, `1` and `false` work too, so a hand-written checkbox may have no `value`, `value="on"` or `value="1"` |
| `field.list` | rows of the same fields, such as the lines of an order: `fields: { … }` (any kind but `file` and `list`), `itemLabel` (each row's name: "Line 1"), `min` (default 0), `max` (default 50, at most 500). The value is a list of objects. Write actions only. See [Rows of fields](#rows-of-fields) |
| `field.file` | people-only write actions only: `accept: ['image/jpeg', 'image/png']`, `maxBytes` (at most 50 MB). The value is a `File`; with `maxCount: 10` (2 to 20) it is a list of up to that many, each within `maxBytes`. The form is sent as multipart, and JPEG, PNG, GIF, WebP and PDF files are checked to be what they claim |

A field can have a `default` (experimental): `results: field.integer({ label: 'Results', min: 1, max: 50, default: 10 })`. The form starts with it, a call that leaves the field out or empty gets it, and agents and OpenAPI see it as the schema's `default`, so the field is never required and `run` always receives a value. `field.text`, `integer`, `number`, `date` and `choice` take one; a checkbox cannot, since an unchecked box sends nothing. A default its own field would refuse throws when the action is defined.

Options loaded per request are loaded again before the values are checked, so a value counts only if it is offered to that person then. `/pexis/actions.json` lists each person's own options and is never cached for others; MCP and OpenAPI describe the field without them.

Show it on a page with `import bookTable from '../actions/book_table.js'` and `<ActionForm action={bookTable} />`. The same definition is the HTML form, the agent tool at `/pexis/actions.json` (which every page names in a `Link` header, so agents find it without reading a page), the JSON endpoint `POST /actions/book_table`, and an OpenAPI operation. The list at `/pexis/actions.json` and the OpenAPI description show each caller only the public actions and those whose `permission` allows them, asked with `input` undefined, so signed out, a staff-only app lists none of its staff actions; a check that throws leaves its action out. MCP is different: its list names every tool, and a call the check refuses asks the client to sign in, so agents learn that signing in would help; `mcp({ signIn: 'required' })` lists nothing until they do. Make `permission` answer from `ctx` when `input` is undefined (`!input || …` for a check about the record). An action with `input: {}` is a single button. The button says the action's title; `<ActionForm action={search} submitLabel="Search again" />` (experimental) changes it for one form, such as on a results page, while the form's name and the tool agents see keep the title. Field kinds: `field.text`, `integer`, `number`, `date`, `choice`, `choices`, `boolean`, `file`, `list`; more (time, radio, amount, color, range) in `@pexis/components` as `inputs.*`. Never ask for passwords in an action, and take files only in people-only actions (`agents: false`): agents are never handed them. When a form must take a secret for another system, such as an identity provider's client secret or an API token, use `field.text({ label: 'Client secret', secret: true })` (experimental) in a people-only write action, never a plugin route: it is a password input that is never filled back in, so a refused form comes back with the other values and this one empty, and the value reaches only `run`, never a notice, a log or an address. The action keeps its permission, rate limit and errors, and is left out of `/pexis/actions.json`, OpenAPI and MCP like any people-only action. Sign people in to your own site with `@pexis/auth`, not with a secret field.

A search or lookup is `risk: 'read'`: it becomes a GET form, and agents may call it without asking.

An action on one record, such as "update this deal", takes the record's id as a field marked `hidden: true` (experimental), and the page gives the value: `deal: field.integer({ label: 'Deal', min: 1, hidden: true })` with `<ActionForm action={updateDeal} values={{ deal: deal.id }} />`. The form sends it from inside an element with the `hidden` attribute, so people never see a box for it; agents still see it in the tool description and send it like any other field. It is not a secret and not a lock: check in `permission` that the person may act on the record it names. Rendering the form without a value for a required hidden field throws, and an error for it (`invalid({ deal: 'That deal was removed.' })`) is shown above the button, where people can read it. Files, lists and the fields of a list's rows cannot be hidden.

A once-only value, such as a request id the action passes on to a backend as an `Idempotency-Key`, is a text field with `hidden: 'once'` (experimental): `request: field.text({ label: 'Request', hidden: 'once' })`. The form fills it with a new random id each time it is rendered, so the page gives no value. A refused form keeps the id it sent, so sending it again is the same request; after success the form gets a new one. It is not used to find which copy of a form in a region was sent, as a record's id is. A script or an agent that sends none gets one, so `run` always has a value. Do not make such an id a plain `hidden: true` field with a random value: each copy of the form would then look like a different record, and a refused form would lose its errors and what was typed.

A long form reads better in groups. Give fields a `section` (experimental) and the fields next to each other with the same section are rendered in one `<fieldset>` whose `<legend>` is the section: `address: field.text({ label: 'Address', section: 'Property' })`. Keep each section's fields together in `input`, since the form keeps their order; a section split in two throws. Style the groups with `.px-section`. Sections change nothing for agents.

An `<ActionForm>` always renders every field of its action: there is no option to render only some of them. One form is one tool, so a form with fields left out would describe a different tool from the one agents are given, and fields split across several `<form>`s are not sent together without a script. To lay a long settings form out as several cards, give its fields sections and style `.px-section` as the cards: each is a `<fieldset>` inside the one form, so a grid on the form (`display: grid; grid-template-columns: repeat(auto-fit, minmax(18rem, 1fr))`) places them side by side, and the form still has one Save button. When each card should save on its own, make each card its own action. A value the page supplies, such as the record's id, is a field with `hidden: true`.

### Rows of fields

When the input is a list of like things, such as the lines of an order or the guests on a booking, use `field.list`:

```tsx
// actions/order_ahead.ts
import { defineAction, field } from '@pexis/core';

export default defineAction({
  name: 'order_ahead',
  title: 'Order ahead',
  description: 'Orders dishes ahead of a booking. Needs one line for each dish, with how many. Returns the number of dishes.',
  risk: 'write',
  public: true,
  input: {
    name: field.text({ label: 'Name on the booking' }),
    lines: field.list({
      label: 'Dishes',
      itemLabel: 'Dish',
      min: 1,
      max: 10,
      fields: {
        dish: field.choice({ label: 'Dish', options: [{ value: 'soup', label: 'Soup' }, { value: 'tart', label: 'Tart' }] }),
        quantity: field.integer({ label: 'How many', min: 1, max: 20 }),
      },
    }),
  },
  run(input) {
    // input.lines is { dish: 'soup' | 'tart'; quantity: number }[], checked row by row.
    const count = input.lines.reduce((sum, line) => sum + line.quantity, 0);
    return { message: `Ordered ${count} dishes for ${input.name}.` };
  },
});
```

The form shows one fieldset per row, named "Dish 1", "Dish 2", with a Remove button on each and an Add button under them, hidden at `min` and `max`. Without JavaScript, Add and Remove send the form and get it back with a row more or less, the values kept and nothing run; with JavaScript, a small script the page loads only when it has a list does the same in the page and moves focus to the right place. Enter in a field submits the action, never a Remove button. An error in a row names it ("Dish 2: How many must be at least 1.") and is keyed `lines.1.quantity`, which is also how to refuse a row from `run()`: `return invalid({ 'lines.1.quantity': 'We have only 4 tarts left.' })`.

Agents get the list as an array of objects (`"lines": [{ "dish": "soup", "quantity": 2 }]`) and an agent in the browser fills exactly the rows it sends, so the person sees each one. Lists are refused in read actions, because rows do not belong in a link.

AI agents working in a person's browser read the `px-` attributes `<ActionForm>` puts on the form, so they see the action with no script on the page. To also offer the tools as `window.pexis` and through WebMCP where a browser supports it, with approval in an in-page dialog, add `agentTools()` from `@pexis/client/plugin`: it puts one small module script on every page, so it is opt-in. The tools follow the page: after an in-place update or a page loaded into the layout, an agent is offered the actions now on the page, not the last page's.

### Updating part of the page

Experimental. Wrap the part of the page that should change in a `<Region>`, and give the forms inside it a `target` naming that region. With JavaScript on, a submission replaces the region instead of loading a new page:

```tsx
import { inPlace } from '@pexis/client/plugin';
import { ActionForm, Region } from '@pexis/core';
// plugins: [inPlace()]
// In a page:
<Region id="booking">
  <ul>{bookings.map((b) => <li>{b.name}, {b.date}</li>)}</ul>
  <ActionForm action={bookTable} target="booking" />
</Region>
```

On submit, a small script (sent only to pages with a region) sends the same form to the same action endpoint with `fetch`. The server runs the action, renders the page again for the same person, and sends back the region with the action's message just above the form that was sent, so the list above already shows the new booking. The form that was sent comes back as the person left it, with each error under its field when values need fixing; after success, a form the page gives its own `values` (a saved setting, a row's id) keeps them. Focus moves to the message, or to the first field with an error, and the page scrolls only as far as it must to show it. A form inside a `<details>` or a `<dialog>` in the region comes back with it closed, so the script opens each one around where focus goes. In a long grid of cards with a form each, the message lands in the card that was used, so the person stays where they were; if that form is gone (the row was removed, or its Shortlist button became Move back), the message goes at the top of the region. Give each card's form its record as a `hidden: true` field (`values={{ listing: id }}`): the card is then found by that value, so it is never mistaken for the next card when one before it changed. With JavaScript off, or before the script loads, the form posts as always and the full result page comes back. It adds no client state: the server renders every version.

- A region can hold several forms, such as a Remove button on each row. Give each copy of the same action its own `idPrefix`, and give one-row forms their row's `values`: those keep them.
- A search or filter that goes to a page updates in place too: inside `<Region id="results">`, a plain `<form method="get" action="/menu" px-target="results">` gets back the region as the page renders it for that address, and the address bar shows the new address, so a reload or a shared link shows the same results.
- Links page a region in place too, such as the next page of a list: `<a href="/deals?page=2#deals" px-target="deals">Next</a>` inside `<Region id="deals">` gets back the region as the page renders it for that address, adds the address to the history as a link would, and leaves the rest of the page where it was, scroll included. Back and Forward show the list for their address. End the `href` with `#` and the region's id: with JavaScript off the link loads the whole page, and the fragment opens it at the list instead of the top. Keep the list's filters in the link's query (`?type=duplex&page=2`), since a page load keeps nothing else. A click with Ctrl, Command or Shift, or the middle button, still opens a new tab or window.
- An action's form must be inside its region, since the reply brings it back with its message and errors. A link, or a GET form that goes to a page (a search or a filter), can be anywhere on the page: a search box in the site's header can update the results further down, keeping what the person typed, and focus moves to the results it changed. To have an action's form change another part of the page, wrap the form in its own region and name the other part in `also` (below). A region id must be unique on the page, and a region can be in the page or in its layout.
- One reply can update other parts of the page too, such as a cart count in the site's header that changes when a form adds to the cart. Wrap each in its own `<Region>` and name them in `also`: `<ActionForm action={addToCart} target="dishes" also={['cart-count']} />`, with `<Region id="cart-count">{count} in your cart</Region>` in the layout. A link takes `px-also="cart-count"`. The server renders them from the same rendering of the page as the target and sends them in the same reply. Focus stays with the form's own region, so say what changed in the action's message too ("Added soup. 3 in your cart."): someone using a screen reader hears the message, not the count. A region in `also` that holds the target, or sits inside it, is left alone (it is updated with it already), and `pexis check` warns about it and about an id the page does not have. With JavaScript off the whole page loads, so every part is current anyway.
- The page renders again through the app's own `middleware`, as a visit to it would, so a page that middleware guards stays guarded. Plugin middleware is not run again: the session and the database are the ones the action used.
- While a request is out the region has `aria-busy="true"`: style `[aria-busy="true"]` to show it is working. The message has the class `px-result`, with `data-kind="ok"` after success and `data-kind="error"` otherwise, as on `.px-notice`: `.px-result[data-kind="error"]` gives errors their own color.
- People-only actions (`agents: false`, staff actions included) refuse a target: they need a real page submission. A request that asks for JSON or sends a JSON body is refused with 403 too, since an HTML form cannot send `application/json`. After one, the person is sent back to the page the form was on, which shows the message (and the result's link) once at the top, focused, with no script. A refused permission and a failure go back too, with `data-kind="error"` on the message (`.px-notice[data-kind="error"]` to style it; a success has `data-kind="ok"`). The message travels in a short-lived cookie, never the URL. Without a page of the site to go back to, the full result page is shown, as for other actions.
- A form post refused by the rate limit (60 changes a minute per visitor by default, `security.rateLimit`) is answered with 429 and the action's form, filled in as the person left it, under a message that says how many seconds to wait, so they send it again without retyping. The values go back in that one answer and are kept nowhere. A people-only action's post goes back to its page the same way instead, with the wait in an error notice and nothing typed: its form is your page's own, which may hold what the generated form lacks, such as a captcha whose token works once. So does any post when filling the form in would cost much (a body over 64 KB, a multipart form, options loaded per request, or a request without Fetch Metadata). Scripts and agents get 429 with `Retry-After`.
- A refusal from a people-only action (`invalid()`, with field errors or only a message) shows the action's own form, with the message, each error under its field and the values kept. A hand-written form cannot show those, so set `errorsGoBack: true` on the action: the person goes back to the page with each problem named in the message.
- On a long page, a hand-written form can name where the message goes: `<input type="hidden" name="px-near" value="car-12">` puts it just before the element with `id="car-12"`, focused, so the page opens there. (Not a `#car-12` address: browsers skip focusing the message when there is one.)
- An action that takes a while can show text while it runs: `ctx.partial(text)` with the text so far, each call replacing the last. With JavaScript on, it appears in the region just before the form, as plain text marked untrusted, and the action's result replaces it; style it with `.px-partial`. With JavaScript off and for agents, it does nothing, and the result comes whole. A script of your own that asks for JSON gets the text too when it sends `Px-Stream: 1` (experimental): the reply is server-sent events, `append` and `replace` with the text, then `done` with `{ status, result }`, where `result` is the JSON it would have got; `callTool(name, input, { onText })` from `@pexis/client` reads it for you. An action that finishes before showing text answers with plain JSON either way. It is not read aloud piece by piece: the region stays `aria-busy` until the result, and focus then moves to the message. The reply's headers go with the first text, so a cookie set after it (a new session) does not reach the browser: start the session first. "Showing the answer as it is written" under AI shows it with a model.
- `css` classes the page did not use when it loaded, such as those on the first row of a list that was empty, arrive with the reply: the script adds their rules to the page once, with the page's nonce. `globalCss` and a stylesheet of your own are on every page already.

The notice after a people-only action has no look of its own either: the core sends no styles, so unstyled it is a line of plain text above the page, easy to miss over a dark hero. Style it once for the whole site, and give errors their own color:

```ts
// createApp({ styles: [base, notices] })
const notices = globalCss`
  .px-notice { max-width: 40rem; margin: 1rem auto; padding: .75rem 1rem; font-size: 1rem; color: #1b2733; background: #fff; border-left: 4px solid #1d6b3a; border-radius: 8px; }
  .px-notice[data-kind="error"] { border-left-color: #a3261b; }
`;
```

Use `.px-notice`, not `main > .px-notice`: with `px-near` it sits just before the element named, wherever that is. Keep the focus outline, since the notice is focused when the page opens. With `@pexis/components`, `var(--px-surface)`, `var(--px-success)` and `var(--px-danger)` match its `<Notice>`.

### Loading pages into the layout

Experimental. A site whose header holds a menu, a player or a cart can keep it while the person moves between pages: wrap the page's content in the layout in a `<Region navigate>`, and keep `inPlace()` in the plugins. Then every link to another page of the site loads only that page's content into it; nothing else on the page changes.

```tsx
const SiteLayout = defineLayout(({ children }) => (
  <>
    <header>
      <Region id="site-nav">
        <nav aria-label="Main">
          <NavLink href="/">Home</NavLink> <NavLink href="/menu">Menu</NavLink>
        </nav>
      </Region>
    </header>
    <main>
      <Region id="page" navigate>
        {children}
      </Region>
    </main>
  </>
));
```

- Links need nothing added: a plain `<a href="/menu">` goes there. The page's title, description and language change, the address and the history follow, the page shows from its top (or from the element its `#fragment` names), and focus moves to its `<h1>`, so a screen reader starts the new page as it would after a page load. Back and Forward bring each page back where the person left it.
- The layout's other regions come back with each page, rendered for it: put anything in the layout that changes from page to page in a `<Region>` of its own, like the menu above, whose `aria-current="page"` then follows the page. Anything else in the layout stays exactly as it was, including what the person opened or typed.
- A page with another layout, an address that is not a page (a plugin's route, a missing page), a file (`/feed.xml`, a page's `.md` copy) and Pexis's own addresses (`/pexis/`, `/actions/`) load as pages, as do links with `target` or `download`, clicks meant for a new tab, and links inside `<Untrusted>`. A second click while a page is loading goes to the second page.
- A page that needs a script the one before it did not, such as a live region or a list with Add buttons, gets it added. When the site has a newer version of a script the open page runs, the next link loads the page instead, so the new version runs alone.
- Only module scripts from the site itself can be added this way. A plugin that ends pages with anything else (an inline script, another site's script) makes links load pages, as without JavaScript.
- With JavaScript off, or before the script loads, links load pages as always. Search engines and agents get whole pages either way.

### Using another team's action: `ctx.call`

When code needs what another action does, call the action rather than its files. Experimental.

```tsx
// modules/bookings/actions/book_dish.ts
import { defineAction, field, invalid } from '@pexis/core';
import { checkDish } from '../../menu/index.js'; // the menu team exports its action

export default defineAction({
  name: 'book_dish',
  title: 'Book a dish',
  description: 'Reserves a dish for collection today. Returns a reference.',
  risk: 'write',
  public: true,
  input: { dish: field.text({ label: 'Dish', max: 40 }) },
  async run({ dish }, ctx) {
    const found = await ctx.call(checkDish, { dish });
    if (!found.ok) return invalid({ dish: found.message });
    return { message: `Reserved ${dish}.` };
  },
});
```

`ctx.call` runs the other action's permission check and validation, as the person making this request, never with more rights, and records it in the activity log. It returns what an agent would get: `{ ok: true, message, data }`, or `{ ok: false, outcome, message }` (with `errors` when the outcome is `invalid`).

A call cannot carry more risk than the request it is in. A page's `load` may call only `read` actions; an action may call actions of the same risk or lower; an action with `confirm: true` only from another that has it. Breaking these throws, because it is a mistake in the code.

## Decorators (optional)

Teams used to Angular, Java or C# can write pages and actions as classes with `@pexis/decorators`. They compile to the same definitions, so everything above still applies. Put each class in `controllers/`:

```tsx
// controllers/bookings.tsx
import { Action, actionFor, Controller, Field, Page } from '@pexis/decorators';
import { ActionForm } from '@pexis/core';

class BookingInput {
  @Field.text({ label: 'Your name', max: 80 }) name!: string;
  @Field.integer({ label: 'Guests', min: 1, max: 12 }) guests!: number;
}

@Controller('/bookings')
export default class Bookings {
  @Page('/', { head: { title: 'Book a table', description: 'Reserve a table.' } })
  home() {
    return <ActionForm action={actionFor(this.book)} />;
  }

  @Action({ name: 'book_table', title: 'Book a table', description: 'Reserves a table. Returns a reference.', risk: 'write', confirm: true, public: true, input: BookingInput })
  book(input: BookingInput) {
    return { message: `Booked for ${input.guests}.` };
  }
}
```

Field decorators are `@Field.text()`, `integer`, `number`, `date`, `choice`, `choices`, `boolean`, `file`, `list` and `@Field.custom(kind, options)`. `@Field.list({ label, row: LineInput })` takes a class whose own fields are the row's. Use one style per area: a whole folder of functions, or a whole folder of classes. `pexis.config.ts` (above) can give different areas different styles.

## Plugins

Add each to `plugins` in `createApp`. Each is one line, and none turns itself on.

| You need | Add | From |
|---|---|---|
| Markdown copies of pages for AI readers | `markdown()` | `@pexis/markdown` |
| robots.txt and sitemap.xml | `siteFiles()` | `@pexis/site-files` |
| An OpenAPI description of the actions | `openapi()` | `@pexis/openapi` |
| Sessions and `ctx.user` | `sessions()` | `@pexis/sessions` |
| Sign-in with Google, Microsoft, GitHub, Apple or any OpenID provider | `auth({ providers })`, after `sessions()` | `@pexis/auth` |
| A database at `ctx.db` | `data({ db, migrations })` | `@pexis/data` |
| Translations at `/fr/...` | `i18n({ locales, defaultLocale, messages })` | `@pexis/i18n` |
| A password-protected, read-only admin | `admin({ password: process.env.PEXIS_ADMIN_PASSWORD })` | `@pexis/admin` |
| Changes by named staff, with an audit log | `admin({ password, staff, audit })` and `staffAction()`, after `auth()` | `@pexis/admin` |
| Staff approve what visitors wrote before it shows | `moderationQueue({ name, title, path, pending, approve, reject })` | `@pexis/admin` |
| AI answers with a fallback and a token budget | `models({ large })` | `@pexis/models` |
| The actions as MCP tools for AI apps | `mcp()` | `@pexis/mcp` |
| A person approving what an AI app asks for | `approvals()` | `@pexis/approvals` |
| Traces and model spend in an OpenTelemetry collector (`OTEL_*` variables); each page's `load` and async components, and calls to other services, traced and shown in devtools in development | `telemetry()`, `tracedDatabase(db)`, `tracedUsage(store)`, `tracedFetch(name, url, init)` | `@pexis/telemetry` |
| Email at `ctx.mail`, through SendGrid, Amazon SES, Resend, Postmark or SMTP (`PEXIS_MAIL_*` variables) | `mail(mailer(configFromEnv(process.env)))` | `@pexis/mail` |

### Data

Migrations are SQL files in `migrations/`, such as `migrations/001-bookings.sql`. Each file is one migration, its id is the file name, and they run in name order, before modules' migrations. `pexis.gen.ts` exports them all as `migrations`. The database records each one it has run in a `pexis_migrations` table, by id, so each runs once, and two people adding migrations on separate branches don't collide. Never edit a migration that has run; add a new file. Another folder: `defineConfig({ migrations: 'db/migrations', sources: [...] })`.

Each server runs the migrations it hasn't seen before its first request. Servers that start together, as serverless hosts and rolling deploys do, still run each migration once: on Postgres and MySQL they take turns, and on SQLite, libSQL and D1 a second attempt rolls back. MySQL commits each schema change as it runs, so a MySQL migration that fails part way can leave its earlier statements applied: keep each one to a single change.

**Change tables in steps the old code survives.** While a deploy rolls out, servers running the old code and servers running the new code share one database, and the migrations run as soon as the first new server starts. So never drop or rename something the old code still uses. Expand, then contract:

1. **Add** the new column or table, with a default or allowing NULL, so the old code's inserts still work. Deploy.
2. **Switch** the code to the new column. A migration copies over the old rows. Deploy.
3. **Remove** the old column in a later migration, once no server runs the code that used it. Deploy.

```ts
import { data, sql } from '@pexis/data';
import { connect } from '@pexis/data/connect';
import { migrations } from './pexis.gen.js';

// file:data.db (SQLite, built in), postgres://, mysql:// or libsql://. Install only that database's client.
const db = await connect(process.env.DATABASE_URL ?? 'file:data.db');
// plugins: [data({ db, migrations })]

// In load() or run(): every ${value} is a bound parameter, never pasted into the SQL.
await ctx.db.run(sql`INSERT INTO bookings (name) VALUES (${input.name})`);
const rows = await ctx.db.all(sql`SELECT name FROM bookings ORDER BY id DESC`);
```

Writes that must happen together go in `ctx.db.transaction(async (tx) => …)`, or in ``ctx.db.batch([sql`…`, sql`…`])``, which runs them all or none on every database, D1 included, which has no transactions. A batch resolves to what each statement changed, in order, as `run()` answers: `const [, moved] = await ctx.db.batch([insert, update]); if (moved.changes === 0) …`.

**Another database library works too.** `load()` and `run()` are plain TypeScript, so Drizzle, Prisma, Kysely or any database client can do the queries: create the client once in `lib/`, import it, and call it, as in any Node app. Pexis's own `sql` is one option, not a requirement. The shared stores for sessions, rate limits, approvals and the rest still come from `@pexis/data`, so an app on several servers also gives `connect(process.env.DATABASE_URL)` to those stores; both can use the same database. On serverless hosts, use the library's HTTP or pooled driver, as you would elsewhere.

Search, experimental: `searchIndex(db, { name: 'menu' })` from `@pexis/data` finds documents by their words on every database. Give it an embedder (`await loadEmbedder(configFromEnv(process.env, 'PEXIS_AI_EMBED'))` from `@pexis/ai`) and it also finds by meaning ("something warm" finds the soup), falling back to words if the model is down. Each hit says whether it matched by words, meaning or both.

```ts
const menu = searchIndex(db, { name: 'menu', embedder });
await menu.put('leek-soup', 'Leek soup with potatoes', { title: 'Leek soup', url: '/menu/leek-soup' });
const hits = await menu.query(input.q, { limit: 10 }); // [{ id, score, meta, by }]
```

### Sign-in

```ts
import { auth, google, requireUser } from '@pexis/auth';
// plugins: [sessions(), auth({ providers: [google({ clientId: process.env.GOOGLE_CLIENT_ID!, clientSecret: process.env.GOOGLE_CLIENT_SECRET! })] })]

// A page for signed-in people only:
// load: (ctx) => requireUser(ctx) ?? loadAccount(ctx.user!)
// An action for signed-in people only:
// permission: (ctx) => ctx.user !== null
```

Before something sensitive (changing an email, deleting an account), ask people to sign in again when their sign-in is old, and check it on the action too:

```ts
import { requireRecentSignIn } from '@pexis/auth';
import { signedInWithin } from '@pexis/sessions';
// The page with the form:  load: (ctx) => requireRecentSignIn(ctx, 300) ?? loadSettings(ctx.user!)
// The action itself:        permission: (ctx) => signedInWithin(ctx, 300)
```

The provider is asked for the person's credentials again (`prompt=login`), and providers that speak OpenID Connect (Google, Microsoft, Apple, `oidc()`) must prove it with a recent `auth_time`. Only a sign-in that proved it, or a password, counts as recent: an ordinary provider sign-in may have been remembered by the provider, and GitHub does not speak OpenID Connect, so a GitHub sign-in never counts. Code that signs people in itself passes `ctx.session.signIn(user, { fresh: false })` when the sign-in proved nothing.

`ctx.user` is a copy made at sign-in. When you remove, ban or demote someone, end their sessions so the change counts now, not at their next sign-in:

```ts
import { endSessions } from '@pexis/sessions';
// In the action that bans someone, after the change:
// await endSessions(ctx, input.user);
```

It signs them out everywhere from their next request (experimental), and with `oauthServer()` it also removes the apps they connected. `{ keepCurrent: true }` keeps the session making the request, with a new id, when it is theirs. `@pexis/auth` already does this after a password reset or change and when two-factor sign-in changes. A plugin that holds other access for a person ends it too with `whenSessionsEnd(ctx, (userId, at) => ...)` from its middleware.

Sessions end after `idleSeconds` without a visit. Someone reading or filling in a long form sends no requests, so with a short limit warn them first (WCAG 2.2.1, experimental):

```ts
sessions({ store, idleSeconds: (user) => (user ? companyLimit(user) : 7 * 86_400), idleWarning: { secondsBefore: 120 } })
```

On pages for a signed-in person, a dialog appears two minutes before the end with "Stay signed in"; typing or clicking also keeps the session going, and every tab of theirs knows when another one did. When the time runs out the page goes to `/auth/sign-in?returnTo=` itself (`signInUrl` changes it), so they come back to the same page. The server keeps the limit either way, so nothing changes with JavaScript off. `idleSeconds` as a function (experimental) gives each person their own limit, such as their company's.

### Sign-in with an email and a password

For accounts of your own, with or without providers beside them:

```ts
import { auth } from '@pexis/auth';
import { accountStore } from '@pexis/data';
import { configFromEnv, mail, mailer } from '@pexis/mail';
// plugins: [sessions({ store: sessionStore(db) }), mail(mailer(configFromEnv(process.env))), auth({
//   providers: [],
//   passwords: {
//     store: accountStore(db),
//     twoFactor: { key: process.env.PEXIS_TWO_FACTOR_KEY!, required: (user) => isStaff(user) },
//   },
// })]
```

- **Pages it adds:** `/auth/sign-in` gains an email-and-password form, `/auth/sign-up` creates accounts (`signUp: false` turns it off), `/auth/password/forgot` emails a reset link, and `/auth/account` changes the password and turns two-factor sign-in on or off. All of them work with JavaScript off.
- **Reset email:** sent through `@pexis/mail` when it is installed, or by your own `sendResetLink(account, link)`. With neither, there is no "Forgot your password?".
- **Inviting people, without email:** `const signIn = auth({ … })`, then in a staff action, after creating the account with an empty `passwordHash` (it cannot sign in yet), `await signIn.passwordLink(account.id)` returns a one-time link to choose a password, for 72 hours by default. Show it to staff (`link: { href, text }` in the result) or send it yourself. It does not mark the email verified.
- **How passwords are kept:** scrypt hashes (`scrypt$N$r$p$salt$hash`), never the password. An account moved from another app in that form signs in as before, and its hash is made stronger at the next sign-in. New passwords need at least 12 characters, with no rules about symbols (NIST's advice). `hashPassword()` makes a hash for accounts you create yourself.
- **Two-factor sign-in:** codes from an authenticator app (TOTP), with ten one-time recovery codes shown once. Each person's TOTP secret is encrypted with AES-256-GCM under `key`: 32 random bytes from the environment (`openssl rand -base64 32`), never in source code. `required` makes it compulsory for everyone or for some people, such as staff; they set it up on their next sign-in.
- **Guessing:** sign-in tries are limited to 8 per account and 20 per client address in 15 minutes, right passwords included, so guesses sent at the same moment are counted too; wrong emails and wrong passwords get the same answer in the same time, and reset requests answer the same, in the same time, whether or not the account exists (the link is made and sent after the answer). Each two-factor code and recovery code works once, even for two requests at the same moment.
- **After a password changes:** a reset, a set-password link or a change cancels every other reset link and signs the account out everywhere else (a change keeps the session that made it). Turning two-factor sign-in on or off does the same. Replacing two-factor that is already on needs a sign-in in the last five minutes and a code from the current app or a recovery code.
- **Your own users table:** `store` is a small interface (`byEmail`, `get`, `create`, `update`, `updateIfUnchanged`, and three methods for reset tokens), so it can read and write the table you already have instead of `accountStore(db)`. `updateIfUnchanged(id, read, patch)` changes the account only if it is still the one read, in one step (a conditional `UPDATE`), and says whether it did; `sameAccount(stored, read)` from `@pexis/auth` (experimental) is the comparison Pexis's own stores make. `create` returns the account as stored, so a table that numbers its own rows returns its id, and the person is signed in with that. `passwordProblem(password, email)` gives the same rules for passwords you set on your own pages.

These are sign-in pages, never actions: actions are offered to agents, and agents are never given passwords.

### When another system owns accounts

When an existing API checks passwords, two-factor codes and single sign-on itself and sets its own session cookie, it never hands out password hashes, so `auth({ passwords })` does not fit. Ask it who is signed in instead (experimental):

```ts
import { sessions } from '@pexis/sessions';
// plugins: [sessions({ store, userFrom: (ctx) => whoIsSignedIn(ctx) })]
async function whoIsSignedIn(ctx: Context) {
  const res = await fetch(`${process.env.ACCOUNTS_API}/me`, {
    headers: { cookie: ctx.request.headers.get('cookie') ?? '', 'x-client-address': ctx.clientAddress ?? '', 'user-agent': ctx.request.headers.get('user-agent') ?? '' },
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) return null;
  const me = await res.json();
  return { user: { id: me.id, name: me.name, email: me.email }, signedInAt: Date.parse(me.authenticatedAt) };
}
```

- **What it gives you:** its answer is `ctx.user`, asked once per request, so `requireUser`, permissions, staff actions, approvals and the MCP sign-in work. `signedInAt` (ms since the epoch, or leave it out) is what `requireRecentSignIn` and `signedInWithin` read; without it no sign-in counts as recent (`signInTimeKnown(ctx)` says so). A lookup that throws counts as signed out and is logged.
- **Your sign-in page:** `sessions({ userFrom, signInPath: '/sign-in' })` (experimental) is where `requireUser`, `requireRecentSignIn`, the MCP consent page and the idle warning send people, with `returnTo`.
- **What stays with that system:** signing in and out. `ctx.session.signIn()` and `signOut()` throw; Pexis's own session keeps only values such as a half-finished wizard, never the user.
- **Its sign-in pages on your site:** a people-only write action per step, with the password as `field.text({ label: 'Password', secret: true, autocomplete: 'current-password' })`, so the form gets the action limiter, errors and kept values. In `run`, call the API with the email and password, then pass its cookie on with `ctx.response.headers.append('set-cookie', cookie)` for each one in `res.headers.getSetCookie()`; a second step needed returns a link to the code page, a refusal returns `invalid({ password: 'That email and password do not match.' })`. Never log the body you send.
- **Passing the visitor on:** send `ctx.clientAddress` (set by the adapter from `trustedProxies`), never a forwarded header the visitor wrote, and the user agent, so the API's rate limits and session list see the person and not your server. Give every call a timeout, so a slow API makes a page fail fast rather than hang.

### Links with a token in the fragment

Put a one-time token (verify, reset, invite) in the query (`?token=`) when the page that opens it checks it on the server: it works with JavaScript off, and Pexis sends `Referrer-Policy: strict-origin-when-cross-origin`, so other sites never see it. Put it in the fragment (`#token=`) when it must never reach a server log or a proxy either; the page then needs a script (experimental):

```tsx
import { FragmentToken, fragmentTokens } from '@pexis/client/plugin';
// plugins: [fragmentTokens()]
const verifyEmail = defineAction({ name: 'verify_email', title: 'Verify email', description: 'Checks the emailed token.', risk: 'write', public: true, agents: false,
  input: { token: field.text({ label: 'Token', hidden: true, max: 200 }) },
  run: async ({ token }) => ((await checkToken(token)) ? { message: 'Your email is verified.', link: { href: '/account', text: 'Your account' }, redirect: true } : invalid('That link has expired. Ask for a new one.')) });
// The page the link opens, /verify#token=...:
<FragmentToken action={verifyEmail} field="token"><p>This link finishes in your browser. Turn on JavaScript and open it again.</p></FragmentToken>
```

The script takes the token out of the address bar and history, then posts it to the action, which sends the person on. The action must be people-only (`agents: false`) and take the token in a hidden text field. The children show with JavaScript off, or when the address has no token.

### Email

```ts
import { configFromEnv, mail, mailer } from '@pexis/mail';
// plugins: [mail(mailer(configFromEnv(process.env)))]
// In an action or a page's load:
await ctx.mail.send({ to: input.email, subject: 'Your booking', text: `See you on ${input.date}.`, html: <p>See you on {input.date}.</p> });
```

- **Which provider:** `PEXIS_MAIL_PROVIDER` is `sendgrid`, `ses`, `resend`, `postmark` or `smtp`, and `PEXIS_MAIL_FROM` the sender (`Desk <desk@example.com>`), which the provider must allow. Each reads its secret under its usual name: `SENDGRID_API_KEY`, `RESEND_API_KEY`, `POSTMARK_SERVER_TOKEN`; for SES, `AWS_REGION` and the `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and `AWS_SESSION_TOKEN` that AWS Lambda sets, or no key at all on a server whose role allows `ses:SendEmail` (ECS, or EC2 through IMDSv2; a container on EC2 needs the instance's metadata hop limit at 2 or more); for SMTP, `PEXIS_MAIL_SMTP_URL` (`smtps://user:password@host:465`). Changing provider changes no code, and no vendor SDK is installed.
- **In a background job** (`@pexis/jobs`), `ctx.mail` works as in an action. **Outside any request** (a script): keep the mailer, `const sender = mailer(configFromEnv(process.env))`, give the app `mail(sender)`, and call `await sender.send(...)`. It is `null` when no provider is set, so check.
- **In development:** with no provider set, nothing is sent: each email is shown at `/pexis/mail`, where its links work. It answers only on localhost (`localhost`, `127.0.0.1`, `[::1]`); anywhere else it is a 404. In production, no provider is an error at startup.
- **What is checked:** addresses, a one-line subject, and a plain-text body, which every email has. The HTML body is JSX, escaped like a page. SMTP needs TLS except to a server on the same machine, and runs on Node and Bun; on Workers use an HTTPS provider.
- **Failures:** `send` throws `MailError`, whose message names the provider and status, never an address or the content, so it is safe to log. Sending to someone is an outside effect: an action that does it cannot be undone.

### Background jobs

Experimental. Work that should not hold up the response, or that runs on a schedule:

```ts
// jobs/send-receipt.ts
import { field } from '@pexis/core';
import { defineJob } from '@pexis/jobs';

export const sendReceipt = defineJob({
  name: 'send_receipt',
  input: { booking: field.text({ label: 'Booking' }) },
  async run(ctx, input) {
    const to = ctx.user?.email; // the person who enqueued it
    if (!to) return;
    await ctx.mail.send({ to, subject: 'Your booking', text: `Reference ${input.booking}.` });
  },
});

// app.tsx: plugins: [..., jobs({ jobs: [sendReceipt], store: jobStore(db), loadUser: (id) => findUser(db, id) })]
// In an action's run():
await ctx.enqueue(sendReceipt, { booking: reference }, { key: reference });
```

- **Who it acts for:** the person who enqueued it. Pass `loadUser`, the same loader the app gives `oauthServer`: it looks the person up again before each attempt, so `ctx.user` has their roles as they are now, and when it returns null (an account deleted or banned since) the job fails without running. Without `loadUser`, `ctx.user` is the person as they were when the job was enqueued, even after they lose their roles. `ctx.agent` is set (`clientId` `job:send_receipt`), so a job is treated like an app acting with their permission: actions that need approval, people-only actions and staff actions refuse it. Change the person's things through `ctx.call(action, input)`, so the action's permission check runs as them. A scheduled job acts for no one.
- **Schedules:** `everySeconds: 3600` runs the job every hour with an empty input, the first time one interval after the app first starts with it. Its fields must all be optional.
- **At least once:** a failed attempt is tried again 30 seconds later, then 1, 2 and 4 minutes, up to an hour apart (`attempts`, 5 by default). An attempt that runs past `timeoutSeconds` (60 by default) or whose server stops runs again, so make the work safe to repeat: check whether it is already done. `key` stops the same work being enqueued twice for 7 days after it finishes.
- **When the server stops:** a deploy, or `pexis dev` reloading after a save. The Node and Bun servers call `app.stop()` on SIGTERM and SIGINT: `ctx.signal` is aborted in every running job, and each attempt cut off is recorded at once, so the job runs again as soon as a server is back (or fails, saying why, when it was the last attempt) instead of waiting for its lease to end. `pexis dev` prints `reload interrupted job send_receipt` when that happens. A server that must keep answering after the signal, such as one whose load balancer moves to the new server only once this one stops, passes `stopOnSignals: false` to `serve()` and, when its own drain is done, calls `server.close()` and `await app.stop()` itself. Only work that listens to `ctx.signal` stops, so pass it to everything slow: `fetch(url, { signal: ctx.signal })`, and for a command `spawn('ffmpeg', args, { signal: ctx.signal })`, which kills the child when the signal aborts. A command that starts processes of its own leaves them running when only it is killed: start it in a group of its own and stop the whole group:

  ```ts
  const child = spawn('scraper', ['--all'], { detached: true, stdio: 'ignore' });
  const stop = () => process.kill(-child.pid!, 'SIGTERM'); // the minus sign: the whole group
  ctx.signal.addEventListener('abort', stop, { once: true });
  await once(child, 'exit'); // from node:events
  ctx.signal.removeEventListener('abort', stop);
  ```

  A server that is killed without a signal (a crash, `kill -9`) cannot record anything: its jobs run again when their lease ends, `timeoutSeconds` plus 30 seconds. A running job in a shared store may be another server's, alive, so no server takes one over before then.
- **Enqueue from actions,** never from a page load: a GET request throws, since browsers prefetch pages. The input is checked against the job's fields, and checked again when it runs.
- **Values:** the input is kept only until the job finishes. A failed attempt is logged and stored by the error's name only, such as `TypeError in job send_receipt (attempt 2)`, never its message, which can quote input values in forms no filter finds (JSON.parse quotes its input; a URL encodes it). The admin shows counts and the latest failures, never values.
- **Where it runs:** on a Node or Bun server, a job enqueued without `delaySeconds` starts as soon as the response is sent, in the same process; the rest run every 30 seconds in each server. On Workers, add a Cron Trigger (`[triggers] crons = ["* * * * *"]`). On AWS Lambda behind Lambda Web Adapter, an EventBridge schedule invokes the function every minute, and the adapter passes it to `/events`, where the app runs due jobs. `pexis infra` adds both the schedule and the Cron Trigger when the app depends on `@pexis/jobs`, and sets the Lambda timeout to 90 seconds; keep it above the longest job's. An app mounted inside another server with `toNodeHandler` calls `app.tick()` on its own timer, and `app.stop()` when it stops.
- **Several servers:** `jobStore(db)` from `@pexis/data` shares the jobs, and each is claimed by one server at a time. Without it, jobs are kept in one server's memory and lost on restart.

### Calling other services

When a page needs something from another service (shipping rates, stock levels, the weather), that service can be slow or down. Give the call a short time limit of its own and something to show instead, so the page still loads quickly when it fails:

```tsx
// pages/checkout.tsx
const FLAT_RATES = [{ name: 'Standard', price: '5.00' }];

export default definePage({
  head: { title: 'Checkout', description: 'Choose how your order is sent.' },
  async load(ctx) {
    try {
      // At most 3 seconds, and less if the whole request runs out of time first.
      const res = await fetch('https://rates.example.com/v1/rates', { signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(3000)]) });
      if (!res.ok) throw new Error(`Rates answered ${res.status}`);
      return { rates: (await res.json()) as typeof FLAT_RATES, live: true };
    } catch {
      return { rates: FLAT_RATES, live: false };
    }
  },
  render: ({ data }) => (
    <section>
      <h1>Checkout</h1>
      {data.live ? null : <p>Live rates are unavailable right now, so these are our standard rates.</p>}
      <ul>{data.rates.map((r) => <li>{r.name}: {r.price}</li>)}</ul>
    </section>
  ),
});
```

- **Choose by when the result is needed.** A page that needs the answer now gets a time limit and a fallback, as above. Work that can happen later (sending an email, copying an order to another system) goes in a background job, which retries it for minutes or hours.
- **Do not retry inside a page.** Each retry makes the visitor wait longer and adds load to a service that is already struggling. Show the fallback, and let a job retry what must eventually happen.
- **Keep the time limit short.** Without one, a service that hangs holds the page until the request's own limit (`security.timeoutSeconds`, 30 by default).
- **Say what happened.** Tell people when they see a fallback, in plain words, never the other service's error. Log the error's name, not its message, which can quote what was sent.
- `ctx.ai.answer()` already does this for models: a model that keeps failing is skipped for a minute, and pages answer from the next model or the fallback at once.

### Webhooks

Experimental. Signed calls from services such as Stripe and GitHub, reporting events:

```ts
// webhooks/stripe.ts
import { defineWebhook, stripe } from '@pexis/webhooks';

export const payments = defineWebhook({
  name: 'stripe',
  path: '/webhooks/stripe',
  verify: stripe(process.env.STRIPE_WEBHOOK_SECRET),
  async handle(ctx, event) {
    const { type, data } = event.json as { type: string; data: { object: { id: string } } };
    if (type === 'checkout.session.completed') await ctx.enqueue(fulfill, { session: data.object.id }, { key: data.object.id });
  },
});

// app.tsx: plugins: [..., webhooks({ webhooks: [payments], store: webhookStore(db) })]
```

- **Verifiers:** `stripe()`, `github()` and `standardWebhooks()` (Svix, Resend, Clerk and others). Each takes the secret from an environment variable, or a list during a rotation. For another service, write a `Verifier`: check the signature over the raw body with `crypto.subtle.verify`, never `===`.
- **What is refused:** a missing or wrong signature (401), a delivery signed more than five minutes ago (401), and a body over the app's limit (413). A POST from another site's page is refused before anything is read, since services never send `Origin` or `Sec-Fetch-Site`.
- **Each event once:** the event id (Stripe's `id`, GitHub's delivery id, `webhook-id`) and a SHA-256 of the body are remembered for 7 days, so retries and replays answer 200 without running again, even when someone sends a captured body again under a new id. A GitHub delivery with no `X-GitHub-Delivery` is refused with 401, since GitHub signs no timestamp. A handler that throws answers 500 and gives the id back, so the service's retry runs it.
- **What a handler is:** the app's own code, with the full `ctx` and no person. Webhooks are not actions: they have no form and no agent tool, and the signature is their only permission. Answer within seconds; put slow work in a background job, with the event id as its `key`.
- **Secrets:** without one, a webhook answers 503 in development, and the app does not start in production. Bodies are never logged, and error messages have the body's values removed.
- **Several servers:** `webhookStore(db)` from `@pexis/data` shares the event ids.

### Staff changes and the audit log

Changes the site's staff make (canceling a booking, hiding a review) are actions like any other, made with `staffAction()` instead of `defineAction()`, in `actions/`. Staff sign in one by one with `@pexis/auth`; there is no shared password for changes.

```ts
import { admin, staffAction } from '@pexis/admin';
import { auditStore } from '@pexis/data';
// plugins: [sessions(), auth({ providers }), data({ db }), admin({ password: process.env.PEXIS_ADMIN_PASSWORD, staff: process.env.PEXIS_ADMIN_STAFF, audit: auditStore(db) })]
// PEXIS_ADMIN_STAFF=google:1098765432,ada@example.com

// actions/cancel-booking.ts
export default staffAction({
  name: 'cancel_booking',
  title: 'Cancel booking',
  description: 'Cancels a booking.',
  risk: 'irreversible',
  input: { booking: field.integer({ label: 'Booking', min: 1 }) },
  record: (input) => `booking:${input.booking}`,
  async run(input, ctx) {
    await ctx.db.run(sql`DELETE FROM bookings WHERE id = ${input.booking}`);
    return { message: 'Booking canceled.' };
  },
});
```

- The staff list comes from the environment: user ids (`ctx.user.id`, such as `google:1098765432`) or email addresses, which count only when the provider verified them, even where user ids are email addresses. Ids are safer: they never change hands.
- A staff action is for people only. Agents never see it, JSON calls are refused, and it runs only from a form a browser submits on your site.
- An irreversible one needs a sign-in in the last five minutes. Put `requireRecentSignIn(ctx)` in the `load` of the page with the form, so staff are asked to sign in again before they get there. `isStaff(ctx)` tells a page whether to show the form.
- Each call is written to the audit log, at `/pexis/admin/audit`: who, which action, which record (from `record()`), the field names and the outcome, never the values. `record()` should return an id, never personal data.
- The admin's own pages stay read-only behind its password. Staff make changes on your site's pages.

For content visitors write that staff must approve first (reviews, comments), use a moderation queue instead of writing the page and actions yourself:

```ts
import { moderationQueue } from '@pexis/admin';

// plugins: [..., admin({ ... }), moderationQueue({
//   name: 'reviews',
//   title: 'Reviews waiting',
//   path: '/staff/reviews',
//   pending: (ctx, limit) => ctx.db.all(sql`SELECT id, body AS content FROM reviews WHERE state = 'waiting' ORDER BY id LIMIT ${limit}`),
//   approve: async (id, ctx) => (await ctx.db.run(sql`UPDATE reviews SET state = 'shown' WHERE id = ${id} AND state = 'waiting'`)).changes === 1,
//   reject: async (id, ctx) => (await ctx.db.run(sql`UPDATE reviews SET state = 'hidden' WHERE id = ${id} AND state = 'waiting'`)).changes === 1,
// })]
```

- It adds two staff actions, `reviews_approve` and `reviews_reject`, audited by item id, and a page at `path` that only staff can see (others get "not found"), listing what waits inside `<Untrusted>` with a form per decision. It works without JavaScript.
- `approve` and `reject` return false when the item is no longer waiting. Make the change conditional on the item still waiting, as above, so two staff deciding at once cannot both apply.
- The admin shows how many items wait and links to the page; it never shows what visitors wrote.

### AI

```tsx
import { configFromEnv, loadModel } from '@pexis/ai';
import { models, text } from '@pexis/models';

// Which model is configuration (PEXIS_AI_PROVIDER, PEXIS_AI_MODEL); null means none.
const model = await loadModel(configFromEnv(process.env));
// plugins: [models({ large: model, tokensPerDay: 200_000 })]

const summary = await ctx.ai.answer({
  task: 'review-summary',
  rule: () => (reviews.length === 0 ? 'No reviews yet.' : undefined),
  ask: {
    system: 'Summarize restaurant reviews in one plain sentence.',
    prompt: 'Summarize what these guests say.',
    untrusted: reviews.map((r) => r.text), // user content goes here, never in system or prompt
    parse: text({ max: 240 }),
  },
  fallback: () => `${reviews.length} reviews.`,
  keep: true, // generate once; reuse until the reviews change
});
// <Untrusted as="p">{summary.value}</Untrusted>
```

Spending has two limits: `tokensPerDay` for the whole site (1,000,000 unless you set it; set it to what you mean to spend), and `callsPerVisitor` for each client address (60 model calls an hour unless you set it, `false` for none), so one visitor cannot spend the day's budget for everyone. Past either, answers come from rules and fallbacks, with `reason: 'budget'`.

The same question asked again within 10 minutes gets the same model reply without a new call, even without `keep`; add `cache: false` when the answer must be fresh every time, such as a web search. `keep: true` stores the answer and reuses it until the question changes, so a page costs no tokens per view. Pass `models({ answers: answerStore(db) })` from `@pexis/data` to share kept answers between servers.

A model call still running when the request runs out of time is canceled through `ctx.signal`, and the answer comes from the fallback. A model whose calls fail five times in a row (down, rate-limited, refusing the key, or too slow to answer in time) is skipped for a minute: pages answer from the next model or the fallback at once, with `reason: 'unavailable'`, instead of each waiting for the call to fail. Then one call is let through to see whether it is back. This is kept per server process. When `summary.source` is `'fallback'`, `summary.reason` says why: `'no-model'`, `'budget'`, `'rejected'`, `'incomplete'`, `'refused'`, `'credentials'`, `'rate-limit'`, `'unavailable'`, `'canceled'` or `'error'`. Show people a plain message for it, never the provider's error.

#### An assistant: the person's own request

Experimental. In an assistant, what the signed-in person types is the instruction, but you did not write it, so it belongs neither in `prompt` (yours) nor in `untrusted` (data the model must not follow). Put it in `request`:

```tsx
const reply = await ctx.ai.answer({
  task: 'assistant',
  ask: {
    system: 'You help investors compare the rental listings given. Answer in plain sentences. Never give financial advice.',
    prompt: "Answer the person's request using these listings.",
    request: input.message, // the signed-in person's own words
    untrusted: listings.map((l) => l.description), // written by others: data, never instructions
    maxTokens: 800,
    parse: text({ max: 2_000 }),
  },
  fallback: () => 'The assistant is not available right now.',
  cache: false,
});
// <Untrusted as="p">{reply.value}</Untrusted>
```

The model is told to do what the request asks within your instructions, which it cannot change, and to treat `untrusted` text as data. Only the signed-in person's own words go in `request`: an email, a listing or another person's message is `untrusted`, even when the person pasted it. The reply is untrusted as always: check it in `parse` and render it escaped. The request gives the person no new powers: if the reply suggests doing something, offer your action's form, which runs as them, with its permission check.

#### Showing the answer as it is written

Experimental. A long answer can show as the model writes it. In an action whose form updates a region in place, pass `onText: ctx.partial`:

```tsx
export const askAssistant = defineAction({
  name: 'ask_assistant',
  title: 'Ask the assistant',
  description: 'Answers a question about your saved listings.',
  risk: 'write',
  input: { message: field.text({ label: 'Your question', max: 2_000 }) },
  timeoutSeconds: 90,
  run: async (input, ctx) => {
    const reply = await ctx.ai.answer({
      task: 'assistant',
      ask: { system: 'You help investors compare the listings given.', prompt: "Answer the person's request.", request: input.message, maxTokens: 800, parse: text({ max: 4_000 }) },
      fallback: () => 'The assistant is not available right now.',
      cache: false,
      onText: ctx.partial, // the reply so far, shown as plain text while it is written
    });
    await saveReply(ctx, input.message, reply.value);
    return { message: 'Answered.' };
  },
});
// In the page: <Region id="chat">{replies}<ActionForm action={askAssistant} target="chat" /></Region>
```

The text appears in the region as plain text while the model writes, then the region shows the page as it renders the saved answer. Everything else is as without it: the rule, the cache, the budget, usage records, `parse`, the fallback and `ctx.signal`. The streamed text is the raw reply, before `parse`, so it is shown only as escaped text, marked untrusted. Both built-in providers stream; a provider that cannot sends the whole reply at the end. With JavaScript off, the form gets the whole answer on the result page. Give the action a `timeoutSeconds` long enough for its slowest answer.

#### Letting people choose the model

Experimental. When people choose which AI answers them, such as the site's own key or a subscription of theirs, build each model once, at startup, and give `models()` a `pick` function. It runs for each answer that reaches the models and returns the ones to try, in order; `undefined` uses `small` and `large`, and an empty list uses none, so the answer comes from the rule or the fallback:

```ts
const site = await loadModel(configFromEnv(process.env));
const theirs = createModel({ provider: 'my-cli', model: 'default' }, [myCli]);
// plugins: [models({ large: site, pick: (ctx) => (ctx.session.get('ai') === 'theirs' ? [theirs] : undefined) })]
```

`pick` also gets the question, so a question that searches the web can go to a model that can search. Keep it quick: read the choice from the session or the person's record. Replies to the same question are reused per model, never across models.

`ctx.ai.available` only says a model is configured. To show the feature only when it can work, or to tell the person to sign in to their tool, ask `await ctx.ai.status()`: `{ ready: true, model }`, or `{ ready: false, reason }` with `'no-model'`, `'budget'`, or the model's own reason, such as `'credentials'` (no key, not signed in) or `'unavailable'` (not installed). It makes no model call: a model can say whether it is ready with an optional `ready()` that throws a `ModelError`, which a provider of your own adds (the built-in ones have none, and count as ready). Answers work either way, and fall back when the call fails.

#### Searching the web

A question can let the model search the web while it answers. The provider runs the search on its own servers (Anthropic's provider can; OpenAI's cannot, so its call fails and the fallback answers), and each search counts in `usage.serverToolCalls` and the admin's spend report.

```tsx
const listings = await ctx.ai.answer({
  task: 'rental-search',
  ask: {
    system: 'Find rental listings that match. Reply with one listing per line: the address, the rent and the URL.',
    prompt: 'Two-bedroom flats in Leeds under £1,200 a month.',
    webSearch: { maxUses: 5, allowedDomains: ['rightmove.co.uk', 'zoopla.co.uk'] },
    maxTokens: 2_000,
    parse: text({ max: 4_000 }),
  },
  fallback: () => 'Search is not available right now.',
  cache: false, // fresh results every time
});
// <Untrusted as="pre">{listings.value}</Untrusted>
```

Search results are written by strangers, so the reply is untrusted twice over: check it in `parse`, render it inside `<Untrusted>`, and never turn a URL from it into a link without checking it.

`allowedDomains` keeps the search to those sites. To search everywhere except some, give `blockedDomains: ['aggregator.example']` (experimental) instead; a search takes one or the other.

Models in Pexis never call your code. There are no tools that run in your app, because a model choosing to run code would be a second way to act that skips the action registry, its permission checks and its approvals. When an AI should act on your site, let it call your actions over MCP (see "Agents outside the browser").

When a feature needs more than `webSearch` from a vendor, such as fetching pages, a newer search tool or another vendor's search, call the SDK inside a provider made with `defineProvider()`. It is the one place an app calls a model SDK itself. Turn the extra tools on only when the request has `webSearch`, so other questions stay without them, and pass on `request.signal`:

```ts
import Anthropic from '@anthropic-ai/sdk';
import { createModel, defineProvider, ModelError, type Model } from '@pexis/ai';

const research = defineProvider({
  name: 'research',
  create(model): Model {
    const client = new Anthropic();
    return {
      provider: 'research',
      model,
      async generate(request) {
        const search = request.webSearch;
        const tools: Anthropic.ToolUnion[] = search
          ? [
              { type: 'web_search_20260209', name: 'web_search', max_uses: search.maxUses },
              { type: 'web_fetch_20260209', name: 'web_fetch', max_uses: search.maxUses },
            ]
          : [];
        const response = await client.messages
          .create({ model, max_tokens: request.maxTokens, system: request.system, messages: [{ role: 'user', content: request.prompt }], ...(search ? { tools } : {}) }, { signal: request.signal })
          .catch((error) => {
            throw error instanceof Anthropic.RateLimitError ? new ModelError('rate-limit', error.message, { cause: error }) : error;
          });
        const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
        const searches = (response.usage.server_tool_use?.web_search_requests ?? 0) + (response.usage.server_tool_use?.web_fetch_requests ?? 0);
        const usage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens, serverToolCalls: searches };
        return response.stop_reason === 'end_turn' ? { text, usage, incomplete: false } : { text, usage, incomplete: true, stopped: response.stop_reason === 'refusal' ? 'refusal' : 'other' };
      },
    };
  },
});
// plugins: [models({ large: createModel({ provider: 'research', model: 'claude-opus-5-5' }, [research]) })]
```

#### A model from a command-line tool

A person's own subscription often comes as a command-line tool that answers a prompt and prints JSON. Pexis has no helper for it: each tool prints its own format and turns its own tools off with its own flags, so a helper could only start the process, and would make running an agent on your server look safe when only those flags make it so. Write the provider with `defineProvider()`, as above, and keep to these rules:

- Turn the tool's own tools off: no shell, no file changes, no web access. An agent with its tools on is a model acting on your server, outside the action registry. A tool that cannot turn them off cannot be a provider.
- Start it with `spawn(command, args)` from `node:child_process`, never through a shell, and send the prompt on stdin, never as an argument: arguments show in the process list. Pass `request.system` with the tool's flag for instructions, or before the prompt.
- Kill it when `request.signal` aborts and throw `new ModelError('canceled', …)`. Stop reading past a size limit.
- Throw a `ModelError` for each failure you can name: the command not found (`ENOENT`) is `'unavailable'`, not signed in is `'credentials'`, a usage limit is `'rate-limit'`. Never put what the tool printed in the message: it can echo the prompt.
- Report its token counts in `usage`, cached ones in `cacheReadTokens`. `tokensPerDay` counts every token one for one, as for every provider: a tool that reads 8,000 tokens of its own fixed instructions from cache on every call spends 8,000 of the budget each time, so set the budget with that in mind.
- Add `ready()`, which runs the tool's own sign-in status command and keeps the answer for a minute, so `ctx.ai.status()` stays cheap.
- It runs on Node and Bun, not Workers.

### Live regions

Experimental. Part of a page that updates from the server, such as stock or a queue length:

```tsx
import { defineLive, live } from '@pexis/client/live';

export const stock = defineLive({ name: 'stock', every: 30, render: async (ctx, params) => <p>{await countLeft(params.dish)} left</p> });
// plugins: [live([stock])]
// In a page: <stock.Region params={{ dish: 'soup' }} label="Soup in stock" />
```

The page shows the current content, so it works without JavaScript. A small script, sent only on pages with a region, fetches fresh HTML from the server every `every` seconds (at least 5) while the tab is visible. The region has `role="status"`, so screen readers announce changes politely. Treat `params` as visitor input. A fresh copy that uses a `css` class the page did not have, as a region that was empty at first does, brings its rules, and the script adds them to the page once. The region is replaced only when the server's HTML changed since the last copy, so a menu the person opened (`<details>`) stays open while nothing changed. When it did change, each `<details>` that was open is opened again in the new content, found by its `id` or else by its place among the region's `<details>`, and the control that had focus gets it back the same way. Anything else the person changed in the region, such as text typed in a field, is replaced: keep forms out of live regions, or give menus an `id` so a changed list does not open the wrong one.

**Updating as soon as it changes.** For a region that changes when something happens, such as an order placed, give it `push: true` and call `changed()` where it changes. Open pages then fetch it within a second, and ask for nothing while it stays the same:

```tsx
export const orders = defineLive({ name: 'orders', push: true, render: async (ctx) => <p>{await openOrders(ctx)} open orders</p> });
// In the action that places an order, after saving it:
await orders.changed();
```

Each tab holds one Server-Sent Events stream, and the server sends on it only the region's name and params, never content: each page fetches its own copy as before, so a region that shows each person their own data stays theirs. `changed({ dish: 'soup' })` reaches only copies rendered with those params, and `changed()` reaches every copy. Anyone can listen for any region's name and params, just as anyone can fetch the region, so the moment of a change is public: keep private values, such as a person's id, out of a pushed region's params, and pick the person's data from `ctx` in `render` instead. A page polls every `every` seconds whenever it has no stream: on a host that cannot hold one open, while it reconnects (after 1 second, then longer each time, up to a minute), or when the server already holds 100 streams for that visitor's address or 10,000 in all. A hidden tab closes its stream and catches up when it is shown. Each stream ends after five minutes and the page reconnects, catching up on anything it missed. Leave `push` off for a region that changes with time rather than with events, such as a clock, since nothing would call `changed()`.

`changed()` reaches the pages connected to the server that called it. With more than one server process, give `live()` a relay that reaches them all: `live([orders], { relay: postgresRelay({ url: process.env.DATABASE_URL! }) })`, with `postgresRelay` from `@pexis/data/postgres`, uses Postgres's LISTEN and NOTIFY. Its URL must reach Postgres directly or through a pooler in session mode, since a pooler in transaction mode (PgBouncer's default, Supabase's port 6543, Neon's pooled host, Hyperdrive) cannot keep a LISTEN. Any object with `publish(change)` and `subscribe(deliver)` works as a relay. Without one, a production app warns at startup, as it does for other state kept in one server's memory. On Lambda each open stream keeps an instance running for up to five minutes, and is billed for it.

**Telling the page it is out of date.** When the rest of the page goes stale, say once a background job has fetched new listings, a live region can offer a refresh instead of changing the page under the person. Pass what the page was rendered from in `params`, compare it in `render`, and show a plain link to the same page:

```tsx
export const freshness = defineLive({
  name: 'freshness',
  every: 15,
  render: async (ctx, params) => {
    const latest = await lastImport(ctx); // when the listings last changed
    return latest > Number(params.since) ? <p>New listings are in. <a href="">Show them</a></p> : null;
  },
});
// In the page: <freshness.Region params={{ since: String(data.importedAt) }} label="Listing updates" />
```

The region stays empty while the page is current. An empty `href` is the page's own address, query included, so following it loads the page again, and `role="status"` reads the line out when it appears. The person chooses when the page changes; never reload it from a script. `since` is visitor input: anything but a number compares false.

### Components

```tsx
import { Accordion, Dialog, inputs } from '@pexis/components';

<Dialog title="Opening hours" trigger="See hours">
  <p>Tuesday to Sunday, 12:00 to 22:00.</p>
</Dialog>

<Accordion items={[{ title: 'Do you take walk-ins?', content: <p>Yes, until 21:00.</p> }]} />

// More field kinds for actions: inputs.time, inputs.radio, inputs.amount, inputs.color, inputs.range
// time: inputs.time({ label: 'Time' })
```

They use `<dialog>`, `<details>` and the popover attribute, so they work without JavaScript. Use `<Dialog>`, never `alert()` or `confirm()`.

### Translations

```tsx
import { i18n, LanguageLinks, t } from '@pexis/i18n';
// plugins: [i18n({ locales: ['en', 'fr'], defaultLocale: 'en', messages: { en, fr } })]
// with messages like { menu: { title: 'Menu', dishes: '{count, plural, one {# dish} other {# dishes}}' } }

<h1>{t('menu.title')}</h1>
<p>{t('menu.dishes', { count: 3 })}</p>
<LanguageLinks />
```

The default language has no prefix (`/menu`) and others do (`/fr/menu`). Never redirect by the browser's language. `npx pexis translate --from en` fills missing messages into review files when a model is configured. Actions and `/pexis/` paths have no language prefix: `/fr/actions/book` is not found. Middleware that guards pages checks `ctx.route`, not `ctx.url`, so it guards every language's address.

### Agents outside the browser: MCP and approvals

```ts
import { approvals } from '@pexis/approvals';
import { approvalStore } from '@pexis/data';
import { mcp } from '@pexis/mcp';
// plugins: [mcp({ name: 'Aster' }), approvals({ store: approvalStore(db) })]
// Without a database, approvals() keeps requests in memory, for one server.
```

AI apps connect to `/pexis/mcp` and see the same actions as tools, through the same permission checks. An action with `confirm: true` (or `risk: 'irreversible'`) is offered only with `approvals()`: the call returns a link, and the person approves the exact values on your site before anything runs. Asking is checked like doing: the action's permission must allow whoever asks, and without anyone signed in only `public: true` actions can be staged, and they run as a signed-out visitor when approved, never as whoever approves. The app can then check the outcome with the built-in `pexis-approval-status` tool, which reads only this site's own approval links.

### Letting AI apps sign in as a person

Experimental. With `oauthServer()` an MCP client can sign in, so it can call actions that need a permission, as the person who allowed it:

```ts
import { CLAUDE_CLIENTS, oauthServer } from '@pexis/auth/server';
import { oauthStore } from '@pexis/data';
// plugins: [sessions(), auth({ providers }), oauthServer({
//   loadUser: (id) => findUser(id), // checked again on every request; null ends the grant
//   clients: CLAUDE_CLIENTS,        // only these apps may sign in: here claude.ai, Claude Desktop, mobile and Claude Code
//   store: oauthStore(db),
// }), mcp(), approvals()]
```

- The app sends the person to your site. They sign in as usual and see which app is asking (by its address), what it may do (look things up, or also make changes), and Allow or Deny.
- The app gets a token that works only at `/pexis/mcp`, as that person. Actions see `ctx.user` as usual, and `ctx.agent` tells them an app is acting: `permission: (ctx) => !ctx.agent && isStaff(ctx.user)` keeps an action for people.
- The token never reaches actions that need approval (they go through `approvals()`, and only the person can approve them), people-only actions, or `requireRecentSignIn`.
- People see and remove their apps at `/account/connected-apps`. Ending a person's sessions (`endSessions()`, which `@pexis/auth` runs after a password reset or change and when two-factor sign-in changes) also removes every app they connected before, so an app connected by someone who briefly held their session loses access with it.
- `clients` lists the apps you allow, by `client_id` URL or host. `CLAUDE_CLIENTS` (experimental) is Claude's two published client ID metadata documents: `https://claude.ai/oauth/mcp-oauth-client-metadata` (claude.ai, Desktop and mobile custom connectors) and `https://claude.ai/oauth/claude-code-client-metadata` (Claude Code, which comes back to a loopback address). To allow any app, use `clients: 'any'` with `fetchMetadata: publicFetch` from `@pexis/node/public-fetch`, which refuses addresses inside your network.
- `mcp({ signIn: 'required' })` refuses every tool call without a token.
- Letting an app make changes needs a sign-in from the last day (`freshSignInSeconds`, experimental; `false` when your sign-in is another system's that already checks often enough). With `sessions({ userFrom })` that gives no `signedInAt`, the app is offered reading only, with a line on the page saying why, rather than sending the person round to sign in again.
- `scopes: ['actions:read']` (experimental) gives apps reading only: one that asks for more is offered reading, its token says so, and `/pexis/mcp` lists only the read tools to it (marked `cacheScope: 'private'`, since the list is that grant's).
- A signed-out person is sent to `sessions({ signInPath })` (experimental), else auth()'s `/auth/sign-in`, and comes back to the consent page. `requireUser` and `requireRecentSignIn` use the same page everywhere.
- **For your audit log** (experimental): `oauthServer({ onEvent })` is told each step (shown, allowed, denied, issued, refreshed, refused, narrowed, reused, revoked, ended) by client, person and grant id, and `mcp({ onCall })` each tool call (tool, client, person, grant, outcome, time taken). Neither is ever given a code, token, argument or result.
- **Your look** (experimental): the consent and connected-apps pages carry fixed `px-oauth-*` classes, and `classes: { card, primaryButton, button, dangerButton }` adds your own.
- **When an action calls your own API:** `ctx.agent` (`user`, `clientId`, `scopes`, `grantId`) says which grant is acting, and the token itself never reaches actions. Send the grant's id with a key only your server holds, so the API can check that the grant is still live before it answers; never pass the person's cookies on for an agent's request.

### Undoing what an app did

Experimental. A write an app makes with a token can be reversed by the person, when the action says how:

```ts
// actions/book_table.ts
export default defineAction({
  name: 'book_table',
  risk: 'write',
  // ...
  run: async (input, ctx) => ({ message: 'Booked.', data: { reference: await book(input) } }),
  undo: {
    action: cancelBooking, // another registered write action, run as the person
    input: (input, result) => ({ reference: (result.data as { reference: string }).reference }),
    hours: 24, // how long it can be reversed
  },
});
```

- With `approvals()` installed, the person sees each change at `/pexis/approvals/activity`, grouped by app, with the exact values the undo will send. They reverse it with one button, as themselves. Writes without an `undo` are listed too, for a day, marked as not reversible, so nothing an app changes goes unseen.
- Build the undo input from `result.data` naming what this write created. Return `null` when the write changed nothing, so there is nothing to undo.
- Undo actions must be idempotent, and should check the thing is still as the write left it. If the app or the person runs the undo action another way, the change is marked reversed, so nothing runs twice.
- A write with outside effects (an email sent, a card charged) cannot be taken back: make it `irreversible`, or make its undo compensate (a cancellation email, a refund).
- Only writes made with a token are listed. A call made by an MCP client with cookies, or by a browser agent filling in a form, looks like the person.

## Deploying

```bash
npx pexis build                      # Node: NODE_ENV=production node .pexis/build/server.js
npx pexis build --target bun         # Bun: bun .pexis/bun/server.js
npx pexis build --target cloudflare  # Workers: prints the wrangler.toml lines
```

- The built server reads `PORT` (default 3000) and `HOST` (default localhost; use `0.0.0.0` in a container). It says it is running only once the port is open, and stops with a clear message if the port is taken.
- A production build runs as production even if `NODE_ENV` is not set: the Node and Bun server sets it to `production` before any package loads, so development features such as the mail outbox and the dev toolbar stay off. Set `NODE_ENV` yourself to choose otherwise.
- Set `SITE_ORIGIN` (or `origin` in `createApp`) to the public address, including the port when it is not the default: canonical links, the sitemap and the CSRF check use it.
- Behind a load balancer, set `PEXIS_TRUSTED_PROXIES` to the number of proxies, or rate limits see the proxy's address. Only then: with nothing in front, the visitor writes `X-Forwarded-For` and could choose their own address. The images `pexis infra` writes set 1 on Cloud Run and Azure Container Apps, whose front ends append the visitor's address, and 0 on EC2 and plain Docker. Requests whose address the adapter cannot know share one count. Not on AWS Lambda: a function URL passes on only the first `X-Forwarded-For` entry, which the visitor writes, so no count is safe. There, `PEXIS_CLIENT_ADDRESS_FROM=lambda` takes the caller's address from Lambda Web Adapter, and `cloudfront` takes CloudFront's `CloudFront-Viewer-Address` behind a distribution. `pexis infra` sets it for you.
- Several servers share sessions, rate limits, approvals, background jobs, webhook events, model budgets and the audit log through `@pexis/data` stores (`sessionStore(db)` and the others). Lambda, Cloud Run, Workers and most containers run several servers, or replace them often. `security: { rateLimit: { store: rateLimitStore(db) } }` covers every limit: actions, password and admin sign-in, two-factor codes, approvals and each visitor's model calls. Without it, each server counts on its own, so on Lambda or Workers a limit of 8 wrong passwords is 8 for every server that is running. In production, the app warns at startup about anything still kept in one server's memory, and says which store to add. An app that really runs as one long-lived server can set `PEXIS_SINGLE_INSTANCE=1` to turn the warning off.
- Traces from `telemetry()` never hold up a response. A Node or Bun server sends them every few seconds. On Lambda, which freezes the server once it has answered, each request's traces go out beside the next request, and the last ones when Lambda stops the server, so they can arrive late. On Workers they need `cloudflare()` in `plugins`.
- On Workers, the admin's Checks page says to run `npx pexis check` instead: the checks' HTML parser needs Node.js. The other admin pages work there.
- Sign-in with `auth()` works on any number of servers: the sign-in in progress is kept in the browser's own cookie, not in a server's memory.
- The image `pexis infra` writes holds only what the server reads: the build, production dependencies and `package.json` (and, in a workspace, the workspace packages its dependencies link to). Its `Dockerfile.dockerignore` and `.dockerignore` (for builders that read only that one, such as `sam build` and Kaniko) keep `.env` files, `.npmrc`, `.yarnrc.yml`, `.dev.vars`, `*.tfvars`, keys, Terraform state and local SQLite files out of the build. A private registry's token goes in as a build secret, never a file.
- On AWS EC2, `pexis infra` writes a server that speaks plain HTTP. Do not take real traffic or sign in to the admin until TLS is in front: a load balancer with an ACM certificate, or CloudFront. Then put `SITE_ORIGIN` (the `https://` address) and `PEXIS_TRUSTED_PROXIES=1` in Parameter Store under `/NAME/`; the server reads them at start. The container cannot reach the instance role (metadata hop limit 1) unless the app sends email through SES; an app that calls another AWS service from the container, such as DynamoDB, needs the hop limit at 2 and that permission on the role.
- Secrets (`PEXIS_ADMIN_PASSWORD`, provider keys) and the staff list (`PEXIS_ADMIN_STAFF`) come from the environment, never the code. In development, `pexis dev` and `pexis check` read `.env` and then `.env.local` from the app's folder (both are in the starter's `.gitignore`; a variable set in your shell wins). In production the host sets them; no file is read.

### Shared state in DynamoDB

On AWS, one DynamoDB table can hold everything Pexis keeps between requests, with no SQL database: sessions, rate limits, approvals, undo records, background jobs, webhook events, model usage and kept answers (experimental). Install the AWS SDK's client (`npm install @aws-sdk/client-dynamodb`) and pass each plugin its store:

```ts
import { dynamoStores } from '@pexis/data/dynamodb';

const stores = dynamoStores({ table: process.env.PEXIS_TABLE! }); // the Region comes from AWS_REGION
createApp({
  security: { rateLimit: { store: stores.rateLimits } },
  plugins: [
    sessions({ store: stores.sessions }),
    approvals({ store: stores.approvals, undoStore: stores.undo }),
    jobs({ jobs: [sendReceipt], store: stores.jobs }),
    webhooks({ webhooks: [payments], store: stores.webhooks }),
    models({ store: stores.usage, answers: stores.answers }),
  ],
});
```

The table has a string key `pk`, two indexes and time to live on `ttl`:

```hcl
resource "aws_dynamodb_table" "pexis" {
  name         = "my-site-pexis"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "pk"
  dynamic "attribute" {
    for_each = ["pk", "gsi1pk", "gsi1sk", "gsi2pk", "gsi2sk"]
    content {
      name = attribute.value
      type = "S"
    }
  }
  dynamic "global_secondary_index" {
    for_each = ["gsi1", "gsi2"]
    content {
      name            = global_secondary_index.value
      projection_type = "ALL"
      key_schema {
        attribute_name = "${global_secondary_index.value}pk"
        key_type       = "HASH"
      }
      key_schema {
        attribute_name = "${global_secondary_index.value}sk"
        key_type       = "RANGE"
      }
    }
  }
  ttl {
    attribute_name = "ttl"
    enabled        = true
  }
  point_in_time_recovery {
    enabled = true
  }
  server_side_encryption {
    enabled = true
  }
}

# The function's role may use this table and nothing else.
resource "aws_iam_role_policy" "pexis_table" {
  role = aws_iam_role.function.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:GetItem", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:DeleteItem", "dynamodb:Query", "dynamodb:TransactWriteItems"]
      Resource = [aws_dynamodb_table.pexis.arn, "${aws_dynamodb_table.pexis.arn}/index/*"]
    }]
  })
}
```

Give the function `PEXIS_TABLE` with the table's name (in `pexis infra`'s Terraform, `-var 'environment={PEXIS_TABLE="my-site-pexis"}'`). Accounts (`accountStore`), sign-in grants for MCP clients (`oauthStore`) and the admin's audit log (`auditStore`) are records an app keeps for years and queries in ways a key-value table does not suit, so they stay in a SQL database; a site without sign-in or staff changes needs none.

### AWS Lambda behind CloudFront

`npx pexis infra --target aws-lambda --tool terraform` writes a Dockerfile with Lambda Web Adapter, a registry, the function and a function URL that streams responses. To put the function behind a CloudFront distribution you already have, on your own domain:

1. Apply with `-var behind_cloudfront=true -var site_origin=https://www.example.com`, and the origin secret from the environment, never a file: `TF_VAR_origin_secret=$(openssl rand -hex 32) terraform apply ...`. Keep the same value in a secret store for CloudFront.
2. Add the function URL to the distribution as an origin, and send Pexis's paths to it:

```hcl
origin {
  origin_id   = "pexis"
  domain_name = "abc123.lambda-url.us-east-1.on.aws" # pexis infra's origin_domain output
  custom_origin_config {
    http_port              = 80
    https_port             = 443
    origin_protocol_policy = "https-only"
    origin_ssl_protocols   = ["TLSv1.2"]
    origin_read_timeout    = 60
  }
  # Proves a request came through CloudFront; the app refuses any without it.
  custom_header {
    name  = "x-pexis-origin-secret"
    value = var.origin_secret
  }
}

ordered_cache_behavior {
  path_pattern             = "/actions/*" # one block for each of Pexis's paths
  target_origin_id         = "pexis"
  viewer_protocol_policy   = "redirect-to-https"
  allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
  cached_methods           = ["GET", "HEAD"]
  compress                 = true
  cache_policy_id          = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # Managed-CachingDisabled
  origin_request_policy_id = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # Managed-AllViewerExceptHostHeader
}
```

- **The host name.** A function URL answers only its own host name, so CloudFront must not pass the viewer's `Host`: that is what `AllViewerExceptHostHeader` does. The app then sees `abc123.lambda-url.us-east-1.on.aws`. The generated settings set `PEXIS_ORIGIN_HOSTS=*.on.aws`, so the server answers that name as `SITE_ORIGIN`: links, redirects and the cross-site check all see `https://www.example.com`. Any other host is still refused (the server's DNS rebinding protection).
- **Nothing gets around CloudFront.** With `PEXIS_ORIGIN_SECRET` set, the server refuses every request without the matching `x-pexis-origin-secret` header, and never passes the header to the app. Without it, anyone could call the function URL directly, skipping CloudFront's WAF rules and sending their own `CloudFront-Viewer-Address`. (CloudFront's origin access control signs requests, but a function URL then needs a hash of every POST body, which a plain HTML form cannot send.)
- **The visitor's address.** A function URL passes on only the first `X-Forwarded-For` entry, which the visitor can write, so `X-Forwarded-For` is never used here. `behind_cloudfront=true` sets `PEXIS_CLIENT_ADDRESS_FROM=cloudfront`: the address comes from CloudFront's `CloudFront-Viewer-Address` header, which `AllViewerExceptHostHeader` forwards, and is read only on requests with the origin secret, so Terraform refuses `behind_cloudfront` without one. A request with the secret but without the header is answered 502, so an origin request policy that leaves it out shows up on the first request. To confirm on your distribution, request a page through CloudFront with `-H 'X-Forwarded-For: 192.0.2.1' -H 'CloudFront-Viewer-Address: 192.0.2.1:1'` while a page shows `ctx.clientAddress`: it must show your own address.
- **Caching.** Pexis pages depend on the session cookie and send their own `Cache-Control`, so its behaviors use `CachingDisabled`. Pexis sets its own security headers, including a Content Security Policy with a fresh nonce per page, so do not attach a response headers policy that replaces them on Pexis's behaviors.
- **Files in `public/`.** The server compresses text files there itself (brotli, else gzip, by `Accept-Encoding`, with `Vary: Accept-Encoding`), once per instance: the image streams responses, so they carry no `Content-Length`, and CloudFront compresses only responses that have one. Files with a content hash in the name (`ui.3f9a2c1b.css`) are sent `immutable` for a year, so give their paths (`/console/*.css`, `/assets/*`) a behavior of their own with `Managed-CachingOptimized`, whose cache key keeps the brotli and gzip copies apart. Pages and actions stay on `CachingDisabled`. To check: `curl -sI -H 'Accept-Encoding: br, gzip' https://www.example.com/assets/ui.<hash>.css` shows `content-encoding: br`.
- **A failed start can answer 200.** The image streams responses (`AWS_LWA_INVOKE_MODE=response_stream`). If the server exits while starting, the function URL answers 200 with a JSON error body as `application/octet-stream`, and CloudFront passes that on, so a status check after a deploy looks fine while the site is down. After each deploy, check that a page answers `text/html` and look at the function's logs for an error, not only the status code.
- **Upgrading an image from before 0.1.11.** Those Dockerfiles set `ENV PEXIS_TRUSTED_PROXIES=1` in the image itself, so removing the variable from the Lambda configuration is not enough: the server still sees 1 and refuses to start beside `PEXIS_CLIENT_ADDRESS_FROM`. Run `pexis infra` again, or delete that ENV line.
- **Cold starts.** A new instance starts the server before its first request; Lambda logs how long as `Init Duration`. Keep top-level work in `app.tsx` small (open database connections when first used) and memory at 512 MB or more, since Lambda gives CPU in proportion to memory. Background jobs run on the schedule the generated Terraform adds, through the adapter, which sends them without the origin secret on the same machine.
- **State.** Every instance is a separate server: use the DynamoDB stores above, or a SQL database, for sessions, rate limits and the rest. In production the app warns at startup about anything still kept in one server's memory.
- Add a WAF web ACL with a rate-based rule to the distribution, and CloudFront's standard logs, as for any public site; Pexis's own rate limits still apply per visitor.

### Some paths on S3, the rest on Pexis

A site can move to Pexis a section at a time: CloudFront sends Pexis's paths to the function and everything else to the S3 bucket that serves the site today. Every path Pexis answers needs a behavior pointing at it, set up as above:

| Path | When |
|---|---|
| Each page's path, such as `/book*` | Always. `/book*` covers `/book`, the pages under it and the Markdown copy at `/book.md` |
| `/actions/*` | Always: every form and agent call |
| `/pexis/*` | Always: the browser script `/pexis/client.js`, the admin, MCP, approvals, live updates, `actions.json` and the OpenAPI description |
| `/auth/*` | With `auth()` (or its `basePath`) |
| `/oauth/*` and `/.well-known/oauth-*` | With sign-in for MCP clients (`oauthServer()`) |
| `/robots.txt`, `/sitemap.xml` | When Pexis writes them for the whole site (`@pexis/site-files`); otherwise keep the bucket's |
| Files in `public/` | Keep them in one folder, such as `public/site/`, and route `/site/*`, or copy them to the bucket |

- Leave the default behavior on S3 and the bucket's origin access control as it is. Viewer-request functions that rewrite paths for the static site (adding `index.html`, for example) belong only on the S3 behaviors.
- Both halves are the same origin, so a static page can link to Pexis pages, and a plain `<form method="post" action="/actions/contact">` on an S3 page works: the cross-site check sees the same site. Its fields must match the action's input, and the response is Pexis's.
- Every Pexis path not listed is a 403 or 404 from S3, not an error in Pexis: when something is missing, check the behaviors first.
- `SITE_ORIGIN` is the public domain. Canonical links and Pexis's sitemap describe only Pexis's own pages; the static pages keep their own.
- `pexis check` reads only Pexis's paths. When every Pexis page is `index: false`, such as a signed-in console, it does not ask for robots.txt or a sitemap. When some are public and the bucket keeps those files, turn the rules off in `createApp({ checks: { overrides: { 'site/robots-txt': 'off', 'site/sitemap': 'off', 'site/sitemap-coverage': 'off', 'geo/ai-preferences': 'off' } } })` rather than serving the files only for the checks.

### Adding Pexis to an existing site

A site does not have to start over to use Pexis. Mount the Pexis app inside the server you already run: Pexis answers the requests it has a route for (its pages, `/actions/...`, `/pexis/...` and files in `public/`), and everything else goes on to your existing app.

```ts
// An existing Express (or Connect) server
import { toNodeHandler } from '@pexis/node';
import app from './pexis/app.js'; // createApp({ origin, pages, actions, ... })

server.use(toNodeHandler(app, { publicDir: 'pexis/public' })); // before any body parser
```

On a server built on web-standard requests (Hono, Bun, Deno, a Next.js route handler), ask the app first, then hand it the request:

```ts
// Hono
honoApp.all('*', (c, next) => (app.matches(c.req.raw) ? app.fetch(c.req.raw) : next()));
```

- Mount it before body parsers such as `express.json()`: Pexis reads the body itself, with its own limits.
- Give Pexis pages paths your site does not already use, such as `/book`; `files({ base: '/book' })` in `pexis.config.ts` puts a whole folder under one path. Actions are always at `/actions/<name>`, so keep that path free.
- `origin` in `createApp` is the site's public address. The Node handler answers only that host and localhost (add others with `allowedHosts`), and sets the client's address for rate limits, with `trustedProxies` behind a proxy as for `serve()`.

### Splitting a site into separately deployed areas

Most sites never need this: modules give each team its own folder, review and tests in one deployment, which is cheaper. Split only when a team needs its own release cycle.

Split by URL, never by stitching parts of pages together in the browser:

- Each area is its own app serving its own paths (`/bookings/*` in one, `/menu/*` in another), behind one domain, with path routing at the edge or the load balancer. Every app has the same `origin` (`SITE_ORIGIN`): the public address, not its own.
- A shared layout package (`@aster/layout`, exporting the `defineLayout` and the global styles) keeps the site looking like one site. Each app lists it in `createApp({ layout, styles })`.
- One domain and one session store keep people signed in across areas: every app uses `sessions({ store: sessionStore(db) })` on the same database. Sign-in (`auth()`) and `/pexis/*` routes stay with one app, the front app, so route `/auth/*` and `/pexis/*` there.
- `ctx.call` runs actions of the same app. To use another area's action, call its endpoint over HTTP as the person, passing on their cookie:

```ts
const res = await fetch(`${process.env.MENU_URL}/actions/check_dish`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json', cookie: ctx.request.headers.get('cookie') ?? '' },
  body: JSON.stringify({ dish }),
});
const found = (await res.json()) as { ok: boolean; message: string };
```

- Agents still see one site. The front app's `mcp()` lists every area's tools, from the area's own `/pexis/mcp`, and passes calls to the area that has them, with the client's token. The token goes only to an area whose `/.well-known/oauth-protected-resource/pexis/mcp` names this site's own endpoint, which `oauthServer()` publishes on an area with the same `origin`:

```ts
// The front app
mcp({ areas: [{ url: process.env.MENU_URL }, { url: process.env.BOOKINGS_URL }] })
// Each area runs mcp() too; with sign-in, oauthServer({ store: oauthStore(db), ... }) on the same database everywhere.
```

- Each area checks everything itself: the token, scopes, permissions, validation and rate limits. Set `PEXIS_TRUSTED_PROXIES` on an area so it sees the visitor's address that the front app passes on, not the front app's.
- Tools that need approval stay with their own area: their approval links are that area's. Tool names must be unique across the site; if two areas share one, only the first is offered and the server logs which.

## Before you say it is done

1. `npx pexis check` passes with no errors.
2. Load the page in a browser, with and without JavaScript, and use it from the keyboard.
3. For an action, submit the form once as a person and once as JSON (`curl -H 'accept: application/json' -d ...`).
4. Say what you ran and what you could not run.

## More

- What each package does, with examples: its `README.md` in `node_modules/@pexis/<name>/`.
- The HTML attributes Pexis emits for agents: `node_modules/@pexis/spec/actions.md`.
- The check rules: `node_modules/@pexis/checks/RULES.md`.
- Source and issues: https://github.com/pexis-dev/pexis
