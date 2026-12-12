// Approvals: an agent that is not in the person's browser (an MCP client, a
// script) asks for an action that needs the person's approval, and the person
// approves the exact values on a page of the site.
//
// 1. The agent posts { action, input } to /pexis/approvals. The values are
//    checked against the action's fields, stored, and the agent gets a link.
// 2. The person opens the link, sees the action and the values, and approves
//    or declines. Nothing runs before that.
// 3. On approval the plugin calls the action's own endpoint as the person, with
//    their cookies, so permission checks, validation, rate limits and action
//    events are exactly a form's. This plugin never runs an action itself.
//
// Only actions that need approval (confirm, or irreversible) can be staged;
// everything else is called directly. The link is the only key to a request,
// so it is 256 random bits, stored only as its SHA-256, never logged, kept out
// of Referer headers and caches, and good for one decision before it expires.
// When the agent asked while signed in as someone, only that person can approve.
//
// Staging is itself checked as the one asking (their session or token): the
// action's permission must allow them, and without a signed-in requester only
// actions declared public may be staged. Otherwise anyone could put a request
// for a protected action, with values of their choosing, in front of someone
// who may run it, on the real site, as a phishing lure.

import {
  BodyError,
  definePage,
  definePlugin,
  HumanOnly,
  notFound,
  rateLimiter,
  readBodyText,
  Untrusted,
  validate,
  type Action,
  type Context,
  type Field,
  type Plugin,
  type PluginApi,
} from '@pexis/core';

/**
 * Where agents post `{ action, input }` to ask for approval. Each request's
 * page, for the person, is under it.
 *
 * @experimental
 */
export const APPROVALS_PATH = '/pexis/approvals';
/**
 * The person's page of what their apps did, and where its forms post.
 *
 * @experimental
 */
export const ACTIVITY_PATH = `${APPROVALS_PATH}/activity`;
/**
 * Where the activity page's undo buttons post. People only, from a browser.
 *
 * @experimental
 */
export const UNDO_PATH = `${APPROVALS_PATH}/undo`;

/**
 * Where an approval request stands: "pending" until the person decides,
 * "running" while the approved action runs, then "done" or "failed";
 * "declined" if the person said no, "expired" if nobody decided in time.
 *
 * @experimental
 */
export type ApprovalStatus = 'pending' | 'running' | 'done' | 'failed' | 'declined' | 'expired';

/**
 * One approval request, as an ApprovalStore keeps it.
 *
 * @experimental
 */
export interface StoredApproval {
  /** SHA-256 of the link's secret, in hex. The secret itself is never stored. */
  key: string;
  /** The name of the action to run once approved. */
  action: string;
  /** The values to approve. Cleared once the request is decided or expires. */
  input: Record<string, unknown>;
  /** The signed-in user who asked, if any. Only they may approve. */
  userId: string | null;
  /** Where the request stands. A pending request past expiresAt counts as expired. */
  status: ApprovalStatus;
  /** Milliseconds since the epoch. */
  createdAt: number;
  /** When the person's time to decide ends, in milliseconds since the epoch. */
  expiresAt: number;
  /** When the person approved or declined, in milliseconds since the epoch, or null before then. */
  decidedAt: number | null;
  /** The action's reply, or why it did not go through, shown to the person. */
  message: string | null;
}

/**
 * A change to a stored approval request, for ApprovalStore.update().
 *
 * @experimental
 */
export interface ApprovalChange {
  /** The new status. */
  status: ApprovalStatus;
  /** The new message to show the person, or null to clear it. Left as it was when not given. */
  message?: string | null;
  /** When the person decided, in milliseconds since the epoch. Left as it was when not given. */
  decidedAt?: number;
  /** Forget the values, once they are no longer needed. */
  clearInput?: boolean;
}

/**
 * A summary for the admin: no secret, no values, no message.
 *
 * @experimental
 */
export type ApprovalSummary = Pick<StoredApproval, 'action' | 'status' | 'createdAt' | 'expiresAt' | 'decidedAt'>;

/**
 * Where approval requests live. Use approvalStore(db) from @pexis/data when several servers share the work.
 *
 * @experimental
 */
export interface ApprovalStore {
  /** Saves a new request. */
  create(approval: StoredApproval): Promise<void>;
  /** Finds a request by its key, the SHA-256 of the link's secret. */
  get(key: string): Promise<StoredApproval | undefined>;
  /**
   * Applies the change only if the status is still `from` and, when `from` is
   * "pending", the request has not expired. True when this call made the
   * change, so only one of two racing decisions wins.
   */
  update(key: string, from: ApprovalStatus, change: ApprovalChange): Promise<boolean>;
  /** Newest first. */
  recent(limit: number): Promise<ApprovalSummary[]>;
}

/**
 * How long a request is kept for the admin's log, in milliseconds: 30 days from when it was made.
 *
 * @experimental
 */
export const APPROVAL_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * Keeps requests in this process's memory: fine for one server, lost on
 * restart. At most maxEntries are kept; the oldest go first.
 *
 * @param options How many requests to keep.
 * @experimental
 */
export function memoryApprovalStore(
  options: {
    /**
     * The most requests kept; the oldest are dropped first.
     *
     * @default 10000
     */
    maxEntries?: number;
  } = {},
): ApprovalStore {
  const maxEntries = options.maxEntries ?? 10_000;
  const entries = new Map<string, StoredApproval>();
  const sweep = (now: number) => {
    for (const [key, a] of entries) {
      if (a.createdAt + APPROVAL_RETENTION_MS <= now) entries.delete(key);
      else if (a.status === 'pending' && a.expiresAt <= now) entries.set(key, { ...a, status: 'expired', input: {} });
    }
    // Maps keep insertion order, so the first keys are the oldest requests.
    for (const key of entries.keys()) {
      if (entries.size < maxEntries) break;
      entries.delete(key);
    }
  };
  return {
    async create(approval) {
      sweep(Date.now());
      entries.set(approval.key, structuredClone(approval));
    },
    async get(key) {
      const found = entries.get(key);
      return found ? structuredClone(found) : undefined;
    },
    async update(key, from, change) {
      const found = entries.get(key);
      if (!found || found.status !== from) return false;
      if (from === 'pending' && found.expiresAt <= Date.now()) return false;
      entries.set(key, {
        ...found,
        status: change.status,
        ...(change.message !== undefined ? { message: change.message } : {}),
        ...(change.decidedAt !== undefined ? { decidedAt: change.decidedAt } : {}),
        ...(change.clearInput ? { input: {} } : {}),
      });
      return true;
    },
    async recent(limit) {
      return [...entries.values()]
        .reverse()
        .slice(0, limit)
        .map(({ action, status, createdAt, expiresAt, decidedAt }) => ({ action, status, createdAt, expiresAt, decidedAt }));
    },
  };
}

import { installUndo, memoryUndoStore, withDirective, type UndoStore } from './undo.js';

export { inputHashOf, memoryUndoStore, STUCK_MS, type StoredWrite, type UndoChange, type UndoStatus, type UndoStore } from './undo.js';

/**
 * Options for approvals().
 *
 * @experimental
 */
export interface ApprovalsOptions {
  /**
   * Where approval requests are kept. Use approvalStore(db) from @pexis/data
   * when several servers share the work.
   *
   * @default memoryApprovalStore()
   */
  store?: ApprovalStore;
  /**
   * Where writes agents made are kept for the person to undo. Use
   * undoStore(db) from @pexis/data when several servers share the work.
   *
   * @default memoryUndoStore()
   */
  undoStore?: UndoStore;
  /**
   * How long the person has to decide, in minutes. More than 0 and at most
   * 7 days (10080).
   *
   * @default 60
   */
  expiresInMinutes?: number;
}

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const MAX_INPUT_BYTES = 64 * 1024;
// The approver's headers the action endpoint needs: who is signed in (their
// session cookie), which language, and which browser. Never Authorization: a
// token belongs to an agent, and the person approving is not an agent.
const FORWARDED = ['cookie', 'accept-language', 'user-agent'];

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function keyOf(secret: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** The signed-in user's id, when a sessions plugin provides one. */
function userIdOf(ctx: Context): string | null {
  // An agent with a token acts for the person who granted it.
  if (ctx.agent) return ctx.agent.user.id;
  const user = (ctx as Partial<{ user: { id?: unknown } | null }>).user;
  return user && typeof user.id === 'string' && user.id !== '' ? user.id : null;
}

/** Reported to agents and the page: a pending request past its time has expired. */
const statusOf = (a: StoredApproval, now = Date.now()): ApprovalStatus => (a.status === 'pending' && a.expiresAt <= now ? 'expired' : a.status);

const when = (ms: number): string => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

// Bidirectional formatting characters can make a value read as something else
// (an amount or an address shown reversed), so they are shown as their code.
// eslint-disable-next-line no-control-regex
const BIDI = /[\u202A-\u202E\u2066-\u2069]/g;
const visible = (text: string): string => text.replace(BIDI, (c) => `[U+${c.charCodeAt(0).toString(16).toUpperCase()}]`);

function shown(f: Field, value: unknown): string {
  if (value === undefined || value === null || value === '') return 'Not given';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  const options = (f as { options?: unknown }).options;
  if (Array.isArray(options)) {
    const match = options.find((o) => isObject(o) && o.value === value) as { label?: unknown } | undefined;
    if (typeof match?.label === 'string') return match.label;
  }
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

interface ActionReply {
  ok?: unknown;
  message?: unknown;
  errors?: unknown;
}

/**
 * Lets agents stage actions that need approval, for a person to approve on the site.
 *
 * An agent outside the person's browser (an MCP client, a script) posts
 * `{ action, input }` to /pexis/approvals and gets back a link. The person
 * opens it, sees the action and the exact values, and approves or declines.
 * Nothing runs before that. On approval the action is called through its own
 * endpoint, as the person, so its permission check and validation apply as
 * for a form. Only actions that need approval (`confirm`, or irreversible
 * ones) can be staged, and only by someone the action's permission allows:
 * without a signed-in user or a token, only actions declared `public: true`.
 * When the agent asked as a signed-in user, only that person can approve.
 *
 * It also adds the page at /pexis/approvals/activity where people see what
 * their apps changed and can reverse writes that declare an `undo`.
 *
 * @param options Where requests are kept, and how long the person has to decide. Default: memory, 60 minutes.
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @example
 * ```ts
 * const app = createApp({
 *   plugins: [approvals({ store: approvalStore(db), undoStore: undoStore(db) })],
 * });
 * ```
 */
export function approvals(options: ApprovalsOptions = {}): Plugin {
  const store = options.store ?? memoryApprovalStore();
  const undoStore = options.undoStore ?? memoryUndoStore();
  const minutes = options.expiresInMinutes ?? 60;
  if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 7 * 24 * 60) {
    throw new Error('approvals({ expiresInMinutes }) must be more than 0 and at most 7 days (10080).');
  }
  // Staging writes to the store, so it has its own, tighter limit than actions.
  const limiter = rateLimiter({ limit: 10, windowSeconds: 60 });

  return definePlugin({
    name: 'approvals',
    setup(api: PluginApi) {
      if (!options.store) api.memoryState('approvals', 'approvals({ store: approvalStore(db) })');
      if (!options.undoStore) api.memoryState('undo records for agent writes', 'approvals({ undoStore: undoStore(db) })');
      const find = (name: string): Action | undefined => api.actions().find((a) => a.name === name);
      installUndo(api, undoStore, ACTIVITY_PATH, UNDO_PATH);
      const linkFor = (secret: string) => new URL(`${APPROVALS_PATH}/${secret}`, api.config.origin).href;

      async function load(secret: string | undefined): Promise<StoredApproval | undefined> {
        if (!secret || !SECRET.test(secret)) return undefined;
        return store.get(await keyOf(secret));
      }

      // --- Staging, by agents ---------------------------------------------------

      api.route('POST', APPROVALS_PATH, async (ctx) => {
        const limited = await limiter.hit(ctx.clientAddress, 'approvals');
        if (!limited.allowed) {
          const response = json({ ok: false, message: `Too many requests. Please wait ${limited.retryAfter} seconds and try again.` }, 429);
          response.headers.set('retry-after', String(limited.retryAfter));
          return response;
        }
        const type = (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        if (type !== 'application/json') return json({ ok: false, message: 'Send { "action", "input" } as application/json.' }, 415);
        let body: unknown;
        try {
          body = JSON.parse(await readBodyText(ctx.request, MAX_INPUT_BYTES));
        } catch (error) {
          if (error instanceof BodyError) return json({ ok: false, message: error.message }, error.status);
          return json({ ok: false, message: 'The body is not valid JSON.' }, 400);
        }
        if (!isObject(body) || typeof body.action !== 'string') return json({ ok: false, message: 'Send { "action": name, "input": { ... } }.' }, 400);
        const input = body.input ?? {};
        if (!isObject(input)) return json({ ok: false, message: 'input must be a JSON object.' }, 400);
        const action = find(body.action);
        if (!action) return json({ ok: false, message: 'No such action.' }, 404);
        if (action.agents === false) return json({ ok: false, message: 'This action is for people only. Use the form on the page.' }, 403);
        if (!action.confirm) return json({ ok: false, message: `This action does not need approval. Call /actions/${action.name} directly.` }, 400);
        if (ctx.agent) {
          // Staging asks the person to do it, so the grant must cover the action itself.
          const needed = action.risk === 'read' ? ['actions:read', 'actions:write'] : ['actions:write'];
          if (!ctx.agent.scopes.some((scope) => needed.includes(scope))) return json({ ok: false, message: `The person did not allow this: it needs the ${needed.at(-1)} scope.` }, 403);
        }

        // Asked as whom: a request for a protected action needs someone signed
        // in whom its permission allows, so a link nobody could have asked for
        // never reaches a person who can run it.
        const requester = userIdOf(ctx);
        if (requester === null && action.public !== true) {
          return json({ ok: false, message: 'Sign in first: only actions anyone may call can be staged without signing in.' }, 403);
        }
        // Only the action's own fields are kept, and only valid values are put to a person.
        const kept = Object.fromEntries(Object.entries(input).filter(([name]) => Object.hasOwn(action.input, name)));
        const checked = validate(action.input, kept);
        // Before any field error: someone who may not run it learns nothing about which values pass.
        if (action.permission) {
          let allowed = false;
          try {
            allowed = await action.permission(ctx, checked.ok ? checked.value : undefined);
          } catch (error) {
            console.error(`[pexis] The permission check of "${action.name}" failed while staging:`, error instanceof Error ? error.name : 'error');
          }
          if (!allowed) return json({ ok: false, message: 'You are not allowed to do this.' }, 403);
        }
        if (!checked.ok) return json({ ok: false, message: 'Some values need fixing.', errors: checked.errors }, 422);

        const secret = newSecret();
        const now = Date.now();
        const expiresAt = now + minutes * 60_000;
        await store.create({ key: await keyOf(secret), action: action.name, input: kept, userId: requester, status: 'pending', createdAt: now, expiresAt, decidedAt: null, message: null });
        return json(
          {
            ok: true,
            message: `Nothing has been done yet. “${action.title}” needs the person’s approval: give them the link to check the details and approve.`,
            approval: { url: linkFor(secret), status: 'pending', expiresAt: new Date(expiresAt).toISOString() },
          },
          202,
        );
      });

      // --- The person's page ------------------------------------------------------

      interface PageData {
        approval: StoredApproval;
        action: Action | undefined;
        secret: string;
        allowed: boolean;
      }

      const page = definePage({
        path: `${APPROVALS_PATH}/:secret`,
        index: false,
        async load(ctx): Promise<PageData | ReturnType<typeof notFound>> {
          const approval = await load(ctx.params.secret);
          if (!approval) return notFound();
          const allowed = approval.userId === null || approval.userId === userIdOf(ctx);
          return { approval, action: find(approval.action), secret: ctx.params.secret, allowed };
        },
        head: (data: PageData) => ({
          title: data.action ? `Approve: ${data.action.title}` : 'Approve a request',
          description: 'Check what an assistant asked to do for you, then approve or decline it.',
        }),
        render: ({ data }) => approvalPage(data),
      });
      api.page(page);

      function approvalPage({ approval, action, secret, allowed }: PageData) {
        const title = action?.title ?? approval.action;
        const status = statusOf(approval);
        if (status !== 'pending') {
          const outcome: Record<Exclude<ApprovalStatus, 'pending'>, string> = {
            running: 'Approved. It is being done now; reload this page in a moment.',
            done: 'Approved and done.',
            failed: 'Approved, but it did not go through. Nothing was changed.',
            declined: 'Declined. Nothing was done.',
            expired: 'This request has expired. Nothing was done. Ask the assistant to ask again if you still want it.',
          };
          return (
            <section>
              <h1>{title}</h1>
              <p role="status">{outcome[status]}</p>
              {approval.message ? <p>{approval.message}</p> : null}
            </section>
          );
        }
        const values = action ? validate(action.input, approval.input) : null;
        return (
          <section>
            <h1>Approve: {title}</h1>
            {approval.userId === null ? (
              <p>Someone asked for this without signing in: an assistant you use, or whoever sent you this link. If you approve, it is done as a visitor who is not signed in, never as your account. Check every detail, and only approve if you asked for it.</p>
            ) : (
              <p>An app or assistant signed in as you asked to do this. Check every detail. Nothing happens unless you approve, and only approve if you asked for it.</p>
            )}
            {approval.message ? <p role="alert">{approval.message}</p> : null}
            {action && values?.ok ? (
              <Untrusted as="section" aria-label="What will be sent">
                <dl>
                  {Object.entries(action.input).map(([name, f]) => [
                    <dt>{f.label}</dt>,
                    // Isolated, so a right-to-left value cannot reorder the text around it.
                    <dd>
                      <bdi>{visible(shown(f, (values.value as Record<string, unknown>)[name]))}</bdi>
                    </dd>,
                  ])}
                </dl>
              </Untrusted>
            ) : (
              <p role="alert">These values are no longer valid for this action. Decline, and ask the assistant to try again.</p>
            )}
            {action?.risk === 'irreversible' ? <p><strong>This cannot be undone.</strong></p> : null}
            <p>
              This request expires at <time datetime={new Date(approval.expiresAt).toISOString()}>{when(approval.expiresAt)}</time>.
            </p>
            {allowed ? (
              <HumanOnly>
                <form method="post" action={`${APPROVALS_PATH}/${secret}`}>
                  {action && values?.ok ? (
                    <button type="submit" name="decision" value="approve">
                      Approve
                    </button>
                  ) : null}{' '}
                  <button type="submit" name="decision" value="decline">
                    Decline
                  </button>
                </form>
              </HumanOnly>
            ) : (
              <p role="alert">Sign in as the account that asked for this to approve or decline it.</p>
            )}
          </section>
        );
      }

      // Status for agents, and response headers for the page: the link is a
      // secret, so it must not leak through Referer or a shared cache.
      api.use(async (ctx, next) => {
        if (ctx.route.kind !== 'page' || ctx.route.page !== page) return next();
        if ((ctx.request.headers.get('accept') ?? '').includes('application/json')) {
          const approval = await load(ctx.params.secret);
          if (!approval) return json({ ok: false, message: 'No such approval request.' }, 404);
          return json({
            ok: true,
            approval: { action: approval.action, status: statusOf(approval), expiresAt: new Date(approval.expiresAt).toISOString(), message: approval.message },
          });
        }
        const response = await next();
        const headers = new Headers(response.headers);
        headers.set('cache-control', 'no-store');
        headers.set('referrer-policy', 'no-referrer');
        // Never framed, so another site cannot dress the buttons up as something else.
        headers.set('content-security-policy', withDirective(headers.get('content-security-policy') ?? "default-src 'self'", 'frame-ancestors', "'none'"));
        headers.set('x-frame-options', 'DENY');
        return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
      });

      // --- The person's decision -----------------------------------------------

      api.route('POST', `${APPROVALS_PATH}/:secret`, async (ctx) => {
        const back = new Response(null, { status: 303, headers: { location: `${APPROVALS_PATH}/${ctx.params.secret}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
        // A decision is a person pressing a button on the page in a browser.
        // Fetch Metadata says so; scripts and agents following the link do not
        // send it. A program built to forge it while holding the person's
        // credentials is not stopped here: guard such actions with re-authentication.
        const headers = ctx.request.headers;
        // An agent never decides, even holding the link: not with a token in
        // the request, and not through a plugin acting as one.
        if (ctx.agent || headers.has('authorization') || headers.get('sec-fetch-site') !== 'same-origin' || headers.get('sec-fetch-mode') !== 'navigate' || headers.get('sec-fetch-dest') !== 'document') {
          return new Response('Approve or decline on the page, in a web browser.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
        }
        let decision: string | null;
        try {
          decision = new URLSearchParams(await readBodyText(ctx.request, 1024)).get('decision');
        } catch (error) {
          if (error instanceof BodyError) return new Response(error.message, { status: error.status });
          throw error;
        }
        const approval = await load(ctx.params.secret);
        if (!approval) return new Response('No such approval request.', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        // The page explains why nothing happened.
        if (approval.userId !== null && approval.userId !== userIdOf(ctx)) return back;

        const now = Date.now();
        if (decision === 'decline') {
          await store.update(approval.key, 'pending', { status: 'declined', decidedAt: now, clearInput: true });
          return back;
        }
        if (decision !== 'approve') return back;
        const action = find(approval.action);
        if (!action || !(await store.update(approval.key, 'pending', { status: 'running', decidedAt: now, message: null }))) return back;

        // Through the action endpoint, as the person who asked, now signed in
        // to approve. A request made without signing in runs as a visitor, never
        // with the approver's session: whoever staged it could send the link to
        // someone signed in, to have it run as them.
        const target = new URL(`/actions/${action.name}`, ctx.url);
        const forwarded = new Headers({ accept: 'application/json' });
        for (const name of FORWARDED) {
          if (name === 'cookie' && approval.userId === null) continue;
          const value = headers.get(name);
          if (value !== null) forwarded.set(name, value);
        }
        const init: RequestInit = { method: action.method, headers: forwarded };
        if (action.method === 'GET') {
          for (const [name, value] of Object.entries(approval.input)) if (value !== undefined && value !== null) target.searchParams.append(name, String(value));
        } else {
          forwarded.set('content-type', 'application/json');
          init.body = JSON.stringify(approval.input);
        }
        let status = 500;
        let reply: ActionReply | null = null;
        try {
          const response = await api.fetch(new Request(target, init), { ...(ctx.clientAddress ? { clientAddress: ctx.clientAddress } : {}), external: true });
          status = response.status;
          reply = (await response.json().catch(() => null)) as ActionReply | null;
        } catch (error) {
          // The name only: the message can quote the values sent.
          console.error(`[pexis] Approved action "${action.name}" failed:`, error instanceof Error ? error.name : 'error');
        }
        const message = typeof reply?.message === 'string' ? reply.message : null;
        if (status === 200 && reply?.ok === true) {
          await store.update(approval.key, 'running', { status: 'done', message, clearInput: true });
        } else if (status === 401 || status === 403 || status === 429) {
          // Something the person can fix (sign in, wait), so the request stays open.
          const why = status === 429 ? (message ?? 'Too many requests. Please wait a moment, then approve again.') : 'You are not allowed to do this. Sign in, then approve again.';
          await store.update(approval.key, 'running', { status: 'pending', message: why });
        } else {
          const problems = isObject(reply?.errors) ? Object.entries(reply.errors).map(([name, problem]) => `${action.input[name]?.label ?? name}: ${String(problem)}`) : [];
          const why = status === 422 ? ['Some values were not accepted.', ...problems].join(' ') : 'Something went wrong. Nothing was changed.';
          await store.update(approval.key, 'running', { status: 'failed', message: why, clearInput: true });
        }
        return back;
      });

      api.adminPanel({
        path: 'approvals',
        title: 'Approvals',
        async render() {
          const rows = await store.recent(50);
          const now = Date.now();
          return (
            <section>
              <p>Requests from agents for a person to approve. Values are never shown here.</p>
              {rows.length === 0 ? (
                <p>No requests yet.</p>
              ) : (
                <table>
                  <caption>Latest requests</caption>
                  <thead>
                    <tr>
                      <th scope="col">Action</th>
                      <th scope="col">Status</th>
                      <th scope="col">Asked</th>
                      <th scope="col">Decided</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr>
                        <td>
                          <code>{r.action}</code>
                        </td>
                        <td>{r.status === 'pending' && r.expiresAt <= now ? 'expired' : r.status}</td>
                        <td>{when(r.createdAt)}</td>
                        <td>{r.decidedAt === null ? 'Not yet' : when(r.decidedAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          );
        },
      });
    },
  });
}
