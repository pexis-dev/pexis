import { createApp, definePage, memoryRateStore, type RateLimitStore } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { admin } from '../src/admin.js';

const origin = 'https://example.com';
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home page.' }, render: () => <p>Home</p> });

describe('admin sign-in lockout', () => {
  const password = 'correct-horse-battery';
  const app = createApp({ origin, pages: [home], plugins: [admin({ password })] });
  const signIn = (pass: string | null, clientAddress: string) =>
    app.fetch(new Request(`${origin}/pexis/admin`, { headers: pass === null ? {} : { authorization: `Basic ${btoa(`a:${pass}`)}` } }), { clientAddress });

  it('locks an address out after ten wrong passwords, even for the right one', async () => {
    // The browser's first request carries no password and does not count.
    for (let i = 0; i < 5; i++) expect((await signIn(null, '203.0.113.9')).status).toBe(401);
    for (let i = 0; i < 10; i++) expect((await signIn(`guess-${i}`, '203.0.113.9')).status).toBe(401);
    const locked = await signIn(password, '203.0.113.9');
    expect(locked.status).toBe(429);
    expect(locked.headers.get('retry-after')).toBeTruthy();
    // The owner, from another address, still gets in.
    expect((await signIn(password, '198.51.100.20')).status).toBe(200);
  });
});

describe('admin sign-in with counts in a database', () => {
  const password = 'correct-horse-battery';
  // Answers a moment later, as a database does, so requests overlap.
  const slowStore = (): RateLimitStore => {
    const store = memoryRateStore();
    const wait = () => new Promise((done) => setTimeout(done, 5));
    return { hit: async (key, windowMs) => (await wait(), store.hit(key, windowMs)), get: async (key) => (await wait(), store.get(key)) };
  };
  const site = (store: RateLimitStore) => {
    // A new app for each request, as on a host that starts servers often.
    return async (pass: string | null, clientAddress = '203.0.113.9') =>
      (
        await createApp({ origin, pages: [home], security: { rateLimit: { store } }, plugins: [admin({ password })] }).fetch(
          new Request(`${origin}/pexis/admin`, { headers: pass === null ? {} : { authorization: `Basic ${btoa(`a:${pass}`)}` } }),
          { clientAddress },
        )
      ).status;
  };

  it('answers no more guesses than the limit when they are all sent at once, the right one included', async () => {
    const signIn = site(slowStore());
    const statuses = await Promise.all(Array.from({ length: 30 }, (_, i) => signIn(i === 29 ? password : `guess-${i}`)));
    expect(statuses.filter((s) => s === 401)).toHaveLength(10);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20);
  });

  it('lets the owner open any number of pages, and still counts wrong passwords from their address', async () => {
    const signIn = site(slowStore());
    expect(await signIn(null)).toBe(401);
    for (let i = 0; i < 25; i++) expect(await signIn(password)).toBe(200);
    expect(await Promise.all(Array.from({ length: 25 }, () => signIn(password)))).toEqual(Array.from({ length: 25 }, () => 200));
    // The first right one counted, so nine wrong ones are left.
    const wrong: number[] = [];
    for (let i = 0; i < 11; i++) wrong.push(await signIn(`guess-${i}`));
    expect(wrong.filter((s) => s === 401)).toHaveLength(9);
    expect(await signIn(password)).toBe(429);
    expect(await signIn(password, '198.51.100.20')).toBe(200);
  });
});

describe('admin password encoding', () => {
  it('accepts a correct password with non-ASCII characters, sent as UTF-8', async () => {
    const password = 'Pässwörd-über-12';
    const app = createApp({ origin, pages: [home], plugins: [admin({ password })] });
    const basic = (pass: string) => `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`a:${pass}`)))}`;
    expect((await app.fetch(new Request(`${origin}/pexis/admin`, { headers: { authorization: basic(password) } }))).status).toBe(200);
    expect((await app.fetch(new Request(`${origin}/pexis/admin`, { headers: { authorization: basic('Passwort-uber-12') } }))).status).toBe(401);
  });
});
