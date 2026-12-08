# Changelog

What was built, in order, with the decisions made at the time. The first published version is 0.1.0; everything built before it ships in it (see the roadmap in [ARCHITECTURE.md](ARCHITECTURE.md#roadmap)). The reasons behind the design are in [ARCHITECTURE.md](ARCHITECTURE.md), and the commit history has the detail.

## Unreleased

- **WebMCP tools follow the page.** `agentTools()` registered the page's actions with WebMCP once, when the page loaded, so after an in-place update, or a page loaded into the layout, an in-browser agent was still offered the actions the page had at load, and not the ones it has now. The tools now follow the page: those that went or changed are withdrawn, and new ones registered, once per update. Registration follows the WebMCP draft of 8 December 2026, which withdraws a tool when the signal it was registered with aborts (a browser with the earlier `unregisterTool` gets that too). A registration the browser refuses is reported once, not on every change to the page; before, its rejected promise went unhandled. `window.pexis.tools()` read the page each time already.
- **Links can load a page into the layout, and keep the rest of the page.** Every link loaded a whole new page, so a site with a menu, a player or a cart in its header lost it on each click: an open menu closed, audio stopped, and the page flashed white while the next loaded. Apps added a single-page-app router for this, with its client state and its broken Back button. `<Region id="page" navigate>` (experimental) around the page's content in the layout now makes every link to another page of the site, with `inPlace()`, load only that page's content into it. The title, description, canonical address and language follow, the address and history follow, the page shows from its top or its `#fragment`, and focus moves to its `<h1>`, so a screen reader starts it as after a page load. Back and Forward bring each page back where the person left it. The layout's other regions come back with each page, so a menu in a `<Region>` keeps marking the current page; anything else in the layout stays exactly as it was. A page with another layout, an address that is not a page (a plugin's route, a missing page, a file, `/pexis/` and `/actions/`) and a page that ends with anything but module scripts from the site load as pages, and the server answers those without running them, so each is visited once. A page that needs a script the open one did not run, such as a live region, gets it added with the page's nonce; when the site has a newer version of a script the page runs, the next link loads the page instead. A second click while a page loads goes to the second page. Every in-place reply to a GET of a page now starts with the page's title and description in a `<template px-head>`, so paging a list updates the tab's title too. With JavaScript off links load pages as always, and search engines and agents get whole pages either way. The actions spec says how (`px-navigate`, `Px-Navigate`), with a conformance test; the demo loads its pages this way, and a browser test covers Chromium, Firefox and WebKit with JavaScript on and off.

## 0.1.17 (2026-12-08)

More of the page updates in place, with less markup: links page a list, one reply updates several parts of the page, and a search outside a list updates it. Also a fix for servers starting together on one SQLite file. New API is experimental.

- **Upgrading:**
  - Pages now name Pexis's own scripts with a version in the query (`/pexis/in-place.js?v=3f1c9a02`). A rule of your own that matches their exact address, such as a proxy or cache rule, should allow the query.
  - `pexis check` may show a new `agents/also-region` warning, and `agents/target-region` no longer warns about a link or a GET form that goes to a page outside its region. Both are warnings, so they do not fail the check.
  - A region may now be in a layout as well as a page.
  - After an in-place search, the address keeps the form URL's `#fragment`, as a page load does.
  - Code of your own that reads in-place replies: a reply to a request with `Px-Also` ends with one `<template px-region>` per other region, named in its `Px-Also` header. Without that request header nothing changes.
  - The SQLite drivers for Node and Bun may wait up to five seconds while opening a file that another process is opening too, instead of failing.

- **One reply can update several parts of the page.** A form updated only the region around it, so a count elsewhere on the page, such as a cart badge in the site's header, stayed stale until the next page load, and an app had to choose between a whole page and a stale count. `<ActionForm target="dishes" also={['cart-count']}>` (experimental) names other regions to update, and a link takes `px-also`. The server renders them from the same rendering of the page as the target, in the same reply, after the region's content as `<template px-region>` elements named in a `Px-Also` header; the script replaces each one's content, never moves focus into them, and on Back and Forward renders a link's other regions again too. A region can now be in the layout as well as the page: the layout is rendered only when the page lacks a region asked for. A region named in `also` that holds the target or sits inside it is left alone. With JavaScript off the whole page loads, so nothing changes there. The actions spec says how, with a conformance test; a new `agents/also-region` warning names an id the page does not have, the target itself, or one nested with it; the demo's header counts the tables booked, and a browser test checks it updates with the booking.
- **A link or a search can update a region it is not inside.** A control had to sit inside the region it updated, so a search box in the site's header, a filter beside a list, or a pager above and below it loaded the whole page. A link, or a GET form that goes to a page (no `px-action`), may now name a region anywhere on the page: the region is replaced, the control stays as the person left it, and focus moves to the region. An action's form must still be inside its region, since the reply brings it back with its message and errors; to change another part of the page too, it names that part in `also`. A region inside untrusted content is never updated. A GET form's own `#fragment` now stays in the address after an in-place search, as it does after a page load. With JavaScript off nothing changes. The actions spec says how, with a conformance test; `agents/target-region` now accepts these and names a region inside untrusted content; the demo menu has a search for earlier menus outside their list, and browser tests cover it with JavaScript on and off.
- **A link can page a region in place.** Paging a list meant links, and a link always loaded the whole page, which opened at the top, so a person paging a list at the bottom of a long page was sent back up after every click; a GET form could update in place, but crawlers do not follow buttons and people cannot open them in a new tab. `<a href="/deals?page=2#deals" px-target="deals">` inside `<Region id="deals">` now gets the region for that address and leaves the rest of the page where it was. It adds a history entry, as a link does, and Back and Forward render the region again for their address. Focus goes to the region, which scrolls only as far as needed to show its top. A click with a modifier or the middle button, a link with `target` or `download`, one to another site, a jump within the page and a link in untrusted content stay the browser's. With JavaScript off the link loads its page, and the `#deals` fragment opens it at the list. The server needed nothing new: it already answered a GET to a page with `Px-Target` for search forms. The actions spec says how, with a conformance test; `agents/target-region` and `agents/in-place-script` now look at links too; the demo menu pages its earlier menus this way, and browser tests cover JavaScript on and off in Chromium, Firefox and WebKit.
- **`<Untrusted>` and `<HumanOnly>` can be a `dd`, `td` or `th`.** User text often belongs in a description list or a table cell, and `as` did not take those elements, so an app wrapped a `span` in its own `<dd>`: extra markup, and easy to forget. `<Untrusted as="dd">`, `as="td"` and `as="th"` (experimental) now render the element itself. They take blocks, like `div`, but throw on a stray `<dd>`, `<dt>`, row or cell, which would end them early, unless it belongs to a list or table of its own inside. Markdown views fence the content as before.
- **An upgrade reaches browsers on their next page.** Pexis's own scripts (`/pexis/in-place.js`, `/pexis/live.js`, `/pexis/rows.js`, and `agentTools()`'s entry and library) were served at fixed addresses, cached for an hour, so after an upgrade a browser that had loaded a page within the hour kept running the old script: an app saw a live region close its open menus for an hour after the 0.1.15 fix. Each page now names them with a short hash of their source (`/pexis/in-place.js?v=3f1c9a02`), so a new release is a new address. The current address may be kept a year (`immutable`), since what it serves never changes; any other, such as the plain address or one named by a page cached before an upgrade, gets `no-cache`. Hosts that serve `/pexis/client.js` as a static asset, as on Cloudflare, ignore the query and keep their own caching.
- **Servers that start together on one SQLite file no longer fail to open it.** Opening a file turns on write-ahead logging, which needs a lock, and SQLite does not always wait for it as it waits for other locks: when several processes opened one file at once, one could stop at once with `database is locked`, in about one start in six in a test of four processes. The SQLite drivers for Node and Bun now try that step again for up to the same five seconds. Found when CI failed on that test.
- **A job whose lease ran out names the right attempt.** A job with `attempts: 1` whose server died during its run, without a signal to record it, was logged as `failed on attempt 2 of 1`, because finding the expired lease claims the job, which counts an attempt. The log now names the attempt that ran out (`attempt 1 of 1`), and the reason says what can cause it: `Stopped: the last attempt did not finish before its lease ran out (it ran past timeoutSeconds, or its server stopped without a signal).`
- **Back then Forward in quick succession no longer logs an error.** The second view transition skipped the first, whose promises rejected with nothing to catch them.

## 0.1.16 (2026-12-08)

A fix for apps that stop gracefully on their own, and one new warning. New API is experimental.

- **Upgrading:**
  - An app with its own SIGTERM or SIGINT handler that keeps answering or drains work before it exits should pass `stopOnSignals: false` to `serve()`, then close the server and call `app.stop()` itself. Without it, 0.1.15 and later close the server and abort running requests as soon as the signal arrives.
  - `pexis check` may show a new `accessibility/duplicate-label` warning. It is a warning, so it does not fail the check.

- **`pexis check` warns when two fields in one form share a label.** An app had a text field and a choice both labeled "Where to search" in one action's form, and the check passed with no finding, though someone hearing the form cannot tell the two apart. The new `accessibility/duplicate-label` rule (warning, WCAG 2.4.6) names the action and the fields' keys. Fields in fieldsets with different legends pass, since the legend tells them apart, as do radio buttons, which are named by their group, and controls that share a `name`, which are one field. A warning, not an error, because a form can repeat a label on purpose. RULES.md lists it.
- **An app that handles SIGTERM itself can own the whole stop.** Since 0.1.15 the Node and Bun servers stop on SIGTERM and SIGINT, and they did so even when the app had its own handler: only the final exit was left to the app. A server that keeps answering for a minute after SIGTERM, because its proxy moves to the new container only once this one stops, so had its connections refused at once (a 502 on every deploy) and `ctx.signal` aborted on running requests. `serve(app, { stopOnSignals: false })` (experimental) now leaves all of it to the app, which closes the server and calls `app.stop()` when its drain is done. An option, not a guess from whether the app listens for the signal: libraries listen for SIGTERM too, and a server that quietly stopped stopping would be worse. `toNodeHandler` does not take it, since there the app already stops itself.

## 0.1.15 (2026-12-08)

Gaps an app found building an AI assistant on 0.1.13 and 0.1.14: answers arrived all at once, a person could not choose the model, a page could not tell whether it was ready, regions swapped in place lost their styles, live regions closed open menus, and `pexis dev` reloads lost running jobs. New API is experimental.

- **Upgrading:**
  - The Node and Bun servers now stop on SIGTERM and SIGINT themselves: they call `app.stop()`, which aborts `ctx.signal` on running requests and jobs, waits at most two seconds for the work registered with `api.onStop()`, then exits. An app with its own handler for those signals should call `app.stop()` from it.
  - A job attempt cut off by a stop counts as an attempt: it runs again at once if attempts remain, and otherwise fails with "Stopped: the server stopped during the last attempt".
  - A reply to an in-place form or a live region may begin with a `<style px-sheets>` element when its content uses a `css` sheet the page lacks. Code of your own that reads those replies should expect it, or use `fragmentStyles()` for its own routes.
  - A live region refresh now leaves the region alone when the server sent the same HTML as last time, and keeps open `<details>` and focus when it did change.

- **A live region no longer closes a menu the person opened.** Its script compared the server's fresh HTML with the region's HTML now, which gains `open` when the person opens a `<details>`, so every refresh replaced the region and closed the menu though nothing had changed. It now compares with the HTML the server last sent for that region (the page's own at first), so an unchanged refresh leaves the region alone. When the content did change, each `<details>` that was open is opened again, matched by `id` or else by position, and focus goes back to the same control the same way. No morphing: anything else in the region is replaced, as the guide now says. A browser test covers both cases in Chromium, Firefox and WebKit.
- **A job cut off by a restart runs again at once, and stops when told.** A job's `ctx.signal` was aborted only at its `timeoutSeconds`, so when `pexis dev` reloaded, or a deploy stopped the server, a job's child process or fetch ran on, and its row stayed `running` until the lease ended (`timeoutSeconds` plus 30 seconds), so an app with a ten-minute job waited ten minutes after every save. The Node and Bun servers now call `app.stop()` (experimental) on SIGTERM and SIGINT: it aborts `ctx.signal` on every running request, jobs included, then runs the work plugins registered with `api.onStop(work)` (experimental), waiting at most two seconds before the process exits as the signal would have. The jobs plugin records each attempt it cut off: pending again at once, or failed with "Stopped: the server stopped during the last attempt" when it was the last, and prints `reload interrupted job <name>` in development (`Stopping interrupted job` in production). This is done at the stop, not when the next server starts: only the process itself knows which `running` rows are its own, since in a shared store one may be another server's, alive. A process killed without a signal still leaves its rows to the lease. The guide says to pass `ctx.signal` to `fetch` and `spawn`, and how to stop a command's whole process group.
- **An action can show text while it runs, in the region its form updates.** An assistant built as an action and a `<Region>` showed "Working on it" for up to a minute, then the whole answer; streaming meant a hand-written route that skipped the action's validation, permission check, budget and region update. `ctx.partial(text)` (experimental) shows the text so far: the in-place script asks with `Px-Stream: 1`, and an action that calls it gets a reply of server-sent events, `append` and `replace` for the text and `done` with the fragment the action would have sent alone, after the whole pipeline. The script shows the text as plain text marked untrusted, not as a live region, with the region `aria-busy` until the result, so a screen reader hears the result once. A form sent without JavaScript, a script, an agent and MCP get the whole result as before, and an action that finishes without text answers as before. CSRF, body limits, rate limits, permissions and validation all happen before any text; the CSP is unchanged. A cookie set after the first text cannot reach the browser, and the server warns naming the action. No new check rule: which actions stream is only known inside `run`, and `agents/in-place-script` already flags a page whose in-place forms have no script. The actions spec says how, with a conformance test, and browser tests cover JavaScript on and off in Chromium, Firefox and WebKit.
- **An answer can be shown as the model writes it.** `Question.onText` (experimental) gets the reply so far while the model writes it, through `ModelRequest.onText` (experimental), which the Anthropic and OpenAI providers implement by streaming; a provider that does not gets one call with the whole reply. Everything else is as without it: the rule, cache, kept answers, the budget, usage records, `parse`, the fallback and `ctx.signal`. It starts again from nothing when the next model is tried, or after an Anthropic web search. It is the raw reply, before `parse`: show it only as escaped text. One option on `answer()` was chosen over a second `ctx.ai.stream()`, which would have needed all the same parts plus a final value.
- **`<Untrusted>` can be an inline element.** `as` took block elements and `span`, so a listing's name from a third party inside a sentence needed a `span` and a class to look bold. It now also takes `b`, `strong`, `em`, `s` and `code`, which hold text and inline markup only, as `p`, `li` and `span` do: block content in them throws, as since 0.1.12, because the browser would move it outside. `<HumanOnly>` takes them too. The Markdown view shows them as a code span, as it does `span`.
- **An assistant has a place for the person's own words.** A question had your instructions (`system`, `prompt`) and data written by others (`untrusted`), so in an assistant the signed-in person's request went in `prompt`, against the docs. `ask.request` (experimental) is that third kind of text: an instruction from the authenticated person the answer is for. It is sent marked off, after your prompt and before untrusted content, with the model told to do what it asks within your instructions, which it cannot change; it cannot close or forge its tag. It joins the cache and kept-answer keys only when set, so other questions keep theirs. The reply stays untrusted, and the request gives no new powers: anything a reply suggests doing still goes through an action, as that person.
- **Prompt-cache tokens count one for one against `tokensPerDay`, and the docs say so.** An app whose command-line model reads about 8,000 cached tokens of the tool's own instructions on every call asked whether they count. They do, as they did: `Usage.cacheReadTokens`, `tokensPerDay` and the guide now say it, and why (prices differ by vendor and a subscription has none per token, so a count of tokens is what compares across providers). No helper for a provider that runs a command-line tool was added: each tool has its own output and its own flags to turn its tools off, so a helper could only start the process, and would make running an agent on the server look safe when only those flags make it so. The guide lists the rules such a provider keeps: tools off, no shell, the prompt on stdin, the signal kills it, failures as `ModelError`, nothing the tool printed in a message, and `ready()` for `ctx.ai.status()`.
- **A page can ask whether the AI can answer now.** `ctx.ai.available` is true whenever a model is configured, so it could not say that the model a person chose was a command-line tool installed but not signed in, or an API missing its key. `await ctx.ai.status()` (experimental) answers `{ ready, model?, reason? }` with no model call: no model (`no-model`), a spent budget (`budget`), or the model's own reason, from an optional `ready()` on `Model` (experimental) that throws a `ModelError` such as `credentials` or `unavailable`. A model without `ready()` counts as ready; the built-in providers have none, because their SDKs find credentials in more places than a check could see without a call. It asks about the models `pick` chooses for the person.
- **People can choose which AI answers them.** `models()` took its models once, at startup, so an app whose people pick between the site's API key and a subscription of their own built a router model around AsyncLocalStorage. `models({ pick: (ctx, question) => [...] })` (experimental) returns the models to try for each answer, in order: `undefined` uses `small` and `large`, an empty list uses none. It gets the question too, so a question that searches the web can go to a model that can. A per-call choice on `ctx.ai.answer()` was not added: the choice belongs to the person, so one hook beats repeating it at every call site, and two ways to choose would be one too many. `ctx.ai.available` is true when `pick` is given.
- **Content swapped in place brings the styles it needs.** A page sends only the `css` sheets it rendered, so a `<Region>` updated in place, or a live region, that showed a class the page had not used at load (the first row of a list that was empty) arrived unstyled until a full reload. The reply now begins with one `<style px-sheets>` per sheet its content uses that the page lacks: the page's `<style>` names its sheets in `px-sheets`, and the in-place and live-region scripts send those names in a `Px-Sheets` header and move each new sheet into the head with the page's nonce, once, so the Content Security Policy is unchanged and the cascade keeps its order. `fragmentStyles(ctx, html)` (experimental) does the same for a plugin route of your own. The actions spec says how, with a conformance test, and browser tests cover both cases in Chromium, Firefox and WebKit.

## 0.1.14 (2026-12-07)

Gaps apps found on 0.1.12 and 0.1.13: `pexis check` could pass having read nothing, the card-grid pattern failed its own check, in-place results could land on the wrong card, and a rate-limited form lost what was typed. New API is experimental.

- **Upgrading:**
  - `pexis check` now visits pages as a local visitor (127.0.0.1), checks a page with parameters through the first link to it, and fails with `site/pages-read` when a site has pages and none could be read. An app whose check used to read nothing may now see real findings, or this error.
  - A people-only action (`agents: false`) refuses any request with a JSON body with 403, whatever its `Accept` header says.
  - A `css` or `globalCss` value with a quote, backslash, `url(`, brace, semicolon, `<`, `>` or comment is now a type error. Such a value already failed when the sheet was made.
  - A browser's form post refused by the rate limit gets 429 with its form filled in, not a 303 back to the page, except for people-only actions, which still go back to their page.

- **`pexis check` can no longer read nothing and pass.** An app with no accounts that serves its pages only on its own machine (its pages answer 404 unless `ctx.clientAddress` is a loopback address) printed "Checked 0 pages, skipped 9. 0 errors" and exited 0, because the checks called the app with no client address. Now the checks visit as `127.0.0.1`, the machine they run on, through the new `appHandler(app)` from `@pexis/checks` (experimental), in `pexis check`, `--browser` and `pexis-check`. A page with parameters and no `entries()` is checked through the first link to one of its addresses on the pages read, so `/deals/:id` is checked as `/deals/7` (`SkippedPage.linked`, experimental). And when a site has pages but none could be read, the new `site/pages-read` error says so, whatever the overrides say, so the run exits 1.
- **Copies of one action on a page pass `agents/action-valid`.** The guide's card grid, a `<Region>` with one `<ActionForm>` of the same action per card, each with its own `idPrefix` and the card's record as a page-supplied value, got "Two actions are named …" once per extra card. Forms that share a `px-action` are now one action when they describe the same tool, and an error only when they describe different ones. The actions spec says so (readers derive the tool from the first copy and fill it when calling), with a conformance test, and `readTools()` skips a copy quietly, warning only about a different action under the same name. RULES.md says so.
- **A JSON body to a people-only action is refused.** An action with `agents: false` refused a call with 403 only when its `Accept` header asked for JSON; a POST with `Content-Type: application/json` and no `Accept` got the HTML page with the action's form. An HTML form cannot send `application/json`, so a JSON body is now refused the same way, and `ctx.call` from such a request refuses a people-only action too.
- **An in-place result no longer goes to the wrong card.** The message after an in-place form went just before the copy of the form at the same place in page order as the one sent, so when the sent card's form changed (its Shortlist button became "Move back to new"), the message, and after a refusal the values sent, landed on the next card. When the action has page-supplied fields (`hidden: true`, such as the card's listing), the server now finds the copy by those values, and puts the message at the top of the region when none matches. The actions spec says so; a browser test covers it.
- **`performance/dom-size` gives advice that fits the page.** Its message always said "Paginate long lists", which did not fit a long report on a single record (1,700 to 1,900 elements, with no long list). It now names the list or table that holds most of the elements when there is one, and says to paginate it; otherwise it says the page is one long document, to split by section, or to keep whole if it must be read in one piece. The threshold is unchanged.
- **A web search can leave sites out.** `webSearch` took only `allowedDomains`. `blockedDomains` (experimental) searches everywhere except the sites named, which the Anthropic provider passes on as `blocked_domains`; a search takes one or the other, and `buildRequest()` throws when given both. Two other requests from the same app were not built: a separate limit for page fetches (no built-in provider fetches pages; a provider of your own that adds `web_fetch` sets its own limit, as the guide shows), and a progress hook on `answer()` for each search as it happens (the providers return one finished reply, so a hook would fire only at the end; it needs streaming from the provider first).
- **A `css` value with a quote fails the type-check.** `css` and `globalCss` refuse a quote, a backslash, `url(`, a brace, a semicolon, `<`, `>` or a comment in a value placed with `${}` (the rule from 0.1.12 stays as it was), but only when the sheet was made, so an app that wrote `[name='field']` passed the type-check and `pexis check` and failed when the server started. Their values are now typed: one the code spells out, as a literal or a constant, is a type error naming the problem, and anything but a string, a number or a `css` class is a type error too. A value only known at run time is still checked when the sheet is made, and the error now says that `[name=field]` needs no quotes; the guide shows both forms of attribute selector. **Upgrading:** a value typed as anything but a string, a number or a `css` class, such as `string | undefined`, no longer type-checks; it always threw at run time.
- **The blank option of a `field.choice` can be named.** A select always starts with a blank "Choose…" option (left out once a required field has a value), so a three-state field that added its own "Not checked" option showed both. `emptyLabel: 'Not checked'` (experimental) names the blank option instead; it sends no value, as before. Agents see no difference, since an empty option is never one of the values, as a new parity case checks.
- **`pexis check --browser` finds a page wider than a phone.** Two layouts in one app were wider than a phone's screen and passed every check. The new `accessibility/reflow` rule (warning) loads each page again on a screen 375 CSS pixels wide and, when the page scrolls sideways, names the element that reaches farthest past the edge, outside any box that scrolls or clips it. WCAG 1.4.10 asks for this at 320 pixels, but exempts content that must stay wide, such as a data table, which a computed check cannot tell apart, so it is a warning, as contrast is. `checkInBrowser()` takes a `phone` page for it, and `measureOverflow()` measures one page (both experimental). RULES.md says how it works.
- **A form post refused by the rate limit keeps what was typed.** In 0.1.13 it went back to its page with the wait in a notice, and what the person typed was lost. Now a browser's form post is answered with 429 and the action's form, filled in as they left it, under the wait, with a link back; the values go back in that one answer and are kept nowhere. The body is read only when that costs little (a URL-encoded body up to 64 KB, a browser navigation by Fetch Metadata, no options loaded per request). A people-only action (`agents: false`) still goes back to its page with the notice, as before: its form is the page's own, and a captcha on it gives a token that works once, so a resend from a generated form could never pass. Scripts and agents still get 429 with `Retry-After`.

## 0.1.13 (2026-12-07)

What three apps building on 0.1.12 found missing: model calls that can be canceled and search the web, kinder people-only forms, and many smaller form, job, live-region and CLI gaps. New API is experimental.

- **Upgrading:**
  - `pexis check` now checks pages with `index: false` too (every rule except the search-engine ones), so an app whose pages are private may see new errors to fix.
  - `pexis <command>` now refuses an option it does not take, so a script with a mistyped flag stops instead of running without it.
  - A form sent in place (`target`) to an action that returns `redirect: true` now stays on its page; plain form posts still redirect. Code that read the `px-target` header to get this can drop it.
  - `db.batch()` resolves to one `{ changes, lastInsertRowid }` per statement instead of nothing.

Gaps an app builder found while building a feature that searches the web with a model.

- **A model call can be canceled.** `ModelRequest` has `signal` (experimental), and the Anthropic and OpenAI providers pass it to their SDK. `ctx.ai.answer()` passes `ctx.signal`, so a model call still running when the request runs out of time stops, no other model is tried, and the answer comes from the fallback.
- **A refusal is no longer a cut-off reply.** `ModelResult` has `stopped` (experimental): `max-tokens`, `refusal`, `pause` (Anthropic's `pause_turn`) or `other`, set whenever `incomplete` is true. The OpenAI provider reports a refusal or a content filter as `refusal`. A declined call is recorded as `refused` in the spend report instead of `incomplete`, and `translateMissing()` says the model declined.
- **Prompt-cache tokens and web searches are counted.** `Usage` has `cacheReadTokens`, `cacheWriteTokens` and `serverToolCalls` (experimental), which the providers fill in; OpenAI's cached tokens are no longer counted inside `inputTokens`. `tokensPerDay` counts prompt-cache tokens (new `tokensOf(call)`, for store authors), and the admin's AI page, Server-Timing and OpenTelemetry spans show them. `usageStore(db)` adds three columns in a migration.
- **A fallback answer says why.** `Answer` has `reason` (experimental) when `source` is `fallback`: `no-model`, `budget`, `rejected`, `incomplete`, `refused`, or why the call failed, `credentials`, `rate-limit`, `unavailable`, `canceled` or `error`. It is a name, never the error's text. Providers name failures by throwing the new `ModelError` (experimental), which the Anthropic and OpenAI providers now do for missing or refused credentials, rate limits, outages and cancellations.
- **`cache: false` asks the model every time.** `ctx.ai.answer()` reuses a reply to the same question for 10 minutes, even without `keep`; the guide and the README now say so, and a `Question` with `cache: false` (experimental) skips that, for answers that must be fresh, such as a web search.
- **A question can search the web.** `webSearch: { maxUses, allowedDomains }` (experimental) on `ModelRequest` and on a question's `ask` turns on the provider's web search; the Anthropic provider uses `web_search_20250305`, resumes a turn the API paused (`pause_turn`) up to four times, and keeps only the text after the last search. The OpenAI provider refuses it. Models still never call the app's own code: decision 20 in ARCHITECTURE.md says why, and the guide shows a provider of your own with `defineProvider()` for anything more, such as fetching pages.
- **`pexis new` pre-approves esbuild's install script.** npm 11 skips a dependency's install scripts unless `package.json` lists it in `allowScripts`, and warns after every install. The starter's `package.json` now has `"allowScripts": { "esbuild": true }`: esbuild, through `@pexis/cli`, is the only dependency with one, and its binary runs on every build anyway. By name rather than version, so upgrading does not bring the warning back. Older npm versions ignore the field.
- **`sameAccount()` from `@pexis/auth`** (experimental): the comparison `updateIfUnchanged()` makes between the stored account and the one read, so a custom `AccountStore` over its own users table matches Pexis's stores exactly instead of copying it. `accountStore(db)` in `@pexis/data` now uses it too. Asked for by an app upgrading to 0.1.12.

Gaps a marketing site found on 0.1.12, with people-only contact and booking forms written by hand.

- **The guide shows how to style the notice after a people-only action.** Unstyled, `.px-notice` is a line of plain text above the page, easy to miss over a dark hero. The core still sends no styles of its own: a default would guess a look every site then undoes (STANDARDS.md, "Deliberately not used", says why). The guide gives the few lines of `globalCss` for `.px-notice` and `.px-notice[data-kind="error"]`, tested as written.
- **A form post refused by the rate limit goes back to its page.** Before, a person who sent a form too often got a bare "Too many requests" page with no way back. Now a plain form post from a page of the site is sent back there with an error notice that says how many seconds to wait, for every action. JSON and in-place requests still get 429 with `Retry-After`, the admin's log still records 429, and the fallback page has a Back link. What was typed is not kept: the limit is checked before the body is read, so a flood costs little, and the server never carries input values.
- **`agents/undeclared-form` no longer warns on people-only forms.** A hand-written form that posts to an action with `agents: false` was told to add `px-action`, which would describe a tool the server deliberately does not publish. The rule now skips a form that posts to one of the site's `/actions/` addresses missing from `/pexis/actions.json`, and its message names `px-agent="exclude"` for other people-only forms. RULES.md says so.

Gaps an app builder found on 0.1.12 while building a private rental-investment finder: many actions, a background job, a live region, a model provider of its own and charts drawn on the server.

- **Inline SVG is typed in JSX.** `svg`, `g`, `line`, `rect`, `circle`, `ellipse`, `path`, `polyline`, `polygon`, `text`, `tspan`, `title`, `desc`, `defs`, `use` and `symbol` take SVG's attributes, checked like HTML ones. The renderer already wrote them correctly. `JSX.IntrinsicElements` is now an interface, so an app adds an element it needs with `declare module '@pexis/core/jsx-runtime'`.
- **A field can be supplied by the page.** `hidden: true` (experimental) on a field, such as the id of the record a form acts on: `<ActionForm values={{ deal: id }}>` no longer shows a box for it. The form sends it from inside an element with the `hidden` attribute, and agents still see it in the tool description. The actions spec says how readers treat controls inside hidden elements (authoring rule 5), with a parity case. Rendering a form without a value for a required hidden field throws; an error for it is shown where people can read it.
- **One form's button can say something else.** `<ActionForm submitLabel="Search again">` (experimental), and `submitLabel` in `renderForm()`'s options, change the submit button's text, the confirmation step's included, for that form only. The form's name and the tool agents see keep the action's title, as a parity case checks.
- **A long form can be grouped under headings.** `section: 'Property'` (experimental) on fields: the fields next to each other with the same section are rendered in a `<fieldset class="px-section">` whose legend is the section. The form keeps the fields' order, so a section split in two throws instead of reordering them; agents see no difference, as a parity case checks.
- **A field can have a default.** `field.integer({ label: 'Results', default: 10 })` (experimental), and the same for `text`, `number`, `date` and `choice`: the form starts with it, a JSON or form call that leaves the field out or empty gets it in `run`, and the tool description and OpenAPI list it as `default`, so the field is not required. The form carries it as the new `px-default` control attribute in the actions spec, which readers turn into `default`, with parity cases. A default its own field would refuse throws when the field is made.
- **An action called with the wrong method answers like any address.** A read action sent a POST, or a write sent a GET, answered "Method not allowed" as plain text. It now answers JSON naming the method to use when the caller asks for JSON, and the usual page otherwise, both with an `Allow` header that lists `GET, HEAD` for a read.
- **`db.batch()` says what each statement changed.** It resolved to nothing; it now resolves to one `{ changes, lastInsertRowid }` per statement, in order, as `run()` answers, on every driver. A `Driver` with its own `batch` (for plugins) now returns those results too.
- **A job starts as soon as the response is sent.** A job enqueued without `delaySeconds` waited for the next tick, up to 30 seconds. On a Node or Bun server, `@pexis/jobs` now runs due jobs in the same process right after the response of the request that enqueued one. It uses the new `ctx.waitUntil` (experimental), which `@pexis/node` and `@pexis/bun` set through `Connection.waitUntil` and leave out on AWS Lambda, where the sandbox is frozen once it answers; there, and on Workers, jobs still run on the schedule.
- **`jobs/` is a folder of its own.** The guide's job example lives in `jobs/`, but the folder rules let actions import only `lib/`. Now `jobs/` is a layer: actions may import jobs to enqueue them, jobs may use `lib/` and actions (for `ctx.call`) but nothing that renders, and `lib/` may not import jobs. `structure/layers` checks it, and RULES.md and the guide's table say so.
- **An async render that returns nothing renders nothing.** `renderToString()` threw "A render returned object" for an async component or live region whose promise resolved to `null`, though its own message says null is allowed. Found while writing the live-region pattern below. The types now say so too: `renderToString()` and a live region's `render` accept a promise of `null`.
- **The guide shows how a live region says the page is out of date.** No new API: the page passes what it was rendered from in the region's `params`, and the region shows "New listings are in" with a plain link to the same page once the data is newer, so the person chooses when the page changes. The example is tested as written. A way for a region to update other regions or reload the page was left out: a link does it without a script, and a page that changes under someone loses their place.
- **`pexis <command> --help` prints that command's help.** `pexis dev --help` started a dev server, and `pexis build --help` built the app. Every command now answers `--help`, `-h` and `pexis help <command>` with its own usage and runs nothing; a test checks each one leaves the folder untouched.
- **`pexis check` reads private pages and says how much it checked.** Pages with `index: false` were skipped silently, so an app whose pages were all private got "0 errors, 0 warnings" after checking nothing. They are now checked by every rule except those about being found (`seo`, `aeo` and `geo`, keeping the ones that also serve people, such as `seo/title` and `aeo/main-landmark`), and left out of the sitemap rules. A private page that needs a signed-in person, and a page with parameters and no `entries()`, are listed as not checked. The report ends with "Checked 6 pages (1 kept out of search), skipped 1." New, experimental: `app.entries({ private: true })`, and in `@pexis/checks` `pagesOf(app)`, `privatePaths` and `skipped` in `checkSite()`'s options and report, and `privatePages` on a rule. RULES.md has a section on private pages.

More from the same app builder, on long card grids that update in place and long settings forms.

- **`redirect: true` no longer takes over a form sent in place.** An action returning `{ message, link, redirect: true }` answered 303 even to a form with `target`, so the whole page moved on, and the app read the private `Px-Target` header to tell the cases apart. A form sent in place now stays on the page with the link in the message; a plain form post still goes to the link. One way, with no new API: the action never needs to know which one sent it.
- **An in-place message says whether it worked.** `.px-result` now has `data-kind="ok"` after success and `data-kind="error"` after invalid values, a refusal, a failure, a rate limit or a reply that never came, and `.px-notice` gains `data-kind="ok"` beside its `error`, so both mark it the same way, for styling only.
- **Pressing a button far down a grid no longer jumps to the top.** An in-place message went at the top of its region, and focus followed it there, so saving the ninth card of a long grid scrolled the person away. The server now puts the message just above the form that was sent, in the card that was used (at the top only when that form is gone, such as a removed row), and the script focuses it with `preventScroll` and scrolls only as far as it must. Focus still moves to the message, so screen readers read it as before. A browser test on a twelve-card grid checks the position on Chromium, Firefox and WebKit.
- **A required choice already made has no blank option.** A `field.choice` that is required and already has one of its options as its value (a saved setting) no longer starts with "Choose…", which could only send the form with an error. With no value, a value not offered, or an optional field, the blank option stays. The tool description is unchanged, as a parity case checks.
- **Number fields take a placeholder.** `field.integer` and `field.number` accept `placeholder` (experimental), as `field.text` does: an example value in the empty field, never part of the schema, as a parity case checks.
- **Not built: an `ActionForm` with only some of its action's fields.** Asked for, so a page could lay out several partial forms that submit as one. One form is one tool, so a form with fields left out would describe a different tool from the one agents get, and separate forms are not sent together without a script; that would be a second way to do what `section` and `hidden: true` already do. The guide now says so and shows a long settings form laid out as cards with sections in one form, or one action per card when each saves on its own.
- **The guide says how far a `css` sheet reaches.** A page's `.note` rule also matched a `.note` inside a component rendered in the page, which surprised an app builder. That is how the scoping works (one generated class, native nesting, class names left as written), and it stays: renaming nested classes would be a second styling system and a cost on every render. The guide now says so plainly and gives `& > .note`, a sheet of its own, or a more specific class name to keep a rule to the page's own markup; a test pins the output.
- **`pexis <command>` refuses an option it does not take.** `pexis build --minfy` built without minifying, and `pexis dev --port=4000` started on port 3000. Every command now checks its options first and, for one it does not take, prints `pexis build: unknown option --minfy.` with the options it does take, and exits 2 without doing anything; `--port=4000` is told to write `--port 4000`, and an option with no value after it is refused too.

## 0.1.12 (2026-12-07)

A security review of the whole framework, with every finding fixed. Six reviewers read the core, rendering, sign-in and sessions, the adapters, the data stores and jobs, and the CLI and release workflow; each fix comes with a test that fails without it.

- **Sign-in and sessions (`@pexis/sessions`, `@pexis/auth`, `@pexis/approvals`, `@pexis/admin`, `@pexis/mcp`).**
  - A password reset or change, and turning two-factor sign-in on or off, now signs the account out everywhere else and cancels every other reset link. Before, someone who signed up with another person's address kept their session after that person reset the password. New `endSessions(ctx, userId)` (experimental) does the same for apps: call it when you remove, ban or demote someone.
  - Only a sign-in that proved the person entered credentials counts for `signedInWithin()` and `requireRecentSignIn()`: a password, or an OpenID Connect provider asked with `fresh=1` that reports a recent `auth_time`. A silent provider sign-in no longer passes. Replacing two-factor that is already on needs a recent sign-in and a current code, and each code and recovery code works once, even for two requests at once.
  - Only wrong passwords count toward the per-account limit, so others cannot lock an account by signing in for it.
  - Approvals check the action's permission as the one asking, and only `public: true` actions can be staged without signing in, so no one can send an owner a genuine approval page for an action they could not run themselves. The approval page isolates each value, cannot be framed, and takes decisions only from a top-level page.
  - A staff-list entry with `@` matches only a verified email, never a user id. `mcp({ areas })` passes a token only to an area whose protected-resource metadata names this site's MCP endpoint.
- **Requests and rendering (`@pexis/core`, `@pexis/i18n`, `@pexis/markdown`, `@pexis/client`).**
  - Links an action returns, the page a form goes back to and links in notices are checked after the browser would resolve them, so `/.//evil.example` can no longer send people to another site.
  - `/fr/actions/…` is no longer an address for an action. Guard pages in middleware by `ctx.route`, which is the routed page, not `ctx.url`, which still has the language prefix.
  - Origins listed in CORS pass the cross-site check only on the paths CORS covers, and only for requests without cookies unless `credentials: true`. Requests with no known client address share one rate limit count instead of none. Logs show the page's path pattern, never the address, so approval links stay out of them.
  - `html` templates follow quotes, refuse a value as an element name and check a link's whole value. `javascript:` is blocked in `<object data>` and SVG animation values. `css` values refuse quotes, backslashes and `url(`. `<Untrusted as="p">` refuses block content the browser would move outside it. A JSON or form key `__proto__` is reported as an unknown field.
  - Markdown copies of pages keep the page's `Cache-Control` and `Vary`, so a signed-in person's page is never cached for others, and text after a line break can no longer become a heading. Live-region fragments get the same Content Security Policy as in-place fragments. The approval dialog in the browser shows what the form will send, and a value the form cannot take is an error.
- **Hosts and services (`@pexis/node`, `@pexis/bun`, `@pexis/webhooks`, `@pexis/telemetry`, `@pexis/mail`).**
  - One request with `Host: localhost:99999` could end a process that mounted Pexis with `toNodeHandler()`; it now gets 400. Slow readers no longer make the server buffer whole responses, and a request whose client reset the connection is dropped, so it can no longer arrive without an address and skip rate limits. The Lambda `/events` path also needs a loopback connection.
  - Public files are checked again on their real path, so a link or a Windows short name cannot serve a dotfile. `publicFetch()` also refuses IPv4-compatible IPv6, `5f00::/16` and `3fff::/20`. On Bun, the app's URL takes its host from the checked Host header.
  - Webhooks remember a SHA-256 of each body as well as its id, so a captured GitHub delivery cannot be replayed under a new delivery id, and one without an id is refused. Telemetry sends the route pattern, never the path. SMTP closes the connection if anything follows the server's STARTTLS reply, and STARTTLS now works with a server named by its IP address.
- **Data and jobs (`@pexis/data`, `@pexis/jobs`).**
  - When `mysql()`, `postgres()` or `libsql()` cannot use a URL, the error names the driver and the expected form, never the URL with its password. `postgres()` checks the URL when called instead of on the first query.
  - A store first used inside `db.transaction()` sets itself up again if that transaction rolls back; on MySQL, setting up a store no longer commits the app's half-finished transaction. DynamoDB `approvals.create` and `undo.create` refuse a key that is already kept, as the SQL stores do.
  - A failed job attempt is logged and stored as the error's name, the job and the attempt (`TypeError in job send_receipt (attempt 2)`), never the error's message, which could carry input values. New `jobs({ loadUser })` (experimental) looks up the person a job acts for before each attempt; null stops the job.
- **The CLI and releases (`@pexis/cli`).**
  - A production build runs as production even when `NODE_ENV` is not set: the Node and Bun server sets it before any package loads. The development mail outbox at `/pexis/mail` also answers only on localhost, so a server started without `NODE_ENV` no longer shows sign-in links to anyone.
  - `pexis infra` images trust `X-Forwarded-For` only on Cloud Run and Azure Container Apps (0 on EC2 and plain Docker, where the visitor would write it), and keep only what the server reads. A plain `.dockerignore` sits beside `Dockerfile.dockerignore`, and both leave out `.npmrc`, `.yarnrc.yml`, `.dev.vars`, keys, `*.tfvars` and SQLite files. On EC2 the container cannot reach the instance role unless the app sends mail through SES, and the templates and next steps say the server is plain HTTP until TLS is in front. For Lambda, the next steps say to check for `text/html` after a deploy, since a server that fails to start still answers 200.
  - `pexis ci` and the Dockerfile run only installed commands (`npx --no-install`, `bun run`), and generated GitHub workflows pin every action by commit.
  - This repository's release workflow installs and builds in a job that cannot request the npm publishing identity; the publish job only publishes the packed tarballs.
- **Upgrading:**
  - Run `npx pexis infra` and `npx pexis ci` again; they replace only the part between their marker lines. On plain Docker or EC2 behind a proxy, set `PEXIS_TRUSTED_PROXIES=1` yourself. On EC2, an app that calls AWS services other than SES from the container needs the metadata hop limit raised to 2. Images from before 0.1.11 set `ENV PEXIS_TRUSTED_PROXIES=1` in the Dockerfile, which the Lambda configuration cannot remove; the server's refusal now says so.
  - A custom `AccountStore` needs `updateIfUnchanged(id, read, patch)`, an atomic conditional update that returns whether it applied, and `deleteResetTokens(accountId)`. A custom `SessionStore` needs no change but keeps one small mark per user.
  - Code that calls `ctx.session.signIn()` for a sign-in that proves nothing should pass `{ fresh: false }`. Sessions stored before this release must sign in again before sensitive actions. People who sign in only with GitHub, which cannot prove a fresh sign-in, can no longer pass `requireRecentSignIn()`.
  - Middleware that guards pages by `ctx.url.pathname` should use `ctx.route`. Pass `jobs({ loadUser })` the same loader you give `oauthServer`, so queued jobs stop acting for deleted or demoted accounts. Areas behind `mcp({ areas })` that should receive tokens need `oauthServer()` with the site's `origin`. Tests that post approval decisions must send `sec-fetch-dest: document`.

## 0.1.11 (2026-12-07)

A trustworthy visitor address on AWS Lambda, and each action's own confirmation line.

- **Fix: forged visitor addresses on Lambda (`@pexis/node`, PEX-142).** A Lambda function URL passes on only the first `X-Forwarded-For` entry, which the visitor writes. So on Lambda, with or without CloudFront, any `trustedProxies` count above 0 let a visitor choose `ctx.clientAddress` and get around per-address rate limits; 0 put every visitor in one bucket. The 0.1.10 guide's "the visitor is second from the end" was wrong. Found by pexis.dev's smoke test and Cloudology's staging.
  - New `clientAddressFrom` (experimental), read by the built server from `PEXIS_CLIENT_ADDRESS_FROM`. `"cloudfront"` takes the address from `CloudFront-Viewer-Address`, only on requests that passed `originSecret`, which it requires; a request with the secret but no usable header is answered 502, so a policy that does not forward it shows at once. `"lambda"` takes the caller's address from Lambda Web Adapter's `x-amzn-request-context`, which the adapter always replaces, and only when running on Lambda; without it (the readiness check) the socket's address is used. X-Forwarded-For is not read, and `trustedProxies` must be 0.
  - `pexis infra` for Lambda sets `PEXIS_CLIENT_ADDRESS_FROM=lambda` for every tool, or `cloudfront` with Terraform's `behind_cloudfront`, which now refuses to plan without an `origin_secret` of 16 characters or more. The Lambda image no longer sets `PEXIS_TRUSTED_PROXIES`.
  - **Upgrading:** on Lambda, remove `PEXIS_TRUSTED_PROXIES` (or set it to 0) and set `PEXIS_CLIENT_ADDRESS_FROM` to `lambda`, or to `cloudfront` behind CloudFront with `PEXIS_ORIGIN_SECRET` set; the server refuses to start with both a count and a source. Running `pexis infra` again does this for you. Other hosts are unchanged.

- **Each action's own confirmation line (`@pexis/core`).** `confirm: { text }` sets what people read before they confirm on the page. On a write action it adds the no-script confirmation step, so an action that can be undone, such as signing out, no longer has to claim to be irreversible to ask first; on an irreversible action it replaces "This cannot be undone. Check the values above before you go on."; an empty text shows only the button. It also means agents need approval, like `confirm: true`. Asked for by EchoWings.
- **Placeholders (`@pexis/core`).** `field.text({ placeholder })` shows an example value in an empty input or textarea. It is not part of the schema, so agents see the same tool.

## 0.1.10 (2026-12-06)

Running on AWS Lambda behind CloudFront, with state in DynamoDB and part of a site still on S3.

- **DynamoDB stores (`@pexis/data/dynamodb`, experimental):** `dynamoStores({ table })` gives sessions, rate limits, approvals, undo records, background jobs, webhook events, model usage and kept answers one DynamoDB table, so a Lambda app shares them across instances with no SQL database. Every race two servers could run is one conditional write, as in the SQL stores; time to live removes old items, and reads still check the time. The AWS SDK's DynamoDB client is an optional peer dependency. They pass the same store contract tests as the SQL stores, against DynamoDB Local, which CI now runs. Accounts, sign-in grants and the audit log stay in SQL.
- **Behind a proxy that sends its own host name (`@pexis/node`, experimental):** `originHosts` answers names such as a Lambda function URL's (`*.on.aws`) as the public origin, so links, redirects and the cross-site check see the real site; before, CloudFront in front of a function URL got 403. `originSecret` refuses requests without the proxy's `x-pexis-origin-secret` header, compared in constant time and never passed to the app. The built server reads `PEXIS_ORIGIN_HOSTS` and `PEXIS_ORIGIN_SECRET`.
- **`pexis infra` for Lambda:** every tool's template sets `PEXIS_ORIGIN_HOSTS=*.on.aws`. The Terraform adds `behind_cloudfront` (two trusted proxies instead of one), a sensitive `origin_secret`, and an `origin_domain` output for the CloudFront origin.
- **The guide:** "Shared state in DynamoDB" (the table and role in Terraform), "AWS Lambda behind CloudFront" (the origin, the behaviors, the host name, the secret, the visitor's address, caching and cold starts) and "Some paths on S3, the rest on Pexis" (which paths Pexis must own).

## 0.1.9 (2026-12-05)

Repeated groups of fields, such as the rows of an order, and decorators for every field kind.

- **Repeated groups of fields (`field.list`):** an action's input can hold rows of the same fields, such as the lines of an order: `field.list({ label, itemLabel, fields, min, max })`. The value is an array of objects, checked row by row, and an error names its row ("Line 2: Quantity must be at least 1.") under the key `lines.1.quantity`, which `invalid()` accepts too.
  - The form shows one fieldset per row with a Remove button, and an Add button, hidden at `min` and `max`. Without JavaScript, Add and Remove send the form and get it back with a row more or less, the values kept and nothing run. With JavaScript, `/pexis/rows.js`, loaded only on pages with a list, does the same in the page and moves focus. Enter in a field submits the action, never Remove. Checked in Chromium, Firefox and WebKit.
  - Agents send the list as an array of objects. The browser reader describes it from the form's template row and fills exactly the rows a call gives, so the person sees each one; the approval dialog lists them. `/pexis/actions.json`, MCP and the admin describe lists; OpenAPI describes actions with a list as JSON only.
  - Lists are write-only (refused in read actions), cannot nest, and cannot hold files. Password, file and pattern checks apply to row fields too. Error values stored by jobs and logged by the core are scrubbed at any depth, rows included.
  - The attribute spec gains a "Repeated groups of fields" section (`px-list`, `px-item`, `px-min-items`, `px-max-items`, the template row, the Add and Remove round trip), and a conformance test that the server, the rows script and the reader number rows identically. The spec has no "not yet covered" list any more.
  - The demo menu has an "Order ahead for a group" form.
- **Decorators cover every field kind:** `@Field.choices`, `@Field.file` and `@Field.list({ row: LineInput })`, whose rows are a class of their own.

## 0.1.8 (2026-12-05)

Background jobs, receiving webhooks, and migrations that run once when several servers start together.

- **Migrations with several servers (PEX-68):** servers that start together, as serverless hosts and rolling deploys do, now run each migration once and all start. Before, a second server's attempt failed its first request. On MySQL, statements before the record could run twice. A second process opening a busy SQLite file failed at once.
  - Postgres and MySQL take turns under a database lock: a transaction-scoped advisory lock on Postgres, so poolers in transaction mode are safe, and a named lock on MySQL. Each is held on its own connection.
  - On SQLite, libSQL and D1, an attempt that loses to another server's record rolls back and is skipped.
  - SQLite now sets its lock wait before switching to WAL.
  - `Driver.lock` is the optional hook for other engines.
  - The guide explains how to change tables while old and new code share the database: add, switch, then remove.
- **Background jobs (`@pexis/jobs`, experimental, PEX-88):** `defineJob({ name, input, run })` and `ctx.enqueue(job, input, { key, delaySeconds })` from an action. A job runs after the response, inside a request the app makes to itself, so `ctx.db`, `ctx.call` and `ctx.mail` work as in an action.
  - It acts for the person who enqueued it: `ctx.user` is that person, and `ctx.agent` marks it as a job, so the core refuses actions that need approval, people-only actions and staff actions. `everySeconds` runs a job on a schedule, acting for no one.
  - Delivery is at least once. Each attempt holds a lease, so one server runs a job at a time, and a job whose server stops runs again. Failures retry with backoff from 30 seconds to an hour, five attempts by default, and `timeoutSeconds` limits each. `key` stops the same work being enqueued twice.
  - Input is deleted when a job finishes, and never logged; stored errors have the input's values removed. The admin shows counts and the latest failures.
  - `jobStore(db)` in `@pexis/data` shares jobs between servers on every database, with a contract test run against each.
- **Work outside requests (`app.tick()`, `api.tick(work)`, experimental):** a plugin registers work, and the adapter runs it. `@pexis/node` and `@pexis/bun` run it every 30 seconds without keeping the process alive. On AWS Lambda behind Lambda Web Adapter, `@pexis/node` sets no timer and runs it when a scheduled event reaches `AWS_LWA_PASS_THROUGH_PATH` (`/events`) on the loopback address. `worker()` in `@pexis/cloudflare` now also returns a `scheduled` handler for Cron Triggers, and `ctx.cloudflare` has the bindings during that work. Ticks run one at a time per process and do only what is due, so an extra one is harmless.
- **Receiving webhooks (`@pexis/webhooks`, experimental, PEX-89):** `defineWebhook({ name, path, verify, handle })` receives signed calls from other services.
  - Verifiers for Stripe, GitHub and Standard Webhooks (Svix, Resend, Clerk) check the signature over the raw body in constant time, with the secret from an environment variable, or several during a rotation. A delivery signed more than five minutes ago is refused.
  - Each event id runs once: retries and replays answer 200 without running again. A handler that throws answers 500 and gives the event back for the service's retry. `webhookStore(db)` in `@pexis/data` shares event ids between servers.
  - Webhooks are not actions: no form, no agent tool, no person. Without a secret a webhook answers 503 in development, and the app refuses to start in production. Bodies are never logged.
- **`pexis infra` runs background jobs on Lambda and Workers:** for an app that depends on `@pexis/jobs`, the Lambda templates (Terraform, CDK, Pulumi, CloudFormation and SAM) add an EventBridge schedule every minute, with an invoke permission limited to that schedule, and raise the function timeout from 30 to 90 seconds, above one job's default limit. `wrangler.toml` gets a Cron Trigger every minute. The next steps name `jobStore(db)`.
- **pexis.dev:** the docs site moves to https://pexis.dev; `pexis.intelligant.ai` redirects there. Each package's npm homepage and README now link to its page in the docs on pexis.dev, and the release check requires that homepage. Every README opens with the violet Pexis logo, served from pexis.dev, with a dark-mode version.

## 0.1.7 (2026-12-04)

SES without a stored key on AWS, and two generators: `pexis ci` for a CI workflow and `pexis infra` for a Dockerfile and the infrastructure to run it.

- **SES with the host's role (PEX-130):** with `PEXIS_MAIL_PROVIDER=ses` and no `AWS_ACCESS_KEY_ID`, `@pexis/mail` gets short-lived credentials from the ECS container endpoint or EC2 instance metadata (IMDSv2), as the AWS SDKs do, and fetches new ones five minutes before they expire, so a server on AWS needs no long-lived key. A container on EC2 needs the instance's metadata hop limit at 2 or more. `MailConfig.credentials` may be a function returning current credentials; `AwsCredentials` is exported.
- **`pexis ci` (PEX-131):** asks which CI service runs the app's checks (GitHub Actions, GitLab CI, Bitbucket Pipelines, Azure Pipelines, CircleCI, Jenkins or Travis CI, offering one already set up) and writes its workflow with free best practices: install exactly what the lockfile says with a cache, type-check, test, `pexis check`, a production build and a dependency audit; on GitHub also read-only permissions, canceling outdated runs, a time limit and Dependabot. It reads npm, pnpm, yarn or bun from the lockfile and works for an app inside a larger repository. Its steps sit between marker lines, so running it again replaces only them; a file it did not write is replaced only after asking, with the original kept as `.bak`. `--platform` skips the question.
- **`pexis infra` (PEX-132):** asks where the app runs (a container anywhere, Cloudflare Workers, AWS EC2, AWS Lambda, Google Cloud Run or Azure Container Apps) and which IaC tool the team uses (Terraform or OpenTofu, AWS CDK, Pulumi, CloudFormation, SAM, Bicep or Wrangler), then writes a Dockerfile and the infrastructure around it. Free best practices throughout: a multi-stage image that runs as an unprivileged user, least-privilege roles, IMDSv2 only with a hop limit of 2, encrypted disks, no SSH port, images scanned on push, logs kept for a month, settings and secrets in the cloud's secret store, and SES permission only when the app sends email. A single EC2 server sets `PEXIS_SINGLE_INSTANCE=1`; for hosts that run several servers, the next steps say to share state through `@pexis/data`. It works for an app inside a workspace, offers to add the CDK, Pulumi or Wrangler packages as dev dependencies, and prints the deploy steps. Files use the same marker lines as `pexis ci` (now shared); `cdk.json`, which holds no comments, is written once and then left alone.
- **Mail outside a request:** the guide shows sending from a background job with the mailer itself.

## 0.1.6 (2026-12-04)

Email, file uploads, and what porting a real app (CloseIQ) asked for, in two rounds.

- **Email (`@pexis/mail`, experimental):** `mail(mailer(configFromEnv(env)))` adds `ctx.mail`, which sends through SendGrid, Amazon SES, Resend, Postmark or SMTP, chosen by `PEXIS_MAIL_PROVIDER`. No vendor SDK is installed: each provider is one HTTPS request (SES signed in Web Crypto), and SMTP uses Node's own sockets, with TLS required. With no provider, development keeps an outbox at `/pexis/mail`; production refuses to start. Messages are never logged.
- **Password-reset emails:** with the mail plugin, `@pexis/auth`'s password sign-in sends reset links itself; `sendResetLink` still works and wins.
- **Set-password links:** `auth()` now returns the plugin with `passwordLink(accountId, { hours })`, for accounts staff create or invite. Following it sets a first password without counting as a confirmed email.
- **File fields:** `field.file({ accept, maxBytes })` in people-only write actions. The form becomes multipart, the body limit grows by the file's size, and JPEG, PNG, GIF, WebP and PDF files are checked by their first bytes, not their name.
- **Choices loaded per request:** a choice field's `options` may be a function of `ctx`, such as a person's own teams. `/pexis/actions.json` then lists each person's own and is sent with `cache-control: private, no-store`; MCP and OpenAPI leave the list out.
- **A refusal with one message:** `invalid('That slot was just taken.')` refuses the whole request, for a reason no single field explains.
- **People-only actions send every outcome back to the page,** as an error notice for a refusal or a failed check. A hidden `px-near` field names the element the notice goes before. `errorsGoBack: true` sends field errors back too.
- **`permission(ctx, input)`** gets the checked input, so it can decide per record.
- **Booleans** are documented: unchecked is `false`, never missing.
- **Files read from beside the source (PEX-117):** `pexis dev`, `check` and `build` warn where the app's own code uses `import.meta.url`, which points into `.pexis/` once built, so a stylesheet read with `new URL('./styles/app.css', import.meta.url)` was missing with an error naming the source line. `check` shows the warning as the likely cause when the app fails to load, and the guide says to serve such files from `public/`.
- **Notices from plugin routes (PEX-122):** `setNotice(ctx, { message, link? })` shows a message on the next page, once, from a plugin route that answers a form and redirects, such as an upload. It throws anywhere else, since actions return their message.
- **Form bodies with a limit in plugin routes (PEX-124):** `readFormData(request, max)` reads URL-encoded or multipart forms, files included, counting bytes as they arrive; `request.formData()` alone reads any size.
- **Several files in one field (PEX-123):** `field.file({ ..., maxCount: 10 })` takes up to that many files as a list, each checked for type, size and contents.
- **Time limits per action and per route (PEX-125):** an action's `timeoutSeconds`, or `api.route(method, path, handler, { timeoutSeconds })`, replaces the app's limit for slow work done inside the request. The limit ends when a response is returned, so a streamed response is never cut off.
- **A result can send the person to its link (PEX-126):** `return { message, link, redirect: true }` takes a person who submitted the form to the link, in place too, with the message shown there once. Agents get the link as before.
- **Text files in the bundle (PEX-128):** `import fill from './fill.js?raw'` gives a file's contents as a string in `pexis dev`, `check` and `build`, as Vite and Vitest read it. Add `"@pexis/cli/raw"` to `compilerOptions.types`; new apps have it.
- **Checkboxes that send `1` (PEX-129):** `field.boolean` reads `1` as checked, as well as `on` and `true`.
- **A page that answers 403 (PEX-127):** already possible with `ctx.response.status = 403` in `load`; the guide now shows it.

### Upgrading from 0.1.5

- An `AccountStore`'s `create()` now returns the stored account (with the store's own id) or `null`. A custom store returns what it saved.
- `permission` now runs after the input is checked, and gets it as a second argument: the checked values, or `undefined` when they are invalid. Someone without permission is still refused before any field error is shown.
- A people-only action that fails or refuses now goes back to the page with an error notice, where it used to show the generic form page. Field errors keep the generic form unless the action sets `errorsGoBack: true`.
- `auth()` returns an `AuthPlugin`, which is still a plugin; nothing changes where it is passed to `createApp`.
- The password-reset page is always registered; the "forgot your password" link appears only when `sendResetLink` or the mail plugin can send the link.
- A page shows the one-time notice only to a navigation (a request with `Sec-Fetch-Mode: navigate`, or none). A `fetch()` of a page from a script no longer uses it up.
- To use `?raw` imports with TypeScript, add `"@pexis/cli/raw"` to `compilerOptions.types` in `tsconfig.json`.

## 0.1.5 (2026-12-03)

Sign-in with an email and a password, with two-factor codes. Nothing changes for existing apps: it is a new option, so there is nothing to do when upgrading from 0.1.4.

- **Sign-in with an email and a password (PEX-113):** `auth({ passwords: { store } })` adds sign-up, sign-in, password reset by emailed link, and an account page, with two-factor codes from an authenticator app (TOTP) and one-time recovery codes, optional or required (for everyone or for some people, such as staff). Passwords are scrypt hashes; hashes moved from another app in the `scrypt$N$r$p$salt$hash` form keep working and are strengthened at the next sign-in. TOTP secrets are encrypted with AES-256-GCM under a key from the environment; recovery codes and reset tokens are kept as SHA-256 hashes. Tries are rate-limited and answers never say whether an account exists. `accountStore(db)` from `@pexis/data` keeps the accounts, or an app gives its own store over its users table.

## 0.1.4 (2026-12-03)

Reference data for every package, and npm keywords. No API changes: nothing to do when upgrading from 0.1.3.

- **API reference data for every package (PEX-112):** all 23 packages with code now have a doc comment on every public export and member, ship `api.json`, and link to their reference on pexis.intelligant.ai from the README. `api.json` also says what an interface `extends`, and examples may hold lines starting with `@` (decorators).
- **Docs no longer trip `agents/unmarked-instructions`:** example injection phrases in RULES.md, the actions spec and `looksLikeInstructions`'s comment are now in code formatting, which the rule already skips, so the site's reference and rules pages check clean.
- **CI:** the browser job's system packages install in their own step, retried when Ubuntu's mirror stalls.
- **npm keywords:** every package lists keywords, starting with "pexis", so it can be found in npm search; the release check requires them.

## 0.1.3 (2026-12-03)

Easier onboarding, the actions spec's open items, API reference data for the site, and fixes found by real screen readers, the public demo and a security pass. While Pexis is being built, every release is a 0.1.x patch, and a patch may change an API; each change is listed under "Upgrading" below (see the README, "Versions and upgrades").


- **Screen readers:** in-place success messages no longer have `role="status"`. NVDA read a focused status only as "status bar", never its text; focus alone now carries the message, which NVDA and VoiceOver both read. New CI jobs drive the real VoiceOver (macOS) and NVDA (Windows) with Guidepup and check what a person hears (`npm run test:screen-readers`, PEX-74).
- **`html` templates refuse values where escaping does not protect them,** as JSX does: event handler attributes, unquoted attribute values, between attributes, inside `<script>` and `<style>`, and `srcdoc`.
- **Results can carry one link** (`link: { href, text }`), shown with the message, in place too, and given to agents as an absolute URL; a link off the site is dropped and logged (PEX-85).
- **People-only actions send the person back to their page,** with the message shown there once, carried in a short-lived cookie, never the URL (PEX-83).
- **Irreversible actions ask people to confirm:** the button opens a "cannot be undone" step holding the real submit button, with no script, and Enter cannot skip it (PEX-84).
- **Live regions keep refreshing** after an in-place update replaces them (PEX-81).
- **App migrations from a `migrations/` folder:** each `.sql` file is a migration named by its file, run before modules' migrations; `defineConfig({ migrations })` names another folder (PEX-98).
- **`pexis dev` and `pexis check` read `.env` and `.env.local`;** a variable set in the shell wins.
- **Typed links:** `pexis.gen.ts` exports `PagePath` and `to()`, so `to('/menu/:dish', { dish })` is checked against the pages that exist.
- **`pexis new` installs the app** with the package manager that ran it, and offers to start it (`--no-install` skips both).
- **Pexis inside an existing server:** `toNodeHandler(app)` from `@pexis/node` is Express or Connect middleware that answers Pexis's own routes and passes the rest on; `app.matches(request)` does the same for servers built on web-standard requests, such as Hono.
- **Lists of choices:** `field.choices` is a group of checkboxes whose value is a list of the checked values (`[]` when none is). Form data with a repeated name gives every value for such a field, and the first value for any other. The spec now derives an array for a group of checkboxes and for `select multiple`, and the browser reader fills both.
- **Agents find a site's actions without reading a page:** every page names `/pexis/actions.json` in a `Link: <…>; rel="service-desc"` header, and each tool there says its `url` and `method`. The spec covers this, and actions that are a single button (a form with no inputs).
- **The dev toolbar is a dev dependency:** `pexis dev` wraps the app with `withDevtools(app)` from `@pexis/devtools`, so apps no longer import it and a production install leaves it out. New apps list it under `devDependencies`.
- **`app.matches()` sees the admin and Markdown copies of pages:** plugin middleware that answers paths itself says which with `api.use(middleware, { answers })`, so mounting Pexis inside another server no longer passes `/pexis/admin` or `/page.md` on to the other app.
- **API reference data (PEX-112):** every public export and member of `@pexis/core`, `@pexis/markdown`, `@pexis/openapi`, `@pexis/site-files`, `@pexis/sessions`, `@pexis/mcp`, `@pexis/data` and `@pexis/auth` has a doc comment, with `@example`, `@default`, `@experimental` and `@category plugins` tags, and each ships a generated `api.json` that the public site renders one page per export. A test fails on a missing comment or an out-of-date file; the other packages follow.
- **The plugin boundary is written down** in ARCHITECTURE.md (decision 13): what belongs in the core, and that plugin routes change only the plugin's own state.
- **Guide:** Tailwind or any stylesheet built into `public/`, and using any database library inside `load()` and `run()`.

Upgrading:

- **Testing for the success message by role:** in-place success messages no longer have `role="status"`. Tests that looked one up with `getByRole('status')` should use `.px-result`. Full result pages (JavaScript off) still use `role="status"`.
- **`html` templates:** a value in an event handler attribute, an unquoted attribute value, between attributes, or inside `<script>`, `<style>` or `srcdoc` now throws. Quote attribute values, and pass trusted markup with `raw()` or `html` where a value must sit between attributes.
- **Irreversible actions:** their forms now have a confirmation step. Tests that clicked the action's button directly must open the step first, then click "Yes, …".
- **The dev toolbar:** remove `devtools()` and its import from `app.tsx`, and move `@pexis/devtools` to `devDependencies`; `pexis dev` adds it. A server of your own wraps the app instead: `(await import('@pexis/devtools')).withDevtools(app)`, outside production only.
- **Plugins:** `api.renderPage()` is removed; nothing used it. Use `api.fetch(new Request(url))`, which runs the page through the whole app, middleware included.
- **People-only actions:** after success, a form post from a page of the site is answered with 303 back to that page instead of a result page.

## 0.1.2 (2026-12-03)

Updating part of the page can now change more than the message and the form (PEX-76). Wrap the part that should change in `<Region id>`, and give the forms inside it a `target` naming the region: the server runs the action, renders the page again for the same person (through the app's own middleware) and sends back the region, so a list the form adds to or removes from is current. Several forms can share a region, such as a Remove button per row, and each keeps its own values. A search or filter that goes to a page updates in place too, and the address bar follows it (PEX-77). Breaking for this experimental feature: `<ActionForm target>` no longer renders its own wrapper; wrap it in `<Region>`. The spec adds the `Px-Page`, `Px-Form`, `Px-Swap` and `Px-Url` headers. A new check, `agents/target-region`, warns when a target names no region around its form.

## 0.1.1 (2026-12-03)

`@pexis/kit` is gone: a package that only re-exported others added no logic. Apps install `@pexis/core`, `@pexis/node` (or another adapter) and one package per plugin, all at the same version, and `pexis new` writes that list. Imports move from `@pexis/kit` to `@pexis/core`, from `@pexis/kit/plugins` to each plugin's package (`@pexis/markdown`, `@pexis/site-files`, `@pexis/openapi`, `@pexis/sessions`, `@pexis/devtools`) and from `@pexis/kit/node` to `@pexis/node`; `"jsxImportSource"` is `"@pexis/core"`. The guide, `AGENTS.md`, now ships in `@pexis/core`. `@pexis/kit@0.1.0` was withdrawn from npm.

A new check, `agents/in-place-script`, warns when a form has a `target` but the page has no script to update it in place, so every submission would load a new page. The guide now says plainly that forms load a new page unless they opt in. Releases are published with npm trusted publishing: the Release workflow's own identity, with no npm token stored anywhere.

## 0.1.0 (2026-12-02)

Work toward 0.1 Foundation since the milestones below: the core review's fixes, ctx.response and error pages, static files from public/, time limits, fairer rate limiting, re-authentication, invalid(), agentTools(), pexis.config.ts, package READMEs and the API reference, browser tests on Chromium, Firefox and WebKit, the install test, the code of conduct and DCO sign-off.

Ready for several servers: sign-in with `auth()` keeps the sign-in in progress (state, PKCE verifier, nonce) in the browser's HttpOnly cookie instead of one server's memory, so the provider's callback can land on any instance of the app; before, on Lambda, Cloud Run or Workers it could fail as "expired". A replayed callback is refused by the provider, which accepts each code once. In production the app warns once at startup about state still kept in one server's memory (sessions, action rate limits, approvals, undo records, OAuth grants, model token use and kept answers), naming the `@pexis/data` store for each; `PEXIS_SINGLE_INSTANCE=1` turns the warning off for an app that runs as one long-lived server. Plugins report theirs with `api.memoryState(what, fix)`. `pexis new` asks for the Pexis packages at the version of the command that created the app.

The package apps install is `@pexis/kit` (was `pexis`): npm refused the bare name as too similar to existing packages, so every Pexis package is scoped. Imports are `@pexis/kit`, `@pexis/kit/plugins`, `@pexis/kit/node`, and `"jsxImportSource": "@pexis/kit"`; the `pexis` command is unchanged. Every package carries its own LICENSE (MIT; the spec text CC BY 4.0).

Toward 0.2 Teams: modules, one folder per team (`module()` in `pexis.config.ts`), with the `structure/modules` boundary check; `ctx.call(action, input)`, so one team's code runs another team's action through the registry as the same person. Writes in the admin: `staffAction()` from `@pexis/admin`, a people-only action for staff named in `admin({ staff: process.env.PEXIS_ADMIN_STAFF })` (user ids, or emails the provider verified), who sign in one by one with `@pexis/auth`; irreversible ones need a sign-in in the last five minutes. Each call is recorded first in an audit log without values (`auditStore(db)` in `@pexis/data`, `memoryAuditStore()` for tests), shown on the admin's new Audit log page. The admin's own pages stay read-only.

Toward 0.5 Scale: streaming pages (`stream: true`); live regions (`@pexis/client/live`); updating part of the page (PEX-71, experimental): `<ActionForm target="id">` and `inPlace()` from `@pexis/client/plugin`. With JavaScript on, the form goes to the same action endpoint by `fetch` with a `Px-Target` header, and the core answers with an HTML fragment for the region (the message, then the form with the values sent and any errors), so the page updates in place with focus on the result or the first error, inside a view transition where the browser has them. With JavaScript off it posts as always. The actions spec has a new section, "Updating part of the page", and the demo adds a booking, filters the menu and toggles the weekly menu email in place; a rendering performance baseline that CI checks (`npm run perf`: bytes per page, and render time as a ratio to a fixed workload so it holds across machines); checks that need a real browser, `pexis check --browser` and `@pexis/checks/browser`: Core Web Vitals in the lab (LCP, CLS, main-thread blocking) and color contrast, all warnings at first. The demo's agent button was 4.42:1 and is now 4.65:1. Moderation queues, `moderationQueue()` from `@pexis/admin`: staff approve or reject what visitors wrote on a staff-only page of the site, through two staff actions recorded in the audit log; the admin shows only a count. Splitting a site into separately deployed areas by URL: guidance in the guide, and `mcp({ areas })`, which lists the other areas' tools and passes calls on to them with the client's token, so agents still see one site. Published tool schemas now anchor patterns (`^(?:…)$`): JSON Schema patterns match anywhere in a value while HTML's match all of it, so agents were told a looser rule than the server enforced. Found by testing with Claude Code as a real MCP client; custom field kinds anchor theirs too. Sign-in for MCP clients accepts `http://localhost` callbacks as well as 127.0.0.1 and [::1], since the MCP spec allows them and Claude Code uses them; found in the same real-client test. A deploy trial (`examples/deploy-trial`, `scripts/smoke.mjs`) checks a deployed site from outside on any host; it passes on Node, in a container and in Cloudflare's runtime (workerd, with and without D1), and deployed on Cloudflare Workers, with and without D1, on Google Cloud Run, and on AWS Lambda through AWS's Lambda Web Adapter, where all 13 checks pass, streaming included.

Toward 0.4 AI and observability: kept answers (`keep: true` on `ctx.ai.answer`, `answerStore(db)`): model output generated once and reused until the question changes. Embeddings in `@pexis/ai` and `searchIndex` in `@pexis/data`: search by words everywhere, by meaning when a model is configured. `@pexis/telemetry`: OpenTelemetry traces and model spend to any collector, with no SDK and no values.

Toward 0.3 Agents: MCP clients can check an approval's outcome with the `pexis-approval-status` tool. The first part of MCP sign-in: an agent identity in the core (`ctx.agent`), with approval, people-only and scope refusals where the action runs; approvals never forward `Authorization` and never take a decision from an agent. The OAuth store, `publicFetch` for URLs others choose, the client metadata loader, and `oauthServer()`: discovery, consent, codes with PKCE, rotating refresh tokens, revocation and a connected-apps page. MCP clients sign in as a person (`mcp({ signIn })`, standard 401 and 403 challenges). Agent writes can be undone: actions declare `undo`, and the person reverses an app's changes at `/pexis/approvals/activity`.

## Before 0.1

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

Prompt-injection defenses, done: `<Untrusted>` marks user and third-party content; Markdown views fence it as plain text and drop hidden content; the browser library ignores action forms inside it; and four checks catch hidden instructions to AI, planted action forms, tools that differ from the server's, and unmarked instruction-like text. See "Prompt injection" in `ARCHITECTURE.md`.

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

Components, done (`@pexis/components`): each one is the browser's own element. `<Dialog>` is a native modal `<dialog>` opened by invoker commands (`commandfor`), so it traps focus, closes on Escape and makes the page behind it inert with no script. `<Menu>` and `<Popover>` use the `popover` attribute. `<Accordion>` is exclusive `<details name>`, so search engines and agents read every answer. `<Tabs>` are links to real URLs. `<Notice>` uses `role="status"` or `role="alert"`. `<Image>` requires alt text, width and height, and lazy-loads. `theme()` sets colors and radius once as CSS custom properties. Each component brings only its own CSS, on the pages that use it.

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

Rate limiting, on by default: each client address can make 60 reads and 60 changes a minute, counted separately so heavy searching never blocks a booking, then gets `429 Too Many Requests` with `Retry-After` (a page for people, JSON for agents). Change it with `security: { rateLimit: { actions: { limit, windowSeconds } } }`, share counts across servers with `store: rateLimitStore(db)` from `@pexis/data` (any driver, including D1), or turn it off with `false`. IPv6 clients are counted by their /64, since one client can rotate addresses inside it. The admin locks an address out for 15 minutes after 10 wrong passwords, and refuses a locked-out address before looking at the password, so the reply never shows whether a guess was right.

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
    system: 'Summarize restaurant reviews in one plain sentence.',
    prompt: 'Summarize what these guests say.',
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

The demo's home page summarizes its guest reviews this way, including the review that tries to give AI assistants orders. With no model configured it says how many reviews there are.

Reload on save, done: with `pexis dev` (or `npm run dev` for the demo), saving a file rebuilds the app, restarts the server and reloads every open page. The dev toolbar plugin streams the name of each server run over Server-Sent Events (`/pexis/dev/reload`); a page that sees a new name reloads, and the browser keeps its scroll position. It works with JavaScript-free pages too, since only the dev script listens, and is off in production with the rest of the toolbar. Pages reload rather than patch in place: Pexis renders on the server, so a full reload is the one way to be sure the page matches the new code.

Next: the roadmap in [ARCHITECTURE.md](ARCHITECTURE.md#roadmap). 0.1 Foundation (a solid core and docs a newcomer can build from) is the first public release; then 0.2 Teams, 0.3 Agents, 0.4 AI and observability, and 0.5 Scale.
