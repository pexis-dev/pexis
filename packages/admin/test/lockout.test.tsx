import { createApp, definePage } from '@pexis/core';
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


describe('admin password encoding', () => {
  it('accepts a correct password with non-ASCII characters, sent as UTF-8', async () => {
    const password = 'Pässwörd-über-12';
    const app = createApp({ origin, pages: [home], plugins: [admin({ password })] });
    const basic = (pass: string) => `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(`a:${pass}`)))}`;
    expect((await app.fetch(new Request(`${origin}/pexis/admin`, { headers: { authorization: basic(password) } }))).status).toBe(200);
    expect((await app.fetch(new Request(`${origin}/pexis/admin`, { headers: { authorization: basic('Passwort-uber-12') } }))).status).toBe(401);
  });
});
