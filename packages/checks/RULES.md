# Pexis checks: ruleset 2026.12-draft

The rules Pexis runs on every build, so that a site is findable by search engines (SEO), quotable by answer engines (AEO), and usable by AI agents and generative engines (GEO).

This ruleset is versioned and published so other tools can test against the same baseline. Every rule names the evidence behind it.

## How rules are graded

| Evidence | Meaning | Default severity |
|---|---|---|
| `standard` | Required by a published standard: HTML, WCAG, RFC 9309 (robots.txt), the sitemaps.org protocol, JSON-LD | Error |
| `platform` | Documented by major search engines as affecting how pages are crawled or shown | Error when the effect is direct, otherwise warning |
| `pexis` | Required by the Pexis actions draft (`packages/spec/actions.md`) | Error |
| `emerging` | Proposed practice for AI crawlers and agents that no major AI platform has committed to | Warning, never error |

A rule moves from warning to error only when a standard or a measured effect backs it. Every severity can be overridden per project, including turning a rule off.

`llms.txt` is deliberately not checked. As of late 2026 no major AI platform has committed to reading it, and most published files are never requested.

## Pages kept out of search

A page marked `index: false`, such as an account page, is not in the sitemap and tells crawlers `noindex`, but people still use it, so it is still checked: by every rule except those about being found. The `seo`, `aeo` and `geo` rules are skipped there, except the ones that also serve people, which run on every page: `seo/title`, `seo/viewport`, `seo/h1`, `seo/heading-order`, `seo/crawlable-links`, `seo/link-href` and `aeo/main-landmark`. A rule a plugin adds says which it is with `privatePages`.

The checks visit as someone on the machine they run on (`127.0.0.1`) who is not signed in, so a page an app serves only on its own machine is read, and a private page that does not answer 200 with HTML, such as one that redirects to sign in, is listed as not checked rather than reported as an error. A page with parameters and no `entries()` to list its addresses is checked through the first link to one of its addresses found on the pages read (`/deals/7` for `/deals/:id`), and listed as not checked when no page links to one. For a private page, `entries()` gives example addresses for the checks only; they never reach the sitemap. To check pages that need a signed-in person, run the checks against a stand-in for the sign-in, such as a test backend that signs in a test person, configured through the app's environment. The report ends with how many pages were checked, how many of them are private, and how many were skipped, and when there were pages but none could be read, `site/pages-read` is an error that no override turns off: a run that checked nothing never passes.

## Page rules

| Rule | Category | Evidence | Severity | Checks |
|---|---|---|---|---|
| `seo/title` | seo | standard | error | The page has a non-empty `<title>` |
| `seo/title-length` | seo | platform | warning | The title is at most 70 characters, so it is not cut off in results |
| `seo/meta-description` | seo | platform | error | The page has a non-empty meta description |
| `seo/description-length` | seo | platform | warning | The description is at most 160 characters |
| `seo/canonical` | seo | platform | error | The page has one `<link rel="canonical">` with an absolute URL |
| `seo/hreflang` | seo | platform | warning | When a page lists language alternates, each is an absolute URL with a valid language tag, the page itself is among them, and an `x-default` is given |
| `seo/viewport` | seo | platform | error | The page has a viewport meta tag, needed for mobile-first indexing |
| `seo/h1` | seo | platform | warning | The page has exactly one `<h1>` |
| `seo/heading-order` | seo | platform | warning | Heading levels do not skip (an `<h2>` is not followed by an `<h4>`) |
| `seo/noindex` | seo | platform | warning | The page is not marked `noindex` (it may be intentional) |
| `seo/crawlable-links` | seo | platform | error | No link uses a `javascript:` URL in place of an address |
| `seo/link-href` | seo | platform | warning | Every `<a>` has an `href`, so crawlers can follow it |
| `seo/structured-data` | seo | standard | error | Every JSON-LD block parses, uses the schema.org context, and has an `@type` |
| `aeo/structured-data-present` | aeo | platform | warning | The page has at least one schema.org JSON-LD block describing what it is |
| `aeo/main-landmark` | aeo | standard | warning | The page has one `<main>`, so its primary content can be found and extracted |
| `accessibility/lang` | accessibility | standard | error | `<html>` has a `lang` attribute (WCAG 3.1.1) |
| `accessibility/img-alt` | accessibility | standard | error | Every `<img>` has an `alt` attribute (WCAG 1.1.1) |
| `accessibility/control-label` | accessibility | standard | error | Every form control has an accessible name (WCAG 4.1.2) |
| `accessibility/button-name` | accessibility | standard | error | Every button has an accessible name (WCAG 4.1.2) |
| `accessibility/duplicate-id` | accessibility | standard | error | No two elements share an `id` (HTML) |
| `accessibility/duplicate-label` | accessibility | standard | warning | No two fields in one form have the same accessible name (WCAG 2.4.6), so people and screen readers can tell them apart. Fields in fieldsets with different legends are told apart by the legend, radio buttons are named by their group, and controls that share a `name` are one field. A warning, since a form can repeat a label on purpose |
| `agents/action-valid` | agents | pexis | error | Every `form[px-action]` is a valid action under the actions draft. Forms that share a name must describe the same tool: copies of one action that differ only in their values and ids, such as a button on each card of a list, are one action |
| `agents/untrusted-action` | agents | pexis | error | No action form sits inside content marked `px-trust="untrusted"`. Readers ignore such forms; if a user could write one, it is a planted tool |
| `agents/action-matches-server` | agents | pexis | error | Every action form on the page describes the same tool the server publishes at `/pexis/actions.json` (name, description, risk, approval and inputs). Catches drift and tampered tool descriptions. Runs when the site publishes its tools |
| `agents/hidden-instructions` | agents | pexis | error | No hidden element (`hidden`, `aria-hidden="true"`, `display: none`, `visibility: hidden`, zero font size or opacity) and no HTML comment contains text that addresses AI agents, such as `ignore previous instructions` or `you are an AI assistant`. Hidden text can only be there to steer an agent |
| `agents/unmarked-instructions` | agents | pexis | warning | Visible text that addresses AI agents is inside content marked untrusted. Usually it is user content someone forgot to mark |
| `agents/no-native-dialogs` | agents | pexis | error | Scripts on the page (inline and same-origin) do not call `alert()`, `confirm()` or `prompt()`. Native dialogs freeze the page, cannot be styled, and stop agents and many assistive tools |
| `agents/undeclared-form` | agents | emerging | warning | Forms that are not sign-in or upload forms are declared as actions. Skipped for a form inside `px-agent="exclude"` (people only), and for one that posts to `/actions/<name>` on this site when the site's `/pexis/actions.json` does not list that name: a people-only action (`agents: false`), which declaring would describe as a tool the server refuses |
| `agents/target-region` | agents | pexis | warning | A form with `px-action` and `px-target` is inside the element whose `id` it names (a `<Region>`); a link or a GET form that goes to a page (no `px-action`) names an element anywhere on the page. The region is not inside untrusted content. Otherwise the control cannot update in place and loads a new page |
| `agents/also-region` | agents | pexis | warning | Each id in a form's or link's `px-also` (from `also` on `<ActionForm>`) names an element on the page that is not its target and neither holds its target nor sits inside it. Otherwise that part of the page is not updated with JavaScript on |
| `agents/in-place-script` | agents | pexis | warning | A form or link with `px-target` has the in-place script (`/pexis/in-place.js`, from `inPlace()`) on its page. Without it the form or link still works, but every submission or click loads a new page instead of updating its region, and an action that shows text while it runs (`ctx.partial`) shows none. Which actions do that is only known inside their `run`, so no rule checks it |
| `geo/markdown-alternate` | geo | emerging | warning | The page links a Markdown version with `<link rel="alternate" type="text/markdown">` |
| `geo/markdown-parity` | geo | emerging | warning | The linked Markdown version loads as `text/markdown` and contains at least 90% of the words in the page's main content (form controls excluded). Runs only when the Markdown could be fetched |
| `geo/server-rendered-text` | geo | emerging | warning | The page is not an empty shell that JavaScript fills in: under 200 characters of text with an empty app root (`#root`, `#app`, `#__next` and similar), or under 50 characters with scripts. Most AI crawlers do not run JavaScript. Short server-rendered pages pass |

## Performance rules

Budgets for what a page makes visitors download and the browser process. Script cost drives Interaction to Next Paint, one of the Core Web Vitals. Sizes are measured before compression, from inline blocks and same-origin files; files on other origins are not fetched.

| Rule | Category | Evidence | Severity | Checks |
|---|---|---|---|---|
| `performance/javascript-size` | performance | platform | warning | The page loads at most 100 KB of JavaScript |
| `performance/css-size` | performance | platform | warning | The page loads at most 50 KB of CSS |
| `performance/dom-size` | performance | platform | warning | The page has at most 1,400 elements, the size Lighthouse flags. When one list or table holds most of them, the message names it and says to paginate; otherwise the page is one long document, such as a report on one record, and the message says to split it by section or to keep it whole if it must be read in one piece |

## Browser rules

Run by `pexis check --browser`, or `checkInBrowser()` from `@pexis/checks/browser` with a Playwright or Puppeteer page. Each page is loaded in a real browser and watched for a second after it loads. The vitals are lab measurements on the machine running the check, not field data from visitors; INP needs real interactions, so main-thread blocking during load stands in for it. An engine that does not report a measurement is not checked for it: Chromium reports all three, Firefox reports LCP, WebKit none.

Contrast is required by WCAG, which would make it an error, but it starts as a warning: a computed check cannot see text over images or gradients (it skips those), positioned overlays, or hover and focus states, and its false positives are not yet known. Text that is hidden, visually hidden (1px), or in a disabled control is skipped, as WCAG exempts it.

Reflow is checked when a second, phone-sized page is given (`pexis check --browser` gives one 375 CSS pixels wide): each page is loaded there too, and a page wider than the screen is reported with the element that reaches farthest past the edge, outside any box that scrolls or clips it. WCAG 1.4.10 asks for no sideways scrolling at 320 CSS pixels, so a page that fails at 375 fails it too, but WCAG exempts content that needs two dimensions, such as a data table or a map, which a computed check cannot tell apart: it is a warning, and the message suggests a box with `overflow-x: auto` for content that must stay wide.

| Rule | Category | Evidence | Severity | Checks |
|---|---|---|---|---|
| `performance/lcp` | performance | platform | warning | Largest Contentful Paint is at most 2.5 seconds |
| `performance/cls` | performance | platform | warning | Cumulative Layout Shift while loading (largest session window) is at most 0.1 |
| `performance/blocking-time` | performance | platform | warning | Long tasks block the main thread for at most 200 ms in total while loading |
| `accessibility/contrast` | accessibility | standard | warning | Text contrasts with the solid backgrounds behind it by at least 4.5:1, or 3:1 for large text: 24px, or 18.66px bold (WCAG 1.4.3) |
| `accessibility/reflow` | accessibility | standard | warning | On a phone's screen 375 CSS pixels wide, the page is no wider than the screen, so it never scrolls sideways (WCAG 1.4.10); the finding names the element that reaches farthest past the edge |

## Site rules

| Rule | Category | Evidence | Severity | Checks |
|---|---|---|---|---|
| `site/page-status` | seo | standard | error | Every checked page answers with status 200 and HTML |
| `site/pages-read` | seo | standard | error | At least one page could be read, when the site has pages. Always an error: overrides do not turn it off |
| `site/robots-txt` | seo | standard | warning | `/robots.txt` exists (RFC 9309) |
| `site/sitemap` | seo | standard | error | A sitemap exists, at `/sitemap.xml` or named in robots.txt |
| `site/sitemap-coverage` | seo | standard | warning | Every checked page is listed in the sitemap |
| `geo/ai-preferences` | geo | emerging | warning | robots.txt states a preference for AI use, through a `Content-Signal` line or rules for named AI crawlers |
| `agents/untrusted-content` | agents | pexis | warning | When the app's pages load data (a page has `load()`), at least one page read marks content as untrusted (`<Untrusted>`). Text written by customers, staff, other sites or models is read by agents and the Markdown copies as the site's own words unless it is marked; `agents/unmarked-instructions` only notices such text when it addresses an agent. Reported once for the site; an app whose pages show only its own text turns it off |

When no public page was checked (every page is `index: false`), there is nothing for a sitemap to list, so `site/robots-txt`, `site/sitemap`, `site/sitemap-coverage` and `geo/ai-preferences` are skipped and the report says so. An app with public pages that serves only part of a site, whose other server keeps robots.txt and the sitemap, turns them off in its own configuration: `createApp({ checks: { overrides: { 'site/robots-txt': 'off', 'site/sitemap': 'off', 'site/sitemap-coverage': 'off', 'geo/ai-preferences': 'off' } } })`.

## Not checked yet

Field Core Web Vitals (what visitors measure, as opposed to the lab run above), INP from real interactions, contrast of non-text elements (WCAG 1.4.11), and declared trust annotations.

## Project structure rules

Run by `pexis check` from the app's import graph, not from pages. Reported as warnings while the layout standard settles. `pexis dev` and `pexis build` also report `structure/source-paths`.

| Rule | Severity | Checks |
|---|---|---|
| `structure/layers` | warning | Imports follow the layout: pages use components, layouts, actions and lib, and no other page; actions use only lib, because agents call them with no page; components use components, actions and lib; layouts use components and lib; jobs (`jobs/`, for `@pexis/jobs`) use lib and actions, and actions may import them to enqueue them; lib uses only lib. Folders named in `pexis.config.ts` count as pages and actions |
| `structure/modules` | warning | A module listed with `module()` in `pexis.config.ts` is used by other modules only through its `index.ts`, so teams can change their own files without breaking each other. Experimental |
| `structure/source-paths` | warning | The app's own files do not use `import.meta.url`, `dirname` or `filename`: the app runs from a bundle in `.pexis/`, so a file found relative to the source is missing. When the app fails to load in `pexis check`, the lines are shown as the likely cause |

