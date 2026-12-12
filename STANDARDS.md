# Pexis and web standards

Pexis is built on the web platform rather than around it. Where the platform already does something well, Pexis uses it directly and adds nothing in between. Where a newer standard gives people, search engines or AI agents something better, Pexis adopts it early, as a progressive enhancement, so browsers without it still work.

This document lists the standards Pexis builds on, why each was chosen, and what that gives a site that most frameworks do not give by default. Support levels are as of December 2026. "Baseline" means supported in the current versions of all major browser engines (Chromium, Gecko and WebKit).

## The approach in one paragraph

Most frameworks treat the browser as a target to compile to, and treat search engines and AI agents as afterthoughts handled by plugins. Pexis treats the web platform as the framework, and treats people, search engines and AI agents as three audiences of the same page. One definition of a page or an action produces accessible HTML for people, correct metadata for search engines, and a described, safe tool for agents. The build checks hold the site to the standards below, so a site that builds is a site that meets them.

## Running anywhere: the server side

| Standard | How Pexis uses it | Why |
|---|---|---|
| Fetch API: `Request`, `Response`, `Headers`, `URL` | The whole app is one function, `app.fetch(request) => response`. | The same code runs on Node, Bun, Deno and Cloudflare Workers. No framework-specific request objects to learn. |
| Minimum Common Web API (WinterTC, Ecma TC55, ECMA-429, December 2025) | The core uses only APIs in this set. Host-specific code lives in adapters. | A published standard for what a server runtime provides, so portability is a contract rather than a hope. |
| Web Streams | Request bodies are read as streams with a byte limit. | Large or slow uploads cannot exhaust memory. |
| Web Crypto | Session IDs, nonces, PKCE, JWT signature checks and Apple's client secret. | No crypto dependency to audit or update. |
| `AsyncLocalStorage`, found through `process.getBuiltinModule` | Powers `getContext()`. | Components get the current request without prop drilling, with no host-specific import in the core. When the JavaScript `AsyncContext` proposal ships, the adapters switch with no API change. |
| ES modules and import maps (Baseline 2023) | All packages are ES modules; the dev toolbar loads through an import map. | No bundler needed for browser code that is served as is. |

## HTML as the contract

| Standard | How Pexis uses it | Why |
|---|---|---|
| HTML forms and constraint validation (`required`, `minlength`, `pattern`, `type`, `min`, `max`) | Every action renders as a real form, and its constraint attributes are the agent tool's schema. | Forms work without JavaScript, browsers validate them for people, and the same attributes tell agents exactly what to send. The [actions spec](packages/spec/actions.md) defines the mapping; a parity test and a build check enforce it. |
| `<dialog>` with `showModal()` (Baseline 2022) | Agent approvals use an accessible in-page dialog, and `<Dialog>` is a native modal. | Native `alert()` and `confirm()` freeze the page and stop agents and assistive tools. A check flags them. The browser handles focus, Escape and the inert page behind it. |
| Popover API (Baseline 2024) | `<Menu>` and `<Popover>` use the `popover` attribute and `popovertarget`. | Menus that close when you click away or press Escape, sit above everything, and need no script or positioning library. |
| Exclusive accordions, `<details name>` (Baseline 2024) | `<Accordion>` opens one answer at a time. | Questions and answers that people can expand and that search engines and agents read in full, with no script. |
| Input types: `time`, `datetime-local`, `color`, `range`, radio groups in a `<fieldset>` | The extra input kinds in `@pexis/components`. | The browser shows a native picker in the visitor's own format and language, works on touch screens and with assistive tools, and its constraints double as the agent schema. |
| Accessible names, `lang`, landmarks, WCAG 2.2 | The document shell writes `lang`; forms label every control; the checks enforce accessibility rules as errors. | Accessibility and agent-readiness are the same thing: agents read the accessibility tree. |
| Pexis attributes: `px-action`, `px-trust`, `px-agent` | Declare agent tools, untrusted content and people-only content in plain HTML. | A draft spec, written to be adoptable by any framework or CMS, not only Pexis. |

## CSS without a preprocessor

| Standard | How Pexis uses it | Why |
|---|---|---|
| CSS nesting (Baseline 2023) | `css` blocks are wrapped in a generated class with native nesting. | Scoped component styles with no Sass, no CSS-in-JS runtime and no build step. |
| Per-page critical CSS | Each page inlines only the CSS of the components it rendered. | No unused CSS and no render-blocking stylesheet request. |
| `prefers-reduced-motion` | Page transitions switch off for people who ask for less motion. | Respecting a user setting by default. |

## Native first: behavior without JavaScript

Most of what sites add a JavaScript library for, HTML and CSS now do on their own. The rule in Pexis: **use the native feature first**. Reach for a script only when HTML and CSS cannot do the job, and keep data on the server, which in-place updates and live regions already cover. A native feature works before any script loads, works with JavaScript off, is accessible by default, and costs nothing to download. Pexis components are built this way, and examples and the docs site follow it.

The popover, `<dialog>`, `<details>` and view-transition rows above and below are part of this list too.

Safe as the default, in every current browser:

| Instead of | Use | Notes |
|---|---|---|
| Script that styles a parent by its contents (a form with an error, a card with an image) | `:has()` (Baseline 2023) | Pure CSS. |
| Breakpoints that only know the screen width | Container queries (Baseline 2023) | A component lays itself out by the width it is given, so it works in a sidebar and in the main column. |
| Script that animates an element as it appears, including dialogs and popovers | `@starting-style` and `transition-behavior: allow-discrete` (Baseline 2024) | Entry and exit animations from CSS alone. |
| Script that shows a field's error only after the visitor has used it | `:user-invalid` (Baseline 2023) | The browser waits until the person has interacted. |
| Script that animates an accordion | `<details>` with `::details-content` | Open and close are native; the animation is a CSS transition. |
| Swapping themes with script | `light-dark()` and `color-scheme` (Baseline 2024) | Follows the visitor's setting. |
| A Sass or CSS-in-JS step for colors and nesting | `color-mix()` and nesting (Baseline 2023) | Already how `css` blocks work. |
| Script that balances headline line breaks | `text-wrap: balance` and `pretty` (Baseline 2024) | Pure CSS. |
| Custom-drawn checkboxes and radios to match the brand | `accent-color` (Baseline 2021) | Keeps the native control and its accessibility. |
| Smooth swaps within a page | Same-document view transitions (Baseline 2025) | Pexis's in-place updates use them; turned off for `prefers-reduced-motion`. |

Newer, so use only as an enhancement with a plain fallback. Support changes quickly; check [webstatus.dev](https://webstatus.dev) before relying on one, and update this table when it changes.

| Instead of | Use | Support at last check | Fallback |
|---|---|---|---|
| A positioning library for menus and tooltips | CSS anchor positioning (`anchor-name`, `position-anchor`, `position-try`) | Chromium and WebKit; arriving in Gecko | The popover still opens, placed by plain CSS. |
| A scroll library for reveal effects and reading-progress bars | Scroll-driven animations (`animation-timeline: scroll()`, `view()`) | Chromium and WebKit | Content is simply visible; the effect never hides it. |
| A carousel library | CSS carousels (`scroll-snap`, `::scroll-marker`, `::scroll-button`) | Chromium | A scroll-snapping row that swipes and scrolls, with no dots or arrows. |
| A custom select widget | Customizable `<select>` (`appearance: base-select`) | Chromium | The ordinary native select. |
| Script that measures height to animate to `auto` | `interpolate-size: allow-keywords` | Chromium | The size changes without the animation. |
| Script that grows a text box as people type | `field-sizing: content` | Chromium and WebKit | A fixed-size box that scrolls. |
| Script that detects a sticky header becoming stuck | Scroll-state container queries | Chromium | The header sticks without the change of style. |

Still needs the server or a script:

- **Data that changes.** The server renders it: in-place updates, live regions and streaming.
- **Keeping part of the page from one page to the next,** such as an open menu or something playing in the header. Cross-document view transitions make a page change smooth but still replace the whole document. `<Region navigate>` loads the next page's content into the layout instead, with the server rendering it; the page works as plain links without the script.
- **Drag and drop, rich text editing, drawing, and other app-like widgets.** These need a script, added per page.
- **Real client state,** such as a spreadsheet or an editor's undo history. The supported way to include such a component is still being designed (PEX-72).

## Newer platform features, adopted early

These are not yet supported everywhere. Pexis uses them as progressive enhancements: they make supporting browsers better and do nothing in the others.

| Feature | Support | How Pexis uses it | What it replaces |
|---|---|---|---|
| Cross-document View Transitions (`@view-transition { navigation: auto }`) | Chromium and WebKit; not Gecko yet | `navigation: { viewTransitions: true }` animates between pages with one line of CSS. | The single-page-app router many sites adopt only to get smooth transitions, with its JavaScript, hydration and broken back button. |
| Speculation Rules (`<script type="speculationrules">`) | Chromium only | `navigation: { prefetch: 'moderate' }` lets the browser fetch a page when a visitor shows intent. Prefetch only, never prerender, and never for actions, sign-in or `/pexis/` addresses. | Client-side link prefetching libraries. The browser does it better, with no JavaScript shipped. |
| Invoker commands (`commandfor`, `command`) | Chromium, Gecko and WebKit in their 2025 to 2026 releases; not yet in older browsers still in use | `<Dialog>` opens and closes with `command="show-modal"` and `command="close"`. | The few lines of script every site writes to open a dialog. Where it is missing, the dialog's button does nothing, so put essential content on the page, not only in a dialog. |
| `closedby="any"` on `<dialog>` | Chromium and Gecko; not WebKit yet | Lets a click outside close a `<Dialog>`. Escape and the Close button work everywhere. | Click-outside handlers. |
| WebMCP | Chromium origin trial; opposed by WebKit | The browser library registers action forms with it where it exists, and keeps the tools in step with the page as parts of it update in place. Optional. | Nothing yet: an emerging way for in-browser agents to call a site's tools. Pexis forms work without it. |

## Security from the platform

| Standard | How Pexis uses it | Why |
|---|---|---|
| Content Security Policy Level 3 with nonces | On by default. Every request gets a fresh nonce, added automatically to every `<script>` and `<style>` rendered with JSX. | Blocks injected scripts even if an escaping mistake slips through. Most frameworks leave CSP to the developer because their inline scripts would break it. |
| Fetch Metadata (`Sec-Fetch-Site`) and `Origin` | CSRF protection on every state-changing request, with no form tokens. | Supported by all major engines. Simpler than tokens and impossible to forget. |
| Cookie prefixes (`__Host-`), `SameSite`, `HttpOnly`, `Secure` (RFC 6265bis) | Session and sign-in cookies. | A `__Host-` cookie cannot be set by a subdomain or sent over plain HTTP. |
| HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` | Sent with every page. | Standard hardening, on by default. |
| CORS | Off by default; an allowlist when needed. `"*"` is read-only. | Cross-origin access is a decision, not an accident. |
| Host header checking | The Node and Bun adapters answer only their own and loopback host names, and refuse malformed Host headers and proxy-style request targets. | Stops DNS rebinding against a local dev server, the lesson Vite learned in 2025, and keeps a forged header out of every URL the app builds. |
| URL path normalization | A path with an empty segment (`//evil.example/x`) is redirected to its collapsed form before routing. | Such a path resolves to another host wherever it is used as a URL: redirects, canonical links, Markdown links and the cross-site check. |
| HTTP semantics (RFC 9110) | 303 after a POST, 405 with `Allow`, 413 and 415 for bodies, 422 for invalid input, `Vary` where responses differ. | Clients, caches and agents can rely on status codes. |
| `429 Too Many Requests` with `Retry-After` (RFC 6585, RFC 9110) | Action calls are rate limited per client address by default; the admin locks out repeated wrong passwords. | Agents and scripts can back off by the number of seconds they are told, instead of guessing. Brute force and floods are slowed with no setup. |

## Identity

| Standard | How Pexis uses it | Why |
|---|---|---|
| OAuth 2.0 with PKCE (RFC 7636), following the OAuth 2.0 Security Best Current Practice (RFC 9700) | Sign-in with Google, Microsoft, GitHub, Apple and any OpenID Connect provider. | PKCE and single-use, browser-bound state stop stolen codes and forced sign-ins. |
| OpenID Connect Core and Discovery | Endpoints from `/.well-known/openid-configuration`; ID tokens verified for issuer, audience, expiry and nonce. | One verified flow for every compliant provider. |
| JWT, JWS and JWK (RFCs 7515, 7517, 7518, 7519) | Signatures checked with the provider's published keys, RS256 and ES256 only. | Rejects `none`, HMAC confusion and keys for the wrong algorithm. |

## Being found and understood

| Standard | How Pexis uses it | Why |
|---|---|---|
| BCP 47 language tags, `lang`, and `hreflang` alternates | One URL per language, `<html lang>` per request, alternates with `x-default`, all languages in the sitemap. No redirects by browser language. | Search engines index each language and show the right one; people can share a link in their language. |
| `Intl` (PluralRules, NumberFormat, DateTimeFormat, DisplayNames) | Plurals, numbers, currencies and dates follow each language's rules; languages are named in themselves. | The browser and server already carry these rules; no locale data to ship. |
| Canonical links (RFC 6596) and meta descriptions | Written for every page from its declared head data. | Search engines index the right URL with the right summary. A page cannot forget them. |
| schema.org in JSON-LD 1.1 | Pages declare structured data; the shell adds the context and escapes it safely. | Search engines and AI answer engines read what a page is, not only its words. |
| robots.txt (RFC 9309) and the Sitemaps protocol | Generated from the app's pages, including every page with route parameters. | The sitemap can never drift from the routes. |
| Content Signals (emerging) | `robots.txt` states the site's preferences for search, AI answers and AI training. | Gives owners a say in how AI uses their content, in the file crawlers already read. |
| Link relations (RFC 8288) and Markdown content negotiation (emerging) | Every page links a Markdown version, and serves it to clients that ask for `text/markdown`. | AI readers get clean text instead of scraping HTML, with the HTML page credited as canonical. |
| Server-Sent Events (HTML) | Live regions with `push` hear "this region changed" over one stream per tab, and fetch the region then. The dev toolbar plugin's `/pexis/dev/reload` stream tells open pages when the development server restarts, so they reload. | Built into every browser, one-way as both jobs need, plain HTTP that passes proxies and shares an HTTP/2 connection, and needs no library or WebSocket server. The live stream carries region names, never content, so the server stays the truth. |
| Server Timing (W3C) | `@pexis/models` reports each page's AI answers and token use in a `pexis-ai` entry during development; the dev toolbar reads it from the navigation timing. | A standard header browsers already expose to the page, so no extra request or endpoint is needed, and none is sent in production. |
| Model Context Protocol 2026-07-28 (also 2025-03-26 to 2025-11-25) | `@pexis/mcp` serves the actions as MCP tools at `/pexis/mcp`: stateless, JSON replies only, every call through the action endpoint. | Desktop assistants and agent frameworks connect to a site the same way they connect to any tool server, with the same permission checks and rate limits as a form. |
| JSON Schema 2020-12 and OpenAPI 3.1 | Actions publish their inputs as JSON Schema at `/pexis/actions.json` and as an OpenAPI document at `/pexis/openapi.json`. | Agents, code generators and API gateways use the same contract the forms enforce. |

## Deliberately not used

| Thing | Why not |
|---|---|
| `llms.txt` | As of 2026 no major AI platform has committed to reading it, and most published files are never requested. Pexis serves Markdown per page instead. |
| `alert()`, `confirm()`, `prompt()` | They freeze the page and block agents and assistive tools. A build check rejects them. |
| Client-side hydration and a virtual DOM | Pages are complete HTML. JavaScript is opt-in, per page, for behavior that needs it. |
| Default styles in the core for what it renders (the `.px-notice` message after a people-only action, the `.px-result` message after an in-place update) | Each site has its own look: a default would guess colors and spacing that every site then has to undo, on top of a dark hero or inside a card alike. The core marks them with a class and `data-kind="error"`, the guide shows the few lines of `globalCss` that style them, and the theme belongs to `@pexis/components`. |
| Multipart request bodies | Pexis forms never upload files, so the server refuses them before reading. |
| A private client-server wire protocol | Plain forms and JSON only. Custom serialization protocols are where the worst framework vulnerabilities of 2025 lived. |

## What this gives a site that other frameworks do not, by default

Other frameworks can do many of these things with the right libraries, configuration and care. The difference is that in Pexis they are the default, they come from one definition, and the build fails when they are missing.

| Capability | In Pexis | Typical framework setup |
|---|---|---|
| One definition serves people, search and agents | An action is a form, an agent tool, an OpenAPI operation and a Markdown summary at once, kept identical by a parity check. | Forms, API routes, tool definitions and docs written and maintained separately. |
| Search, answer-engine and agent readiness as a build gate | 38 rules, graded by evidence, fail the build on errors. | SEO plugins and audits run occasionally, after the fact. |
| Prompt-injection defenses | `<Untrusted>` marks user content; Markdown fences it; instructions hidden in a page and planted tools fail the build. | Not addressed. |
| Agent safety | Risk levels, user approval in an in-page dialog (or, for agents outside the browser, on an approval page of the site), people-only actions, server-side validation on every call. | Not addressed. |
| A strict Content Security Policy | On by default, with automatic nonces. | Off by default; often hard to turn on because the framework's own inline scripts break it. |
| Head tags and structured data | Written for every page from required head data. | A metadata API or plugin, easy to leave incomplete. |
| Zero JavaScript by default | Pages ship no script unless they ask. Budgets are checked. | Most React-based stacks ship a runtime and hydrate every page. |
| Sign-in | PKCE, browser-bound state, verified ID tokens and hardened cookies, in one line per provider. | A third-party auth library or service. |

## How Pexis adopts new standards

1. **Prefer the platform.** If a standard does the job, use it directly.
2. **Adopt new features as progressive enhancements.** A feature supported by one or two engines can be used if browsers without it still work. It is documented here with its support level.
3. **Grade by evidence.** The checks only fail a build for a published standard or a direct, documented effect. Emerging practice is a warning until it earns more.
4. **Write it down.** Every standard Pexis relies on, and every one it chose not to, is listed in this file with the reason.
