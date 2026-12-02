// What every OAuthStore must do, run against the memory store here and every
// database in @pexis/data's conformance tests.
import { expect } from 'vitest';
import type { OAuthGrant, OAuthStore, StoredSecret } from '../src/server/store.js';

export async function checkOAuthStore(store: OAuthStore): Promise<void> {
  const now = 1_800_000_000_000;
  const grant = (id: string, userId = 'u1', createdAt = now): OAuthGrant => ({
    id,
    userId,
    clientId: 'https://client.example/meta.json',
    clientName: 'Client',
    redirectHost: '127.0.0.1',
    scopes: ['actions:read'],
    createdAt,
    expiresAt: createdAt + 86_400_000,
    lastUsedAt: null,
    revokedAt: null,
  });
  const secret = (hash: string, grantId: string, kind: StoredSecret['kind'], ttl = 60_000): StoredSecret => ({
    hash,
    grantId,
    kind,
    expiresAt: now + ttl,
    usedAt: null,
    ...(kind === 'code' ? { details: { redirectUri: 'http://127.0.0.1:8123/cb', codeChallenge: 'c'.repeat(43), resource: 'https://site.example/pexis/mcp' } } : {}),
  });

  await store.createGrant(grant('g1'), secret('code1', 'g1', 'code'));
  expect(await store.getGrant('g1')).toMatchObject({ id: 'g1', userId: 'u1', scopes: ['actions:read'], revokedAt: null });

  // A code works once; the second use is recognized as reuse, naming the grant.
  const first = await store.use('code1', 'code', now);
  expect(first).toMatchObject({ ok: true, secret: { grantId: 'g1', details: { resource: 'https://site.example/pexis/mcp' } } });
  expect(await store.use('code1', 'code', now + 1)).toEqual({ ok: false, reason: 'reused', grantId: 'g1' });
  expect(await store.use('code1', 'refresh', now)).toEqual({ ok: false, reason: 'unknown' });
  expect(await store.use('nope', 'code', now)).toEqual({ ok: false, reason: 'unknown' });

  // Two servers using one refresh token at once: exactly one wins.
  await store.issue([secret('access1', 'g1', 'access', 900_000), secret('refresh1', 'g1', 'refresh', 86_400_000)]);
  const raced = await Promise.all([store.use('refresh1', 'refresh', now), store.use('refresh1', 'refresh', now)]);
  expect(raced.filter((r) => r.ok)).toHaveLength(1);
  expect(raced.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'reused', grantId: 'g1' }]);

  // Expired secrets are refused, not reported as reused.
  await store.issue([secret('refresh-old', 'g1', 'refresh', -1)]);
  expect(await store.use('refresh-old', 'refresh', now)).toEqual({ ok: false, reason: 'expired' });

  // A burned code cannot be used afterwards.
  await store.createGrant(grant('g2'), secret('code2', 'g2', 'code'));
  await store.burn('code2', now);
  expect(await store.use('code2', 'code', now)).toMatchObject({ ok: false, reason: 'reused' });

  expect(await store.lookup('refresh1')).toMatchObject({ grantId: 'g1', kind: 'refresh' });
  expect(await store.lookup('nope')).toBeUndefined();

  // Access tokens until they expire.
  expect(await store.access('access1', now)).toMatchObject({ grantId: 'g1', kind: 'access' });
  expect(await store.access('access1', now + 900_000)).toBeUndefined();
  expect(await store.access('refresh1', now)).toBeUndefined();

  // Grants per person, newest first; revoking deletes tokens but keeps codes.
  await store.createGrant(grant('g3', 'u2', now + 10), secret('code3', 'g3', 'code'));
  expect((await store.grantsOf('u1', now)).map((g) => g.id)).toEqual(['g1', 'g2']);
  await store.touch('g1', now + 5);
  expect((await store.getGrant('g1'))?.lastUsedAt).toBe(now + 5);
  await store.touch('g1', now + 6);
  expect((await store.getGrant('g1'))?.lastUsedAt).toBe(now + 5);
  await store.revoke('g1', now + 20);
  expect(await store.access('access1', now)).toBeUndefined();
  expect((await store.getGrant('g1'))?.revokedAt).toBe(now + 20);
  expect((await store.grantsOf('u1', now + 21)).map((g) => g.id)).toEqual(['g2']);
  expect(await store.use('code1', 'code', now + 22)).toEqual({ ok: false, reason: 'reused', grantId: 'g1' });
  expect((await store.recent(10, now + 21)).map((g) => g.id)).toEqual(['g3', 'g2']);
}
