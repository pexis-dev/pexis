// The DynamoDB stores behave as the SQL ones do. They run against DynamoDB
// Local when PEXIS_TEST_DYNAMODB_ENDPOINT is set, and are skipped otherwise:
//
//   docker run --rm -p 8000:8000 amazon/dynamodb-local -jar DynamoDBLocal.jar -inMemory
//   PEXIS_TEST_DYNAMODB_ENDPOINT=http://localhost:8000 npx vitest run packages/data/test/dynamodb.test.ts

import { CreateTableCommand, DeleteTableCommand, DynamoDBClient, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { createApp, defineAction, field } from '@pexis/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkUndoStore } from '../../approvals/test/undo-store-contract.js';
import { checkJobStore } from '../../jobs/test/store-contract.js';
import { checkWebhookStore } from '../../webhooks/test/store-contract.js';
import type { StoredSession } from '@pexis/sessions';
import { dynamoStores } from '../src/dynamodb.js';

const endpoint = process.env.PEXIS_TEST_DYNAMODB_ENDPOINT ?? '';
// DynamoDB Local takes any credentials.
process.env.AWS_ACCESS_KEY_ID ??= 'local';
process.env.AWS_SECRET_ACCESS_KEY ??= 'local';
const region = 'us-east-1';

/** The table the guide describes: a string key, two indexes, and time to live. */
async function createTable(client: DynamoDBClient, name: string) {
  const index = (n: string) => ({
    IndexName: n,
    KeySchema: [
      { AttributeName: `${n}pk`, KeyType: 'HASH' as const },
      { AttributeName: `${n}sk`, KeyType: 'RANGE' as const },
    ],
    Projection: { ProjectionType: 'ALL' as const },
  });
  await client.send(
    new CreateTableCommand({
      TableName: name,
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: ['pk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk'].map((a) => ({ AttributeName: a, AttributeType: 'S' as const })),
      KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }],
      GlobalSecondaryIndexes: [index('gsi1'), index('gsi2')],
    }),
  );
}

describe.skipIf(!endpoint)('DynamoDB stores (DynamoDB Local)', () => {
  const client = new DynamoDBClient({ region, endpoint });
  const tables: string[] = [];
  const fresh = async () => {
    const name = `pexis-test-${crypto.randomUUID()}`;
    await createTable(client, name);
    tables.push(name);
    return { name, stores: dynamoStores({ table: name, region, endpoint }) };
  };
  let stores: ReturnType<typeof dynamoStores>;
  let table: string;
  beforeAll(async () => {
    ({ name: table, stores } = await fresh());
  });
  afterAll(async () => {
    for (const t of tables) await client.send(new DeleteTableCommand({ TableName: t }));
  });

  it('keeps background jobs as every JobStore must', () => checkJobStore(stores.jobs));
  it('keeps undo records as every UndoStore must', () => checkUndoStore(stores.undo));
  it('claims webhook events as every WebhookStore must', () => checkWebhookStore(stores.webhooks));

  it('keeps sessions until they expire, then forgets them', async () => {
    const session = { user: { id: 'ada' }, values: { cart: ['tea'] }, createdAt: 1 } as unknown as StoredSession;
    await stores.sessions.set('live', session, Date.now() + 60_000);
    await stores.sessions.set('old', session, Date.now() - 1);
    expect(await stores.sessions.get('live')).toEqual(session);
    expect(await stores.sessions.get('old')).toBeUndefined();
    // An expired session is deleted when read, before DynamoDB's own TTL gets to it.
    expect((await client.send(new GetItemCommand({ TableName: table, Key: { pk: { S: 'session#old' } } }))).Item).toBeUndefined();
    await stores.sessions.delete('live');
    expect(await stores.sessions.get('live')).toBeUndefined();
  });

  it('never loses a rate-limit count under concurrent hits, and starts a new window when one ends', async () => {
    const results = await Promise.all(Array.from({ length: 50 }, () => stores.rateLimits.hit('k', 60_000)));
    expect(results.map((r) => r.count).sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i + 1));
    expect((await stores.rateLimits.get('k'))?.count).toBe(50);
    expect(await stores.rateLimits.get('other')).toBeNull();
    await stores.rateLimits.hit('short', 1);
    await new Promise((r) => setTimeout(r, 5));
    expect(await stores.rateLimits.get('short')).toBeNull();
    expect((await stores.rateLimits.hit('short', 60_000)).count).toBe(1);
  });

  it('counts rate limits across servers sharing the table', async () => {
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: { n: field.integer({ label: 'N' }) }, run: () => ({ message: 'pong' }) });
    const server = () =>
      createApp({ origin: 'https://example.com', actions: [ping], security: { rateLimit: { actions: { limit: 3, windowSeconds: 60 }, store: dynamoStores({ table, region, endpoint }).rateLimits } } });
    const servers = [server(), server()];
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      const response = await servers[i % 2]!.fetch(
        new Request('https://example.com/actions/ping', { method: 'POST', body: JSON.stringify({ n: i }), headers: { 'content-type': 'application/json', accept: 'application/json', origin: 'https://example.com' } }),
        { clientAddress: '198.18.0.9' },
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429]);
  });

  it('lets one decision win on an approval, refuses an expired one, and forgets undecided values', async () => {
    const { stores: own } = await fresh();
    const base = { action: 'book', input: { guests: 2 }, userId: null, createdAt: Date.now(), decidedAt: null, message: null };
    await own.approvals.create({ ...base, key: 'old', status: 'pending', expiresAt: Date.now() - 1 });
    await own.approvals.create({ ...base, key: 'new', status: 'pending', expiresAt: Date.now() + 60_000, userId: 'ada' });
    expect(await own.approvals.update('old', 'pending', { status: 'running' })).toBe(false);
    // The first create swept the expired request's values away.
    expect(await own.approvals.get('old')).toMatchObject({ status: 'expired', input: {} });
    const both = await Promise.all([own.approvals.update('new', 'pending', { status: 'running', decidedAt: 1 }), own.approvals.update('new', 'pending', { status: 'running', decidedAt: 2 })]);
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(await own.approvals.update('new', 'running', { status: 'done', message: 'ok', clearInput: true })).toBe(true);
    expect(await own.approvals.get('new')).toMatchObject({ status: 'done', message: 'ok', input: {}, userId: 'ada' });
    expect(await own.approvals.update('new', 'done', { status: 'done', message: null })).toBe(true);
    expect((await own.approvals.get('new'))!.message).toBeNull();
    expect(await own.approvals.get('missing')).toBeUndefined();
    expect((await own.approvals.recent(5)).map((a) => a.status).sort()).toEqual(['done', 'expired']);
  });

  it('refuses a second approval or undo record with the same key', async () => {
    const { stores: own } = await fresh();
    const approval = { key: 'dup', action: 'book', input: {}, userId: 'ada', status: 'pending' as const, createdAt: Date.now(), expiresAt: Date.now() + 60_000, decidedAt: null, message: null };
    await own.approvals.create(approval);
    await expect(own.approvals.create({ ...approval, userId: 'mallory' })).rejects.toThrow('kept already');
    expect((await own.approvals.get('dup'))?.userId).toBe('ada');
    const write = { id: 'dup', userId: 'ada', clientId: 'https://client.example/m.json', action: 'book', actionTitle: 'Book', undoAction: 'cancel', undoTitle: 'Cancel', undoInput: null, inputHash: null, at: Date.now(), expiresAt: Date.now() + 60_000, status: 'pending' as const, message: 'Booked.', outcome: null, decidedAt: null };
    await own.undo.create(write);
    await expect(own.undo.create({ ...write, userId: 'mallory' })).rejects.toThrow('kept already');
    expect((await own.undo.get('dup'))?.userId).toBe('ada');
  });

  it('adds up model tokens per day from several servers, and lists recent use', async () => {
    const { stores: own } = await fresh();
    const now = Date.now();
    const call = { kind: 'call' as const, at: now, task: 'summary', provider: 'scripted', model: 'm', outcome: 'accepted' as const, inputTokens: 3, outputTokens: 4, durationMs: 5 };
    await Promise.all(Array.from({ length: 10 }, () => own.usage.record(call)));
    await own.usage.record({ kind: 'answer', at: now + 1, task: 'summary', source: 'rule' });
    const day = new Date(now).toISOString().slice(0, 10);
    expect(await own.usage.tokensOn(day)).toBe(70);
    expect(await own.usage.tokensOn('2000-01-01')).toBe(0);
    const recent = await own.usage.recent(2);
    expect(recent[0]).toEqual({ kind: 'answer', at: now + 1, task: 'summary', source: 'rule' });
    expect(recent[1]).toEqual(call);
  });

  it('keeps prompt-cache tokens and server tools, and counts the cache in the day’s tokens', async () => {
    const { stores: own } = await fresh();
    const now = Date.now();
    const call = { kind: 'call' as const, at: now, task: 'listings', provider: 'p', model: 'm', outcome: 'accepted' as const, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheWriteTokens: 20, serverToolCalls: 3, durationMs: 7 };
    await own.usage.record(call);
    expect(await own.usage.tokensOn(new Date(now).toISOString().slice(0, 10))).toBe(135);
    expect((await own.usage.recent(1))[0]).toEqual(call);
  });

  it('keeps model answers by question', async () => {
    await stores.answers.set('q1', { text: 'Yes.', model: 'm', at: 1 });
    expect(await stores.answers.get('q1')).toEqual({ text: 'Yes.', model: 'm', at: 1 });
    expect(await stores.answers.get('q2')).toBeUndefined();
  });
});

describe('dynamoStores()', () => {
  it('needs a table name', () => {
    expect(() => dynamoStores({ table: '' })).toThrow(/table name/);
  });

  it('refuses a second approval or undo record with the same key, as the SQL stores do, instead of replacing it', async () => {
    // A stand-in for DynamoDB that honors attribute_not_exists(pk) on PutItem.
    const kept = new Map<string, unknown>();
    const client = {
      async send(command: { constructor: { name: string }; input: { Item?: { pk: { S: string } }; ConditionExpression?: string } }) {
        if (command.constructor.name === 'QueryCommand') return { Items: [] };
        if (command.constructor.name !== 'PutItemCommand') return {};
        const pk = command.input.Item!.pk.S;
        if (kept.has(pk) && command.input.ConditionExpression === 'attribute_not_exists(pk)') {
          throw Object.assign(new Error('The conditional request failed'), { name: 'ConditionalCheckFailedException' });
        }
        kept.set(pk, command.input.Item);
        return {};
      },
    };
    const stores = dynamoStores({ table: 't', region, client });
    const approval = { key: 'k', action: 'book', input: { guests: 2 }, userId: 'ada', status: 'pending' as const, createdAt: Date.now(), expiresAt: Date.now() + 60_000, decidedAt: null, message: null };
    await stores.approvals.create(approval);
    await expect(stores.approvals.create({ ...approval, userId: 'mallory' })).rejects.toThrow('a request with this key is kept already');
    const write = { id: 'w', userId: 'ada', clientId: 'https://client.example/m.json', action: 'book', actionTitle: 'Book', undoAction: 'cancel', undoTitle: 'Cancel', undoInput: null, inputHash: null, at: Date.now(), expiresAt: Date.now() + 60_000, status: 'pending' as const, message: 'Booked.', outcome: null, decidedAt: null };
    await stores.undo.create(write);
    await expect(stores.undo.create({ ...write, userId: 'mallory' })).rejects.toThrow('a write with this id is kept already');
    expect(kept.size).toBe(2);
  });
});
