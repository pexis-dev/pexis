// What every JobStore must do: run against the memory store here and every
// database in @pexis/data's conformance tests.
import { expect } from 'vitest';
import type { JobStore, StoredJob } from '../src/index.js';

export async function checkJobStore(store: JobStore): Promise<void> {
  const now = 1_800_000_000_000;
  const job = (id: string, over: Partial<StoredJob> = {}): StoredJob => ({
    id,
    name: 'send_receipt',
    input: { booking: 'AST-1', note: 'ünïcödé' },
    user: { id: 'ada', name: 'Ada' },
    key: null,
    status: 'pending',
    attempts: 0,
    runAt: now,
    lockedUntil: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    ...over,
  });
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  expect(await store.add(job(id(1)))).toBe(true);
  expect(await store.get(id(1))).toEqual(job(id(1)));
  expect(await store.get(id(99))).toBeUndefined();

  // A key is kept once per job name; other names and no key are unaffected.
  expect(await store.add(job(id(2), { key: 'AST-2', runAt: now + 1 }))).toBe(true);
  expect(await store.add(job(id(3), { key: 'AST-2' }))).toBe(false);
  expect(await store.get(id(3))).toBeUndefined();
  expect(await store.add(job(id(4), { name: 'other', key: 'AST-2', runAt: now + 2 }))).toBe(true);
  expect(await store.add(job(id(5), { runAt: now + 500_000 }))).toBe(true);

  // Claims due jobs with the given names, oldest due first, up to the limit.
  const leases = { send_receipt: 90_000 };
  const first = await store.claim(now, leases, 1);
  expect(first.map((j) => j.id)).toEqual([id(1)]);
  expect(first[0]).toMatchObject({ status: 'running', attempts: 1, lockedUntil: now + 90_000, updatedAt: now });
  const rest = await store.claim(now + 10, leases, 10);
  // Job 4 has a name not asked for, and job 5 is not due yet.
  expect(rest.map((j) => j.id)).toEqual([id(2)]);
  expect(await store.claim(now + 10, leases, 10)).toEqual([]);

  // Settling needs the attempt that is running.
  expect(await store.settle(id(1), 2, { status: 'done' }, now + 20)).toBe(false);
  expect(await store.settle(id(1), 1, { status: 'pending', runAt: now + 30_000, error: 'Error: try later' }, now + 20)).toBe(true);
  expect(await store.get(id(1))).toMatchObject({ status: 'pending', attempts: 1, runAt: now + 30_000, lockedUntil: null, error: 'Error: try later', input: { booking: 'AST-1', note: 'ünïcödé' } });
  expect(await store.settle(id(1), 1, { status: 'done' }, now + 21)).toBe(false);

  // Done and failed jobs forget their input and person.
  expect(await store.settle(id(2), 1, { status: 'done' }, now + 30)).toBe(true);
  expect(await store.get(id(2))).toMatchObject({ status: 'done', input: {}, user: null, key: 'AST-2' });
  // The key still stops a repeat once the job is done.
  expect(await store.add(job(id(6), { key: 'AST-2' }))).toBe(false);

  // A lease that ran out lets the job be claimed again, as a new attempt;
  // the server that lost it can no longer settle it.
  const retried = await store.claim(now + 30_000, leases, 10);
  expect(retried.map((j) => j.id)).toEqual([id(1)]);
  expect(retried[0]!.attempts).toBe(2);
  const reclaimed = await store.claim(now + 30_000 + 90_000, leases, 10);
  expect(reclaimed.map((j) => [j.id, j.attempts])).toEqual([[id(1), 3]]);
  expect(await store.settle(id(1), 2, { status: 'done' }, now + 130_000)).toBe(false);
  expect(await store.settle(id(1), 3, { status: 'failed', error: 'Error: gave up' }, now + 130_000)).toBe(true);
  expect(await store.get(id(1))).toMatchObject({ status: 'failed', input: {}, user: null, error: 'Error: gave up', attempts: 3 });

  // Several servers asking at once: each job is claimed once.
  for (let n = 10; n < 20; n++) await store.add(job(id(n), { runAt: now + 200_000 }));
  const together = await Promise.all(Array.from({ length: 4 }, () => store.claim(now + 200_000, leases, 10)));
  const ids = together.flat().map((j) => j.id);
  // Callers that lost every race come back empty; asking again gets the rest.
  for (let more = await store.claim(now + 200_000, leases, 10); more.length > 0; more = await store.claim(now + 200_000, leases, 10)) ids.push(...more.map((j) => j.id));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual([...Array.from({ length: 10 }, (_, n) => id(10 + n))]);

  // Schedules: the first call starts the clock; then one caller wins each run.
  expect(await store.schedule('nightly', now, 60_000)).toBe(false);
  expect(await store.schedule('nightly', now + 59_999, 60_000)).toBe(false);
  const runs = await Promise.all(Array.from({ length: 4 }, () => store.schedule('nightly', now + 60_000, 60_000)));
  expect(runs.filter(Boolean)).toHaveLength(1);
  expect(await store.schedule('nightly', now + 60_001, 60_000)).toBe(false);
  expect(await store.schedule('nightly', now + 120_000, 60_000)).toBe(true);

  const summary = await store.summary(10);
  expect(summary.counts.failed).toBe(1);
  expect(summary.counts.done).toBe(1);
  expect(summary.failures).toEqual([{ id: id(1), name: 'send_receipt', attempts: 3, error: 'Error: gave up', updatedAt: now + 130_000 }]);
}
