// Changes made by the site's staff (ARCHITECTURE decision 12). A change is an
// ordinary action in the one registry, so it gets the action endpoint's CSRF
// check, validation, rate limits and activity record like any other. On top:
// - people only: agents: false, and the request must be a browser's own form
//   submission (Fetch Metadata), so a script or agent holding a staff
//   member's cookies is refused too, as approvals' decisions are;
// - a signed-in staff member, named in configuration, never in source code;
// - a recent sign-in for irreversible changes;
// - an audit row begun before the change runs, so nothing changes unless the
//   log has a record of who tried it. Rows hold names, never values.

import { defineAction, type Action, type ActionDefinition, type AppConfig, type Context, type Fields, type Infer } from '@pexis/core';
import { signedInWithin, type User } from '@pexis/sessions';

/** How long ago a staff member must have signed in to make an irreversible change. */
export const RECENT_SIGN_IN_SECONDS = 300;

/**
 * How a staff change ended: "started" while it runs (or if the server stopped
 * mid-change), "done", "invalid" when the action refused the input, or
 * "failed" when it threw.
 */
export type AuditOutcome = 'started' | 'done' | 'invalid' | 'failed';

/** One staff change: who did what to which record, and when. Never the values. */
export interface AuditEntry {
  /** The entry's id, given by the store. */
  id: string;
  /** Milliseconds since the epoch. */
  at: number;
  /** The staff member's user id. */
  actor: string;
  /** The action's name. */
  action: string;
  /** The record changed, as the action names it (such as "booking:42"), or null. */
  record: string | null;
  /** Names of the fields sent. */
  fields: string[];
  /** "started" until the action returns; a row left "started" means the server stopped mid-change. */
  outcome: AuditOutcome;
}

/** Where staff changes are recorded. auditStore(db) from @pexis/data keeps them in the database. */
export interface AuditStore {
  /** Records a change about to run, with outcome "started", and returns its id. */
  begin(entry: Omit<AuditEntry, 'id' | 'outcome'>): Promise<string>;
  /** Records how the change ended. */
  finish(id: string, outcome: Exclude<AuditOutcome, 'started'>): Promise<void>;
  /** The latest entries, newest first. */
  recent(limit: number): Promise<AuditEntry[]>;
}

/**
 * Keeps the audit log in memory, for tests and trying the admin out. It is lost when the server stops.
 *
 * @param options How many entries to keep.
 */
export function memoryAuditStore(
  options: {
    /**
     * The most entries kept; the oldest are dropped first.
     *
     * @default 1000
     */
    maxEntries?: number;
  } = {},
): AuditStore {
  const max = options.maxEntries ?? 1000;
  const entries: AuditEntry[] = [];
  return {
    async begin(entry) {
      const id = crypto.randomUUID();
      entries.push({ ...entry, fields: [...entry.fields], id, outcome: 'started' });
      if (entries.length > max) entries.splice(0, entries.length - max);
      return id;
    },
    async finish(id, outcome) {
      const entry = entries.find((e) => e.id === id && e.outcome === 'started');
      if (entry) entry.outcome = outcome;
    },
    async recent(limit) {
      return entries
        .slice(-limit)
        .reverse()
        .map((e) => ({ ...e, fields: [...e.fields] }));
    },
  };
}

// --- Who is staff ---------------------------------------------------------------

export interface StaffList {
  ids: ReadonlySet<string>;
  emails: ReadonlySet<string>;
}

/**
 * Reads a staff list such as "google:1098765432, ada@example.com". An entry is
 * a user id (ctx.user.id), or an email address that counts only when the
 * sign-in provider verified it. An entry with "@" is always an email address,
 * even when user ids are email addresses too.
 */
export function parseStaff(value: string | undefined): StaffList {
  const ids = new Set<string>();
  const emails = new Set<string>();
  for (const entry of (value ?? '').split(/[\s,]+/)) {
    if (entry === '') continue;
    // An email address names a person only through a verified email, never
    // as an id: apps often use the email as the id, and an unverified one
    // (a sign-up with someone else's address) must not make anyone staff.
    if (entry.includes('@')) emails.add(entry.toLowerCase());
    else ids.add(entry);
  }
  return { ids, emails };
}

export function isStaffUser(user: User | null | undefined, staff: StaffList): boolean {
  if (!user) return false;
  if (staff.ids.has(user.id)) return true;
  // Some providers let people set any email (Microsoft's multi-tenant
  // accounts, for one), so an unverified email names nobody.
  return user.emailVerified === true && typeof user.email === 'string' && staff.emails.has(user.email.toLowerCase());
}

interface Runtime {
  staff: StaffList;
  audit: AuditStore;
}

// Keyed by the app's frozen configuration, which every context of the app
// (copies included) shares, so two apps in one process never see each other's staff.
const runtimes = new WeakMap<AppConfig, Runtime>();

export function installStaff(config: AppConfig, runtime: Runtime): void {
  runtimes.set(config, runtime);
}

/**
 * True when the person making this request is signed in and on the admin's staff list. For showing staff forms on a page.
 * Hiding a form is not protection on its own: staffAction() checks again on the server.
 *
 * @param ctx The request's context.
 */
export function isStaff(ctx: Context): boolean {
  const runtime = runtimes.get(ctx.app);
  return runtime !== undefined && isStaffUser(ctx.user, runtime.staff);
}

/**
 * A browser submitting a form from this site: a navigation, from this
 * origin. Scripts and agents calling the endpoint do not send these headers;
 * a program built to forge them while holding a staff member's cookies is
 * stopped by nothing here, which is why the server also needs a recent
 * sign-in for irreversible changes.
 */
function fromBrowserForm(request: Request): boolean {
  return request.headers.get('sec-fetch-site') === 'same-origin' && request.headers.get('sec-fetch-mode') === 'navigate';
}

// --- Staff actions --------------------------------------------------------------

const staffActions = new WeakSet<object>();

/**
 * True for actions made with staffAction().
 *
 * @param action The action to test.
 * @category plugins
 */
export function isStaffAction(action: Action): boolean {
  return staffActions.has(action);
}

/**
 * What staffAction() takes: an action definition, as for defineAction(),
 * without `agents` and `public`, which staff actions set themselves.
 */
export interface StaffActionDefinition<F extends Fields> extends Omit<ActionDefinition<F>, 'agents' | 'public'> {
  /**
   * Names the record the change is to, for the audit log: an id such as
   * `booking:${input.id}`, never personal data, since it is the one thing
   * written that comes from the input. At most 200 characters.
   */
  record?(input: Infer<F>): string;
}

/**
 * An action for the site's staff. The same as defineAction(), plus: people
 * only (agents: false, from a browser form), callable only by a signed-in
 * member of the admin's staff list, irreversible ones only within five
 * minutes of signing in, and each call recorded in the admin's audit log. A
 * permission check of its own runs after these.
 *
 * The audit row is begun before the change runs, so nothing changes without a
 * record of who tried it. It holds the field names sent, never their values.
 * Needs admin({ staff, audit }) and sign-in with @pexis/auth.
 *
 * @param def The action, as for defineAction(), with an optional record() naming what it changes.
 * @example
 * ```ts
 * export const hideReview = staffAction({
 *   name: 'hide_review',
 *   title: 'Hide review',
 *   description: 'Hides a review from the site.',
 *   risk: 'write',
 *   input: { id: field.text({ label: 'Review' }) },
 *   record: ({ id }) => `review:${id}`,
 *   run: async ({ id }) => {
 *     await reviews.hide(id);
 *     return { message: 'Hidden.' };
 *   },
 * });
 * ```
 */
export function staffAction<F extends Fields>(def: StaffActionDefinition<F>): Action<F> {
  const { record, permission, run, ...rest } = def;
  const action = defineAction<F>({
    ...rest,
    agents: false,
    async permission(ctx, input) {
      if (!isStaff(ctx) || !fromBrowserForm(ctx.request)) return false;
      if (def.risk === 'irreversible' && !signedInWithin(ctx, RECENT_SIGN_IN_SECONDS)) return false;
      return permission ? permission.call(def, ctx, input) : true;
    },
    async run(input, ctx) {
      const runtime = runtimes.get(ctx.app);
      // The permission check already needs the runtime; this keeps run() safe on its own.
      if (!runtime || !ctx.user) throw new Error(`Staff action "${def.name}" ran without the admin's staff list; add admin({ staff, audit }) to the app.`);
      const named = record ? record.call(def, input) : null;
      if (named !== null && (typeof named !== 'string' || named.length > 200)) {
        throw new Error(`Staff action "${def.name}": record() must return a string of at most 200 characters.`);
      }
      const values = input as Record<string, unknown>;
      const id = await runtime.audit.begin({
        at: Date.now(),
        actor: ctx.user.id,
        action: def.name,
        record: named,
        fields: Object.keys(values).filter((key) => values[key] !== undefined),
      });
      let result: Awaited<ReturnType<typeof run>>;
      try {
        result = await run.call(def, input, ctx);
      } catch (error) {
        // The action's own error is the one worth reporting.
        await runtime.audit.finish(id, 'failed').catch(() => {});
        throw error;
      }
      const refused = (result as { pexisInvalid?: unknown }).pexisInvalid === true;
      // The change has happened: report it as done even if its outcome cannot
      // be written. The row then stays "started", which still names who did it.
      await runtime.audit.finish(id, refused ? 'invalid' : 'done').catch((error: unknown) => {
        console.error(`[pexis] Could not record how staff action "${def.name}" ended:`, error);
      });
      return result;
    },
  });
  staffActions.add(action);
  return action;
}
