// What every WebhookStore must do: run against the memory store here and every
// database in @pexis/data's conformance tests.
import { expect } from 'vitest';
import type { WebhookStore } from '../src/index.js';

export async function checkWebhookStore(store: WebhookStore): Promise<void> {
  const now = 1_800_000_000_000;
  const later = now + 60_000;
  expect(await store.claim('stripe:evt_1', later, now)).toBe(true);
  // Seen: refused until its time has passed.
  expect(await store.claim('stripe:evt_1', later, now + 1)).toBe(false);
  expect(await store.claim('github:evt_1', later, now)).toBe(true);
  expect(await store.claim('stripe:evt_1', later + 60_000, later)).toBe(true);

  // Given back after a failure, so the retry runs.
  expect(await store.claim('stripe:evt_2', later, now)).toBe(true);
  await store.release('stripe:evt_2');
  expect(await store.claim('stripe:evt_2', later, now)).toBe(true);
  await store.release('stripe:never');

  // Several servers at once: one wins.
  const together = await Promise.all(Array.from({ length: 6 }, () => store.claim('stripe:evt_3', later, now)));
  expect(together.filter(Boolean)).toHaveLength(1);
  const expired = await Promise.all(Array.from({ length: 6 }, () => store.claim('stripe:evt_3', later + 120_000, later + 1)));
  expect(expired.filter(Boolean)).toHaveLength(1);
}
