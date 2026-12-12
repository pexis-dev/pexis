// Undoing what an agent did. When an agent with a token (an MCP client) makes
// a write that declares an undo, the core hands the record here. The person
// sees what their apps did on a page of the site and can run each write's undo
// action, as themselves, through the action's own endpoint.
//
// Decided in an independent review (proposals/undo-agent-writes.md):
// - the page shows the undo action's title and the exact values it will send,
//   so a planted undo is visible before anyone clicks;
// - a write whose undo could not be built is still listed, as not undoable;
// - an undo action that succeeds from any path marks matching writes undone,
//   so nothing is undone twice;
// - only the person decides, in a browser, signed in; agents never see or use
//   this page.

import { BodyError, definePage, readBodyText, Untrusted, type AgentWrite, type Context, type PluginApi } from '@pexis/core';

/**
 * Where an agent's write stands: "pending" while it can be undone, "running"
 * while its undo runs, "undone", "failed" when the undo was refused, or
 * "not-undoable" when no undo could be built for it.
 *
 * @experimental
 */
export type UndoStatus = 'pending' | 'running' | 'undone' | 'failed' | 'not-undoable';

/**
 * A write an agent made for a person, kept until it expires.
 *
 * @experimental
 */
export interface StoredWrite {
  /** Random id, used in the person's form. Not a secret: the owner is checked. */
  id: string;
  /** The person the agent acted for. Only they see the write and can undo it. */
  userId: string;
  /** The agent's client id, by which the activity page groups writes. */
  clientId: string;
  /** The name of the action the agent called. */
  action: string;
  /** That action's title, shown to the person. */
  actionTitle: string;
  /** The name of the action that reverses it; '' when it has none. */
  undoAction: string;
  /** That action's title, used as the undo button's label; '' when it has none. */
  undoTitle: string;
  /** The undo action's input. Deleted once undone or failed. Null when not undoable. */
  undoInput: Record<string, unknown> | null;
  /** SHA-256 of the canonical undo input, to match an undo that ran another way. */
  inputHash: string | null;
  /** When the agent made the write, in milliseconds since the epoch. */
  at: number;
  /** When it can no longer be undone and is dropped, in milliseconds since the epoch. */
  expiresAt: number;
  /** Where the write stands. */
  status: UndoStatus;
  /** The write's own result message. Untrusted text. */
  message: string;
  /** What happened when the person tried to undo it. */
  outcome: string | null;
  /** When the person pressed undo, in milliseconds since the epoch, or null before then. */
  decidedAt: number | null;
}

/**
 * A change to a stored write, for UndoStore.update().
 *
 * @experimental
 */
export interface UndoChange {
  /** The new status. */
  status: UndoStatus;
  /** What to tell the person about their undo, or null to clear it. Left as it was when not given. */
  outcome?: string | null;
  /** When the person pressed undo, in milliseconds since the epoch. Left as it was when not given. */
  decidedAt?: number;
  /** Forget the undo input, once it is no longer needed. */
  clearInput?: boolean;
}

/**
 * Where agent writes are kept. Use undoStore(db) from @pexis/data with several servers.
 *
 * @experimental
 */
export interface UndoStore {
  /** Saves a new write. */
  create(write: StoredWrite): Promise<void>;
  /** Finds a write by its id. */
  get(id: string): Promise<StoredWrite | undefined>;
  /** A person's writes that have not expired, newest first. */
  mine(userId: string, now: number, limit: number): Promise<StoredWrite[]>;
  /**
   * Changes the status only if it is still `from` and, from pending, not
   * expired. A write stuck running for five minutes counts as pending again.
   * True if this call made the change.
   */
  update(id: string, from: UndoStatus, change: UndoChange, now: number): Promise<boolean>;
  /** Marks a person's pending writes with this undo and input as undone. */
  markUndone(userId: string, undoAction: string, inputHash: string, now: number): Promise<void>;
  /** Deletes everything kept for a person, such as when their account is deleted. */
  forget(userId: string): Promise<void>;
}

/**
 * How long an undo may stay "running" before it counts as stuck and can be
 * tried again, in milliseconds: five minutes.
 *
 * @experimental
 */
export const STUCK_MS = 5 * 60_000;

/**
 * Keeps agent writes in memory, the most recent maxEntries. For one server.
 *
 * @param options How many writes to keep.
 * @experimental
 */
export function memoryUndoStore(
  options: {
    /**
     * The most unexpired writes kept; the oldest are dropped first.
     *
     * @default 10000
     */
    maxEntries?: number;
  } = {},
): UndoStore {
  const maxEntries = options.maxEntries ?? 10_000;
  const writes = new Map<string, StoredWrite>();
  const copy = (w: StoredWrite): StoredWrite => ({ ...w, undoInput: w.undoInput ? { ...w.undoInput } : null });
  const sweep = (now: number) => {
    for (const [id, w] of writes) if (w.expiresAt <= now) writes.delete(id);
    // Oldest first, only when still full of unexpired records.
    while (writes.size > maxEntries) writes.delete(writes.keys().next().value!);
  };
  return {
    async create(write) {
      sweep(write.at);
      writes.set(write.id, copy(write));
    },
    async get(id) {
      const w = writes.get(id);
      return w ? copy(w) : undefined;
    },
    async mine(userId, now, limit) {
      return [...writes.values()]
        .filter((w) => w.userId === userId && w.expiresAt > now)
        .sort((a, b) => b.at - a.at)
        .slice(0, limit)
        .map(copy);
    },
    async update(id, from, change, now) {
      const w = writes.get(id);
      if (!w) return false;
      const stuck = w.status === 'running' && w.decidedAt !== null && now - w.decidedAt >= STUCK_MS;
      if (w.status !== from && !(from === 'pending' && stuck)) return false;
      if (from === 'pending' && w.expiresAt <= now) return false;
      w.status = change.status;
      if (change.outcome !== undefined) w.outcome = change.outcome;
      if (change.decidedAt !== undefined) w.decidedAt = change.decidedAt;
      if (change.clearInput) w.undoInput = null;
      return true;
    },
    async markUndone(userId, undoAction, inputHash, now) {
      for (const w of writes.values()) {
        if (w.userId === userId && w.undoAction === undoAction && w.inputHash === inputHash && w.status === 'pending' && w.expiresAt > now) {
          w.status = 'undone';
          w.outcome = 'Undone.';
          w.decidedAt = now;
          w.undoInput = null;
        }
      }
    },
    async forget(userId) {
      for (const [id, w] of writes) if (w.userId === userId) writes.delete(id);
    },
  };
}

/** Key-sorted JSON, so the same values always hash the same. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * The SHA-256 of an undo input, in hex, with keys sorted so the same values
 * always give the same hash. Stores use it to match an undo that ran another
 * way to the write it reverses.
 *
 * @param input The undo action's input.
 * @experimental
 * @category plugins
 */
export async function inputHashOf(input: Record<string, unknown>): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(input))));
  return Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

const ID = /^[A-Za-z0-9_-]{43}$/;
// The person's headers the undo action needs: their session, language and browser. Never a token.
const FORWARDED = ['cookie', 'accept-language', 'user-agent'];

const personOf = (ctx: Context): string | null => {
  const user = (ctx as Partial<{ user: { id?: unknown } | null }>).user;
  return user && typeof user.id === 'string' && user.id !== '' ? user.id : null;
};

const ago = (ms: number): string => {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'} ago`;
};

const left = (ms: number): string => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.round(minutes / 60);
  return `${hours} hour${hours === 1 ? '' : 's'}`;
};

export function withDirective(csp: string, directive: string, sources: string): string {
  const parts = csp
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.startsWith(`${directive} `) && p !== directive);
  return [...parts, `${directive} ${sources}`].join('; ');
}

const hostOf = (clientId: string): string => {
  try {
    return new URL(clientId).hostname;
  } catch {
    return clientId;
  }
};

/** Installs the recorder, the person's page and the undo route. Called by approvals(). */
export function installUndo(api: PluginApi, store: UndoStore, path: string, undoPath: string): void {
  api.recordAgentWrites({
    async record(write: AgentWrite) {
      await store.create({
        id: newId(),
        userId: write.userId,
        clientId: write.clientId,
        action: write.action,
        actionTitle: write.actionTitle,
        // Stored as '' when there is no undo; such a write is never offered for undoing.
        undoAction: write.undoAction ?? '',
        undoTitle: write.undoTitle ?? '',
        undoInput: write.undoInput,
        inputHash: write.undoInput ? await inputHashOf(write.undoInput) : null,
        at: write.at,
        expiresAt: write.expiresAt,
        status: write.undoInput ? 'pending' : 'not-undoable',
        message: write.message,
        outcome: null,
        decidedAt: null,
      });
    },
    async undone(match) {
      await store.markUndone(match.userId, match.undoAction, await inputHashOf(match.undoInput), Date.now());
    },
  });

  type PageData = { signedIn: false } | { signedIn: true; writes: StoredWrite[]; now: number; notice: string | null };

  const page = definePage({
    path,
    index: false,
    async load(ctx): Promise<PageData> {
      const userId = personOf(ctx);
      if (!userId || ctx.agent) return { signedIn: false };
      const notice = ctx.url.searchParams.get('done');
      return { signedIn: true, writes: await store.mine(userId, Date.now(), 200), now: Date.now(), notice: notice === '1' ? 'Done.' : notice === '0' ? 'That did not go through; see below.' : null };
    },
    head: { title: 'What your apps did', description: 'Changes apps made for you on this site, and how to reverse them.' },
    render: ({ data }) => {
      if (!data.signedIn) {
        return (
          <section>
            <h1>What your apps did</h1>
            <p>Sign in to see the changes apps made for you on this site.</p>
          </section>
        );
      }
      // Grouped by app, so one app's many small changes cannot bury another's.
      const byApp = new Map<string, StoredWrite[]>();
      for (const w of data.writes) byApp.set(w.clientId, [...(byApp.get(w.clientId) ?? []), w]);
      const stuck = (w: StoredWrite) => w.status === 'running' && w.decidedAt !== null && data.now - w.decidedAt >= STUCK_MS;
      return (
        <section>
          <h1>What your apps did</h1>
          {data.notice ? <p role="status">{data.notice}</p> : null}
          <p>Changes apps you connected made for you in the last day or so. Some can be reversed for a while; check the values first, since reversing runs as you.</p>
          {data.writes.length === 0 ? <p>No recent changes by apps.</p> : null}
          {[...byApp.entries()].map(([clientId, writes]) => (
            <section aria-labelledby={`app-${hostOf(clientId).replaceAll('.', '-')}`}>
              <h2 id={`app-${hostOf(clientId).replaceAll('.', '-')}`}>{hostOf(clientId)}</h2>
              <ul>
                {writes.map((w) => {
                  const status = stuck(w) ? 'pending' : w.status;
                  return (
                    <li>
                      <p>
                        <strong>{w.actionTitle}</strong>, {ago(data.now - w.at)}. The app was told:
                      </p>
                      <Untrusted as="blockquote">{w.message}</Untrusted>
                      {status === 'pending' && w.undoInput ? (
                        <>
                          <p>
                            {w.undoTitle} would send these values (you can do this for {left(w.expiresAt - data.now)} more):
                          </p>
                          <Untrusted as="div">
                            <dl>{Object.entries(w.undoInput).map(([name, value]) => [<dt>{name}</dt>, <dd>{typeof value === 'string' ? value : JSON.stringify(value)}</dd>])}</dl>
                          </Untrusted>
                          {w.outcome ? <p role="alert">{w.outcome}</p> : null}
                          <form method="post" action={undoPath}>
                            <input type="hidden" name="id" value={w.id} />
                            <button type="submit">{w.undoTitle}</button>
                          </form>
                        </>
                      ) : status === 'not-undoable' ? (
                        <p>This change cannot be reversed here.</p>
                      ) : status === 'running' ? (
                        <p role="status">{w.undoTitle}: in progress. Reload in a moment.</p>
                      ) : status === 'undone' ? (
                        <p role="status">Reversed: {w.undoTitle} done.</p>
                      ) : (
                        <p role="status">{w.outcome ?? 'This could not be reversed.'}</p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </section>
      );
    },
  });
  api.page(page);

  // Never framed, never cached, nothing in Referer.
  api.use(async (ctx, next) => {
    if (ctx.route.kind !== 'page' || ctx.route.page !== page) return next();
    if (ctx.agent) return new Response('For people only.', { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    const response = await next();
    const headers = new Headers(response.headers);
    headers.set('content-security-policy', withDirective(headers.get('content-security-policy') ?? "default-src 'self'", 'frame-ancestors', "'none'"));
    headers.set('x-frame-options', 'DENY');
    headers.set('cache-control', 'no-store');
    headers.set('referrer-policy', 'no-referrer');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  });

  api.route('POST', undoPath, async (ctx) => {
    const h = ctx.request.headers;
    const refuse = (message: string, status = 403) => new Response(message, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    const back = (ok: boolean | null) => new Response(null, { status: 303, headers: { location: `${path}${ok === null ? '' : `?done=${ok ? 1 : 0}`}`, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    // The person, in a browser, pressing the button on the page. Never an agent.
    if (ctx.agent || h.has('authorization')) return refuse('Apps cannot reverse changes here.');
    if (h.get('sec-fetch-site') !== 'same-origin' || h.get('sec-fetch-mode') !== 'navigate' || h.get('sec-fetch-dest') !== 'document') return refuse('Choose on the page, in a web browser.');
    const userId = personOf(ctx);
    if (!userId) return refuse('Sign in first.');
    let id: string | null;
    try {
      id = new URLSearchParams(await readBodyText(ctx.request, 1024)).get('id');
    } catch (error) {
      if (error instanceof BodyError) return refuse(error.message, error.status);
      throw error;
    }
    if (!id || !ID.test(id)) return refuse('No such change.', 404);
    const write = await store.get(id);
    // Another person's change is answered like one that does not exist.
    if (!write || write.userId !== userId) return refuse('No such change.', 404);
    const now = Date.now();
    const action = api.actions().find((a) => a.name === write.undoAction);
    if (!action || !write.undoInput || !(await store.update(write.id, 'pending', { status: 'running', decidedAt: now, outcome: null }, now))) return back(null);

    // Through the undo action's own endpoint, as the person.
    const headers = new Headers({ accept: 'application/json', 'content-type': 'application/json' });
    for (const name of FORWARDED) {
      const value = h.get(name);
      if (value !== null) headers.set(name, value);
    }
    let status = 500;
    try {
      const response = await api.fetch(new Request(new URL(`/actions/${action.name}`, ctx.url), { method: 'POST', headers, body: JSON.stringify(write.undoInput) }), { ...(ctx.clientAddress ? { clientAddress: ctx.clientAddress } : {}), external: true });
      status = response.status;
    } catch {
      status = 500;
    }
    if (status === 200) {
      // The core has already marked it undone through the recorder; this makes sure.
      await store.update(write.id, 'running', { status: 'undone', outcome: 'Undone.', clearInput: true }, Date.now());
      return back(true);
    }
    if (status === 401 || status === 403 || status === 429) {
      const outcome = status === 429 ? 'Too many requests. Please wait a moment, then try again.' : 'You are not allowed to do this right now. Sign in again, then try again.';
      await store.update(write.id, 'running', { status: 'pending', outcome }, Date.now());
    } else if (status === 422) {
      await store.update(write.id, 'running', { status: 'failed', outcome: 'This can no longer be reversed: the values were not accepted.', clearInput: true }, Date.now());
    } else {
      // Unknown: it may or may not have run. Keep it, and say so.
      await store.update(write.id, 'running', { status: 'pending', outcome: 'Something went wrong; it may or may not have been reversed. Check before trying again.' }, Date.now());
    }
    return back(false);
  });
}
