// Undo declarations and the recording of agent writes. The page and the undo
// itself are @pexis/approvals' job; this checks what the core promises.
import { describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { defineAction, invalid } from '../src/registry.js';
import { field } from '../src/schema.js';
import type { AgentIdentity, AgentWrite, AgentWriteRecorder } from '../src/types.js';

const origin = 'https://example.com';
const agent: AgentIdentity = { user: { id: 'u1' }, clientId: 'https://client.example/m.json', scopes: ['actions:write'], grantId: 'g1' };

const cancel = defineAction({
  name: 'cancel_booking',
  title: 'Cancel booking',
  description: 'Cancels a booking.',
  risk: 'write',
  public: true,
  input: { reference: field.text({ label: 'Reference', max: 20 }) },
  run: () => ({ message: 'Canceled.' }),
});

function book(input: (i: { name: string }, r: { data?: unknown }) => Record<string, unknown> | null = (_i, r) => ({ reference: (r.data as { reference: string }).reference })) {
  return defineAction({
    name: 'book',
    title: 'Book',
    description: 'Books a table.',
    risk: 'write',
    public: true,
    input: { name: field.text({ label: 'Name', max: 40 }) },
    run: ({ name }) => (name === 'taken' ? invalid({ name: 'Taken.' }) : { message: `Booked for ${name}.`, data: { reference: 'AST-1' } }),
    undo: { action: cancel, input, hours: 2 },
  });
}

function setup(action = book()) {
  const writes: AgentWrite[] = [];
  const undone: unknown[] = [];
  const recorder: AgentWriteRecorder = { record: (w) => void writes.push(w), undone: (m) => void undone.push(m) };
  const plugin = definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites(recorder) });
  const app = createApp({ origin, actions: [cancel, action], plugins: [plugin] });
  const post = (name: string, body: unknown, who?: AgentIdentity) =>
    app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), who ? { agent: who } : {});
  return { app, writes, undone, post };
}

describe('declaring an undo', () => {
  it('only on writes, with a plain write as the undo and a sensible window', () => {
    const base = { title: 'X', description: 'X.', public: true as const, input: {}, run: () => ({ message: 'ok' }) };
    expect(() => defineAction({ ...base, name: 'r', risk: 'read', undo: { action: cancel, input: () => null } })).toThrow('only write actions');
    expect(() => defineAction({ ...base, name: 'w', risk: 'write', undo: { action: cancel, input: () => null, hours: 200 } })).toThrow('1 to 168');
    const approval = defineAction({ ...base, name: 'a', risk: 'write', confirm: true });
    expect(() => defineAction({ ...base, name: 'w', risk: 'write', undo: { action: approval, input: () => null } })).toThrow('cannot need approval');
    const people = defineAction({ ...base, name: 'p', risk: 'write', agents: false });
    expect(() => defineAction({ ...base, name: 'w', risk: 'write', undo: { action: people, input: () => null } })).toThrow('people-only');
    const reader = defineAction({ ...base, name: 'rd', risk: 'read' });
    expect(() => defineAction({ ...base, name: 'w', risk: 'write', undo: { action: reader, input: () => null } })).toThrow('must have risk "write"');
    const chained = defineAction({ ...base, name: 'c', risk: 'write', undo: { action: cancel, input: () => null } });
    expect(() => defineAction({ ...base, name: 'w', risk: 'write', undo: { action: chained, input: () => null } })).toThrow('of its own');
  });

  it('needs the undo action registered, and something to record', () => {
    const plugin = definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites({ record: () => {}, undone: () => {} }) });
    expect(() => createApp({ origin, actions: [book()], plugins: [plugin] })).toThrow('not an action of this app');
    expect(() => createApp({ origin, actions: [cancel, book()] })).toThrow('nothing records agent writes');
  });

  it('allows one recorder per app', () => {
    const plugin = (name: string) => definePlugin({ name, setup: (api) => api.recordAgentWrites({ record: () => {}, undone: () => {} }) });
    expect(() => createApp({ origin, actions: [], plugins: [plugin('one'), plugin('two')] })).toThrow('already installed');
  });
});

describe('recording agent writes', () => {
  it('records a done write made with an agent identity, with the undo built from the result', async () => {
    const { writes, post } = setup();
    expect((await post('book', { name: 'Ada' }, agent)).status).toBe(200);
    expect(writes).toEqual([
      {
        action: 'book',
        actionTitle: 'Book',
        undoAction: 'cancel_booking',
        undoTitle: 'Cancel booking',
        undoInput: { reference: 'AST-1' },
        userId: 'u1',
        clientId: agent.clientId,
        grantId: 'g1',
        at: expect.any(Number),
        expiresAt: expect.any(Number),
        message: 'Booked for Ada.',
      },
    ]);
    expect(writes[0]!.expiresAt - writes[0]!.at).toBe(2 * 3_600_000);
  });

  it('does not record people, refused calls, or writes that changed nothing', async () => {
    const { writes, post } = setup();
    await post('book', { name: 'Ada' });
    await post('book', { name: 'taken' }, agent);
    expect(writes).toEqual([]);
    const noop = setup(book(() => null));
    await noop.post('book', { name: 'Ada' }, agent);
    expect(noop.writes).toEqual([]);
  });

  it('still records a write whose undo cannot be built, as not undoable, and the write succeeds', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const input of [
      () => {
        throw new Error('bug');
      },
      () => ({ reference: 'x'.repeat(30) }), // over the field's max
      () => ({ reference: 'AST-1', extra: 'not a field' }),
      () => ({ reference: 'y'.repeat(20), padding: 'z'.repeat(2000) }),
    ]) {
      const { writes, post } = setup(book(input));
      expect((await post('book', { name: 'Ada' }, agent)).status).toBe(200);
      expect(writes).toHaveLength(1);
      expect(writes[0]!.undoInput).toBeNull();
    }
    vi.restoreAllMocks();
  });

  it('records an agent write that declares no undo, as not undoable, but not reads', async () => {
    const note = defineAction({ name: 'leave_note', title: 'Leave a note', description: 'Leaves a note.', risk: 'write', public: true, input: { text: field.text({ label: 'Text', max: 40 }) }, run: () => ({ message: 'Noted.' }) });
    const look = defineAction({ name: 'look', title: 'Look', description: 'Looks.', risk: 'read', public: true, input: {}, run: () => ({ message: 'Seen.' }) });
    const writes: AgentWrite[] = [];
    const plugin = definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites({ record: (w) => void writes.push(w), undone: () => {} }) });
    const app = createApp({ origin, actions: [note, look], plugins: [plugin] });
    const post = (name: string, body: unknown) => app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }), { agent });
    expect((await post('leave_note', { text: 'hi' })).status).toBe(200);
    expect((await app.fetch(new Request(`${origin}/actions/look`, { headers: { accept: 'application/json' } }), { agent })).status).toBe(200);
    expect(writes).toEqual([{ action: 'leave_note', actionTitle: 'Leave a note', undoAction: null, undoTitle: null, undoInput: null, userId: 'u1', clientId: agent.clientId, grantId: 'g1', at: expect.any(Number), expiresAt: expect.any(Number), message: 'Noted.' }]);
    expect(writes[0]!.expiresAt - writes[0]!.at).toBe(24 * 3_600_000);
  });

  it('keeps the undo of an undoable write called by a write that has none', async () => {
    const writes: AgentWrite[] = [];
    const inner = book();
    const outer = defineAction({
      name: 'book_plain',
      title: 'Book plainly',
      description: 'Books, with no undo of its own.',
      risk: 'write',
      public: true,
      input: {},
      async run(_, ctx) {
        await ctx.call(inner, { name: 'Ada' });
        return { message: 'Done.' };
      },
    });
    const plugin = definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites({ record: (w) => void writes.push(w), undone: () => {} }) });
    const app = createApp({ origin, actions: [cancel, inner, outer], plugins: [plugin] });
    await app.fetch(new Request(`${origin}/actions/book_plain`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{}' }), { agent });
    expect(writes.map((w) => [w.action, w.undoAction])).toEqual([
      ['book', 'cancel_booking'],
      ['book_plain', null],
    ]);
  });

  it('lets the outermost undoable write own the record when it calls another', async () => {
    const writes: AgentWrite[] = [];
    const inner = book();
    const outer = defineAction({
      name: 'book_two',
      title: 'Book two',
      description: 'Books twice.',
      risk: 'write',
      public: true,
      input: {},
      async run(_, ctx) {
        await ctx.call(inner, { name: 'Ada' });
        return { message: 'Booked two.', data: { reference: 'AST-2' } };
      },
      undo: { action: cancel, input: (_i, r) => ({ reference: (r.data as { reference: string }).reference }) },
    });
    const plugin = definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites({ record: (w) => void writes.push(w), undone: () => {} }) });
    const app = createApp({ origin, actions: [cancel, inner, outer], plugins: [plugin] });
    await app.fetch(new Request(`${origin}/actions/book_two`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{}' }), { agent });
    expect(writes.map((w) => w.action)).toEqual(['book_two']);
  });

  it('tells the recorder when an undo action succeeds, from any path', async () => {
    const { undone, post } = setup();
    await post('cancel_booking', { reference: 'AST-1' }, agent);
    expect(undone).toEqual([{ userId: 'u1', undoAction: 'cancel_booking', undoInput: { reference: 'AST-1' } }]);
  });

  it('never fails the write when the recorder fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const plugin = definePlugin({
      name: 'recorder',
      setup: (api) =>
        api.recordAgentWrites({
          record: () => {
            throw new Error('db down');
          },
          undone: () => {},
        }),
    });
    const app = createApp({ origin, actions: [cancel, book()], plugins: [plugin] });
    const res = await app.fetch(new Request(`${origin}/actions/book`, { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: '{"name":"Ada"}' }), { agent });
    expect(res.status).toBe(200);
    vi.restoreAllMocks();
  });
});
