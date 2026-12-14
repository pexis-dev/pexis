// Sign-in with an email and a password, and two-factor codes, end to end
// through the app, plus the hashing and TOTP pieces against known values.
import { scryptSync } from 'node:crypto';
import { createApp, definePage } from '@pexis/core';
import { mail, outbox } from '@pexis/mail';
import { memoryStore, sessions } from '@pexis/sessions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { auth, hashPassword, memoryAccountStore, sameAccount, verifyPassword, type Account, type AccountStore } from '../src/index.js';
import { base32Encode, currentStep, matchTotp, openSecret, sealSecret, secretKey, totpCode } from '../src/totp.js';

const origin = 'https://app.example';
const KEY = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');

describe('password hashes', () => {
  it('verifies its own hashes and refuses the wrong password', async () => {
    const hash = await hashPassword('correct horse battery');
    expect(hash).toMatch(/^scrypt\$32768\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(await verifyPassword('correct horse battery', hash)).toEqual({ ok: true, rehash: false });
    expect((await verifyPassword('correct horse batterY', hash)).ok).toBe(false);
    expect(await hashPassword('correct horse battery')).not.toBe(hash);
  });

  it('verifies hashes other apps made in the same form, and asks for a stronger one', async () => {
    // CloseIQ's form: n=2^14, r=8, p=1, 32-byte key, hex salt and hash.
    const salt = Buffer.from('0123456789abcdef0123456789abcdef', 'hex');
    const old = `scrypt$16384$8$1$${salt.toString('hex')}$${scryptSync('old password 1', salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
    expect(await verifyPassword('old password 1', old)).toEqual({ ok: true, rehash: true });
  });

  it('refuses malformed hashes and costs that would tie up the server', async () => {
    for (const bad of ['', 'plain', 'scrypt$1024$8$1$zz$00', `scrypt$${2 ** 22}$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}`, `scrypt$3000$8$1$${'a'.repeat(32)}$${'b'.repeat(64)}`]) {
      expect(await verifyPassword('x', bad), bad).toEqual({ ok: false, rehash: false });
    }
  });
});

describe('TOTP', () => {
  // RFC 6238, appendix B, SHA-1, truncated to six digits.
  const secret = base32Encode(new TextEncoder().encode('12345678901234567890'));
  it('matches the RFC test vectors', async () => {
    expect(await totpCode(secret, Math.floor(59 / 30))).toBe('287082');
    expect(await totpCode(secret, Math.floor(1111111109 / 30))).toBe('081804');
    expect(await totpCode(secret, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('allows one step of drift, and never the same step twice', async () => {
    const now = 1111111109_000;
    const step = currentStep(now);
    expect(await matchTotp(secret, '081804', -1, now)).toBe(step);
    expect(await matchTotp(secret, '081804', step, now)).toBeNull();
    expect(await matchTotp(secret, await totpCode(secret, step + 1), step, now)).toBe(step + 1);
    expect(await matchTotp(secret, await totpCode(secret, step + 2), -1, now)).toBeNull();
    expect(await matchTotp(secret, 'abcdef', -1, now)).toBeNull();
  });

  it('keeps secrets encrypted, bound to their account', async () => {
    const key = await secretKey(KEY);
    const sealed = await sealSecret(key, secret, 'account-1');
    expect(sealed).not.toContain(secret);
    expect(await openSecret(key, sealed, 'account-1')).toBe(secret);
    await expect(openSecret(key, sealed, 'account-2')).rejects.toThrow();
    await expect(secretKey('too-short')).rejects.toThrow(/32 random bytes/);
  });
});

// --- The app ------------------------------------------------------------------------------

const whoami = definePage({ path: '/whoami', head: { title: 'Who', description: 'Who is signed in.' }, render: ({ ctx }) => <p>{ctx.user ? `user:${ctx.user.email}` : 'nobody'}</p> });

function setup(options: { required?: boolean; store?: AccountStore } = {}) {
  const store = options.store ?? memoryAccountStore();
  const sent: string[] = [];
  const app = createApp({
    origin,
    pages: [whoami],
    plugins: [
      sessions({ store: memoryStore() }),
      auth({
        providers: [],
        passwords: { store, sendResetLink: (_account, link) => void sent.push(link), twoFactor: { key: KEY, required: options.required ?? false } },
      }),
    ],
  });
  // Each browser keeps its own session cookie.
  const browser = () => {
    let cookie = '';
    const remember = (res: Response) => {
      for (const set of res.headers.getSetCookie()) {
        const [pair] = set.split(';');
        if (pair!.startsWith('__Host-pexis_session=')) cookie = /Max-Age=0/.test(set) ? '' : pair!;
      }
      return res;
    };
    const get = async (path: string) => remember(await app.fetch(new Request(`${origin}${path}`, { headers: { cookie } })));
    const post = async (path: string, fields: Record<string, string>, address = '203.0.113.5') =>
      remember(
        await app.fetch(
          new Request(`${origin}${path}`, {
            method: 'POST',
            body: new URLSearchParams(fields),
            headers: { cookie, origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' },
          }),
          { clientAddress: address },
        ),
      );
    const who = async () => (await (await get('/whoami')).text()).match(/<p>(.*?)<\/p>/)![1];
    return { get, post, who, signOut: () => post('/auth/sign-out', {}) };
  };
  return { app, store, sent, browser, ...browser() };
}

/** Reset links go out after the answer: wait for them. */
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
}

const at = (res: Response) => res.headers.get('location');

describe('sameAccount', () => {
  const account: Account = { id: 'a1', email: 'ada@example.com', emailVerified: false, passwordHash: 'scrypt$1$1$1$s$h', createdAt: 1 };

  it('matches copies built in any key order, with undefined fields left out', () => {
    const reordered = { createdAt: 1, passwordHash: 'scrypt$1$1$1$s$h', emailVerified: false, email: 'ada@example.com', id: 'a1', name: undefined } as unknown as Account;
    expect(sameAccount(account, reordered)).toBe(true);
    expect(sameAccount(account, JSON.parse(JSON.stringify(account)) as Account)).toBe(true);
  });

  it('tells apart accounts that differ in any value, nested ones included', async () => {
    expect(sameAccount(account, { ...account, emailVerified: true })).toBe(false);
    expect(sameAccount(account, { ...account, twoFactor: null })).toBe(false);
    const store = memoryAccountStore();
    await store.create(account);
    const read = (await store.get('a1'))!;
    // The comparison updateIfUnchanged() makes: equal to what get() returned, until it changes.
    expect(sameAccount((await store.get('a1'))!, read)).toBe(true);
    await store.update('a1', { name: 'Ada' });
    expect(sameAccount((await store.get('a1'))!, read)).toBe(false);
  });
});

describe('signing up and in with a password', () => {
  it('creates an account, signs in, and refuses a wrong password without saying whether the email exists', async () => {
    const t = setup();
    expect(at(await t.post('/auth/password/sign-up', { email: ' Ada@Example.com ', password: 'a long enough password', returnTo: '/whoami' }))).toBe('/whoami');
    expect(await t.who()).toBe('user:ada@example.com');
    await t.signOut();
    expect(await t.who()).toBe('nobody');

    const wrong = at(await t.post('/auth/password/sign-in', { email: 'ada@example.com', password: 'not the password!', returnTo: '/whoami' }));
    const unknown = at(await t.post('/auth/password/sign-in', { email: 'nobody@example.com', password: 'not the password!', returnTo: '/whoami' }));
    expect(wrong).toBe('/auth/sign-in?returnTo=%2Fwhoami&error=invalid');
    expect(unknown).toBe(wrong);
    expect(await t.who()).toBe('nobody');

    expect(at(await t.post('/auth/password/sign-in', { email: 'ADA@example.com', password: 'a long enough password', returnTo: '/whoami' }))).toBe('/whoami');
    expect(await t.who()).toBe('user:ada@example.com');
  });

  it('refuses short passwords, the email as the password, a taken email, and returns only to this site', async () => {
    const t = setup();
    expect(at(await t.post('/auth/password/sign-up', { email: 'a@example.com', password: 'short' }))).toMatch(/error=short$/);
    expect(at(await t.post('/auth/password/sign-up', { email: 'longaddress@example.com', password: 'LongAddress@example.com' }))).toMatch(/error=same$/);
    await t.post('/auth/password/sign-up', { email: 'b@example.com', password: 'a long enough password' });
    await t.signOut();
    expect(at(await t.post('/auth/password/sign-up', { email: 'b@example.com', password: 'another long password' }))).toMatch(/error=taken$/);
    expect(at(await t.post('/auth/password/sign-in', { email: 'b@example.com', password: 'a long enough password', returnTo: 'https://evil.example/' }))).toBe('/');
  });

  it('limits guesses per account and per client address', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'c@example.com', password: 'a long enough password' });
    await t.signOut();
    const locations: (string | null)[] = [];
    // Each guess from a different address: the per-account limit still stops them.
    for (let i = 0; i < 9; i++) locations.push(at(await t.post('/auth/password/sign-in', { email: 'c@example.com', password: `guess number ${i}` }, `198.51.100.${i}`)));
    expect(locations.slice(0, 8).every((l) => l?.endsWith('error=invalid'))).toBe(true);
    expect(locations[8]).toMatch(/error=limited$/);
  });

  it('checks no more guesses than the limit when they are all sent at once', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'burst@example.com', password: 'a long enough password' });
    await t.signOut();
    const locations = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => at(await t.browser().post('/auth/password/sign-in', { email: 'burst@example.com', password: `guess number ${i}` }, `198.51.100.${i}`))),
    );
    expect(locations.filter((l) => l?.endsWith('error=invalid'))).toHaveLength(8);
    expect(locations.filter((l) => l?.endsWith('error=limited'))).toHaveLength(12);
  });

  it('counts right passwords too, and refuses even the right one past the limit', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'often@example.com', password: 'a long enough password' });
    await t.signOut();
    const signIn = (i: number) => t.post('/auth/password/sign-in', { email: 'often@example.com', password: 'a long enough password', returnTo: '/whoami' }, `198.51.100.${i}`);
    for (let i = 0; i < 8; i++) {
      expect(at(await signIn(i))).toBe('/whoami');
      await t.signOut();
    }
    expect(at(await signIn(8))).toMatch(/error=limited$/);
    expect(await t.who()).toBe('nobody');
  });

  it('signs in accounts moved from another app, and stores a stronger hash', async () => {
    const store = memoryAccountStore();
    const salt = Buffer.alloc(16, 1);
    const old = `scrypt$16384$8$1$${salt.toString('hex')}$${scryptSync('moved password 1', salt, 32, { N: 16384, r: 8, p: 1 }).toString('hex')}`;
    await store.create({ id: 'rep-1', email: 'rep@dealer.example', emailVerified: true, passwordHash: old, createdAt: 0 });
    const t = setup({ store });
    expect(at(await t.post('/auth/password/sign-in', { email: 'rep@dealer.example', password: 'moved password 1', returnTo: '/whoami' }))).toBe('/whoami');
    expect((await store.get('rep-1'))!.passwordHash).toMatch(/^scrypt\$32768\$/);
  });

  it('signs a new person in with the id their store gave them, such as a numeric users.id', async () => {
    const inner = memoryAccountStore();
    let next = 41;
    // A store over a users table that numbers its own rows, ignoring the suggested id.
    const store: AccountStore = { ...inner, create: (account) => inner.create({ ...account, id: String(++next) }) };
    const t = setup({ store });
    await t.post('/auth/password/sign-up', { email: 'new@dealer.example', password: 'a long enough password' });
    expect((await store.byEmail('new@dealer.example'))!.id).toBe('42');
    // The account page and password change look the person up by their signed-in id.
    const change = await t.post('/auth/password/change', { current: 'a long enough password', password: 'a new long password' });
    expect(at(change)).toBe('/auth/account?notice=changed');
  });

  it('hands staff a one-time link to choose a password, which does not verify the email', async () => {
    const store = memoryAccountStore();
    const signIn = auth({ providers: [], passwords: { store } });
    const app = createApp({ origin, pages: [whoami], plugins: [sessions({ store: memoryStore() }), signIn] });
    await expect(auth({ providers: [], passwords: { store } }).passwordLink('rep-2')).rejects.toThrow(/add this plugin to createApp/);
    await store.create({ id: 'rep-2', email: 'rep2@dealer.example', emailVerified: false, passwordHash: '', createdAt: 0 });
    const link = await signIn.passwordLink('rep-2', { hours: 24 });
    expect(link.startsWith(`${origin}/auth/password/reset?token=s.`)).toBe(true);
    await expect(signIn.passwordLink('nobody')).rejects.toThrow(/no account/);
    await expect(signIn.passwordLink('rep-2', { hours: 500 })).rejects.toThrow(/1 to 168/);

    const page = await (await app.fetch(new Request(link))).text();
    expect(page).toContain('<h1>Choose your password</h1>');
    // No mailer and no sendResetLink: no forgot-password page, and no link to one.
    expect((await app.fetch(new Request(`${origin}/auth/password/forgot`))).status).toBe(404);
    expect(await (await app.fetch(new Request(`${origin}/auth/sign-in`))).text()).not.toContain('/auth/password/forgot');

    const save = (password: string) =>
      app.fetch(new Request(`${origin}/auth/password/save`, { method: 'POST', body: new URLSearchParams({ token: new URL(link).searchParams.get('token')!, password }), headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(at(await save('a long enough password'))).toBe('/auth/sign-in?notice=password-set');
    expect(at(await save('a long enough password'))).toBe('/auth/sign-in?error=reset-expired');
    expect(await store.get('rep-2')).toMatchObject({ emailVerified: false });
    expect((await verifyPassword('a long enough password', (await store.get('rep-2'))!.passwordHash)).ok).toBe(true);
  });

  it('emails reset links through @pexis/mail when no sendResetLink is given', async () => {
    const store = memoryAccountStore();
    const box = outbox();
    const app = createApp({ origin, pages: [whoami], plugins: [sessions({ store: memoryStore() }), mail(box), auth({ providers: [], passwords: { store } })] });
    await store.create({ id: 'a1', email: 'ada@example.com', emailVerified: false, passwordHash: '', createdAt: 0 });
    expect(await (await app.fetch(new Request(`${origin}/auth/sign-in`))).text()).toContain('href="/auth/password/forgot"');
    const sent = await app.fetch(new Request(`${origin}/auth/password/send-reset`, { method: 'POST', body: new URLSearchParams({ email: 'ada@example.com' }), headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(at(sent)).toBe('/auth/password/forgot?notice=reset-sent');
    await until(() => box.sent.length > 0);
    expect(box.sent).toHaveLength(1);
    expect(box.sent[0]).toMatchObject({ to: ['ada@example.com'], subject: `Reset your password for ${new URL(origin).hostname}` });
    expect(box.sent[0]!.text).toContain(`${origin}/auth/password/reset?token=`);
  });

  it('changes the password from the account page, needing the current one', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'd@example.com', password: 'a long enough password' });
    expect(at(await t.post('/auth/password/change', { current: 'wrong current pw', password: 'a brand new password' }))).toMatch(/error=current$/);
    expect(at(await t.post('/auth/password/change', { current: 'a long enough password', password: 'a brand new password' }))).toMatch(/notice=changed$/);
    await t.signOut();
    expect(at(await t.post('/auth/password/sign-in', { email: 'd@example.com', password: 'a brand new password', returnTo: '/whoami' }))).toBe('/whoami');
  });
});

describe('resetting a forgotten password', () => {
  it('sends the link before answering, unless the host keeps work alive after the answer', async () => {
    const store = memoryAccountStore();
    await store.create({ id: 'slow', email: 'slow@example.com', emailVerified: false, passwordHash: '', createdAt: 0 });
    const ask = (app: { fetch(r: Request): Promise<Response> }) =>
      app.fetch(new Request(`${origin}/auth/password/send-reset`, { method: 'POST', body: new URLSearchParams({ email: 'slow@example.com' }), headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } }));
    // Node and Lambda: a process may be frozen once it answers, so the link goes out first.
    const sent: string[] = [];
    const plain = createApp({ origin, plugins: [sessions({ store: memoryStore() }), auth({ providers: [], passwords: { store, sendResetLink: async (_a, link) => void sent.push(link) } })] });
    expect(at(await ask(plain))).toBe('/auth/password/forgot?notice=reset-sent');
    expect(sent).toHaveLength(1);
    // Workers: waitUntil keeps the send alive, so the answer does not wait for it.
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const kept: Promise<unknown>[] = [];
    const later: string[] = [];
    const workers = createApp({
      origin,
      middleware: [(ctx, next) => (Object.assign(ctx, { cloudflare: { waitUntil: (p: Promise<unknown>) => void kept.push(p) } }), next())],
      plugins: [sessions({ store: memoryStore() }), auth({ providers: [], passwords: { store, sendResetLink: async (_a, link) => (await held, void later.push(link)) } })],
    });
    const timeout = new Promise<'waited'>((r) => setTimeout(() => r('waited'), 500));
    const answer = await Promise.race([ask(workers), timeout]);
    expect(answer).not.toBe('waited');
    expect(later).toHaveLength(0);
    expect(kept).toHaveLength(1);
    release();
    await kept[0];
    expect(later).toHaveLength(1);
  });

  it('logs a failed send without the address or the link', async () => {
    const store = memoryAccountStore();
    const app = createApp({ origin, plugins: [sessions({ store: memoryStore() }), auth({ providers: [], passwords: { store, sendResetLink: () => Promise.reject(new TypeError('to failing@example.com')) } })] });
    await store.create({ id: 'f1', email: 'failing@example.com', emailVerified: false, passwordHash: '', createdAt: 0 });
    const logged: unknown[][] = [];
    const error = vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void logged.push(args));
    try {
      await app.fetch(new Request(`${origin}/auth/password/send-reset`, { method: 'POST', body: new URLSearchParams({ email: 'failing@example.com' }), headers: { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } }));
      await until(() => logged.length > 0);
    } finally {
      error.mockRestore();
    }
    expect(logged).toEqual([['[pexis] Sending a password-reset link failed:', 'TypeError']]);
  });

  it('ends every session signed in with the old password, such as one made first with the same email by someone else', async () => {
    const t = setup();
    // Someone else signs up with the address before its owner does, and stays signed in.
    const early = t.browser();
    expect(at(await early.post('/auth/password/sign-up', { email: 'owner@example.com', password: 'their chosen password' }))).toBe('/');
    expect(await early.who()).toBe('user:owner@example.com');
    // The owner finds the address taken and resets the password by email.
    const owner = t.browser();
    await owner.post('/auth/password/send-reset', { email: 'owner@example.com' });
    await until(() => t.sent.length > 0);
    const token = new URL(t.sent[0]!).searchParams.get('token')!;
    expect(at(await owner.post('/auth/password/save', { token, password: 'the owners own password' }))).toBe('/auth/sign-in?notice=reset-done');
    expect(await early.who()).toBe('nobody');
    // A password change ends other sessions too, and keeps the one that made it.
    await owner.post('/auth/password/sign-in', { email: 'owner@example.com', password: 'the owners own password' });
    const laptop = t.browser();
    await laptop.post('/auth/password/sign-in', { email: 'owner@example.com', password: 'the owners own password' });
    expect(await laptop.who()).toBe('user:owner@example.com');
    expect(at(await owner.post('/auth/password/change', { current: 'the owners own password', password: 'an even newer password' }))).toBe('/auth/account?notice=changed');
    expect(await owner.who()).toBe('user:owner@example.com');
    expect(await laptop.who()).toBe('nobody');
  });

  it('cancels every other reset and set-password link once the password is set or changed', async () => {
    const store = memoryAccountStore();
    const sent: string[] = [];
    const signIn = auth({ providers: [], passwords: { store, sendResetLink: (_a, link) => void sent.push(link) } });
    const app = createApp({ origin, plugins: [sessions({ store: memoryStore() }), signIn] });
    await store.create({ id: 'two', email: 'two@example.com', emailVerified: false, passwordHash: '', createdAt: 0 });
    const form = { origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' };
    const save = async (link: string, password: string) =>
      at(await app.fetch(new Request(`${origin}/auth/password/save`, { method: 'POST', body: new URLSearchParams({ token: new URL(link).searchParams.get('token')!, password }), headers: form })));
    const invite = await signIn.passwordLink('two');
    for (let i = 0; i < 2; i++) await app.fetch(new Request(`${origin}/auth/password/send-reset`, { method: 'POST', body: new URLSearchParams({ email: 'two@example.com' }), headers: form }));
    await until(() => sent.length === 2);
    expect(await save(sent[0]!, 'the first new password')).toBe('/auth/sign-in?notice=reset-done');
    expect(await save(sent[1]!, 'a second new password')).toBe('/auth/password/forgot?error=reset-expired');
    expect(await save(invite, 'an invited password')).toBe('/auth/password/forgot?error=reset-expired');
    expect((await verifyPassword('the first new password', (await store.get('two'))!.passwordHash)).ok).toBe(true);
  });

  it('sends a one-time link, answers the same for unknown emails, and the link works once', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'e@example.com', password: 'a long enough password' });
    await t.signOut();
    const known = at(await t.post('/auth/password/send-reset', { email: 'e@example.com' }));
    const unknown = at(await t.post('/auth/password/send-reset', { email: 'nobody@example.com' }));
    expect(known).toBe('/auth/password/forgot?notice=reset-sent');
    expect(unknown).toBe(known);
    await until(() => t.sent.length > 0);
    expect(t.sent).toHaveLength(1);
    const token = new URL(t.sent[0]!).searchParams.get('token')!;
    expect(t.sent[0]).toMatch(/^https:\/\/app\.example\/auth\/password\/reset\?token=/);

    const page = await t.get(`/auth/password/reset?token=${token}`);
    expect(page.headers.get('referrer-policy')).toBe('no-referrer');
    expect(at(await t.post('/auth/password/save', { token, password: 'my new long password' }))).toBe('/auth/sign-in?notice=reset-done');
    expect(at(await t.post('/auth/password/save', { token, password: 'another new password' }))).toBe('/auth/password/forgot?error=reset-expired');
    expect(at(await t.post('/auth/password/sign-in', { email: 'e@example.com', password: 'my new long password', returnTo: '/whoami' }))).toBe('/whoami');
  });
});

describe('two-factor sign-in', () => {
  async function turnOn(t: ReturnType<typeof setup>) {
    const page = await (await t.get('/auth/two-factor/setup')).text();
    const secret = page.match(/<code>([A-Z2-7 ]+)<\/code>/)![1]!.replaceAll(' ', '');
    expect(page).toContain('otpauth://totp/');
    // Kept so later steps reuse this exact code: recomputing it could land in the next 30-second step.
    const step = currentStep();
    expect(at(await t.post('/auth/two-factor/confirm', { code: await totpCode(secret, step) }))).toBe('/auth/two-factor/recovery-codes');
    const codesPage = await (await t.get('/auth/two-factor/recovery-codes')).text();
    const codes = [...codesPage.matchAll(/<code>([a-z2-7]{5}-[a-z2-7]{5})<\/code>/g)].map((m) => m[1]!);
    expect(codes).toHaveLength(10);
    // Shown once.
    expect(await (await t.get('/auth/two-factor/recovery-codes')).text()).toContain('already shown');
    return { secret, codes, step };
  }

  it('asks for a code after the password, accepts a fresh one, never the same one twice, and recovery codes once', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'f@example.com', password: 'a long enough password' });
    const { secret, codes, step } = await turnOn(t);
    const stored = (await t.store.byEmail('f@example.com'))!.twoFactor!;
    expect(stored.secret).not.toContain(secret);
    expect(stored.recoveryCodes).not.toContain(codes[0]);
    await t.signOut();

    const signIn = () => t.post('/auth/password/sign-in', { email: 'f@example.com', password: 'a long enough password', returnTo: '/whoami' });
    expect(at(await signIn())).toBe('/auth/two-factor');
    expect(await t.who()).toBe('nobody');
    // The code used to turn it on is spent; the next step's is fresh.
    expect(at(await t.post('/auth/two-factor/verify', { code: await totpCode(secret, step) }))).toBe('/auth/two-factor?error=code');
    expect(at(await t.post('/auth/two-factor/verify', { code: await totpCode(secret, step + 1) }))).toBe('/whoami');
    expect(await t.who()).toBe('user:f@example.com');
    await t.signOut();

    await signIn();
    expect(at(await t.post('/auth/two-factor/verify', { code: codes[0]!.toUpperCase() }))).toBe('/whoami');
    await t.signOut();
    await signIn();
    expect(at(await t.post('/auth/two-factor/verify', { code: codes[0]! }))).toBe('/auth/two-factor?error=code');
  });

  it('accepts one code once even when two requests bring it at the same moment', async () => {
    const inner = memoryAccountStore();
    let holding = false;
    const waiting: (() => void)[] = [];
    // Both requests read the account before either writes it.
    const store: AccountStore = {
      ...inner,
      async get(id) {
        const found = await inner.get(id);
        if (holding) {
          await new Promise<void>((resolve) => {
            waiting.push(resolve);
            if (waiting.length === 2) for (const go of waiting) go();
          });
        }
        return found;
      },
    };
    const t = setup({ store });
    await t.post('/auth/password/sign-up', { email: 'race@example.com', password: 'a long enough password' });
    const { secret, codes, step } = await turnOn(t);
    await t.signOut();
    const signIn = (b: ReturnType<typeof t.browser>) => b.post('/auth/password/sign-in', { email: 'race@example.com', password: 'a long enough password', returnTo: '/whoami' });
    const one = t.browser();
    const two = t.browser();
    for (const b of [one, two]) expect(at(await signIn(b))).toBe('/auth/two-factor');
    const code = await totpCode(secret, step + 1);
    holding = true;
    const both = await Promise.all([one.post('/auth/two-factor/verify', { code }), two.post('/auth/two-factor/verify', { code })]);
    holding = false;
    expect(both.map(at).sort()).toEqual(['/auth/two-factor?error=code', '/whoami']);
    // A recovery code, likewise.
    const three = t.browser();
    const four = t.browser();
    for (const b of [three, four]) expect(at(await signIn(b))).toBe('/auth/two-factor');
    waiting.length = 0;
    holding = true;
    const again = await Promise.all([three.post('/auth/two-factor/verify', { code: codes[0]! }), four.post('/auth/two-factor/verify', { code: codes[0]! })]);
    holding = false;
    expect(again.map(at).sort()).toEqual(['/auth/two-factor?error=code', '/whoami']);
    expect((await inner.byEmail('race@example.com'))!.twoFactor!.recoveryCodes).toHaveLength(9);
  });

  it('without the password step first, there is no code to enter', async () => {
    const t = setup();
    expect(at(await t.post('/auth/two-factor/verify', { code: '123456' }))).toBe('/auth/sign-in?error=step-expired');
  });

  it('when required, sets it up before the person is signed in, and it cannot be turned off', async () => {
    const t = setup({ required: true });
    expect(at(await t.post('/auth/password/sign-up', { email: 'g@example.com', password: 'a long enough password', returnTo: '/whoami' }))).toBe('/auth/two-factor/setup');
    expect(await t.who()).toBe('nobody');
    await turnOn(t);
    expect(await t.who()).toBe('user:g@example.com');
    expect(at(await t.post('/auth/two-factor/turn-off', {}))).toBe('/auth/account?error=required');
  });

  it('ends other sessions when it is turned on, and an old session cannot replace it', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'swap@example.com', password: 'a long enough password' });
    const other = t.browser();
    await other.post('/auth/password/sign-in', { email: 'swap@example.com', password: 'a long enough password' });
    const first = await turnOn(t);
    expect(await t.who()).toBe('user:swap@example.com');
    expect(await other.who()).toBe('nobody');
    const original = (await t.store.byEmail('swap@example.com'))!.twoFactor!.secret;

    // Just signed in: the page asks for a code from the current app as well.
    const page = await (await t.get('/auth/two-factor/setup')).text();
    expect(page).toContain('Code from your current authenticator app');
    const secret = page.match(/<code>([A-Z2-7 ]+)<\/code>/)![1]!.replaceAll(' ', '');
    const step = currentStep();
    expect(at(await t.post('/auth/two-factor/confirm', { code: await totpCode(secret, step) }))).toBe('/auth/two-factor/setup?error=code');
    expect(at(await t.post('/auth/two-factor/confirm', { code: await totpCode(secret, step), current: '000000' }))).toBe('/auth/two-factor/setup?error=code');
    expect((await t.store.byEmail('swap@example.com'))!.twoFactor!.secret).toBe(original);

    // Minutes later the same session, even with both codes, is sent to sign in again.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 6 * 60_000);
    expect(at(await t.post('/auth/two-factor/confirm', { code: await totpCode(secret, currentStep()), current: await totpCode(first.secret, currentStep()) }))).toBe(
      '/auth/sign-in?fresh=1&returnTo=%2Fauth%2Ftwo-factor%2Fsetup',
    );
    // An hour later it is not even shown a new secret.
    vi.setSystemTime(Date.now() + 60 * 60_000);
    const later = await t.get('/auth/two-factor/setup');
    expect(later.headers.get('location')).toContain('/auth/sign-in?fresh=1&returnTo=%2Fauth%2Ftwo-factor%2Fsetup');
    expect(await later.text()).not.toContain('<code>');
    expect((await t.store.byEmail('swap@example.com'))!.twoFactor!.secret).toBe(original);
  });

  it('replaces it for someone who signed in just now and gives a current code', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'renew@example.com', password: 'a long enough password' });
    const first = await turnOn(t);
    const original = (await t.store.byEmail('renew@example.com'))!.twoFactor!.secret;
    const page = await (await t.get('/auth/two-factor/setup')).text();
    const secret = page.match(/<code>([A-Z2-7 ]+)<\/code>/)![1]!.replaceAll(' ', '');
    expect(at(await t.post('/auth/two-factor/confirm', { code: await totpCode(secret, currentStep()), current: first.codes[0]! }))).toBe('/auth/two-factor/recovery-codes');
    expect((await t.store.byEmail('renew@example.com'))!.twoFactor!.secret).not.toBe(original);
    expect(await t.who()).toBe('user:renew@example.com');
  });

  it('ends a sign-in step that started with the old password once the password is reset', async () => {
    const t = setup({ required: true });
    // Someone with the old password gets as far as the two-factor setup.
    const early = t.browser();
    expect(at(await early.post('/auth/password/sign-up', { email: 'step@example.com', password: 'their chosen password' }))).toBe('/auth/two-factor/setup');
    const page = await (await early.get('/auth/two-factor/setup')).text();
    const secret = page.match(/<code>([A-Z2-7 ]+)<\/code>/)![1]!.replaceAll(' ', '');
    // The owner resets the password.
    const owner = t.browser();
    await owner.post('/auth/password/send-reset', { email: 'step@example.com' });
    await until(() => t.sent.length > 0);
    await owner.post('/auth/password/save', { token: new URL(t.sent[0]!).searchParams.get('token')!, password: 'the owners own password' });
    expect(at(await early.post('/auth/two-factor/confirm', { code: await totpCode(secret, currentStep()) }))).toBe('/auth/sign-in?error=step-expired');
    expect(await early.who()).toBe('nobody');
    expect((await t.store.byEmail('step@example.com'))!.twoFactor).toBeUndefined();
  });

  it('turns off for someone who signed in just now', async () => {
    const t = setup();
    await t.post('/auth/password/sign-up', { email: 'h@example.com', password: 'a long enough password' });
    await turnOn(t);
    expect(at(await t.post('/auth/two-factor/turn-off', {}))).toBe('/auth/account?notice=two-factor-off');
    expect((await t.store.byEmail('h@example.com'))!.twoFactor).toBeNull();
  });
});

afterEach(() => vi.useRealTimers());

describe('configuration', () => {
  it('refuses a two-factor key that is not 32 bytes of base64', () => {
    expect(() => auth({ providers: [], passwords: { store: memoryAccountStore(), twoFactor: { key: 'secret' } } })).toThrow(/openssl rand -base64 32/);
  });

  it('shows the password form on the sign-in page, with labels and autocomplete', async () => {
    const t = setup();
    const html = await (await t.get('/auth/sign-in')).text();
    expect(html).toContain('<label for="px-email">Email</label>');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('href="/auth/password/forgot"');
    expect(html).toContain('href="/auth/sign-up?returnTo=%2F"');
  });
});
