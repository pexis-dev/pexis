import { createApp, defineAction, definePlugin, field, type ActionEvent, type Context } from '@pexis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvals, memoryApprovalStore, type ApprovalStore } from '../src/index.js';

const ORIGIN = 'https://shop.example';

function actions() {
  const booked: Record<string, unknown>[] = [];
  const membership = { active: true };
  const book = defineAction({
    name: 'book',
    title: 'Book a table',
    description: 'Books a table.',
    risk: 'write',
    confirm: true,
    public: true,
    input: {
      name: field.text({ label: 'Your name', max: 40 }),
      guests: field.integer({ label: 'Guests', min: 1, max: 8 }),
      seating: field.choice({ label: 'Seating', options: [{ value: 'inside', label: 'Inside' }, { value: 'terrace', label: 'Terrace' }] }),
    },
    run: (input) => {
      booked.push(input);
      return { message: `Booked for ${input.guests}.` };
    },
  });
  const cancel = defineAction({
    name: 'cancel',
    title: 'Cancel membership',
    description: 'Cancels the signed-in member’s membership.',
    risk: 'irreversible',
    permission: (ctx) => (ctx as Context & { user?: { id: string } | null }).user?.id === 'member' && membership.active,
    input: {},
    run: () => ({ message: 'Canceled.' }),
  });
  const broken = defineAction({ name: 'broken', title: 'Broken', description: 'Always fails.', risk: 'write', confirm: true, public: true, input: {}, run: () => { throw new Error('boom'); } });
  const note = defineAction({ name: 'note', title: 'Leave a note', description: 'A note.', risk: 'write', public: true, input: {}, run: () => ({ message: 'ok' }) });
  const peopleOnly = defineAction({ name: 'people_only', title: 'People only', description: 'Only people.', risk: 'write', confirm: true, public: true, agents: false, input: {}, run: () => ({ message: 'ok' }) });
  const unguarded = defineAction({ name: 'unguarded', title: 'Unguarded', description: 'Neither public nor checked.', risk: 'write', confirm: true, input: {}, run: () => ({ message: 'ok' }) });
  return { booked, membership, list: [book, cancel, broken, note, peopleOnly, unguarded] };
}

/** Stands in for @pexis/sessions: the cookie "user=<id>" signs that user in; a token, the person who granted it. */
const fakeSessions = definePlugin({
  name: 'sessions',
  setup(api) {
    api.use(async (ctx, next) => {
      const id = /user=(\w+)/.exec(ctx.request.headers.get('cookie') ?? '')?.[1];
      (ctx as Context & { user: { id: string } | null }).user = ctx.agent ? { id: ctx.agent.user.id } : id ? { id } : null;
      return next();
    });
  },
});

function setup(options: { store?: ApprovalStore; signedIn?: boolean } = {}) {
  const { booked, list, membership } = actions();
  const events: ActionEvent[] = [];
  const watcher = definePlugin({ name: 'watcher', setup: (api) => api.onAction((e) => events.push(e)) });
  const plugins = [...(options.signedIn ? [fakeSessions] : []), approvals(options.store ? { store: options.store } : {}), watcher];
  const app = createApp({ origin: ORIGIN, actions: list, plugins });
  return { app, booked, events, membership };
}

function stage(action: string, input: unknown, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/pexis/approvals`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', ...headers },
    body: JSON.stringify({ action, input }),
  });
}

/** A press of a button on the approval page, the way a browser sends it. */
function decide(url: string, decision: string, headers: Record<string, string> = {}) {
  return new Request(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      'sec-fetch-dest': 'document',
      ...headers,
    },
    body: new URLSearchParams({ decision }),
  });
}

async function staged(app: { fetch(r: Request): Promise<Response> }, action = 'book', input: unknown = { name: 'Ada', guests: 2, seating: 'terrace' }, headers: Record<string, string> = {}) {
  const res = await app.fetch(stage(action, input, headers));
  expect(res.status).toBe(202);
  const body = await res.json();
  return body.approval.url as string;
}

const statusOf = async (app: { fetch(r: Request): Promise<Response> }, url: string) =>
  (await (await app.fetch(new Request(url, { headers: { accept: 'application/json' } }))).json()).approval;

afterEach(() => vi.useRealTimers());

describe('staging', () => {
  it('stores the request and returns a link for the person', async () => {
    const { app, booked } = setup();
    const res = await app.fetch(stage('book', { name: 'Ada', guests: 2, seating: 'terrace', extra: 'dropped' }));
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.message).toContain('needs the person’s approval');
    expect(body.approval.status).toBe('pending');
    expect(body.approval.url).toMatch(/^https:\/\/shop\.example\/pexis\/approvals\/[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(body.approval.expiresAt) - Date.now()).toBeGreaterThan(59 * 60_000);
    expect(booked).toEqual([]);
  });

  it('stages a protected action only for someone its permission allows, and never as an ownerless link', async () => {
    const { app } = setup({ signedIn: true });
    // Nobody signed in: only public actions.
    const anonymous = await app.fetch(stage('cancel', {}));
    expect(anonymous.status).toBe(403);
    expect((await anonymous.json()).message).toContain('Sign in first');
    expect((await app.fetch(stage('unguarded', {}))).status).toBe(403);
    // Signed in, but the permission says no: nothing is stored, whatever the values.
    expect((await app.fetch(stage('cancel', {}, { cookie: 'user=mallory' }))).status).toBe(403);
    expect((await app.fetch(stage('book', { guests: 99 }, { cookie: 'user=mallory' }))).status).toBe(422);
    // Someone it allows: the link is theirs alone.
    const url = await staged(app, 'cancel', {}, { cookie: 'user=member' });
    const other = await (await app.fetch(new Request(url, { headers: { cookie: 'user=bob' } }))).text();
    expect(other).toContain('Sign in as the account that asked');
    expect(await (await app.fetch(new Request(url))).text()).not.toContain('value="approve"');
  });

  it('checks the permission as the token holder when an agent stages', async () => {
    const { app } = setup({ signedIn: true });
    const as = (id: string) => ({ agent: { user: { id }, clientId: 'https://client.example/m.json', scopes: ['actions:write'], grantId: 'g1' } });
    expect((await app.fetch(stage('cancel', {}), as('mallory'))).status).toBe(403);
    expect((await app.fetch(stage('cancel', {}), as('member'))).status).toBe(202);
  });

  it('checks the values before a person sees them', async () => {
    const { app } = setup();
    const res = await app.fetch(stage('book', { name: 'Ada', guests: 20, seating: 'roof' }));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(Object.keys(body.errors).sort()).toEqual(['guests', 'seating']);
  });

  it('only stages agent actions that need approval', async () => {
    const { app } = setup();
    expect((await app.fetch(stage('nope', {}))).status).toBe(404);
    expect((await app.fetch(stage('people_only', {}))).status).toBe(403);
    const direct = await app.fetch(stage('note', {}));
    expect(direct.status).toBe(400);
    expect((await direct.json()).message).toContain('/actions/note');
  });

  it('refuses other content types, bad JSON, large bodies and cross-site posts', async () => {
    const { app } = setup();
    const post = (body: string, headers: Record<string, string>) => app.fetch(new Request(`${ORIGIN}/pexis/approvals`, { method: 'POST', headers, body }));
    expect((await post('action=book', { 'content-type': 'application/x-www-form-urlencoded' })).status).toBe(415);
    expect((await post('{', { 'content-type': 'application/json' })).status).toBe(400);
    expect((await post(JSON.stringify({ action: 'book', input: [] }), { 'content-type': 'application/json' })).status).toBe(400);
    expect((await post(JSON.stringify({ action: 'book', input: { name: 'x'.repeat(70_000) } }), { 'content-type': 'application/json' })).status).toBe(413);
    expect((await app.fetch(stage('book', { name: 'Ada', guests: 2, seating: 'inside' }, { 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
  });

  it('limits how often one client can stage', async () => {
    const { app } = setup();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await app.fetch(stage('book', {}), { clientAddress: '203.0.113.9' })).status);
    expect(statuses.slice(0, 10).every((s) => s === 422)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe('the approval page', () => {
  it('shows the action and the values as data, with buttons for people', async () => {
    const { app } = setup();
    const url = await staged(app);
    const res = await app.fetch(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    const page = await res.text();
    expect(page).toContain('<h1>Approve: Book a table</h1>');
    expect(page).toContain('noindex');
    expect(page).toMatch(/<section [^>]*px-trust="untrusted"[^>]*><dl><dt>Your name<\/dt><dd><bdi>Ada<\/bdi><\/dd><dt>Guests<\/dt><dd><bdi>2<\/bdi><\/dd><dt>Seating<\/dt><dd><bdi>Terrace<\/bdi><\/dd><\/dl>/);
    expect(page).toMatch(/<div px-agent="exclude"><form method="post" action="\/pexis\/approvals\/[A-Za-z0-9_-]{43}">/);
    expect(page).toContain('value="approve"');
    expect(page).toContain('value="decline"');
  });

  it('shows each value isolated, with direction-changing characters made visible', async () => {
    const { app } = setup();
    const url = await staged(app, 'book', { name: 'Ada \u202Emoc.live\u202C', guests: 2, seating: 'inside' });
    const page = await (await app.fetch(new Request(url))).text();
    expect(page).toContain('<dd><bdi>Ada [U+202E]moc.live[U+202C]</bdi></dd>');
    expect(page).not.toMatch(/[\u202A-\u202E\u2066-\u2069]/);
  });

  it('cannot be framed', async () => {
    const { app } = setup();
    const res = await app.fetch(new Request(await staged(app)));
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('x-frame-options')).toBe('DENY');
  });

  it('escapes the values', async () => {
    const { app } = setup();
    const url = await staged(app, 'book', { name: '<img src=x onerror=alert(1)>', guests: 2, seating: 'inside' });
    const page = await (await app.fetch(new Request(url))).text();
    expect(page).not.toContain('<img src=x');
    expect(page).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('is not found for unknown or malformed links', async () => {
    const { app } = setup();
    expect((await app.fetch(new Request(`${ORIGIN}/pexis/approvals/${'a'.repeat(43)}`))).status).toBe(404);
    expect((await app.fetch(new Request(`${ORIGIN}/pexis/approvals/short`))).status).toBe(404);
  });

  it('warns that irreversible actions cannot be undone', async () => {
    const { app } = setup();
    const { app: signed } = setup({ signedIn: true });
    const page = await (await signed.fetch(new Request(await staged(signed, 'cancel', {}, { cookie: 'user=member' })))).text();
    expect(page).toContain('This cannot be undone.');
  });
});

describe('deciding', () => {
  it('runs the action through its endpoint once the person approves, once', async () => {
    const { app, booked, events } = setup();
    const url = await staged(app);
    const res = await app.fetch(decide(url, 'approve'));
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(new URL(url).pathname);
    expect(booked).toEqual([{ name: 'Ada', guests: 2, seating: 'terrace' }]);
    expect(events).toMatchObject([{ action: 'book', via: 'json', outcome: 'done', fields: ['name', 'guests', 'seating'] }]);
    expect(await statusOf(app, url)).toMatchObject({ action: 'book', status: 'done', message: 'Booked for 2.' });
    const page = await (await app.fetch(new Request(url))).text();
    expect(page).toContain('Approved and done.');
    expect(page).toContain('Booked for 2.');
    expect(page).not.toContain('value="approve"');

    await app.fetch(decide(url, 'approve'));
    expect(booked).toHaveLength(1);
  });

  it('runs nothing when the person declines', async () => {
    const { app, booked } = setup();
    const url = await staged(app);
    expect((await app.fetch(decide(url, 'decline'))).status).toBe(303);
    await app.fetch(decide(url, 'approve'));
    expect(booked).toEqual([]);
    expect((await statusOf(app, url)).status).toBe('declined');
  });

  it('takes decisions only from a browser on the page', async () => {
    const { app, booked } = setup();
    const url = await staged(app);
    const scripted = new Request(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'decision=approve' });
    expect((await app.fetch(scripted)).status).toBe(403);
    expect((await app.fetch(decide(url, 'approve', { 'sec-fetch-site': 'same-site' }))).status).toBe(403);
    expect((await app.fetch(decide(url, 'approve', { 'sec-fetch-mode': 'cors' }))).status).toBe(403);
    // A navigation into a frame or a new window context is not a press on the page.
    expect((await app.fetch(decide(url, 'approve', { 'sec-fetch-dest': 'iframe' }))).status).toBe(403);
    const { 'sec-fetch-dest': _dest, ...noDest } = Object.fromEntries(decide(url, 'approve').headers);
    expect((await app.fetch(new Request(url, { method: 'POST', headers: noDest, body: 'decision=approve' }))).status).toBe(403);
    expect(booked).toEqual([]);
    expect((await statusOf(app, url)).status).toBe('pending');
  });

  it('expires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { app, booked } = setup();
    const url = await staged(app);
    vi.setSystemTime(Date.now() + 61 * 60_000);
    expect((await statusOf(app, url)).status).toBe('expired');
    await app.fetch(decide(url, 'approve'));
    expect(booked).toEqual([]);
    expect(await (await app.fetch(new Request(url))).text()).toContain('This request has expired.');
  });

  it('runs as the person who approves, and keeps the request open if they are not allowed yet', async () => {
    const { app, membership } = setup({ signedIn: true });
    const url = await staged(app, 'cancel', {}, { cookie: 'user=member' });
    membership.active = false;
    await app.fetch(decide(url, 'approve', { cookie: 'user=member' }));
    expect(await statusOf(app, url)).toMatchObject({ status: 'pending', message: 'You are not allowed to do this. Sign in, then approve again.' });
    membership.active = true;
    await app.fetch(decide(url, 'approve', { cookie: 'user=member' }));
    expect(await statusOf(app, url)).toMatchObject({ status: 'done', message: 'Canceled.' });
  });

  it('records a failure without the values', async () => {
    const { app } = setup();
    const url = await staged(app, 'broken', {});
    await app.fetch(decide(url, 'approve'));
    expect(await statusOf(app, url)).toMatchObject({ status: 'failed', message: 'Something went wrong. Nothing was changed.' });
  });

  it('runs a request made without signing in as a visitor, never as whoever approves it', async () => {
    const seen: (string | null)[] = [];
    const whoami = defineAction({ name: 'whoami', title: 'Who am I', description: 'Notes who runs it.', risk: 'write', confirm: true, public: true, input: {}, run: (_i, ctx) => { seen.push((ctx as Context & { user: { id: string } | null }).user?.id ?? null); return { message: 'ok' }; } });
    const app = createApp({ origin: ORIGIN, actions: [whoami], plugins: [fakeSessions, approvals()] });
    const url = await staged(app, 'whoami', {});
    const page = await (await app.fetch(new Request(url, { headers: { cookie: 'user=bob' } }))).text();
    expect(page).toContain('never as your account');
    await app.fetch(decide(url, 'approve', { cookie: 'user=bob' }));
    expect(await statusOf(app, url)).toMatchObject({ status: 'done' });
    expect(seen).toEqual([null]);
    // Asked while signed in, it runs as that person.
    const mine = await staged(app, 'whoami', {}, { cookie: 'user=ada' });
    expect(await (await app.fetch(new Request(mine, { headers: { cookie: 'user=ada' } }))).text()).toContain('signed in as you');
    await app.fetch(decide(mine, 'approve', { cookie: 'user=ada' }));
    expect(seen).toEqual([null, 'ada']);
  });

  it('lets only the signed-in user who asked decide', async () => {
    const { app, booked } = setup({ signedIn: true });
    const url = await staged(app, 'book', { name: 'Ada', guests: 2, seating: 'inside' }, { cookie: 'user=ada' });
    const page = await (await app.fetch(new Request(url, { headers: { cookie: 'user=bob' } }))).text();
    expect(page).toContain('Sign in as the account that asked');
    expect(page).not.toContain('value="approve"');
    await app.fetch(decide(url, 'approve', { cookie: 'user=bob' }));
    await app.fetch(decide(url, 'decline', { cookie: 'user=bob' }));
    await app.fetch(decide(url, 'approve'));
    expect(booked).toEqual([]);
    await app.fetch(decide(url, 'approve', { cookie: 'user=ada' }));
    expect(booked).toHaveLength(1);
  });
});

describe('agents with a token', () => {
  const agent = (scopes: string[]) => ({ agent: { user: { id: 'ada' }, clientId: 'https://client.example/m.json', scopes, grantId: 'g1' } });

  it('stage for the person who granted the token, so only that person decides', async () => {
    const { app, booked } = setup({ signedIn: true });
    const res = await app.fetch(stage('book', { name: 'Ada', guests: 2, seating: 'inside' }), agent(['actions:write']));
    expect(res.status).toBe(202);
    const url = (await res.json()).approval.url as string;
    await app.fetch(decide(url, 'approve'));
    await app.fetch(decide(url, 'approve', { cookie: 'user=bob' }));
    expect(booked).toEqual([]);
    await app.fetch(decide(url, 'approve', { cookie: 'user=ada' }));
    expect(booked).toHaveLength(1);
  });

  it('need the write scope to stage a change', async () => {
    const { app } = setup({ signedIn: true });
    const res = await app.fetch(stage('book', { name: 'Ada', guests: 2, seating: 'inside' }), agent(['actions:read']));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toContain('actions:write');
  });

  it('never decide: not with a token in the request, nor as an agent identity, even with forged browser headers', async () => {
    const { app, booked } = setup({ signedIn: true });
    const url = await staged(app);
    expect((await app.fetch(decide(url, 'approve', { authorization: 'Bearer stolen-or-granted' }))).status).toBe(403);
    expect((await app.fetch(decide(url, 'approve'), agent(['actions:write']))).status).toBe(403);
    expect(booked).toEqual([]);
    expect((await statusOf(app, url)).status).toBe('pending');
  });

  it('do not get a token forwarded to the action when a person approves', async () => {
    const seen: (string | null)[] = [];
    const keyed = defineAction({
      name: 'keyed',
      title: 'Keyed',
      description: 'Records the Authorization header it receives.',
      risk: 'write',
      confirm: true,
      public: true,
      input: {},
      run: (_, ctx) => {
        seen.push(ctx.request.headers.get('authorization'));
        return { message: 'ok' };
      },
    });
    const app = createApp({ origin: ORIGIN, actions: [keyed], plugins: [approvals()] });
    const url = await staged(app, 'keyed', {});
    await app.fetch(decide(url, 'approve', { cookie: 'sid=person' }));
    expect(seen).toEqual([null]);
  });
});

describe('memoryApprovalStore', () => {
  it('forgets the values once decided, and lists requests without them', async () => {
    const store = memoryApprovalStore();
    const { app } = setup({ store });
    const url = await staged(app);
    await app.fetch(decide(url, 'decline'));
    const recent = await store.recent(10);
    expect(recent).toEqual([{ action: 'book', status: 'declined', createdAt: expect.any(Number), expiresAt: expect.any(Number), decidedAt: expect.any(Number) }]);
    const key = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.split('/').pop()!)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    expect((await store.get(key))?.input).toEqual({});
  });

  it('keeps at most maxEntries', async () => {
    const store = memoryApprovalStore({ maxEntries: 2 });
    const base = { action: 'a', input: {}, userId: null, status: 'pending' as const, createdAt: Date.now(), expiresAt: Date.now() + 1000, decidedAt: null, message: null };
    for (const key of ['k1', 'k2', 'k3']) await store.create({ ...base, key });
    expect(await store.get('k1')).toBeUndefined();
    expect(await store.get('k3')).toBeDefined();
  });

  it('rejects a bad expiry', () => {
    expect(() => approvals({ expiresInMinutes: 0 })).toThrow(/expiresInMinutes/);
    expect(() => approvals({ expiresInMinutes: 20_000 })).toThrow(/expiresInMinutes/);
  });
});

describe('state kept in memory', () => {
  it('names approvals and undo records without a store in the production warning', () => {
    const was = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      createApp({ origin: 'https://app.example', security: { rateLimit: false }, plugins: [approvals()] });
      expect(String(warn.mock.calls[0]?.[0])).toContain('- approvals: approvals({ store: approvalStore(db) })');
      expect(String(warn.mock.calls[0]?.[0])).toContain('- undo records for agent writes: approvals({ undoStore: undoStore(db) })');
    } finally {
      process.env.NODE_ENV = was;
      warn.mockRestore();
    }
  });
});
