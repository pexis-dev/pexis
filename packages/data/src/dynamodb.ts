// Amazon DynamoDB for the state Pexis keeps between requests, so an app on
// AWS Lambda needs no SQL database: sessions, rate limits, approvals, undo
// records, background jobs, webhook event ids, model usage and kept answers.
// The app installs the AWS SDK's DynamoDB client (npm install
// @aws-sdk/client-dynamodb): Lambda's managed Node.js runtime includes it,
// but the container image `pexis infra` builds does not.
//
// One table holds everything, told apart by key prefix. Every decision that
// two servers could race on is one conditional write, as the SQL stores use
// one conditional UPDATE. Listings (the admin's, a person's undo list, due
// jobs) read two global secondary indexes, which DynamoDB updates within a
// second or so; nothing that needs one winner reads them. DynamoDB's own
// time to live removes old items, and every read still checks the time,
// because TTL deletes lazily.

import { APPROVAL_RETENTION_MS, STUCK_MS, type ApprovalStatus, type ApprovalStore, type StoredApproval, type StoredWrite, type UndoStatus, type UndoStore } from '@pexis/approvals';
import type { RateLimitStore } from '@pexis/core';
import { DONE_RETENTION_MS, FAILED_RETENTION_MS, type JobStatus, type JobStore, type JobUser, type StoredJob } from '@pexis/jobs';
import { dayOf, tokensOf, type AnswerSource, type AnswerStore, type CallRecord, type UsageRecord, type UsageStore } from '@pexis/models';
import type { SessionStore, StoredSession } from '@pexis/sessions';
import type { WebhookStore } from '@pexis/webhooks';

/** What dynamoStores() takes. */
export interface DynamoStoresOptions {
  /** The table's name. Its layout is in the guide: a string key `pk`, indexes `gsi1` and `gsi2`, and time to live on `ttl`. */
  table: string;
  /** The AWS Region. Default: the AWS_REGION Lambda sets. */
  region?: string;
  /** Another address for the DynamoDB API, such as DynamoDB Local (http://localhost:8000) in tests. */
  endpoint?: string;
  /** A DynamoDBClient of your own, for its retries, credentials or tracing. Takes the place of region and endpoint. */
  client?: {
    /** Sends one DynamoDB command, as DynamoDBClient.send does. */
    send(command: unknown): Promise<unknown>;
  };
}

/** The stores, one for each plugin that keeps state between requests. */
export interface DynamoStores {
  /** For sessions({ store }). */
  sessions: SessionStore;
  /** For createApp({ security: { rateLimit: { store } } }). */
  rateLimits: RateLimitStore;
  /** For approvals({ store }). */
  approvals: ApprovalStore;
  /** For approvals({ undoStore }). Experimental. */
  undo: UndoStore;
  /** For jobs({ store }). Experimental. */
  jobs: JobStore;
  /** For webhooks({ store }). Experimental. */
  webhooks: WebhookStore;
  /** For models({ store }). */
  usage: UsageStore;
  /** For models({ answers }). Experimental. */
  answers: AnswerStore;
}

type Value = { S: string } | { N: string };
type Item = Record<string, { S?: string; N?: string } | undefined>;
type Sdk = Record<string, new (input: unknown) => unknown>;

const TEN_MINUTES = 10 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const s = (v: string): Value => ({ S: v });
const n = (v: number): Value => ({ N: String(v) });
const ttl = (ms: number): Value => n(Math.ceil(ms / 1000));
// Index sort keys are strings, so times are padded to sort as numbers.
const at = (ms: number, id: string) => `${String(ms).padStart(16, '0')}#${id}`;
const str = (item: Item, name: string): string | null => item[name]?.S ?? null;
const num = (item: Item, name: string): number | null => (item[name]?.N === undefined ? null : Number(item[name]!.N));
const conflict = (error: unknown) => (error as { name?: string })?.name === 'ConditionalCheckFailedException';

/** Attribute names, all aliased, since DynamoDB reserves many plain words (status, name, key, count, ttl). */
function names(...attrs: string[]): Record<string, string> {
  return Object.fromEntries(attrs.map((a) => [`#${a}`, a]));
}

/** Expression values, with null and undefined left out. */
function values(map: Record<string, string | number | null | undefined>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(map)) if (v !== null && v !== undefined) out[`:${k}`] = typeof v === 'number' ? n(v) : s(v);
  return out;
}

const EXPRESSIONS = ['UpdateExpression', 'ConditionExpression', 'KeyConditionExpression', 'FilterExpression', 'ProjectionExpression'];

/**
 * The request with only the expression names and values its expressions use:
 * DynamoDB refuses any it does not, and the stores share one list of names.
 */
function used(input: Record<string, unknown>): Record<string, unknown> {
  const text = EXPRESSIONS.map((k) => input[k]).filter((v): v is string => typeof v === 'string').join(' ');
  const keep = (map: unknown) => {
    if (!map) return undefined;
    const kept = Object.entries(map as Record<string, unknown>).filter(([token]) => new RegExp(`${token.replace(/[^A-Za-z0-9_]/g, '\\$&')}(?![A-Za-z0-9_])`).test(text));
    return kept.length ? Object.fromEntries(kept) : undefined;
  };
  const out = { ...input, ExpressionAttributeNames: keep(input.ExpressionAttributeNames), ExpressionAttributeValues: keep(input.ExpressionAttributeValues) };
  for (const k of ['ExpressionAttributeNames', 'ExpressionAttributeValues'] as const) if (out[k] === undefined) delete out[k];
  return out;
}

/** An item, with null and undefined attributes left out. */
function item(map: Record<string, string | number | Value | null | undefined>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(map)) {
    if (v === null || v === undefined) continue;
    out[k] = typeof v === 'number' ? n(v) : typeof v === 'string' ? s(v) : v;
  }
  return out;
}

/**
 * Stores in one Amazon DynamoDB table for everything Pexis keeps between
 * requests, so every Lambda instance shares it and nothing is lost on a
 * cold start. Needs `npm install @aws-sdk/client-dynamodb` (Lambda's
 * managed runtime has it; a container image does not) and a role allowed GetItem, PutItem,
 * UpdateItem, DeleteItem, Query and TransactWriteItems on the table and its
 * indexes. Accounts, sign-in grants and the audit log are an app's own
 * records and stay in a SQL database.
 *
 * @param options The table, and optionally the Region, an endpoint or a client.
 * @example
 * ```ts
 * import { dynamoStores } from '@pexis/data/dynamodb';
 *
 * const stores = dynamoStores({ table: process.env.PEXIS_TABLE! });
 * createApp({
 *   security: { rateLimit: { store: stores.rateLimits } },
 *   plugins: [sessions({ store: stores.sessions }), approvals({ store: stores.approvals, undoStore: stores.undo })],
 * });
 * ```
 */
export function dynamoStores(options: DynamoStoresOptions): DynamoStores {
  if (!options.table) throw new Error('dynamoStores(): give the table name.');
  const TableName = options.table;
  let loaded: Promise<{ sdk: Sdk; client: { send(command: unknown): Promise<unknown> } }> | undefined;
  const load = () =>
    (loaded ??= import('@aws-sdk/client-dynamodb').then(
      (sdk) => ({
        sdk: sdk as unknown as Sdk,
        client: options.client ?? (new sdk.DynamoDBClient({ ...(options.region ? { region: options.region } : {}), ...(options.endpoint ? { endpoint: options.endpoint } : {}) }) as unknown as { send(command: unknown): Promise<unknown> }),
      }),
      (error: unknown) => {
        loaded = undefined;
        throw new Error('dynamoStores() needs the AWS SDK\'s DynamoDB client: npm install @aws-sdk/client-dynamodb', { cause: error });
      },
    ));
  const send = async <T = Record<string, unknown>>(command: string, input: Record<string, unknown>): Promise<T> => {
    const { sdk, client } = await load();
    return (await client.send(new sdk[`${command}Command`]!(used({ TableName, ...input })))) as T;
  };

  const get = async (pk: string): Promise<Item | undefined> => (await send<{ Item?: Item }>('GetItem', { Key: { pk: s(pk) }, ConsistentRead: true })).Item;
  const remove = (pk: string) => send('DeleteItem', { Key: { pk: s(pk) } });
  /** A conditional write: true if it was made, false if the condition failed. */
  const attempt = async (command: string, input: Record<string, unknown>): Promise<boolean> => {
    try {
      await send(command, input);
      return true;
    } catch (error) {
      if (conflict(error)) return false;
      throw error;
    }
  };
  /**
   * Writes a new item, refused when one with its key is kept already, as a
   * SQL store's primary key refuses a second row: a put alone would replace it.
   */
  const insert = async (Item: Record<string, Value>, duplicate: string): Promise<void> => {
    try {
      await send('PutItem', { Item, ConditionExpression: 'attribute_not_exists(pk)' });
    } catch (error) {
      if (conflict(error)) throw new Error(duplicate);
      throw error;
    }
  };
  /** An update that returns the item as it now is, or undefined if its condition failed. */
  const change = async (input: Record<string, unknown>): Promise<Item | undefined> => {
    try {
      return (await send<{ Attributes?: Item }>('UpdateItem', { ...input, ReturnValues: 'ALL_NEW' })).Attributes;
    } catch (error) {
      if (conflict(error)) return undefined;
      throw error;
    }
  };
  /** Every item on one index partition, newest first unless asked, page by page. */
  const query = async function* (index: 'gsi1' | 'gsi2', partition: string, opts: { newestFirst?: boolean; upTo?: string; limit?: number } = {}): AsyncGenerator<Item> {
    let ExclusiveStartKey: unknown;
    let given = 0;
    do {
      const page = await send<{ Items?: Item[]; LastEvaluatedKey?: unknown }>('Query', {
        IndexName: index,
        KeyConditionExpression: opts.upTo ? `#p = :p AND #s <= :upTo` : '#p = :p',
        ExpressionAttributeNames: { '#p': `${index}pk`, ...(opts.upTo ? { '#s': `${index}sk` } : {}) },
        ExpressionAttributeValues: values({ p: partition, upTo: opts.upTo }),
        ScanIndexForward: !(opts.newestFirst ?? true),
        ...(opts.limit ? { Limit: opts.limit } : {}),
        ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
      });
      for (const it of page.Items ?? []) {
        yield it;
        if (opts.limit && ++given >= opts.limit) return;
      }
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
  };
  const all = async (items: AsyncGenerator<Item>): Promise<Item[]> => {
    const out: Item[] = [];
    for await (const it of items) out.push(it);
    return out;
  };

  // --- Sessions --------------------------------------------------------------------
  const sessions: SessionStore = {
    async get(id) {
      const found = await get(`session#${id}`);
      if (!found) return undefined;
      if (num(found, 'expiresAt')! <= Date.now()) {
        await remove(`session#${id}`);
        return undefined;
      }
      return JSON.parse(str(found, 'value')!) as StoredSession;
    },
    async set(id, value, expiresAt) {
      await send('PutItem', { Item: item({ pk: `session#${id}`, value: JSON.stringify(value), expiresAt, ttl: ttl(expiresAt) }) });
    },
    async delete(id) {
      await remove(`session#${id}`);
    },
  };

  // --- Rate limits -----------------------------------------------------------------
  const rateLimits: RateLimitStore = {
    async hit(id, windowMs) {
      const pk = `rate#${id}`;
      // Count in the current window, or start a new one; when two servers
      // both start one, the loser counts in the winner's.
      for (let tries = 0; tries < 5; tries++) {
        const now = Date.now();
        const counted = await change({
          Key: { pk: s(pk) },
          UpdateExpression: 'SET #count = #count + :one',
          ConditionExpression: '#resetAt > :now',
          ExpressionAttributeNames: names('count', 'resetAt'),
          ExpressionAttributeValues: values({ one: 1, now }),
        });
        if (counted) return { count: num(counted, 'count')!, resetAt: num(counted, 'resetAt')! };
        const resetAt = now + windowMs;
        const started = await attempt('PutItem', {
          Item: item({ pk, count: 1, resetAt, ttl: ttl(resetAt) }),
          ConditionExpression: 'attribute_not_exists(pk) OR #resetAt <= :now',
          ExpressionAttributeNames: names('resetAt'),
          ExpressionAttributeValues: values({ now }),
        });
        if (started) return { count: 1, resetAt };
      }
      throw new Error('Rate limit: too many servers counting the same key at once.');
    },
    async get(id) {
      const found = await get(`rate#${id}`);
      if (!found || num(found, 'resetAt')! <= Date.now()) return null;
      return { count: num(found, 'count')!, resetAt: num(found, 'resetAt')! };
    },
  };

  // --- Approvals -------------------------------------------------------------------
  const toApproval = (r: Item): StoredApproval => ({
    key: str(r, 'pk')!.slice('approval#'.length),
    action: str(r, 'action')!,
    input: JSON.parse(str(r, 'input')!) as Record<string, unknown>,
    userId: str(r, 'userId'),
    status: str(r, 'status') as ApprovalStatus,
    createdAt: num(r, 'createdAt')!,
    expiresAt: num(r, 'expiresAt')!,
    decidedAt: num(r, 'decidedAt'),
    message: str(r, 'message'),
  });
  let approvalSweep = 0;
  const approvals: ApprovalStore = {
    async create(a) {
      const pending = a.status === 'pending';
      await insert(
        item({
          pk: `approval#${a.key}`,
          action: a.action,
          input: JSON.stringify(a.input),
          userId: a.userId,
          status: a.status,
          createdAt: a.createdAt,
          expiresAt: a.expiresAt,
          decidedAt: a.decidedAt,
          message: a.message,
          gsi1pk: 'approvals',
          gsi1sk: at(a.createdAt, a.key),
          // While undecided, listed by when it expires, so the sweep finds it.
          gsi2pk: pending ? 'approvals-pending' : null,
          gsi2sk: pending ? at(a.expiresAt, a.key) : null,
          ttl: ttl(a.createdAt + APPROVAL_RETENTION_MS),
        }),
        'approvals.create(): a request with this key is kept already.',
      );
      // Now and then: forget the values of requests nobody decided.
      const now = Date.now();
      if (now - approvalSweep > TEN_MINUTES) {
        approvalSweep = now;
        for await (const old of query('gsi2', 'approvals-pending', { newestFirst: false, upTo: at(now, '~') })) {
          await attempt('UpdateItem', {
            Key: { pk: old.pk },
            UpdateExpression: 'SET #status = :expired, #input = :empty REMOVE gsi2pk, gsi2sk',
            ConditionExpression: '#status = :pending AND #expiresAt <= :now',
            ExpressionAttributeNames: names('status', 'input', 'expiresAt'),
            ExpressionAttributeValues: values({ expired: 'expired', empty: '{}', pending: 'pending', now }),
          });
        }
      }
    },
    async get(key) {
      const found = await get(`approval#${key}`);
      return found ? toApproval(found) : undefined;
    },
    async update(key, from, c) {
      const sets = ['#status = :status'];
      const removes = ['gsi2pk', 'gsi2sk'];
      if (c.message === null) removes.push('#message');
      else if (c.message !== undefined) sets.push('#message = :message');
      if (c.decidedAt !== undefined) sets.push('#decidedAt = :decidedAt');
      if (c.clearInput) sets.push('#input = :empty');
      return attempt('UpdateItem', {
        Key: { pk: s(`approval#${key}`) },
        UpdateExpression: `SET ${sets.join(', ')} REMOVE ${removes.join(', ')}`,
        ConditionExpression: `attribute_exists(pk) AND #status = :from${from === 'pending' ? ' AND #expiresAt > :now' : ''}`,
        ExpressionAttributeNames: names('status', 'message', 'decidedAt', 'input', 'expiresAt'),
        ExpressionAttributeValues: values({ status: c.status, message: c.message, decidedAt: c.decidedAt, empty: c.clearInput ? '{}' : null, from, now: from === 'pending' ? Date.now() : null }),
      });
    },
    async recent(limit) {
      const rows = await all(query('gsi1', 'approvals', { limit }));
      return rows.map((r) => {
        const a = toApproval(r);
        return { action: a.action, status: a.status, createdAt: a.createdAt, expiresAt: a.expiresAt, decidedAt: a.decidedAt };
      });
    },
  };

  // --- Undo ------------------------------------------------------------------------
  const toWrite = (r: Item): StoredWrite => ({
    id: str(r, 'pk')!.slice('undo#'.length),
    userId: str(r, 'userId')!,
    clientId: str(r, 'clientId')!,
    action: str(r, 'action')!,
    actionTitle: str(r, 'actionTitle')!,
    undoAction: str(r, 'undoAction')!,
    undoTitle: str(r, 'undoTitle')!,
    undoInput: str(r, 'undoInput') === null ? null : (JSON.parse(str(r, 'undoInput')!) as Record<string, unknown>),
    inputHash: str(r, 'inputHash'),
    at: num(r, 'madeAt')!,
    expiresAt: num(r, 'expiresAt')!,
    status: str(r, 'status') as UndoStatus,
    message: str(r, 'message')!,
    outcome: str(r, 'outcome'),
    decidedAt: num(r, 'decidedAt'),
  });
  const writesOf = (userId: string) => query('gsi1', `undo-user#${userId}`);
  const undo: UndoStore = {
    async create(w) {
      await insert(
        item({
          pk: `undo#${w.id}`,
          userId: w.userId,
          clientId: w.clientId,
          action: w.action,
          actionTitle: w.actionTitle,
          undoAction: w.undoAction,
          undoTitle: w.undoTitle,
          undoInput: w.undoInput === null ? null : JSON.stringify(w.undoInput),
          inputHash: w.inputHash,
          madeAt: w.at,
          expiresAt: w.expiresAt,
          status: w.status,
          message: w.message,
          outcome: w.outcome,
          decidedAt: w.decidedAt,
          gsi1pk: `undo-user#${w.userId}`,
          gsi1sk: at(w.at, w.id),
          // An expired write goes, with its values.
          ttl: ttl(w.expiresAt),
        }),
        'undo.create(): a write with this id is kept already.',
      );
    },
    async get(id) {
      const found = await get(`undo#${id}`);
      return found ? toWrite(found) : undefined;
    },
    async mine(userId, now, limit) {
      const out: StoredWrite[] = [];
      for await (const r of writesOf(userId)) {
        if (num(r, 'expiresAt')! <= now) continue;
        out.push(toWrite(r));
        if (out.length >= limit) break;
      }
      return out;
    },
    async update(id, from, c, now) {
      const sets = ['#status = :status'];
      const removes: string[] = [];
      if (c.outcome === null) removes.push('#outcome');
      else if (c.outcome !== undefined) sets.push('#outcome = :outcome');
      if (c.decidedAt !== undefined) sets.push('#decidedAt = :decidedAt');
      if (c.clearInput) removes.push('#undoInput');
      return attempt('UpdateItem', {
        Key: { pk: s(`undo#${id}`) },
        UpdateExpression: `SET ${sets.join(', ')}${removes.length ? ` REMOVE ${removes.join(', ')}` : ''}`,
        ConditionExpression:
          from === 'pending'
            ? 'attribute_exists(pk) AND #expiresAt > :now AND (#status = :pending OR (#status = :running AND #decidedAt <= :stuck))'
            : 'attribute_exists(pk) AND #status = :from',
        ExpressionAttributeNames: names('status', 'outcome', 'decidedAt', 'undoInput', 'expiresAt'),
        ExpressionAttributeValues: values({
          status: c.status,
          outcome: c.outcome,
          decidedAt: c.decidedAt,
          ...(from === 'pending' ? { now, pending: 'pending', running: 'running', stuck: now - STUCK_MS } : { from }),
        }),
      });
    },
    async markUndone(userId, undoAction, inputHash, now) {
      for await (const r of writesOf(userId)) {
        if (str(r, 'undoAction') !== undoAction || str(r, 'inputHash') !== inputHash || str(r, 'status') !== 'pending' || num(r, 'expiresAt')! <= now) continue;
        await attempt('UpdateItem', {
          Key: { pk: r.pk },
          UpdateExpression: 'SET #status = :undone, #outcome = :outcome, #decidedAt = :now REMOVE #undoInput',
          ConditionExpression: '#status = :pending AND #expiresAt > :now',
          ExpressionAttributeNames: names('status', 'outcome', 'decidedAt', 'undoInput', 'expiresAt'),
          ExpressionAttributeValues: values({ undone: 'undone', outcome: 'Undone.', now, pending: 'pending' }),
        });
      }
    },
    async forget(userId) {
      for (const r of await all(writesOf(userId))) await remove(str(r, 'pk')!);
    },
  };

  // --- Background jobs -------------------------------------------------------------
  const toJob = (r: Item): StoredJob => ({
    id: str(r, 'pk')!.slice('job#'.length),
    name: str(r, 'name')!,
    input: JSON.parse(str(r, 'input')!) as Record<string, unknown>,
    user: str(r, 'user') === null ? null : (JSON.parse(str(r, 'user')!) as JobUser),
    key: str(r, 'dedupeKey'),
    status: str(r, 'status') as JobStatus,
    attempts: num(r, 'attempts')!,
    runAt: num(r, 'runAt')!,
    lockedUntil: num(r, 'lockedUntil'),
    error: str(r, 'error'),
    createdAt: num(r, 'createdAt')!,
    updatedAt: num(r, 'updatedAt')!,
  });
  const keyOf = (name: string, key: string) => `job-key#${name}#${key}`;
  const jobs: JobStore = {
    async add(job) {
      const due = job.status === 'pending' ? job.runAt : job.status === 'running' ? job.lockedUntil : null;
      const jobItem = item({
        pk: `job#${job.id}`,
        name: job.name,
        dedupeKey: job.key,
        input: JSON.stringify(job.input),
        user: job.user === null ? null : JSON.stringify(job.user),
        status: job.status,
        attempts: job.attempts,
        runAt: job.runAt,
        lockedUntil: job.lockedUntil,
        error: job.error,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        // Waiting and running jobs are listed by when they are next due.
        gsi1pk: due === null ? null : `jobs-due#${job.name}`,
        gsi1sk: due === null ? null : at(due, job.id),
        gsi2pk: `jobs-status#${job.status}`,
        gsi2sk: at(job.updatedAt, job.id),
      });
      if (job.key === null) {
        await send('PutItem', { Item: jobItem, ConditionExpression: 'attribute_not_exists(pk)' });
        return true;
      }
      // The key and the job are written together, so a key is kept once per name.
      try {
        await send('TransactWriteItems', {
          TableName: undefined,
          TransactItems: [
            { Put: { TableName, Item: item({ pk: keyOf(job.name, job.key), job: job.id }), ConditionExpression: 'attribute_not_exists(pk)' } },
            { Put: { TableName, Item: jobItem, ConditionExpression: 'attribute_not_exists(pk)' } },
          ],
        });
        return true;
      } catch (error) {
        const reasons = (error as { CancellationReasons?: { Code?: string }[] }).CancellationReasons;
        if (reasons?.[0]?.Code === 'ConditionalCheckFailed') return false;
        throw error;
      }
    },
    async get(id) {
      const found = await get(`job#${id}`);
      return found ? toJob(found) : undefined;
    },
    async claim(now, leases, limit) {
      const candidates: Item[] = [];
      for (const name of Object.keys(leases)) candidates.push(...(await all(query('gsi1', `jobs-due#${name}`, { newestFirst: false, upTo: at(now, '~'), limit }))));
      candidates.sort((a, b) => (str(a, 'gsi1sk')! < str(b, 'gsi1sk')! ? -1 : 1));
      const claimed: StoredJob[] = [];
      for (const c of candidates.slice(0, limit)) {
        const id = str(c, 'pk')!.slice('job#'.length);
        const lockedUntil = now + leases[str(c, 'name')!]!;
        // Only the server whose update changes the item has the job: the
        // attempts count it read must still be there, and the job still due.
        const updated = await change({
          Key: { pk: c.pk },
          UpdateExpression: 'SET #status = :running, #attempts = :next, #lockedUntil = :lockedUntil, #updatedAt = :now, gsi1sk = :due, gsi2pk = :listed, gsi2sk = :since',
          ConditionExpression: '#attempts = :attempts AND ((#status = :pending AND #runAt <= :now) OR (#status = :running AND #lockedUntil <= :now))',
          ExpressionAttributeNames: names('status', 'attempts', 'lockedUntil', 'updatedAt', 'runAt'),
          ExpressionAttributeValues: values({
            running: 'running',
            pending: 'pending',
            attempts: num(c, 'attempts'),
            next: num(c, 'attempts')! + 1,
            lockedUntil,
            now,
            due: at(lockedUntil, id),
            listed: 'jobs-status#running',
            since: at(now, id),
          }),
        });
        if (updated) claimed.push(toJob(updated));
      }
      return claimed;
    },
    async settle(id, attemptNo, outcome, now) {
      const base = {
        Key: { pk: s(`job#${id}`) },
        ConditionExpression: '#status = :running AND #attempts = :attempt',
      };
      const updated =
        outcome.status === 'pending'
          ? await change({
              ...base,
              UpdateExpression: 'SET #status = :pending, #runAt = :runAt, #error = :error, #updatedAt = :now, gsi1sk = :due, gsi2pk = :listed, gsi2sk = :since REMOVE #lockedUntil',
              ExpressionAttributeNames: names('status', 'attempts', 'runAt', 'error', 'updatedAt', 'lockedUntil'),
              ExpressionAttributeValues: values({ running: 'running', attempt: attemptNo, pending: 'pending', runAt: outcome.runAt, error: outcome.error, now, due: at(outcome.runAt, id), listed: 'jobs-status#pending', since: at(now, id) }),
            })
          : await change({
              ...base,
              // Finished jobs forget their input and person, and go after their retention.
              UpdateExpression: `SET #status = :status, #input = :empty, #updatedAt = :now, gsi2pk = :listed, gsi2sk = :since, #ttl = :ttl${outcome.status === 'failed' ? ', #error = :error' : ''} REMOVE #user, #lockedUntil, gsi1pk, gsi1sk`,
              ExpressionAttributeNames: names('status', 'attempts', 'input', 'updatedAt', 'ttl', 'user', 'lockedUntil', ...(outcome.status === 'failed' ? ['error'] : [])),
              ExpressionAttributeValues: {
                ...values({ running: 'running', attempt: attemptNo, status: outcome.status, empty: '{}', now, listed: `jobs-status#${outcome.status}`, since: at(now, id), error: outcome.status === 'failed' ? outcome.error : null }),
                ':ttl': ttl(now + (outcome.status === 'done' ? DONE_RETENTION_MS : FAILED_RETENTION_MS)),
              },
            });
      if (!updated) return false;
      // The key stops repeats for as long as the finished job is kept.
      const key = str(updated, 'dedupeKey');
      if (key !== null && outcome.status !== 'pending') {
        await attempt('UpdateItem', {
          Key: { pk: s(keyOf(str(updated, 'name')!, key)) },
          UpdateExpression: 'SET #ttl = :ttl',
          ConditionExpression: 'attribute_exists(pk)',
          ExpressionAttributeNames: names('ttl'),
          ExpressionAttributeValues: { ':ttl': updated.ttl as Value },
        });
      }
      return true;
    },
    async schedule(name, now, everyMs) {
      const pk = `job-schedule#${name}`;
      // The first call starts the clock.
      if (await attempt('PutItem', { Item: item({ pk, nextAt: now + everyMs }), ConditionExpression: 'attribute_not_exists(pk)' })) return false;
      return attempt('UpdateItem', {
        Key: { pk: s(pk) },
        UpdateExpression: 'SET #nextAt = :next',
        ConditionExpression: '#nextAt <= :now',
        ExpressionAttributeNames: names('nextAt'),
        ExpressionAttributeValues: values({ next: now + everyMs, now }),
      });
    },
    async summary(limit) {
      const counts: Record<JobStatus, number> = { pending: 0, running: 0, done: 0, failed: 0 };
      for (const status of Object.keys(counts) as JobStatus[]) {
        let ExclusiveStartKey: unknown;
        do {
          const page = await send<{ Count?: number; LastEvaluatedKey?: unknown }>('Query', {
            IndexName: 'gsi2',
            KeyConditionExpression: 'gsi2pk = :p',
            ExpressionAttributeValues: values({ p: `jobs-status#${status}` }),
            Select: 'COUNT',
            ...(ExclusiveStartKey ? { ExclusiveStartKey } : {}),
          });
          counts[status] += page.Count ?? 0;
          ExclusiveStartKey = page.LastEvaluatedKey;
        } while (ExclusiveStartKey);
      }
      const failed = await all(query('gsi2', 'jobs-status#failed', { limit }));
      return { counts, failures: failed.map((r) => ({ id: str(r, 'pk')!.slice('job#'.length), name: str(r, 'name')!, attempts: num(r, 'attempts')!, error: str(r, 'error'), updatedAt: num(r, 'updatedAt')! })) };
    },
  };

  // --- Webhooks --------------------------------------------------------------------
  const webhooks: WebhookStore = {
    // New, or kept but its time has passed: one caller wins either way.
    claim: (key, until, now) =>
      attempt('PutItem', {
        Item: item({ pk: `webhook#${key}`, expiresAt: until, ttl: ttl(until) }),
        ConditionExpression: 'attribute_not_exists(pk) OR #expiresAt <= :now',
        ExpressionAttributeNames: names('expiresAt'),
        ExpressionAttributeValues: values({ now }),
      }),
    async release(key) {
      await remove(`webhook#${key}`);
    },
  };

  // --- Model usage and kept answers ------------------------------------------------
  const usage: UsageStore = {
    async record(e) {
      const id = crypto.randomUUID();
      const call = e.kind === 'call' ? e : null;
      await send('PutItem', {
        Item: item({
          pk: `usage#${id}`,
          at: e.at,
          kind: e.kind,
          task: e.task,
          source: e.kind === 'answer' ? e.source : null,
          provider: call?.provider,
          model: call?.model,
          outcome: call?.outcome,
          inputTokens: call?.inputTokens ?? 0,
          outputTokens: call?.outputTokens ?? 0,
          // Left out when unset, so a plain call stays a plain item.
          cacheReadTokens: call?.cacheReadTokens,
          cacheWriteTokens: call?.cacheWriteTokens,
          serverToolCalls: call?.serverToolCalls,
          durationMs: call?.durationMs ?? 0,
          gsi1pk: 'usage',
          gsi1sk: at(e.at, id),
          ttl: ttl(e.at + 30 * DAY),
        }),
      });
      if (call) {
        // One atomic add, so concurrent calls on several servers never lose tokens.
        await send('UpdateItem', {
          Key: { pk: s(`usage-day#${dayOf(call.at)}`) },
          UpdateExpression: 'ADD #tokens :tokens SET #ttl = :ttl',
          ExpressionAttributeNames: names('tokens', 'ttl'),
          ExpressionAttributeValues: { ':tokens': n(tokensOf(call)), ':ttl': ttl(call.at + 31 * DAY) },
        });
      }
    },
    async tokensOn(day) {
      const found = await get(`usage-day#${day}`);
      return found ? num(found, 'tokens')! : 0;
    },
    async recent(limit) {
      const rows = await all(query('gsi1', 'usage', { limit }));
      return rows.map((r): UsageRecord =>
        str(r, 'kind') === 'answer'
          ? { kind: 'answer', at: num(r, 'at')!, task: str(r, 'task')!, source: str(r, 'source') as AnswerSource }
          : {
              kind: 'call',
              at: num(r, 'at')!,
              task: str(r, 'task')!,
              provider: str(r, 'provider') ?? '',
              model: str(r, 'model') ?? '',
              outcome: str(r, 'outcome') as CallRecord['outcome'],
              inputTokens: num(r, 'inputTokens')!,
              outputTokens: num(r, 'outputTokens')!,
              ...Object.fromEntries((['cacheReadTokens', 'cacheWriteTokens', 'serverToolCalls'] as const).flatMap((k) => (num(r, k) ? [[k, num(r, k)!]] : []))),
              durationMs: num(r, 'durationMs')!,
            },
      );
    },
  };

  const UNUSED_MS = 90 * DAY;
  const answers: AnswerStore = {
    async get(key) {
      const found = await get(`answer#${key}`);
      if (!found) return undefined;
      const now = Date.now();
      const usedAt = num(found, 'usedAt')!;
      if (usedAt <= now - UNUSED_MS) return undefined;
      // Marked as used at most once a day, so reads stay cheap.
      if (now - usedAt > DAY) {
        await send('UpdateItem', {
          Key: { pk: s(`answer#${key}`) },
          UpdateExpression: 'SET #usedAt = :now, #ttl = :ttl',
          ExpressionAttributeNames: names('usedAt', 'ttl'),
          ExpressionAttributeValues: { ':now': n(now), ':ttl': ttl(now + UNUSED_MS) },
        });
      }
      return { text: str(found, 'reply')!, model: str(found, 'model')!, at: num(found, 'generatedAt')! };
    },
    async set(key, answer) {
      const now = Date.now();
      await send('PutItem', { Item: item({ pk: `answer#${key}`, reply: answer.text, model: answer.model, generatedAt: answer.at, usedAt: now, ttl: ttl(now + UNUSED_MS) }) });
    },
  };

  return { sessions, rateLimits, approvals, undo, jobs, webhooks, usage, answers };
}
