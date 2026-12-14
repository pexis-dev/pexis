// The Pexis admin: server-rendered, no JavaScript, behind a password. It shows
// the site's checks, the actions it exposes to agents, recent action calls and
// the staff audit log. Its pages are read-only, so they need no CSRF
// protection: staff changes are actions (staffAction), made on the site's own
// pages through the action endpoint by people signed in one by one.

import { checkSite, RULESET_VERSION, type Finding, type Overrides, type Report, type Rule } from '@pexis/checks';
import {
  definePlugin,
  describeAction,
  fieldSchema,
  html,
  htmlResponse,
  raw,
  rateLimiter,
  type RateLimitDecision,
  type RateLimiter,
  type RateLimitRule,
  type Action,
  type ActionEvent,
  type AdminPanel,
  type CheckRuleLike,
  type Context,
  type Field,
  type Plugin,
  type Registry,
  type SafeHtml,
} from '@pexis/core';

/** Answers requests the admin owns, or returns undefined to pass them on. */
export type Extension = (request: Request, ctx?: Context) => Response | undefined | Promise<Response | undefined>;
import { hasPassword, MIN_PASSWORD_LENGTH } from './auth.js';
import { installStaff, isStaffAction, parseStaff, RECENT_SIGN_IN_SECONDS, type AuditEntry, type AuditStore } from './staff.js';

// Ten tries from one address lock it out for fifteen minutes.
const SIGN_IN_LIMIT = { limit: 10, windowSeconds: 15 * 60 };
// Remembers that an address has signed in: a count of one is the memory.
const SIGNED_IN = { limit: 1, windowSeconds: 15 * 60 };

/**
 * A function that answers a request, such as an app's fetch handler. The
 * admin's checks send requests to the site through it.
 *
 * @category plugins
 */
export type FetchHandler = (request: Request) => Response | Promise<Response>;

/**
 * Options for createAdmin(), the admin without the plugin. Apps use admin()
 * and its AdminPluginOptions instead.
 *
 * @category plugins
 */
export interface AdminOptions {
  /** The actions the Actions page lists and the overview counts. */
  registry: Registry;
  /** Required. At least 12 characters. Any user name is accepted. */
  password: string;
  /** The site to run checks against. The handler is read lazily, so it may be defined after the admin. */
  site?: {
    /** Returns the site's fetch handler. Called each time the checks run. */
    handler: () => FetchHandler;
    /** The site's public origin, such as https://example.com, for the checked URLs. */
    origin: string;
    /** The paths to check, or a function that finds them each time the checks run. */
    paths: string[] | (() => Promise<string[]>);
    /** The app's changes to check severities, as in its checks configuration. */
    overrides?: Overrides | undefined;
    /** Extra check rules from plugins and the app. */
    rules?: () => readonly CheckRuleLike[];
  };
  /** Extra admin pages from plugins. */
  panels?: () => readonly AdminPanel[];
  /**
   * Makes the limiters that count sign-in tries, such as a plugin's
   * `api.rateLimiter`, whose counts every server of the app shares. Default:
   * counted in this server's memory.
   *
   * @experimental
   */
  rateLimiter?: (rule: RateLimitRule) => RateLimiter;
  /**
   * Where the admin lives.
   *
   * @default '/pexis/admin'
   */
  basePath?: string;
  /**
   * How many action calls to keep in memory for the Activity page.
   *
   * @default 200
   */
  historySize?: number;
  /** The staff audit log, shown on the Audit log page. Without it there is no such page. */
  audit?: AuditStore;
}

/**
 * The admin built by createAdmin(): a request handler and a way to record
 * action calls.
 *
 * @category plugins
 */
export interface Admin {
  /** Answers requests under the admin's base path. */
  extension: Extension;
  /** Records an action call for the Activity page. */
  record: (event: ActionEvent) => void;
}

const SECURITY_HEADERS: Record<string, string> = {
  'cache-control': 'no-store',
  'x-robots-tag': 'noindex, nofollow',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  // The admin runs no scripts at all.
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};

const styles = raw(`
  body { font: 15px/1.5 system-ui, sans-serif; color: #1b3a5c; background: #f6f3ec; margin: 0; }
  header { background: #12283f; color: #f6f3ec; padding: .75rem 1.25rem; display: flex; gap: 1.5rem; align-items: center; flex-wrap: wrap; }
  header p { margin: 0; font-weight: 700; letter-spacing: .08em; }
  nav ul { list-style: none; display: flex; gap: 1rem; margin: 0; padding: 0; }
  nav a { color: #f6f3ec; }
  nav a[aria-current="page"] { font-weight: 700; text-underline-offset: 4px; }
  main { max-width: 72rem; margin: 0 auto; padding: 1.5rem 1.25rem 4rem; }
  h1 { margin-top: 0; }
  section, .card { background: #fff; border: 1px solid #e4ded1; border-radius: 10px; padding: 1rem 1.25rem; margin-bottom: 1rem; }
  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr)); gap: 1rem; }
  .big { font-size: 2rem; font-weight: 700; margin: 0; }
  table { border-collapse: collapse; width: 100%; font-size: .9rem; }
  caption { text-align: left; font-weight: 700; padding-bottom: .5rem; }
  th, td { text-align: left; vertical-align: top; padding: .4rem .5rem; border-bottom: 1px solid #e4ded1; }
  code { font-size: .85em; background: #f1ede4; padding: 0 .25em; border-radius: 4px; }
  .error { color: #a3261b; font-weight: 700; }
  .warning { color: #7a4d00; font-weight: 700; }
  .ok { color: #1d6b3a; font-weight: 700; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem 1rem; }
  dt { font-weight: 600; }
  dd { margin: 0; }
  a { color: #1b3a5c; }
  :focus-visible { outline: 3px solid #c4572e; outline-offset: 2px; }
`);

type Page = string;

let panelLinks: readonly AdminPanel[] = [];
let auditLink = false;

function layout(base: string, current: Page, title: string, body: SafeHtml): SafeHtml {
  const link = (page: Page, label: string, href: string) =>
    html`<li><a href="${href}"${current === page ? raw(' aria-current="page"') : ''}>${label}</a></li>`;
  return html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title} · Pexis admin</title>
<style>${styles}</style>
</head>
<body>
<header>
<p>PEXIS ADMIN</p>
<nav aria-label="Admin"><ul>
${link('overview', 'Overview', base)}
${link('checks', 'Checks', `${base}/checks`)}
${link('actions', 'Actions', `${base}/actions`)}
${link('activity', 'Activity', `${base}/activity`)}
${auditLink ? link('audit', 'Audit log', `${base}/audit`) : ''}
${panelLinks.map((p) => link(p.path, p.title, `${base}/${p.path}`))}
</ul></nav>
</header>
<main>
<h1>${title}</h1>
${body}
</main>
</body>
</html>`;
}

function respond(body: SafeHtml, status = 200, extra: Record<string, string> = {}): Response {
  return htmlResponse(body, { status, headers: { ...SECURITY_HEADERS, ...extra } });
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

// --- Pages -------------------------------------------------------------------

function overview(options: AdminOptions, history: readonly ActionEvent[], base: string): SafeHtml {
  const actions = options.registry.list();
  const unguarded = actions.filter((a) => a.risk !== 'read' && !a.permission && a.public !== true).length;
  const failed = history.filter((e) => e.outcome !== 'done').length;
  return html`
<div class="cards">
  <div class="card"><p class="big">${actions.length}</p><p>${actions.length === 1 ? 'action' : 'actions'} exposed to people and agents. <a href="${base}/actions">Review actions</a></p></div>
  <div class="card"><p class="big">${history.length}</p><p>recent action calls, ${plural(failed, 'not completed', 'not completed')}. <a href="${base}/activity">See activity</a></p></div>
  <div class="card"><p class="big">${RULESET_VERSION}</p><p>checks ruleset. <a href="${base}/checks">Run the checks</a></p></div>
</div>
${unguarded > 0 ? html`<section aria-labelledby="attention"><h2 id="attention">Needs attention</h2><p class="warning">${plural(unguarded, 'action')} that ${unguarded === 1 ? 'changes' : 'change'} data ${unguarded === 1 ? 'has' : 'have'} no permission check, so anyone can call ${unguarded === 1 ? 'it' : 'them'}. Add a permission check, or declare <code>public: true</code> if that is intended.</p><p><a href="${base}/actions">Review actions</a></p></section>` : ''}`;
}

function findingRows(findings: Finding[]): SafeHtml {
  return html`${findings.map(
    (f) => html`<tr>
      <td><span class="${f.severity}">${f.severity === 'error' ? 'Error' : 'Warning'}</span></td>
      <td><code>${f.rule}</code></td>
      <td>${f.message}</td>
      <td>${f.element ? html`<code>${f.element}</code>` : ''}</td>
      <td>${f.evidence}</td>
    </tr>`,
  )}`;
}

function findingsTable(caption: string, findings: Finding[]): SafeHtml {
  const sorted = [...findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
  return html`<table>
<caption>${caption}</caption>
<thead><tr><th scope="col">Severity</th><th scope="col">Rule</th><th scope="col">Problem</th><th scope="col">Element</th><th scope="col">Evidence</th></tr></thead>
<tbody>${findingRows(sorted)}</tbody>
</table>`;
}

async function runChecks(site: NonNullable<AdminOptions['site']>): Promise<Report> {
  return checkSite({
    handler: site.handler(),
    origin: site.origin,
    paths: typeof site.paths === 'function' ? await site.paths() : site.paths,
    ...(site.overrides ? { overrides: site.overrides } : {}),
    ...(site.rules ? { rules: site.rules() as unknown as Rule[] } : {}),
  });
}

async function checks(options: AdminOptions): Promise<SafeHtml> {
  if (!options.site) {
    return html`<p>No site is configured for checks. Pass <code>site</code> to <code>createAdmin()</code>.</p>`;
  }
  let report: Report;
  try {
    report = await runChecks(options.site);
  } catch (error) {
    if ((error as Error)?.name !== 'ChecksUnavailable') throw error;
    return html`<p>The checks read pages with a parser that does not run on Cloudflare Workers. Run <code>npx pexis check</code> where the app is built, such as in CI.</p>`;
  }
  const byPath = new Map<string, Finding[]>();
  for (const f of report.findings) byPath.set(f.path ?? 'Site-wide', [...(byPath.get(f.path ?? 'Site-wide') ?? []), f]);
  const summaryClass = report.errors > 0 ? 'error' : report.warnings > 0 ? 'warning' : 'ok';

  return html`
<section aria-labelledby="summary">
<h2 id="summary">Summary</h2>
<p class="${summaryClass}">${plural(report.errors, 'error')}, ${plural(report.warnings, 'warning')}</p>
<p>Ruleset ${report.ruleset}. Checked ${plural(report.pages.length, 'page')} on ${report.origin} at ${new Date().toISOString().slice(11, 19)} UTC, reading each page the way a crawler that does not run JavaScript sees it. Reload to run again.</p>
<p>Errors break a published standard or have a direct effect on search. Warnings are recommendations, including emerging practice for AI crawlers and agents.</p>
</section>
${report.pages.map((page) => {
  const path = new URL(page).pathname;
  const findings = byPath.get(path) ?? [];
  return html`<section>${findings.length > 0 ? findingsTable(`Page ${path}`, findings) : html`<h2>Page ${path}</h2><p class="ok">No problems found.</p>`}</section>`;
})}
<section>${(byPath.get('Site-wide') ?? []).length > 0 ? findingsTable('Site-wide', byPath.get('Site-wide') ?? []) : html`<h2>Site-wide</h2><p class="ok">No problems found.</p>`}</section>`;
}

function isRequired(f: Field): boolean {
  if (f.kind === 'list') return fieldSchema(f).minItems !== undefined;
  return !(f.kind === 'boolean' || f.kind === 'choices' || f.optional);
}

function describeField(f: Field): string {
  const parts: string[] = [];
  if (f.kind === 'text') {
    parts.push(f.multiline ? 'multi-line text' : f.format ?? 'text');
    if (f.min !== undefined) parts.push(`at least ${f.min} characters`);
    if (f.max !== undefined) parts.push(`at most ${f.max} characters`);
    if (f.pattern !== undefined) parts.push(`pattern ${f.pattern}`);
  } else if (f.kind === 'integer' || f.kind === 'number') {
    parts.push(f.kind === 'integer' ? 'whole number' : 'number');
    if (f.min !== undefined) parts.push(`from ${f.min}`);
    if (f.max !== undefined) parts.push(`to ${f.max}`);
  } else if (f.kind === 'date') {
    parts.push('date');
    if (f.min !== undefined) parts.push(`from ${f.min}`);
    if (f.max !== undefined) parts.push(`to ${f.max}`);
  } else if (f.kind === 'choice') {
    parts.push(typeof f.options === 'function' ? 'one of the options loaded for each request' : `one of: ${f.options.map((o) => o.value).join(', ')}`);
  } else if (f.kind === 'choices') {
    parts.push(typeof f.options === 'function' ? 'any of the options loaded for each request' : `any of: ${f.options.map((o) => o.value).join(', ')}`);
  } else if (f.kind === 'file') {
    parts.push(`${f.maxCount ? `up to ${f.maxCount} files` : 'file'}: ${f.accept.join(', ')}, at most ${f.maxBytes} bytes${f.maxCount ? ' each' : ''}`);
  } else if (f.kind === 'custom') {
    parts.push(f.fieldKind.describe?.(f) ?? f.fieldKind.name);
  } else if (f.kind === 'list') {
    // From its schema, which fills in the list's default limits.
    const { minItems, maxItems } = fieldSchema(f) as { minItems?: number; maxItems: number };
    const rows = minItems ? `${minItems} to ${maxItems} rows` : `up to ${maxItems} rows`;
    parts.push(`${rows} of ${Object.entries(f.fields as Record<string, Field>).map(([name, sub]) => `${name} (${describeField(sub)})`).join('; ')}`);
  } else {
    parts.push('yes or no');
  }
  return parts.join(', ');
}

function actionSection(action: Action): SafeHtml {
  const id = `action-${action.name}`;
  const changesData = action.risk !== 'read';
  return html`<section aria-labelledby="${id}">
<h2 id="${id}">${action.title}</h2>
<p>${action.description}</p>
<dl>
  <dt>Tool name</dt><dd><code>${action.name}</code></dd>
  <dt>Risk</dt><dd>${action.risk}</dd>
  <dt>Offered to agents</dt><dd>${action.agents === false ? 'No: people only' : 'Yes'}</dd>
  <dt>Agent needs approval</dt><dd>${action.confirm ? 'Yes, the user must approve each call' : 'No'}</dd>
  <dt>Who can call it</dt><dd>${
    isStaffAction(action)
      ? `Signed-in staff, from a form on this site${action.risk === 'irreversible' ? `, within ${RECENT_SIGN_IN_SECONDS / 60} minutes of signing in` : ''}; recorded in the audit log`
      : action.permission
      ? 'Only requests that pass its permission check'
      : action.public === true
        ? 'Anyone (declared public)'
        : changesData
          ? html`<span class="warning">Anyone: no permission check and not declared public</span>`
          : 'Anyone (read-only)'
  }</dd>
  <dt>Endpoint</dt><dd><code>${action.method} /actions/${action.name}</code></dd>
</dl>
<table>
<caption>Inputs</caption>
<thead><tr><th scope="col">Field</th><th scope="col">Label</th><th scope="col">Required</th><th scope="col">Accepts</th></tr></thead>
<tbody>${Object.entries(action.input).map(
    ([name, f]) => html`<tr><td><code>${name}</code></td><td>${f.label}</td><td>${isRequired(f) ? 'Yes' : 'No'}</td><td>${describeField(f)}</td></tr>`,
  )}</tbody>
</table>
</section>`;
}

function actions(options: AdminOptions): SafeHtml {
  const list = options.registry.list();
  if (list.length === 0) return html`<p>This site exposes no actions.</p>`;
  return html`<p>Each action is one form for people and one tool for agents. Agents see the same list at <a href="/pexis/actions.json"><code>/pexis/actions.json</code></a>.</p>${list.map(actionSection)}`;
}

function activity(history: readonly ActionEvent[], size: number): SafeHtml {
  if (history.length === 0) {
    return html`<p>No action calls yet. Calls are kept in memory, so this list starts empty each time the server starts.</p>`;
  }
  const label: Record<ActionEvent['outcome'], SafeHtml> = {
    done: html`<span class="ok">Done</span>`,
    invalid: html`<span class="warning">Invalid input</span>`,
    forbidden: html`<span class="error">Not allowed</span>`,
    failed: html`<span class="error">Failed</span>`,
    refused: html`<span class="warning">Refused</span>`,
  };
  return html`<p>The last ${plural(Math.min(history.length, size), 'call')}, newest first, kept in memory. Only field names are recorded, never the values people or agents sent.</p>
<section><table>
<caption>Recent action calls</caption>
<thead><tr><th scope="col">Time (UTC)</th><th scope="col">Action</th><th scope="col">Via</th><th scope="col">Outcome</th><th scope="col">Status</th><th scope="col">Took</th><th scope="col">Fields sent</th></tr></thead>
<tbody>${[...history].reverse().map(
    (e) => html`<tr>
      <td>${e.at.replace('T', ' ').slice(0, 19)}</td>
      <td><code>${e.action}</code></td>
      <td>${e.via === 'json' ? 'Agent or script (JSON)' : e.via === 'call' ? 'Another action (ctx.call)' : 'Form'}</td>
      <td>${label[e.outcome]}</td>
      <td>${e.status}</td>
      <td>${e.durationMs} ms</td>
      <td>${e.fields.join(', ')}</td>
    </tr>`,
  )}</tbody>
</table></section>`;
}

async function auditLog(store: AuditStore): Promise<SafeHtml> {
  const entries: AuditEntry[] = await store.recent(200);
  if (entries.length === 0) return html`<p>No staff changes yet. Each change a staff member makes through a staff action is recorded here.</p>`;
  const label: Record<AuditEntry['outcome'], SafeHtml> = {
    done: html`<span class="ok">Done</span>`,
    invalid: html`<span class="warning">Invalid input, nothing changed</span>`,
    failed: html`<span class="error">Failed</span>`,
    started: html`<span class="warning">Did not finish</span>`,
  };
  return html`<p>The last ${plural(entries.length, 'change')} made by staff, newest first: who did what to which record, and when. Only field names are recorded, never the values.</p>
<section><table>
<caption>Staff changes</caption>
<thead><tr><th scope="col">Time (UTC)</th><th scope="col">Staff member</th><th scope="col">Action</th><th scope="col">Record</th><th scope="col">Fields sent</th><th scope="col">Outcome</th></tr></thead>
<tbody>${entries.map(
    (e) => html`<tr>
      <td>${new Date(e.at).toISOString().replace('T', ' ').slice(0, 19)}</td>
      <td><code>${e.actor}</code></td>
      <td><code>${e.action}</code></td>
      <td>${e.record === null ? '' : html`<code>${e.record}</code>`}</td>
      <td>${e.fields.join(', ')}</td>
      <td>${label[e.outcome]}</td>
    </tr>`,
  )}</tbody>
</table></section>`;
}

// --- Wiring ------------------------------------------------------------------

/** Drops trailing slashes. A loop: a regular expression for this is slow on long runs of slashes. */
function trimSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
}

/**
 * Builds the admin without the plugin, for hosts that wire it up themselves.
 * Apps use admin() instead.
 *
 * The admin's pages are read-only and run no scripts. Every request needs
 * the password through HTTP Basic sign-in (any user name); ten tries from
 * one address lock it out for fifteen minutes. Once an address has signed
 * in, only its wrong passwords count.
 *
 * @param options The registry, password and the site to check.
 * @returns The admin's request handler and recorder. Throws when the password is shorter than MIN_PASSWORD_LENGTH.
 * @category plugins
 */
export function createAdmin(options: AdminOptions): Admin {
  if (typeof options.password !== 'string' || options.password.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`The admin password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
  const base = trimSlashes(options.basePath ?? '/pexis/admin');
  const size = options.historySize ?? 200;
  const history: ActionEvent[] = [];
  const limiter = options.rateLimiter ?? ((rule: RateLimitRule) => rateLimiter(rule));
  const tries = limiter(SIGN_IN_LIMIT);
  const signedIn = limiter(SIGNED_IN);

  const record = (event: ActionEvent): void => {
    history.push(event);
    if (history.length > size) history.splice(0, history.length - size);
  };

  const extension: Extension = async (request, ctx) => {
    const { pathname } = new URL(request.url);
    if (pathname !== base && !pathname.startsWith(`${base}/`)) return undefined;

    // A browser sends the password with every page, so right ones cannot all
    // count, and counting only wrong ones once they are known to be wrong lets
    // guesses sent at the same moment through together. So each try counts
    // before it is answered, until the address has signed in; from then on,
    // only its wrong ones do. Every try makes the same lookups and a locked-out
    // address gets the same answer, so neither shows whether a guess was right.
    // Counting cannot tell apart people who share an address with the owner.
    const address = ctx?.clientAddress;
    const right = hasPassword(request, options.password);
    let known = false;
    let decision: RateLimitDecision;
    if (!request.headers.has('authorization')) {
      // The browser's first request has no password, and is not a try.
      decision = await tries.check(address, 'admin-sign-in');
    } else {
      known = !(await signedIn.check(address, 'admin-signed-in')).allowed;
      decision = known && right ? await tries.check(address, 'admin-sign-in') : await tries.hit(address, 'admin-sign-in');
    }
    if (!decision.allowed) {
      return new Response(`Too many sign-in tries. Try again in ${Math.ceil(decision.retryAfter / 60)} minutes.`, {
        status: 429,
        headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'retry-after': String(decision.retryAfter) },
      });
    }
    if (!right) {
      return new Response('Sign in to the Pexis admin.', {
        status: 401,
        headers: { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8', 'www-authenticate': 'Basic realm="Pexis admin", charset="UTF-8"' },
      });
    }
    if (!known) await signedIn.hit(address, 'admin-signed-in');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method not allowed', { status: 405, headers: { ...SECURITY_HEADERS, allow: 'GET, HEAD' } });
    }

    const sub = trimSlashes(pathname.slice(base.length));
    panelLinks = options.panels?.() ?? [];
    auditLink = options.audit !== undefined;
    switch (sub) {
      case '':
        return respond(layout(base, 'overview', 'Overview', overview(options, history, base)));
      case '/checks':
        return respond(layout(base, 'checks', 'Checks', await checks(options)));
      case '/actions':
        return respond(layout(base, 'actions', 'Actions', actions(options)));
      case '/activity':
        return respond(layout(base, 'activity', 'Activity', activity(history, size)));
      case '/audit':
        if (options.audit) return respond(layout(base, 'audit', 'Audit log', await auditLog(options.audit)));
        break;
      default: {
        const panel = options.panels?.().find((p) => `/${p.path}` === sub);
        if (panel && ctx) {
          // Panel output is rendered as markup, escaped like everything else; the admin runs no scripts.
          const body = await panel.render(ctx);
          return respond(layout(base, panel.path, panel.title, raw((await body).value)));
        }
      }
    }
    return respond(layout(base, 'overview', 'Not found', html`<p><a href="${base}">Back to the overview</a></p>`), 404);
  };

  return { extension, record };
}

/** Options for admin(), the admin plugin. */
export interface AdminPluginOptions {
  /** Required, at least 12 characters. Read it from the environment, never from source code. */
  password: string | undefined;
  /**
   * Where the admin lives.
   *
   * @default '/pexis/admin'
   */
  basePath?: string;
  /**
   * How many action calls to keep in memory for the Activity page.
   *
   * @default 200
   */
  historySize?: number;
  /**
   * Who may make changes through staff actions: user ids (ctx.user.id, such as
   * "google:1098765432") or email addresses, which count only when the sign-in
   * provider verified them, separated by commas. Read it from the environment,
   * for example process.env.PEXIS_ADMIN_STAFF, never from source code. Empty
   * or unset: nobody.
   */
  staff?: string | undefined;
  /**
   * Where staff changes are recorded: auditStore(db) from @pexis/data, or
   * memoryAuditStore() while trying it out. Required with staff. Staff sign
   * in with @pexis/auth, so sessions() and auth() must come before admin().
   */
  audit?: AuditStore;
}

/**
 * The admin as a plugin: read-only pages about the site, behind a password. Opt-in on purpose: it exposes an interface to the
 * site, so it must be added deliberately, with a password set on purpose.
 *
 * It adds read-only pages at /pexis/admin: an overview, the checks, the
 * actions, recent action calls and, with `audit`, the staff audit log. The
 * pages run no scripts and need the password (HTTP Basic, any user name).
 * Serve it over HTTPS outside local development, since Basic sign-in sends
 * the password with every request.
 *
 * With `staff` and `audit`, the people listed may use staffAction()s on the
 * site's own pages, and each change is recorded.
 *
 * @param options The password, and optionally staff and the audit store.
 * @returns The plugin. It throws at setup when the password is missing or too short.
 * @example
 * ```ts
 * const app = createApp({
 *   plugins: [admin({ password: process.env.PEXIS_ADMIN_PASSWORD })],
 * });
 * ```
 */
export function admin(options: AdminPluginOptions): Plugin {
  return definePlugin({
    name: 'admin',
    setup(api) {
      if (!options.password) {
        throw new Error('admin(): set a password, for example admin({ password: process.env.PEXIS_ADMIN_PASSWORD }), and make sure that variable is set.');
      }
      if (options.staff !== undefined && typeof options.staff !== 'string') {
        throw new Error('admin(): staff is a list separated by commas, read from the environment, for example admin({ staff: process.env.PEXIS_ADMIN_STAFF }).');
      }
      if ('staff' in options && !options.audit) {
        throw new Error('admin(): staff changes are recorded in an audit log. Add audit: auditStore(db) from @pexis/data, or memoryAuditStore() while trying it out.');
      }
      if (options.audit) {
        // Staff sign in one by one; there is no shared password for changes.
        if (!api.hasPlugin('sessions') || !api.hasPlugin('auth')) {
          throw new Error('admin(): staff sign in with @pexis/auth. List sessions() and auth({ providers }) before admin().');
        }
        installStaff(api.config, { staff: parseStaff(options.staff), audit: options.audit });
      }
      // Read actions lazily: plugins listed later may still add some.
      const registry: Registry = {
        get: (name) => api.actions().find((a) => a.name === name),
        list: () => api.actions(),
        describe: () => api.actions().map(describeAction),
      };
      const instance = createAdmin({
        registry,
        password: options.password,
        rateLimiter: (rule) => api.rateLimiter(rule),
        site: {
          handler: () => (request) => api.fetch(request),
          origin: api.config.origin,
          paths: () => api.entries(),
          overrides: api.config.checks.overrides,
          rules: () => api.checkRules(),
        },
        panels: () => api.adminPanels(),
        ...(options.basePath ? { basePath: options.basePath } : {}),
        ...(options.historySize ? { historySize: options.historySize } : {}),
        ...(options.audit ? { audit: options.audit } : {}),
      });
      api.onAction(instance.record);
      const base = trimSlashes(options.basePath ?? '/pexis/admin');
      api.use(async (ctx, next) => (await instance.extension(ctx.request, ctx)) ?? next(), {
        answers: (url) => url.pathname === base || url.pathname.startsWith(`${base}/`),
      });
    },
  });
}
