// Background jobs: work that runs after the response, retries when it fails,
// or runs on a schedule.
//
// 1. An action calls ctx.enqueue(job, input). The input is checked against the
//    job's fields and stored with the person who enqueued it.
// 2. The app's tick (app.tick(), run by the adapter: a timer on Node and Bun,
//    a Cron Trigger on Workers, a scheduled event on Lambda) claims due jobs.
//    A claim is a lease, so two servers never run one job at once, and a
//    server that dies mid-job leaves it to be claimed again when the lease ends.
// 3. Each job runs inside a request the app makes to itself, so it has a
//    full ctx (ctx.db, ctx.call, ctx.user) and the app's middleware runs.
//    The request carries an agent identity for the person who enqueued it:
//    the core then refuses actions that need approval or are for people
//    only, and staff actions refuse it for having no recent sign-in. A
//    scheduled job acts for no one. With loadUser, the person is looked up
//    again before each attempt, so a job stops acting for an account that
//    was deleted or lost its roles after enqueueing.
//
// Delivery is at least once: a job that times out, or whose server dies, runs
// again, so a job's work should be safe to repeat. Input values are deleted
// once a job finishes, and never logged. A failed attempt is recorded by the
// error's name only: its message can quote input values in any form
// (escaped, lowercased, URL-encoded, read back from the database), which no
// search for the values could find.

import {
  definePlugin,
  validate,
  type AgentIdentity,
  type Context,
  type Field,
  type Fields,
  type Infer,
  type Plugin,
} from '@pexis/core';

// --- Definitions ---------------------------------------------------------------

/**
 * What a job's run() receives besides its input.
 *
 * @experimental
 */
export interface JobRun {
  /** The job's id, the same on every attempt. */
  readonly id: string;
  /** Which attempt this is, from 1. */
  readonly attempt: number;
}

/**
 * A job, as defineJob() takes it.
 *
 * @experimental
 */
export interface JobDefinition<F extends Fields> {
  /** A unique name: a lowercase letter, then lowercase letters, digits and underscores (64 characters at most). */
  name: string;
  /** The job's input fields, checked when it is enqueued and again when it runs. Files are not allowed. */
  input: F;
  /**
   * Does the work, inside a request the app makes to itself: ctx.db,
   * ctx.call and ctx.user work as in an action, with ctx.user the person who
   * enqueued the job (null for a scheduled one), as jobs({ loadUser }) finds
   * them now, or else as they were when it was enqueued. Throw to fail the
   * attempt; only the error's name is kept and logged, never its message.
   * It may run more than once, so make repeating it safe.
   */
  run(ctx: Context, input: Infer<F>, run: JobRun): void | Promise<void>;
  /**
   * How many times to try before giving up. Attempts are spaced 30 seconds,
   * 1, 2, 4 minutes apart and so on, up to an hour.
   *
   * @default 5
   */
  attempts?: number;
  /**
   * How long one attempt may take. Past it, ctx.signal is aborted and the
   * attempt counts as failed. ctx.signal is aborted too when the server
   * stops (app.stop()), and the attempt is then recorded as cut off, to run
   * again at once. On AWS Lambda, keep the function's timeout above it.
   *
   * @default 60
   */
  timeoutSeconds?: number;
  /**
   * Runs the job on its own every this many seconds (60 or more), with an
   * empty input, acting for no one. The first run is one interval after the
   * app first starts with it. Its fields must all be optional.
   */
  everySeconds?: number;
}

/**
 * A job from defineJob(): pass it to jobs({ jobs }) and to ctx.enqueue().
 *
 * @experimental
 */
export interface Job<F extends Fields = Fields> {
  /** Its name. */
  readonly name: string;
  /** Its input fields. */
  readonly input: F;
  /** Does the work. */
  readonly run: (ctx: Context, input: Infer<F>, run: JobRun) => void | Promise<void>;
  /** How many times to try. */
  readonly attempts: number;
  /** How long one attempt may take, in seconds. */
  readonly timeoutSeconds: number;
  /** The schedule, in seconds, or null for jobs that only run when enqueued. */
  readonly everySeconds: number | null;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Declares a background job. Throws when the definition is not valid.
 *
 * @experimental
 * @param def Its name, input fields, the work, and how to retry or schedule it.
 * @returns The job, for jobs({ jobs }) and ctx.enqueue().
 * @example
 * ```ts
 * import { field } from '@pexis/core';
 * import { defineJob } from '@pexis/jobs';
 *
 * export const sendReceipt = defineJob({
 *   name: 'send_receipt',
 *   input: { booking: field.text({ label: 'Booking' }) },
 *   async run(ctx, input) {
 *     await ctx.call(emailReceipt, { booking: input.booking });
 *   },
 * });
 * ```
 */
export function defineJob<F extends Fields>(def: JobDefinition<F>): Job<F> {
  if (!NAME.test(def.name)) {
    throw new Error(`Job name "${def.name}" must start with a lowercase letter and use only lowercase letters, digits and underscores (64 characters at most).`);
  }
  const attempts = def.attempts ?? 5;
  if (!Number.isInteger(attempts) || attempts < 1 || attempts > 100) throw new Error(`Job "${def.name}": attempts must be a whole number from 1 to 100.`);
  const timeoutSeconds = def.timeoutSeconds ?? 60;
  if (typeof timeoutSeconds !== 'number' || !Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new Error(`Job "${def.name}": timeoutSeconds must be a number of seconds above 0.`);
  const every = def.everySeconds;
  if (every !== undefined && (!Number.isInteger(every) || every < 60)) throw new Error(`Job "${def.name}": everySeconds must be a whole number of seconds, 60 or more.`);
  for (const [key, f] of Object.entries(def.input)) {
    if (!NAME.test(key)) throw new Error(`Field "${key}" in job "${def.name}" has an invalid name.`);
    if (f.kind === 'file') throw new Error(`Field "${key}" in job "${def.name}" is a file. Jobs take values that can be stored as JSON: save the file first and pass its key.`);
    const loaded = (g: Field): boolean => ((g.kind === 'choice' || g.kind === 'choices') && typeof g.options === 'function') || (g.kind === 'list' && Object.values(g.fields as Record<string, Field>).some(loaded));
    if (loaded(f)) {
      throw new Error(`Field "${key}" in job "${def.name}" loads its options for each request, which a job does not have. Give the options as a list.`);
    }
  }
  if (every !== undefined && !validate(def.input, {}).ok) {
    throw new Error(`Job "${def.name}" runs on a schedule with an empty input, so its fields must all be optional.`);
  }
  return Object.freeze({ name: def.name, input: def.input, run: def.run, attempts, timeoutSeconds, everySeconds: every ?? null });
}

// --- Store ----------------------------------------------------------------------

/**
 * Where a job is: waiting (pending, including between attempts), running,
 * done, or failed after its last attempt.
 *
 * @experimental
 */
export type JobStatus = 'pending' | 'running' | 'done' | 'failed';

/**
 * The person a job acts for, as the app's sign-in knew them when it was
 * enqueued. jobs({ loadUser }) looks them up again before each attempt.
 *
 * @experimental
 */
export type JobUser = { readonly id: string } & Readonly<Record<string, unknown>>;

/**
 * A job as a store keeps it.
 *
 * @experimental
 */
export interface StoredJob {
  /** A random id. */
  id: string;
  /** The job's name. */
  name: string;
  /** Its checked input. Emptied when the job finishes. */
  input: Record<string, unknown>;
  /** Who it acts for, or null. Cleared when the job finishes. */
  user: JobUser | null;
  /** The key that stops it being enqueued twice, or null. */
  key: string | null;
  /** Where it is. */
  status: JobStatus;
  /** Attempts started so far. */
  attempts: number;
  /** When it is due, in milliseconds since the epoch. */
  runAt: number;
  /** While running: when its lease ends and another server may claim it. */
  lockedUntil: number | null;
  /** Why the last attempt failed, such as "TypeError in job send_receipt (attempt 2)", or null. Never the error's message, which may hold values. */
  error: string | null;
  /** When it was enqueued. */
  createdAt: number;
  /** When it last changed. */
  updatedAt: number;
}

/**
 * How an attempt ended, for JobStore.settle().
 *
 * @experimental
 */
export type JobOutcome = { status: 'done' } | { status: 'pending'; runAt: number; error: string } | { status: 'failed'; error: string };

/**
 * What the admin shows: how many jobs are in each state, and the latest failures.
 *
 * @experimental
 */
export interface JobSummary {
  /** Jobs per status. */
  counts: Record<JobStatus, number>;
  /** The latest failed jobs, newest first. */
  failures: { id: string; name: string; attempts: number; error: string | null; updatedAt: number }[];
}

/**
 * Where jobs live. Use jobStore(db) from @pexis/data when several servers
 * share the work, or when jobs must survive a restart.
 *
 * @experimental
 */
export interface JobStore {
  /** Adds a job. Returns false, adding nothing, when a job with the same name and key is already kept. */
  add(job: StoredJob): Promise<boolean>;
  /** The job with this id. */
  get(id: string): Promise<StoredJob | undefined>;
  /**
   * Claims up to `limit` due jobs with these names, oldest due first: pending
   * ones whose time has come, and running ones whose lease has ended. Each
   * claim sets status "running", adds one to attempts and sets lockedUntil to
   * now plus the name's lease. A job is claimed by one caller only, even
   * when several servers ask at once.
   */
  claim(now: number, leases: Readonly<Record<string, number>>, limit: number): Promise<StoredJob[]>;
  /**
   * Records how an attempt ended, only if the job is still running that
   * attempt (a lease that ended may have passed it to another server).
   * Done and failed jobs lose their input and user. Returns whether it was recorded.
   */
  settle(id: string, attempt: number, outcome: JobOutcome, now: number): Promise<boolean>;
  /**
   * Whether a scheduled job is due, claiming this run if so: the first call
   * for a name only starts its clock, due one interval later. One caller wins
   * each run, even when several servers ask at once.
   */
  schedule(name: string, now: number, everyMs: number): Promise<boolean>;
  /** Counts and the latest failures, for the admin. */
  summary(limit: number): Promise<JobSummary>;
}

/** How long finished jobs are kept, so their keys still stop repeats. */
export const DONE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
/** How long failed jobs are kept, for the admin. */
export const FAILED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const cleared = (job: StoredJob, outcome: JobOutcome, now: number): StoredJob => ({
  ...job,
  status: outcome.status,
  lockedUntil: null,
  updatedAt: now,
  ...(outcome.status === 'pending' ? { runAt: outcome.runAt, error: outcome.error } : {}),
  ...(outcome.status === 'failed' ? { error: outcome.error } : {}),
  ...(outcome.status !== 'pending' ? { input: {}, user: null } : {}),
});

/**
 * A JobStore in this process's memory: lost on restart and not shared
 * between servers. The default, for development and single servers.
 *
 * @experimental
 */
export function memoryJobStore(): JobStore {
  const jobs = new Map<string, StoredJob>();
  const schedules = new Map<string, number>();
  const copy = (job: StoredJob): StoredJob => structuredClone(job);
  const sweep = (now: number) => {
    for (const [id, job] of jobs) {
      if ((job.status === 'done' && job.updatedAt <= now - DONE_RETENTION_MS) || (job.status === 'failed' && job.updatedAt <= now - FAILED_RETENTION_MS)) jobs.delete(id);
    }
  };
  return {
    async add(job) {
      if (job.key !== null && [...jobs.values()].some((j) => j.name === job.name && j.key === job.key)) return false;
      jobs.set(job.id, copy(job));
      return true;
    },
    async get(id) {
      const job = jobs.get(id);
      return job ? copy(job) : undefined;
    },
    async claim(now, leases, limit) {
      sweep(now);
      const due = [...jobs.values()]
        .filter((j) => Object.hasOwn(leases, j.name) && ((j.status === 'pending' && j.runAt <= now) || (j.status === 'running' && (j.lockedUntil ?? 0) <= now)))
        .sort((a, b) => a.runAt - b.runAt)
        .slice(0, limit);
      return due.map((j) => {
        const claimed: StoredJob = { ...j, status: 'running', attempts: j.attempts + 1, lockedUntil: now + leases[j.name]!, updatedAt: now };
        jobs.set(j.id, claimed);
        return copy(claimed);
      });
    },
    async settle(id, attempt, outcome, now) {
      const job = jobs.get(id);
      if (!job || job.status !== 'running' || job.attempts !== attempt) return false;
      jobs.set(id, cleared(job, outcome, now));
      return true;
    },
    async schedule(name, now, everyMs) {
      const next = schedules.get(name);
      if (next === undefined) {
        schedules.set(name, now + everyMs);
        return false;
      }
      if (next > now) return false;
      schedules.set(name, now + everyMs);
      return true;
    },
    async summary(limit) {
      const counts: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
      for (const job of jobs.values()) counts[job.status]++;
      const failures = [...jobs.values()]
        .filter((j) => j.status === 'failed')
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
        .map((j) => ({ id: j.id, name: j.name, attempts: j.attempts, error: j.error, updatedAt: j.updatedAt }));
      return { counts, failures };
    },
  };
}

// --- Plugin ---------------------------------------------------------------------

/**
 * Options for ctx.enqueue().
 *
 * @experimental
 */
export interface EnqueueOptions {
  /**
   * Stops the same work being enqueued twice: a second job with this name
   * and key is not added while the first is kept (until 7 days after it
   * finishes). Use something the work is about, such as a booking reference.
   */
  key?: string;
  /** Waits this many seconds before the first attempt. */
  delaySeconds?: number;
}

/**
 * What ctx.enqueue() returns.
 *
 * @experimental
 */
export interface Enqueued {
  /** The new job's id, or null when a job with the same key was already kept. */
  id: string | null;
  /** Whether a job was added. */
  added: boolean;
}

declare module '@pexis/core' {
  interface Context {
    /**
     * Enqueues a background job, from an action or another job, acting for
     * the person making this request. Checks the input against the job's
     * fields and throws, naming the fields, when it does not fit. Added by
     * the jobs plugin.
     *
     * @experimental
     */
    enqueue<F extends Fields>(job: Job<F>, input: Infer<F>, options?: EnqueueOptions): Promise<Enqueued>;
  }
}

/**
 * Options for the jobs plugin.
 *
 * @experimental
 */
export interface JobsOptions {
  /** Every job the app runs, from defineJob(). A job not listed cannot be enqueued. */
  jobs: readonly Job<any>[];
  /**
   * Where jobs live. Use jobStore(db) from @pexis/data for several servers or
   * to keep jobs across restarts.
   *
   * @default memoryJobStore()
   */
  store?: JobStore;
  /**
   * Looks up the person a job acts for before each attempt, by their id:
   * pass the loader the app uses elsewhere, such as oauthServer's. The person
   * it returns replaces the copy kept when the job was enqueued, so changed
   * roles count. Return null, for an account that was deleted, banned or
   * otherwise stopped, and the job fails without running. Without it, a job
   * runs as the person was when it was enqueued, even after they lose their
   * roles.
   *
   * @experimental
   */
  loadUser?: (id: string) => { readonly id: string } | null | Promise<{ readonly id: string } | null>;
}

/** How many jobs one claim takes, and so how many run at once in a process. */
const BATCH = 5;
/** A tick stops claiming more jobs after this long, so it ends well inside a host's limits. */
const TICK_BUDGET_MS = 20_000;
/** How much longer than its timeout a job's lease lasts, so a slow finish is not run twice. */
const LEASE_MARGIN_MS = 30_000;

/**
 * How long to wait after a failed attempt before the next: 30 seconds,
 * doubling each time, at most an hour.
 *
 * @experimental
 * @param attempt The attempt that failed, from 1.
 * @returns The wait in milliseconds.
 */
export function backoffMs(attempt: number): number {
  return Math.min(2 ** (attempt - 1) * 30_000, 60 * 60 * 1000);
}

/**
 * What is logged and kept about an attempt that threw: the error's name, the
 * job and the attempt. Never the message, which can carry input values in a
 * form no search for them would find (JSON.parse quotes its input, a URL
 * encodes it, a database error repeats it).
 */
function failure(error: unknown, job: string, attempt: number): string {
  // A name is normally the error's class; anything else could be a value.
  const name = error instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(error.name) ? error.name : 'Error';
  return `${name} in job ${job} (attempt ${attempt})`;
}

/** The signed-in person on this request, if any, as a job will act for them. */
function userOf(ctx: Context): JobUser | null {
  if (ctx.agent) return ctx.agent.user as JobUser;
  const user = (ctx as Partial<{ user: unknown }>).user;
  if (!user || typeof user !== 'object') return null;
  const id = (user as { id?: unknown }).id;
  if (typeof id !== 'string' && typeof id !== 'number') return null;
  // Stored as JSON, so only what JSON keeps.
  return { ...(JSON.parse(JSON.stringify(user)) as Record<string, unknown>), id: String(id) };
}

/** Whether this is a production server, where a stop is a deploy rather than a reload. */
function production(): boolean {
  // Stops are only told on Node and Bun, which have process.env.
  return (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.NODE_ENV === 'production';
}

function when(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Runs background jobs: adds ctx.enqueue(), runs due jobs on the app's tick,
 * runs scheduled ones, and adds a Jobs page to the admin.
 *
 * @experimental
 * @param options The app's jobs, where they live, and how to look up the person each acts for.
 * @example
 * ```ts
 * import { jobs } from '@pexis/jobs';
 * import { jobStore } from '@pexis/data';
 * import { sendReceipt } from './jobs/send-receipt.js';
 *
 * createApp({ plugins: [data({ db }), sessions(), jobs({ jobs: [sendReceipt], store: jobStore(db), loadUser: (id) => findUser(db, id) })] });
 *
 * // In an action's run():
 * await ctx.enqueue(sendReceipt, { booking: reference }, { key: reference });
 * ```
 */
export function jobs(options: JobsOptions): Plugin {
  if (options.loadUser !== undefined && typeof options.loadUser !== 'function') throw new Error('jobs(): loadUser must be a function from a user id to the user, or null.');
  const store = options.store ?? memoryJobStore();
  const byName = new Map<string, Job<any>>();
  for (const job of options.jobs) {
    if (byName.has(job.name)) throw new Error(`jobs(): two jobs are named "${job.name}".`);
    byName.set(job.name, job);
  }
  const leases = Object.fromEntries(options.jobs.map((job) => [job.name, job.timeoutSeconds * 1000 + LEASE_MARGIN_MS]));
  // The requests this process makes to run a job, by the Request itself: a
  // request from outside is never in here, so it cannot run a job.
  const running = new WeakMap<Request, { job: Job<any>; stored: StoredJob; input: Record<string, unknown>; error?: unknown }>();
  // The attempts this process is running now, so a stop can record them.
  const inFlight = new Set<StoredJob>();
  // The attempts a stop recorded as cut off: their own result is not recorded.
  const cutOff = new Set<StoredJob>();
  let stopping = false;

  return definePlugin({
    name: 'jobs',
    setup(api) {
      if (!options.store) api.memoryState('background jobs', 'jobs({ store: jobStore(db) })');

      async function add(job: Job<any>, input: Record<string, unknown>, user: JobUser | null, opts: EnqueueOptions = {}): Promise<Enqueued> {
        const delay = opts.delaySeconds ?? 0;
        if (typeof delay !== 'number' || !Number.isFinite(delay) || delay < 0) throw new Error('ctx.enqueue: delaySeconds must be a number of seconds, 0 or more.');
        if (opts.key !== undefined && (typeof opts.key !== 'string' || opts.key === '' || opts.key.length > 191)) {
          throw new Error('ctx.enqueue: key must be text of 1 to 191 characters.');
        }
        const now = Date.now();
        const id = crypto.randomUUID();
        const added = await store.add({
          id,
          name: job.name,
          input,
          user,
          key: opts.key ?? null,
          status: 'pending',
          attempts: 0,
          runAt: now + delay * 1000,
          lockedUntil: null,
          error: null,
          createdAt: now,
          updatedAt: now,
        });
        return { id: added ? id : null, added };
      }

      api.use(async (ctx: Context, next) => {
        // Whether this request added a job that is due now, to start once the response is sent.
        let due = false;
        ctx.enqueue = async (given, input, opts) => {
          const job = byName.get(given.name);
          if (!job || job !== (given as unknown)) {
            throw new Error(`ctx.enqueue: "${given.name}" is not one of the app's jobs. Add it to jobs({ jobs }) and import it from where it is defined.`);
          }
          // Page loads are prefetched and repeated, so they may not start work.
          if (ctx.request.method === 'GET' || ctx.request.method === 'HEAD') {
            throw new Error(`ctx.enqueue: a ${ctx.request.method} request cannot enqueue a job. Enqueue it from an action.`);
          }
          const checked = validate(job.input, input as Record<string, unknown>);
          if (!checked.ok) throw new Error(`ctx.enqueue: job "${job.name}" was given input that does not fit its fields: ${Object.keys(checked.errors).join(', ')}.`);
          const queued = await add(job, checked.value as Record<string, unknown>, userOf(ctx), opts);
          if (queued.added && !opts?.delaySeconds) due = true;
          return queued;
        };
        const response = await next();
        // After the action has finished, so its own writes (a transaction
        // around the enqueue) are committed before the job looks for them.
        if (due && ctx.waitUntil) ctx.waitUntil(wake());
        return response;
      });

      for (const job of options.jobs) {
        api.route(
          'POST',
          `/pexis/jobs/run/${job.name}`,
          async (ctx) => {
            const entry = running.get(ctx.request);
            if (!entry || entry.job !== job) return new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
            try {
              await job.run(ctx, entry.input, { id: entry.stored.id, attempt: entry.stored.attempts });
              return new Response(null, { status: 204 });
            } catch (error) {
              entry.error = error;
              return new Response(null, { status: 500 });
            }
          },
          { timeoutSeconds: job.timeoutSeconds },
        );
      }

      /** Runs one claimed job and records how it went. */
      async function runOne(stored: StoredJob): Promise<void> {
        const job = byName.get(stored.name)!;
        // `attempt` is the one that failed: for a lease that ran out, the one
        // before this claim, which counted itself.
        const fail = async (error: string, retry: boolean, attempt = stored.attempts) => {
          const last = stored.attempts >= job.attempts || !retry;
          console.error(`[pexis] Job "${job.name}" (${stored.id}) failed on attempt ${attempt} of ${job.attempts}${last ? ', and will not be tried again' : ''}: ${error}`);
          await store.settle(stored.id, stored.attempts, last ? { status: 'failed', error } : { status: 'pending', runAt: Date.now() + backoffMs(stored.attempts), error }, Date.now());
        };
        // A lease that ran out counts as an attempt, so a job that always
        // times out or kills its server stops.
        if (stored.attempts > job.attempts) return fail('Stopped: the last attempt did not finish before its lease ran out (it ran past timeoutSeconds, or its server stopped without a signal).', false, stored.attempts - 1);
        // Checked again: the job's fields may have changed since it was enqueued.
        const checked = validate(job.input, stored.input);
        if (!checked.ok) return fail(`The stored input no longer fits the job's fields: ${Object.keys(checked.errors).join(', ')}.`, false);
        let user: JobUser | null = stored.user;
        if (user && options.loadUser) {
          let found: { readonly id: string } | null;
          try {
            found = await options.loadUser(user.id);
          } catch (error) {
            return fail(failure(error, job.name, stored.attempts), true);
          }
          if (!found || String(found.id) !== user.id) return fail('Stopped: loadUser did not find the person it acts for.', false);
          user = { ...found, id: user.id } as JobUser;
        }
        const headers = { origin: api.config.origin, 'sec-fetch-site': 'same-origin' };
        const request = new Request(new URL(`/pexis/jobs/run/${job.name}`, api.config.origin), { method: 'POST', headers });
        const entry: { job: Job<any>; stored: StoredJob; input: Record<string, unknown>; error?: unknown } = { job, stored, input: checked.value as Record<string, unknown> };
        running.set(request, entry);
        const agent: AgentIdentity | undefined = user ? { user, clientId: `job:${job.name}`, scopes: ['actions:write'], grantId: `job:${stored.id}` } : undefined;
        let response: Response;
        inFlight.add(stored);
        try {
          response = await api.fetch(request, agent ? { agent } : {});
        } catch (error) {
          if (cutOff.has(stored)) return;
          return fail(failure(error, job.name, stored.attempts), true);
        } finally {
          inFlight.delete(stored);
        }
        // A stop has already recorded this attempt as cut off.
        if (cutOff.has(stored)) return;
        if (response.status >= 200 && response.status < 300) {
          await store.settle(stored.id, stored.attempts, { status: 'done' }, Date.now());
          return;
        }
        const why =
          entry.error !== undefined
            ? failure(entry.error, job.name, stored.attempts)
            : response.status === 503
              ? `Timed out after ${job.timeoutSeconds} seconds.`
              : `The app answered ${response.status} before the job ran.`;
        return fail(why, true);
      }

      /** Claims and runs due jobs until none are left or the budget is spent. */
      async function runDue(started: number): Promise<void> {
        while (!stopping && Date.now() - started < TICK_BUDGET_MS) {
          const claimed = await store.claim(Date.now(), leases, BATCH);
          if (claimed.length === 0) break;
          await Promise.all(claimed.map(runOne));
        }
      }

      // One wake at a time in this process. A job added while one runs asks
      // for another round, since the running one may already have found
      // nothing left. Claims are leases, so a tick at the same time never
      // runs a job twice.
      let waking: Promise<void> | undefined;
      let again = false;
      function wake(): Promise<void> {
        if (waking) {
          again = true;
          return waking;
        }
        waking = (async () => {
          do {
            again = false;
            await runDue(Date.now());
          } while (again);
        })()
          .catch((error: unknown) => console.error('[pexis] Starting background jobs failed:', error instanceof Error ? error.name : 'Error'))
          .finally(() => {
            waking = undefined;
          });
        return waking;
      }

      // The server is stopping (a deploy, or pexis dev reloading): ctx.signal
      // is already aborted in every running job. Record each attempt as cut
      // off, so the job runs again as soon as a server is back instead of
      // when its lease ends, and so the store does not wait on a process
      // that is gone. Only this process knows which rows are its own: a
      // running row in a shared store may be another server's, live.
      api.onStop(async () => {
        stopping = true;
        const now = Date.now();
        const reload = !production();
        for (const stored of inFlight) cutOff.add(stored);
        await Promise.all(
          [...cutOff].map(async (stored) => {
            const job = byName.get(stored.name)!;
            const last = stored.attempts >= job.attempts;
            console.log(
              reload
                ? `[pexis] reload interrupted job ${job.name} (attempt ${stored.attempts} of ${job.attempts}${last ? ', the last: it will not run again' : '; it runs again when the server is back'})`
                : `[pexis] Stopping interrupted job ${job.name} (attempt ${stored.attempts} of ${job.attempts}${last ? ', the last: it will not run again' : '; it runs again when a server is back'})`,
            );
            await store.settle(
              stored.id,
              stored.attempts,
              last ? { status: 'failed', error: `Stopped: the server stopped during the last attempt (${stored.attempts}).` } : { status: 'pending', runAt: now, error: `Interrupted: the server stopped during attempt ${stored.attempts}.` },
              now,
            );
          }),
        );
      });

      api.tick(async () => {
        const started = Date.now();
        for (const job of options.jobs) {
          if (job.everySeconds !== null && (await store.schedule(job.name, started, job.everySeconds * 1000))) await add(job, {}, null);
        }
        await runDue(started);
      });

      api.adminPanel({
        path: 'jobs',
        title: 'Background jobs',
        async render() {
          const { counts, failures } = await store.summary(20);
          return (
            <section>
              <p>Work the site does after answering a request, or on a schedule. Input values are never shown here.</p>
              <table>
                <caption>Jobs kept now</caption>
                <thead>
                  <tr>
                    <th scope="col">Waiting</th>
                    <th scope="col">Running</th>
                    <th scope="col">Done</th>
                    <th scope="col">Failed</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>{String(counts.pending)}</td>
                    <td>{String(counts.running)}</td>
                    <td>{String(counts.done)}</td>
                    <td>{String(counts.failed)}</td>
                  </tr>
                </tbody>
              </table>
              <h2>Latest failures</h2>
              {failures.length === 0 ? (
                <p>No failed jobs.</p>
              ) : (
                <table>
                  <caption>Jobs that failed after their last attempt</caption>
                  <thead>
                    <tr>
                      <th scope="col">Job</th>
                      <th scope="col">Attempts</th>
                      <th scope="col">Failed</th>
                      <th scope="col">Last error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {failures.map((f) => (
                      <tr>
                        <td>
                          <code>{f.name}</code>
                        </td>
                        <td>{String(f.attempts)}</td>
                        <td>{when(f.updatedAt)}</td>
                        <td>{f.error ?? 'None recorded'}</td>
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
