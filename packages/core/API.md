# @pexis/core API reference

Every export of `@pexis/core`. For how to use them together, read the guide, `packages/core/AGENTS.md`. A test checks that this file names every export, so it cannot fall behind the code.

**Stability.** Pexis is before 1.0, so any API may still change in a minor version, with a migration note. Within that:

- **Stable**: the API apps are built on. Changes are rare and always noted.
- **For plugins and adapters**: exported so plugins, adapters and tests can build on the same pieces. Apps rarely need them.
- **Experimental**: still being designed; may change or go without a deprecation period. Listed at the end.

## App

| Export | What it is |
|---|---|
| `createApp(options)` | Builds the app: pages, actions, layout, plugins, security and navigation options, error pages. Returns an `App` with `fetch(request, connection?)`. |
| `App` | The app: `fetch`, `config`, `pages`, `actions`, `entries()` (the public page paths; `entries({ private: true })`, experimental, lists the pages kept out of search instead), `checkRules`, `matches(request)`: whether one of its pages, actions or plugin routes answers the request, for mounting Pexis inside another server, `tick()`, which runs plugins' work outside requests (such as due jobs) and is called by the adapters, and `stop()` (experimental), which aborts `ctx.signal` on running requests and runs plugins' work at a stop, called by the Node and Bun adapters on SIGTERM and SIGINT. |
| `AppOptions` | The options `createApp` takes. |
| `AppConfig` | The settings plugins and checks read: `origin`, `lang`, `checks`. |
| `NavigationOptions` | View Transitions and Speculation Rules (`prefetch`), both off by default. |
| `SecurityOptions` | The Content Security Policy, body limit, CORS, rate limits, time limit, and `writes` (experimental: `'people'` refuses JSON writes made with a person's cookie). |
| `ErrorPage` | Your own 404 or 500 page: `{ head, render }`, for `createApp({ errorPages })`. |
| `Connection` | What an adapter knows about the connection: `clientAddress`, and `waitUntil` (experimental) where the host goes on running after a response. Plugin code calling `api.fetch` may also set `agent`, and `external` (experimental) for a request made for an outside caller, which is rate-limited even without an address. |

## Pages and layouts

| Export | What it is |
|---|---|
| `definePage(definition)` | A page: `path` (or a file in `pages/`), `load`, `head`, `render`, `entries`, `index`, `lang`, `layout`, `stream` (experimental). |
| `defineLayout(render)` | A layout that wraps page bodies; it must include `<main>`. |
| `notFound()` | From `load`: answer 404 with the not-found page. |
| `redirect(location, status?, { external? })` | From `load`: redirect, to this site only unless `external`. |
| `Page`, `PageDefinition`, `PageContext`, `PathParams` | The types of a page and its definition, context and route parameters. |
| `UnroutedPage` | A page from a file in `pages/`, before the CLI gives it its path. |
| `Layout` | The type of a layout. |
| `HeadData` | A page's head: `title`, `description`, `canonical`, `structuredData`, `extra`. |
| `Signal`, `NotFound`, `Redirect` | What `notFound()` and `redirect()` return. |
| `isSignal(value)` | Whether a value is one of those. For plugins and adapters. |
| `atPath(path, page)` | Gives a page from a file its path; used by the generated `pexis.gen.ts`. For plugins and adapters. |

## Actions and fields

| Export | What it is |
|---|---|
| `defineAction(definition)` | An action: `name`, `title`, `description`, `input`, `risk`, `confirm`, `public` or `permission` (which gets the checked input too), `agents`, `errorsGoBack` (people-only actions with a hand-written form), `timeoutSeconds` (its own time limit), `run`, and `undo` (experimental: how a person reverses this write when an agent made it). |
| `invalid(errors)` | From `run`: refuse values with a message per field (422, and the form shown again), or the whole request with one message. |
| `field` | Field kinds: `field.text`, `integer`, `number`, `date`, `choice` (each with `default`, experimental: the value used when none is sent; `choice` also takes `emptyLabel`, experimental: the text of its blank option), `choices`, `boolean`, `file` (people-only actions; `maxCount` for several), and `list` (rows of the same fields, such as the lines of an order: `fields`, `itemLabel`, `min`, `max`; write actions only). |
| `defineFieldKind(kind)` | A new kind of field that renders a standard control and parses its value. |
| `Action`, `ActionDefinition`, `ActionContext`, `ActionResult`, `Invalid`, `Risk` | The types of an action, what it receives and what `run` returns (`message`, `data`, `link`, and `redirect: true` to send a person to the link). |
| `ResultLink` | `{ href, text, external? }`: the one link a result may carry, shown with the message. Only a path or a URL on the app's own origin is kept, or with `external: true` (experimental), a full http or https URL on another site from a write or irreversible action; anything else is dropped and logged. |
| `FieldBase` | What every field takes: `label`, `description`, `optional`, `hidden` (experimental: a value the page supplies, such as a record's id, sent from a hidden part of the form and still described to agents; `'once'` on a text field for a once-only request id the form makes), and `section` (experimental: a heading; fields next to each other with the same one are rendered in a fieldset). |
| `Field`, `Fields`, `TextField`, `IntegerField`, `NumberField`, `DateField`, `ChoiceField`, `ChoicesField`, `ChoiceOption`, `LoadOptions`, `BooleanField`, `FileField`, `ListField`, `CustomField`, `FieldKind`, `ControlProps` | The types of fields and field kinds. |
| `Infer` | The typed input an action's `run` receives, from its fields. |
| `validate(fields, input)` | Checks input against fields, as the server does on every call. |
| `ValidationResult` | What `validate` returns. |
| `loadOptions(fields, ctx)` | The fields with choice options given as a function loaded for this request. For plugins. |
| `optionsOf(field)` | A choice field's options, once loaded. For plugins. |
| `checkFileContents(fields, values)` | Errors for files whose first bytes do not match the type they claim (JPEG, PNG, GIF, WebP, PDF). For plugins. |
| `MAX_FILE_BYTES` | The largest file a file field may allow: 50 MB. |
| `ActionForm` | The action as an accessible form people fill in and agents read. |
| `ActionFormProps` | Its props: `action`, `values`, `errors`, `url`, `idPrefix`, `submitLabel` (experimental: the button's text for this form, instead of the action's title), `target` (experimental: the id of the `<Region>` around the form; with JavaScript on and `inPlace()` from `@pexis/client/plugin`, the server renders the page again and the region is replaced with it), and `also` (experimental: the ids of other regions the same reply updates, such as a count in the layout). |
| `Later`, `LaterProps` | A section of a page with `stream: true` that may come late: `<Later fallback>` sends the fallback in its place and the content at the end of the same response, moved into place by a short inline script (at the end of the page without JavaScript). Readers other than a browser's navigation get the content in place. Props: `fallback`, `as`, `class`, `aria-label`, `aria-labelledby`. Experimental. |
| `Region` | A part of the page that updates in place: `<Region id>` around forms whose `target` names it. With `navigate`, in the site's layout, links to other pages load into it. Experimental. |
| `RegionProps` | Its props: `id`, `as`, `class`, `aria-label`, `aria-labelledby`, `navigate` and `children`. Experimental. |
| `hasInPlaceForms(ctx)` | Whether this request rendered a `<Region>` or an `<ActionForm target>`, so a plugin adds the in-place script only to pages that need it. For plugins. Experimental. |
| `actionFile(file, name, value)` | Checks an action file found in `actions/`; used by the generated `pexis.gen.ts`. For plugins and adapters. |
| `describeAction(action)`, `ToolDescriptor` | An action as the tool description agents read. For plugins and adapters. |
| `createRegistry(actions)`, `Registry` | The registry of actions behind `createApp`. For plugins and adapters. |
| `toJsonSchema(fields)`, `fieldSchema(field)`, `ObjectSchema` | Fields as JSON Schema, as agents and OpenAPI see them. For plugins and adapters. |
| `renderForm(action, state?, options?)`, `FormState`, `FormOptions` | The form as markup without JSX, for the `html` template path; `FormOptions.target` (experimental) adds `px-target`, and `FormOptions.submitLabel` (experimental) is the button's text. For plugins and adapters. |
| `TOOLS_PATH` | `/pexis/actions.json`, where agents read the tools. |

## Markup and styles

| Export | What it is |
|---|---|
| `html` | Tagged template for HTML without JSX; every value is escaped, and `javascript:` URLs are blocked. Like JSX, it refuses values where escaping does not protect them: event handler attributes, unquoted attribute values, between attributes, inside `<script>` and `<style>`, and `srcdoc` (trusted markup from `raw()` or `html` is allowed except in event handlers). |
| `raw(html)` | Marks markup you wrote yourself as trusted. Never for user or model content. |
| `escapeHtml(text)` | Escapes text for HTML. |
| `SafeHtml`, `Markup`, `Child` | Trusted markup, what components return, and what JSX children can be. |
| `isSafeHtml(value)` | Whether a value is trusted markup. For plugins and adapters. |
| `renderToString(markup)` | Waits for async components and returns the HTML. |
| `htmlResponse(body, init?)` | A `Response` from markup. For plugins and adapters. |
| `Untrusted` | Wraps content written by users or third parties: agents treat it as data, never instructions. |
| `UntrustedProps` | Its props: `as` (experimental: `dd`, `td` and `th` as well as the block and inline elements), `class`, `id`, ARIA labels. |
| `HumanOnly` | Content for people only, left out of Markdown copies and tool lists. Not a security control. |
| `css` | Scoped component styles; only pages that use them receive them. Values placed in it are tokens: a quote, a backslash or `url(` is refused, at type-check time when the code spells the value out. |
| `globalCss` | Site-wide styles, for `createApp({ styles })`. |
| `StyleSheet`, `GlobalStyle` | What `css` and `globalCss` return. |
| `isStyleSheet(value)`, `minifyCss(text)` | For plugins and adapters. |
| `fragmentStyles(ctx, html)` | Experimental. The `<style px-sheets>` elements an HTML fragment needs and the page does not have yet, for a plugin route that answers the in-place or live-region script. |
| `jsonLd(data)` | Structured data as a safe `<script type="application/ld+json">` body. For plugins and adapters. |
| `speculationRules(eagerness, exclude)` | The Speculation Rules JSON behind `navigation.prefetch`. For plugins and adapters. |

## Request context

| Export | What it is |
|---|---|
| `Context` | What pages, actions, middleware and plugins receive: `request`, `url`, `params`, `route`, `app`, `nonce`, `lang`, `clientAddress`, `response`, `signal`, `call`, `partial` (experimental: text shown while an action runs, in the region its form updates in place), `agent`, `bearer` and `waitUntil` (experimental: keeps work going after the response, set only on hosts that go on running, Node and Bun servers), and fields plugins add (`db`, `user`, `session`, `ai`). |
| `AgentIdentity` | An agent acting for a person with a token: `user`, `clientId`, `scopes`, `grantId`. Set as `Connection.agent` by plugin code through `api.fetch`, never by an adapter, and seen as `ctx.agent`. Experimental. |
| `BearerCheck` | `ctx.bearer`: the result of checking an `Authorization: Bearer` token, `{ ok: true, agent }` or `{ ok: false, error: 'invalid_token' }`, set by an authorization plugin only on the routes it protects. Experimental. |
| `agentRefusal(agent, action)` | Why an agent may not run an action (needs approval, people only, or outside its scopes), or null. The core applies it to every agent request; for plugins that list or stage actions. Experimental. |
| `UndoDefinition` | An action's `undo`: the registered `action` that reverses it, an `input(input, result)` function returning its input (or null when nothing changed), and `hours` (default 24, at most 168). Experimental. |
| `AgentWrite`, `AgentWriteRecorder` | A write an agent made for a person, with its undo when the action declares one, and the one recorder an app installs with `api.recordAgentWrites()` (`@pexis/approvals` does). Experimental. |
| `CallResult` | What `ctx.call(action, input)` returns: `{ ok: true, message, data, link? }`, or `{ ok: false, outcome, message }` with `errors` when the outcome is `invalid`. Experimental. |
| `peekContext()` | The current request's context, or undefined outside a request; never throws. For plugins such as telemetry that run code which may or may not be in a request. |
| `getContext()` | The current request's context, from anywhere in the request. |
| `RouteMatch` | What `ctx.route` holds: the page, action or route matched. |
| `setContextStorage(storage)`, `runWithContext(ctx, fn)`, `ContextStorage` | How adapters provide request context. For plugins and adapters. |

## Plugins

| Export | What it is |
|---|---|
| `definePlugin(plugin)` | A plugin: a `name`, optional `requires`, and `setup(api)`. |
| `Plugin`, `PluginApi` | The types of a plugin and the API its `setup` receives: routes, pages, actions, middleware, head and body contributions, rules, admin panels, `fetch`, `maxBodyBytes`, `noPrefetch`, `rateLimiter(rule)` (experimental) for a limit counted in the app's shared store, `onRender(listener)` (experimental) for how long loads and async components take, `tick(work)` for work outside requests, and `onStop(work)` (experimental) for work when the server stops. |
| `Middleware`, `RouteHandler`, `HeadContribution`, `Rewrite` | The functions a plugin registers. |
| `RouteOptions` | Options for `api.route()`: `timeoutSeconds`, the route's own time limit. |
| `ActionEvent` | What `api.onAction` listeners receive: field names, never values. |
| `RenderEvent` | What `api.onRender` listeners receive: how long a page's `load()` (named by its path pattern) or an async component (named by its function) took, and whether it threw. Names only. Experimental. |
| `setNotice(ctx, { message, link?, error? })` | From a plugin route that answers a form and redirects: shows the message once on the next page, as after a people-only action. Throws anywhere else, since actions return their message. |
| `AdminPanel` | A page a plugin adds to the admin. |
| `CheckRuleLike` | The shape of a build check rule; see `@pexis/checks`. |

## Security and limits

| Export | What it is |
|---|---|
| `DEFAULT_MAX_BODY_BYTES`, `DEFAULT_ACTION_RATE_LIMIT` | The default body limit and action rate limit. |
| `readBodyText(request, max)`, `BodyError` | Reads a request body within a byte limit. For plugins and adapters. |
| `readFormData(request, max)` | Reads a form body, URL-encoded or multipart with files, within a byte limit counted as it arrives. For plugin routes that take uploads, where `request.formData()` alone reads any size. |
| `crossSiteRefusal(request, url, trusted)` | The CSRF check: a 403 response for a cross-site write, or null. For plugins and adapters. |
| `contentSecurityPolicy(nonce, extra?)`, `CspDirective` | The Content Security Policy header. For plugins and adapters. |
| `createCors(options)`, `CorsOptions` | CORS for the API surface, off by default. For plugins and adapters. |
| `hostFromHeader(host)` | The host name from a Host header. For plugins and adapters. |
| `rateLimiter(rule, store?)`, `memoryRateStore(options?)` | Rate limiting by client address. For adapters and code outside a plugin; a plugin uses `api.rateLimiter(rule)`, so its limits hold across servers. |
| `RateLimiter`, `RateLimitRule`, `RateLimitStore`, `RateLimitDecision` | Their types; a `RateLimitStore` shares counts across servers. |
| `clientKey(address)`, `forwardedClient(socket, forwardedFor, trustedProxies)` | How a client address is counted (IPv6 by /64) and read behind proxies. For plugins and adapters. |

## Experimental

These may change or go without a deprecation period while they are designed:

- In other packages: `@pexis/models` (`ctx.ai.answer`), `@pexis/approvals`, `@pexis/jobs`, `@pexis/webhooks`, `@pexis/mcp`, `@pexis/mail`, `@pexis/decorators`, `pexis.config.ts` sources (`@pexis/cli/config`), the WebMCP registration in `@pexis/client`, whose browser API is itself a draft, and `inPlace()` in `@pexis/client/plugin`.
- In core: `Later`, `api.onRender` and `RenderEvent`, secret text fields (`TextField.secret`), `security.writes`, `app.tick()` and `api.tick(work)`, `app.stop()` and `api.onStop(work)`, `api.rateLimiter(rule)`, hidden fields (`FieldBase.hidden`), sections (`FieldBase.section`), field defaults (`default`), `ctx.waitUntil`, `Connection.waitUntil` and `Connection.external`, `app.entries({ private: true })`, `submitLabel` on `ActionForm` and `FormOptions`, in-place updates, `Region`, `ActionForm`'s `target` and `also` with `FormOptions.target` and `FormOptions.also`, and `hasInPlaceForms(ctx)`, and the fragment the action endpoint sends for a `Px-Target` request.
