// The person undoing what an agent did: the page, the undo route and every
// refusal, end to end through the core's recording.
import { createApp, defineAction, definePlugin, field, invalid, type AgentIdentity, type Context } from '@pexis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ACTIVITY_PATH, approvals, memoryUndoStore, UNDO_PATH } from '../src/index.js';

const ORIGIN = 'https://shop.example';
const agent: AgentIdentity = { user: { id: 'ada' }, clientId: 'https://client.example.com/meta.json', scopes: ['actions:write'], grantId: 'g1' };

/** Stands in for @pexis/sessions: the cookie "user=<id>" signs that user in. */
const fakeSessions = definePlugin({
  name: 'sessions',
  setup(api) {
    api.use(async (ctx, next) => {
      if (!ctx.agent) {
        const id = /user=(\w+)/.exec(ctx.request.headers.get('cookie') ?? '')?.[1];
        (ctx as Context & { user: { id: string } | null }).user = id ? { id } : null;
      } else {
        (ctx as Context & { user: { id: string } | null }).user = { id: ctx.agent.user.id };
      }
      return next();
    });
  },
});

function setup(cancelBehaviour: (reference: string) => 'ok' | 'forbidden' | 'invalid' | 'crash' = () => 'ok') {
  const canceled: string[] = [];
  const cancel = defineAction({
    name: 'cancel_booking',
    title: 'Cancel booking',
    description: 'Cancels a booking.',
    risk: 'write',
    permission: (ctx) => Boolean((ctx as Context & { user: unknown }).user),
    input: { reference: field.text({ label: 'Reference', max: 20 }) },
    run: ({ reference }) => {
      const how = cancelBehaviour(reference);
      if (how === 'invalid') return invalid({ reference: 'Already gone.' });
      if (how === 'crash') throw new Error('boom');
      canceled.push(reference);
      return { message: 'Canceled.' };
    },
  });
  let n = 0;
  const book = defineAction({
    name: 'book',
    title: 'Book a table',
    description: 'Books a table.',
    risk: 'write',
    permission: (ctx) => Boolean((ctx as Context & { user: unknown }).user),
    input: { name: field.text({ label: 'Name', max: 40 }) },
    run: ({ name }) => ({ message: `Booked for ${name}. <script>alert(1)</script>`, data: { reference: `AST-${++n}` } }),
    undo: { action: cancel, input: (_i, r) => ({ reference: (r.data as { reference: string }).reference }), hours: 1 },
  });
  const store = memoryUndoStore();
  const app = createApp({ origin: ORIGIN, actions: [cancel, book], plugins: [fakeSessions, approvals({ undoStore: store })] });
  const asAgent = (name: string, body: unknown) =>
    app.fetch(new Request(`${ORIGIN}/actions/${name}`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) }), { agent });
  const page = (cookie?: string) => app.fetch(new Request(`${ORIGIN}${ACTIVITY_PATH}`, { headers: cookie ? { cookie } : {} }));
  const press = (id: string, extra: Record<string, string> = {}) =>
    app.fetch(
      new Request(`${ORIGIN}${UNDO_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', cookie: 'user=ada', ...extra },
        body: new URLSearchParams({ id }),
      }),
    );
  const idOn = async (cookie = 'user=ada') => /name="id" value="([^"]+)"/.exec(await (await page(cookie)).text())?.[1];
  return { app, canceled, store, asAgent, page, press, idOn };
}

afterEach(() => vi.useRealTimers());

describe('what your apps did', () => {
  it('shows the person their apps’ changes, what reversing will send, and nothing to anyone else', async () => {
    const t = setup();
    await t.asAgent('book', { name: 'Ada' });
    const res = await t.page('user=ada');
    const html = await res.text();
    expect(html).toContain('<h2 id="app-client-example-com">client.example.com</h2>');
    expect(html).toContain('<strong>Book a table</strong>');
    // The app's message is untrusted and escaped.
    expect(html).toContain('Booked for Ada. &lt;script&gt;');
    expect(html).toMatch(/<dt>reference<\/dt><dd>AST-1<\/dd>/);
    expect(html).toContain('<button type="submit">Cancel booking</button>');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await (await t.page('user=bob')).text()).toContain('No recent changes by apps.');
    expect(await (await t.page()).text()).toContain('Sign in to see');
    expect((await t.app.fetch(new Request(`${ORIGIN}${ACTIVITY_PATH}`), { agent })).status).toBe(403);
  });

  it('lists a change that cannot be reversed too, so no write by an app goes unseen', async () => {
    const note = defineAction({ name: 'leave_note', title: 'Leave a note', description: 'Leaves a note.', risk: 'write', permission: (ctx) => Boolean((ctx as Context & { user: unknown }).user), input: { text: field.text({ label: 'Text', max: 40 }) }, run: () => ({ message: 'Noted.' }) });
    const app = createApp({ origin: ORIGIN, actions: [note], plugins: [fakeSessions, approvals({ undoStore: memoryUndoStore() })] });
    await app.fetch(new Request(`${ORIGIN}/actions/leave_note`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: '{"text":"hi"}' }), { agent });
    const html = await (await app.fetch(new Request(`${ORIGIN}${ACTIVITY_PATH}`, { headers: { cookie: 'user=ada' } }))).text();
    expect(html).toContain('<strong>Leave a note</strong>');
    expect(html).toContain('This change cannot be reversed here.');
    expect(html).not.toContain('<button type="submit">');
  });

  it('does not list what the person did themselves', async () => {
    const t = setup();
    await t.app.fetch(new Request(`${ORIGIN}/actions/book`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', origin: ORIGIN, cookie: 'user=ada' }, body: '{"name":"Ada"}' }));
    expect(await (await t.page('user=ada')).text()).toContain('No recent changes by apps.');
  });
});

describe('reversing a change', () => {
  it('runs the undo action as the person, once', async () => {
    const t = setup();
    await t.asAgent('book', { name: 'Ada' });
    const id = (await t.idOn())!;
    const res = await t.press(id);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`${ACTIVITY_PATH}?done=1`);
    expect(t.canceled).toEqual(['AST-1']);
    expect(await (await t.page('user=ada')).text()).toContain('Reversed: Cancel booking done.');
    await t.press(id);
    expect(t.canceled).toEqual(['AST-1']);
  });

  it('is refused to agents, tokens, other people, and anything that is not a browser on the page', async () => {
    const t = setup();
    await t.asAgent('book', { name: 'Ada' });
    const id = (await t.idOn())!;
    expect((await t.press(id, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await t.press(id, { 'sec-fetch-mode': 'cors' })).status).toBe(403);
    expect((await t.press(id, { 'sec-fetch-dest': 'iframe' })).status).toBe(403);
    expect((await t.press(id, { authorization: 'Bearer x' })).status).toBe(403);
    expect((await t.press(id, { cookie: 'user=bob' })).status).toBe(404);
    expect((await t.press(id, { cookie: '' })).status).toBe(403);
    expect((await t.press('not-an-id')).status).toBe(404);
    const asAgent = await t.app.fetch(
      new Request(`${ORIGIN}${UNDO_PATH}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }, body: new URLSearchParams({ id }) }),
      { agent },
    );
    expect(asAgent.status).toBe(403);
    expect(t.canceled).toEqual([]);
  });

  it('marks a change reversed when the agent already undid it, so nothing runs twice', async () => {
    const t = setup();
    await t.asAgent('book', { name: 'Ada' });
    const id = (await t.idOn())!;
    await t.asAgent('cancel_booking', { reference: 'AST-1' });
    expect(t.canceled).toEqual(['AST-1']);
    expect(await (await t.page('user=ada')).text()).toContain('Reversed');
    await t.press(id);
    expect(t.canceled).toEqual(['AST-1']);
  });

  it('keeps the change open when the person may not do it right now, or the outcome is unknown', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const crash = setup(() => 'crash');
    await crash.asAgent('book', { name: 'Ada' });
    const id = (await crash.idOn())!;
    expect((await crash.press(id)).headers.get('location')).toBe(`${ACTIVITY_PATH}?done=0`);
    const html = await (await crash.page('user=ada')).text();
    expect(html).toContain('may or may not have been reversed');
    expect(html).toContain('<button type="submit">Cancel booking</button>');
    vi.restoreAllMocks();
  });

  it('closes the change when the values are no longer accepted', async () => {
    const t = setup(() => 'invalid');
    await t.asAgent('book', { name: 'Ada' });
    await t.press((await t.idOn())!);
    const html = await (await t.page('user=ada')).text();
    expect(html).toContain('can no longer be reversed');
    expect(html).not.toContain('<button type="submit">Cancel booking</button>');
  });

  it('expires', async () => {
    const t = setup();
    await t.asAgent('book', { name: 'Ada' });
    const id = (await t.idOn())!;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 61 * 60_000);
    expect(await (await t.page('user=ada')).text()).toContain('No recent changes by apps.');
    await t.press(id);
    expect(t.canceled).toEqual([]);
  });
});

describe('memoryUndoStore', () => {
  it('meets the store contract', async () => {
    const { checkUndoStore } = await import('./undo-store-contract.js');
    await checkUndoStore(memoryUndoStore());
  });
});
