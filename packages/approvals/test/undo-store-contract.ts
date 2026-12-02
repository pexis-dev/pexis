// What every UndoStore must do: run against the memory store here and every
// database in @pexis/data's conformance tests.
import { expect } from 'vitest';
import type { StoredWrite, UndoStore } from '../src/index.js';

export async function checkUndoStore(store: UndoStore): Promise<void> {
  const now = 1_800_000_000_000;
  const write = (id: string, over: Partial<StoredWrite> = {}): StoredWrite => ({
    id,
    userId: 'ada',
    clientId: 'https://client.example.com/m.json',
    action: 'book',
    actionTitle: 'Book',
    undoAction: 'cancel_booking',
    undoTitle: 'Cancel booking',
    undoInput: { reference: 'AST-1' },
    inputHash: 'h1',
    at: now,
    expiresAt: now + 3_600_000,
    status: 'pending',
    message: 'Booked. ünïcödé',
    outcome: null,
    decidedAt: null,
    ...over,
  });
  await store.create(write('a'.repeat(43)));
  await store.create(write('b'.repeat(43), { at: now + 1, inputHash: 'h2', undoInput: { reference: 'AST-2' } }));
  await store.create(write('c'.repeat(43), { userId: 'bob' }));
  await store.create(write('d'.repeat(43), { status: 'not-undoable', undoInput: null, inputHash: null, at: now + 2 }));
  expect(await store.get('a'.repeat(43))).toEqual(write('a'.repeat(43)));

  // A person's own, newest first, unexpired.
  expect((await store.mine('ada', now, 10)).map((w) => w.id[0])).toEqual(['d', 'b', 'a']);
  expect(await store.mine('ada', now + 3_600_000, 10)).toEqual([]);

  // One click wins.
  const raced = await Promise.all([1, 2].map(() => store.update('a'.repeat(43), 'pending', { status: 'running', decidedAt: now }, now)));
  expect(raced.filter(Boolean)).toHaveLength(1);
  // Stuck running for five minutes counts as pending again.
  expect(await store.update('a'.repeat(43), 'pending', { status: 'running', decidedAt: now + 1 }, now + 60_000)).toBe(false);
  expect(await store.update('a'.repeat(43), 'pending', { status: 'running', decidedAt: now + 300_000 }, now + 300_000)).toBe(true);
  expect(await store.update('a'.repeat(43), 'running', { status: 'undone', outcome: 'Undone.', clearInput: true }, now + 300_001)).toBe(true);
  expect(await store.get('a'.repeat(43))).toMatchObject({ status: 'undone', outcome: 'Undone.', undoInput: null });
  // Expired pending cannot start.
  expect(await store.update('b'.repeat(43), 'pending', { status: 'running', decidedAt: now }, now + 3_600_000)).toBe(false);

  // Undone from another path: only the matching person, action and input.
  await store.markUndone('ada', 'cancel_booking', 'h2', now + 10);
  expect(await store.get('b'.repeat(43))).toMatchObject({ status: 'undone', undoInput: null });
  expect(await store.get('c'.repeat(43))).toMatchObject({ status: 'pending' });

  await store.forget('bob');
  expect(await store.get('c'.repeat(43))).toBeUndefined();
  expect(await store.get('d'.repeat(43))).toBeDefined();
}
