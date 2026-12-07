// Password accounts in the database: auth({ passwords: { store: accountStore(db) } }).
import { describe, expect, it } from 'vitest';
import { accountStore } from '../src/index.js';
import { sqlite } from '../src/node.js';

const account = (id: string, email: string) => ({ id, email, emailVerified: false, passwordHash: 'scrypt$32768$8$1$00$00', createdAt: 1 });

describe('accountStore', () => {
  it('keeps accounts, one per email, and updates without losing other fields', async () => {
    const store = accountStore(sqlite({ file: ':memory:' }));
    expect(await store.create(account('a', 'ada@example.com'))).toMatchObject({ id: 'a' });
    expect(await store.create(account('b', 'ada@example.com'))).toBeNull();
    expect(await store.byEmail('ada@example.com')).toMatchObject({ id: 'a', emailVerified: false });
    await store.update('a', { emailVerified: true });
    await store.update('a', { twoFactor: { secret: 'v1.x.y', lastUsedStep: 5, recoveryCodes: ['h'], enabledAt: 2 } });
    expect(await store.get('a')).toMatchObject({ emailVerified: true, twoFactor: { lastUsedStep: 5 } });
    await store.update('a', { twoFactor: null });
    expect((await store.get('a'))!.twoFactor).toBeNull();
    expect(await store.get('missing')).toBeUndefined();
  });

  it('uses a reset token once, and never after it expires', async () => {
    const store = accountStore(sqlite({ file: ':memory:' }));
    await store.saveResetToken('t1', 'a', Date.now() + 60_000);
    await store.saveResetToken('t2', 'a', Date.now() - 1);
    expect(await store.useResetToken('t1', Date.now())).toBe('a');
    expect(await store.useResetToken('t1', Date.now())).toBeUndefined();
    expect(await store.useResetToken('t2', Date.now())).toBeUndefined();
  });

  it('updates only an unchanged account, so of two requests with one code exactly one wins', async () => {
    const store = accountStore(sqlite({ file: ':memory:' }));
    await store.create({ ...account('a', 'ada@example.com'), twoFactor: { secret: 'v1.x.y', lastUsedStep: 5, recoveryCodes: ['h1', 'h2'], enabledAt: 2 } });
    const read = (await store.get('a'))!;
    const results = await Promise.all([
      store.updateIfUnchanged('a', read, { twoFactor: { ...read.twoFactor!, recoveryCodes: ['h2'] } }),
      store.updateIfUnchanged('a', read, { twoFactor: { ...read.twoFactor!, recoveryCodes: ['h2'] } }),
    ]);
    expect(results.sort()).toEqual([false, true]);
    // A copy with its keys in another order still counts as the same account.
    const now = (await store.get('a'))!;
    const reordered = Object.fromEntries(Object.entries(now).reverse()) as typeof now;
    expect(await store.updateIfUnchanged('a', reordered, { emailVerified: true })).toBe(true);
    expect(await store.updateIfUnchanged('a', now, { name: 'stale' })).toBe(false);
    expect(await store.get('a')).toMatchObject({ emailVerified: true, twoFactor: { recoveryCodes: ['h2'] } });
    expect(await store.updateIfUnchanged('missing', now, { name: 'x' })).toBe(false);
  });

  it("deletes all of one account's reset tokens", async () => {
    const store = accountStore(sqlite({ file: ':memory:' }));
    await store.saveResetToken('t1', 'a', Date.now() + 60_000);
    await store.saveResetToken('s.t2', 'a', Date.now() + 60_000);
    await store.saveResetToken('t3', 'b', Date.now() + 60_000);
    await store.deleteResetTokens('a');
    expect(await store.useResetToken('t1', Date.now())).toBeUndefined();
    expect(await store.useResetToken('s.t2', Date.now())).toBeUndefined();
    expect(await store.useResetToken('t3', Date.now())).toBe('b');
  });
});
