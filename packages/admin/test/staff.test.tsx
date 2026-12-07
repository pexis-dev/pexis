import { auth, oidc } from '@pexis/auth';
import { createApp, defineAction, field, invalid } from '@pexis/core';
import { sessions } from '@pexis/sessions';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { admin, isStaff, isStaffAction, memoryAuditStore, staffAction, type AuditStore } from '../src/index.js';

const origin = 'https://example.com';
const password = 'correct horse battery';
const basic = `Basic ${btoa(`admin:${password}`)}`;
const SECRET_NOTE = 'card ending 4242, allergic to nuts';

// Signs in whoever the test names. Only in tests: a real site signs people in with @pexis/auth.
const login = defineAction({
  name: 'login',
  title: 'Log in',
  description: 'Signs in a test user.',
  risk: 'write',
  public: true,
  input: { id: field.text({ label: 'Id' }), email: field.text({ label: 'Email', optional: true }), verified: field.boolean({ label: 'Verified' }) },
  run: ({ id, email, verified }, ctx) => {
    ctx.session.signIn({ id, emailVerified: verified, ...(email ? { email } : {}) });
    return { message: 'in' };
  },
});

function makeApp(options: { staff?: string | undefined; audit?: AuditStore } = {}) {
  const audit = options.audit ?? memoryAuditStore();
  const changed: string[] = [];
  const editBooking = staffAction({
    name: 'edit_booking',
    title: 'Edit booking',
    description: 'Changes a booking’s note.',
    risk: 'write',
    input: { booking: field.integer({ label: 'Booking', min: 1 }), note: field.text({ label: 'Note', max: 200 }) },
    record: (input) => `booking:${input.booking}`,
    run: (input) => {
      if (input.booking === 999) return invalid({ booking: 'No such booking.' });
      if (input.booking === 500) throw new Error(`database down while saving ${input.note}`);
      changed.push(input.note);
      return { message: 'Saved.' };
    },
  });
  const deleteBooking = staffAction({
    name: 'delete_booking',
    title: 'Delete booking',
    description: 'Deletes a booking.',
    risk: 'irreversible',
    input: { booking: field.integer({ label: 'Booking', min: 1 }) },
    record: (input) => `booking:${input.booking}`,
    run: (input) => {
      changed.push(`deleted ${input.booking}`);
      return { message: 'Deleted.' };
    },
  });
  const whoAmI = defineAction({ name: 'who_am_i', title: 'Who am I', description: 'Says whether you are staff.', risk: 'read', public: true, input: {}, run: (_i, ctx) => ({ message: isStaff(ctx) ? 'staff' : 'not staff' }) });
  const app = createApp({
    origin,
    actions: [login, editBooking, deleteBooking, whoAmI],
    plugins: [
      sessions(),
      auth({ providers: [oidc({ id: 'test', name: 'Test ID', clientId: 'client', clientSecret: 'test-secret', issuer: 'https://id.example' })] }),
      admin({ password, audit, ...('staff' in options ? { staff: options.staff } : { staff: 'test:ada, Grace@Example.com' }) }),
    ],
  });
  return { app, audit, changed };
}

type App = ReturnType<typeof makeApp>['app'];

async function signIn(app: App, id: string, extra: Record<string, string> = {}): Promise<string> {
  const res = await app.fetch(
    new Request(`${origin}/actions/login`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' }, body: new URLSearchParams({ id, ...extra }) }),
  );
  expect(res.status).toBe(200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

/** A form submitted by a browser: same origin, a navigation. */
function submit(name: string, values: Record<string, string>, cookie: string | null, headers: Record<string, string> = {}): Request {
  return new Request(`${origin}/actions/${name}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'sec-fetch-site': 'same-origin',
      'sec-fetch-mode': 'navigate',
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
    body: new URLSearchParams(values),
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('staff actions', () => {
  it('are people-only actions in the one registry', () => {
    const { app } = makeApp();
    const edit = app.actions.find((a) => a.name === 'edit_booking')!;
    expect(edit.agents).toBe(false);
    expect(isStaffAction(edit)).toBe(true);
    expect(isStaffAction(login)).toBe(false);
  });

  it('refuse people who are not signed in, or not on the staff list', async () => {
    const { app, audit, changed } = makeApp();
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'x' }, null))).status).toBe(403);
    const mallory = await signIn(app, 'test:mallory');
    const res = await app.fetch(submit('edit_booking', { booking: '1', note: 'x' }, mallory));
    expect(res.status).toBe(403);
    expect(await res.text()).toContain('You are not allowed to do this.');
    expect(changed).toEqual([]);
    expect(await audit.recent(10)).toEqual([]);
  });

  it('let a signed-in staff member make a change, and record it without values', async () => {
    const { app, audit, changed } = makeApp();
    const ada = await signIn(app, 'test:ada');
    const res = await app.fetch(submit('edit_booking', { booking: '7', note: SECRET_NOTE }, ada));
    expect(res.status).toBe(200);
    expect(changed).toEqual([SECRET_NOTE]);
    const [entry] = await audit.recent(10);
    expect(entry).toMatchObject({ actor: 'test:ada', action: 'edit_booking', record: 'booking:7', fields: ['booking', 'note'], outcome: 'done' });
    expect(typeof entry!.at).toBe('number');
    expect(JSON.stringify(await audit.recent(10))).not.toContain('4242');
  });

  it('record refused input and failures, still without values', async () => {
    const { app, audit } = makeApp();
    const ada = await signIn(app, 'test:ada');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await app.fetch(submit('edit_booking', { booking: '999', note: SECRET_NOTE }, ada))).status).toBe(422);
    expect((await app.fetch(submit('edit_booking', { booking: '500', note: SECRET_NOTE }, ada))).status).toBe(500);
    errors.mockRestore();
    const entries = await audit.recent(10);
    expect(entries.map((e) => [e.record, e.outcome])).toEqual([
      ['booking:500', 'failed'],
      ['booking:999', 'invalid'],
    ]);
    expect(JSON.stringify(entries)).not.toContain('4242');
  });

  it('match a verified email, case-insensitively, but never an unverified one', async () => {
    const { app, changed } = makeApp();
    const unverified = await signIn(app, 'other:1', { email: 'grace@example.com' });
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'a' }, unverified))).status).toBe(403);
    const verified = await signIn(app, 'other:2', { email: 'GRACE@example.com', verified: 'on' });
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'b' }, verified))).status).toBe(200);
    expect(changed).toEqual(['b']);
  });

  it('never treat an email address in the list as a user id, so an unverified sign-in with that id is not staff', async () => {
    const { app, changed } = makeApp();
    // Apps often use the email as the id; the address here was never verified.
    const id = await signIn(app, 'Grace@Example.com', { email: 'Grace@Example.com' });
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'a' }, id))).status).toBe(403);
    expect(changed).toEqual([]);
  });

  it('refuse JSON callers: people only', async () => {
    const { app, audit, changed } = makeApp();
    const ada = await signIn(app, 'test:ada');
    const res = await app.fetch(
      new Request(`${origin}/actions/edit_booking`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', cookie: ada, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' },
        body: JSON.stringify({ booking: 1, note: 'x' }),
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, message: 'This action is for people only. Use the form on the page.' });
    expect(changed).toEqual([]);
    expect(await audit.recent(10)).toEqual([]);
    expect(await (await app.fetch(new Request(`${origin}/pexis/actions.json`))).text()).not.toContain('edit_booking');
  });

  it('refuse requests that are not a browser submitting a form from this site', async () => {
    const { app, changed } = makeApp();
    const ada = await signIn(app, 'test:ada');
    // A script with the staff member's cookie, sending no Fetch Metadata.
    const script = new Request(`${origin}/actions/edit_booking`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ada }, body: 'booking=1&note=x' });
    expect((await app.fetch(script)).status).toBe(403);
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'x' }, ada, { 'sec-fetch-mode': 'cors' }))).status).toBe(403);
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'x' }, ada, { 'sec-fetch-site': 'same-site' }))).status).toBe(403);
    expect(changed).toEqual([]);
  });

  it('need a recent sign-in for irreversible changes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-02T10:00:00Z'));
    const { app, audit, changed } = makeApp();
    const ada = await signIn(app, 'test:ada');
    vi.setSystemTime(new Date('2026-12-02T10:06:00Z'));
    // Six minutes on: an ordinary change is fine, deleting is not.
    expect((await app.fetch(submit('edit_booking', { booking: '3', note: 'late' }, ada))).status).toBe(200);
    expect((await app.fetch(submit('delete_booking', { booking: '3' }, ada))).status).toBe(403);
    expect(changed).toEqual(['late']);
    // Signing in again allows it.
    const again = await signIn(app, 'test:ada');
    expect((await app.fetch(submit('delete_booking', { booking: '3' }, again))).status).toBe(200);
    expect(changed).toEqual(['late', 'deleted 3']);
    expect((await audit.recent(10)).map((e) => e.action)).toEqual(['delete_booking', 'edit_booking']);
  });

  it('refuse everyone when the staff list is empty', async () => {
    const { app } = makeApp({ staff: undefined });
    const ada = await signIn(app, 'test:ada');
    expect((await app.fetch(submit('edit_booking', { booking: '1', note: 'x' }, ada))).status).toBe(403);
  });

  it('refuse everyone when the admin is not installed', async () => {
    const edit = staffAction({ name: 'edit', title: 'Edit', description: 'Edits.', risk: 'write', input: {}, run: () => ({ message: 'ok' }) });
    const app = createApp({ origin, actions: [login, edit], plugins: [sessions()] });
    const ada = await signIn(app as App, 'test:ada');
    expect((await app.fetch(submit('edit', {}, ada))).status).toBe(403);
  });

  it('run their own permission check after the staff check', async () => {
    const onlyAda = staffAction({ name: 'only_ada', title: 'Only Ada', description: 'Ada only.', risk: 'write', input: {}, permission: (ctx) => ctx.user?.id === 'test:ada', run: () => ({ message: 'ok' }) });
    const app = createApp({
      origin,
      actions: [login, onlyAda],
      plugins: [sessions(), auth({ providers: [oidc({ id: 'test', name: 'Test ID', clientId: 'client', clientSecret: 'test-secret', issuer: 'https://id.example' })] }), admin({ password, staff: 'test:ada,test:grace', audit: memoryAuditStore() })],
    });
    expect((await app.fetch(submit('only_ada', {}, await signIn(app as App, 'test:grace')))).status).toBe(403);
    expect((await app.fetch(submit('only_ada', {}, await signIn(app as App, 'test:ada')))).status).toBe(200);
  });

  it('tell pages who is staff', async () => {
    const { app } = makeApp();
    const ask = async (cookie: string | null) =>
      ((await (await app.fetch(new Request(`${origin}/actions/who_am_i`, { headers: { accept: 'application/json', ...(cookie ? { cookie } : {}) } }))).json()) as { message: string }).message;
    expect(await ask(null)).toBe('not staff');
    expect(await ask(await signIn(app, 'test:mallory'))).toBe('not staff');
    expect(await ask(await signIn(app, 'test:ada'))).toBe('staff');
  });
});

describe('admin configuration for staff', () => {
  const provider = oidc({ id: 'test', name: 'Test ID', clientId: 'client', clientSecret: 'test-secret', issuer: 'https://id.example' });

  it('needs an audit log with a staff list', () => {
    expect(() => createApp({ origin, plugins: [sessions(), auth({ providers: [provider] }), admin({ password, staff: 'test:ada' })] })).toThrow(/audit log/);
  });

  it('needs sessions and auth before it', () => {
    expect(() => createApp({ origin, plugins: [sessions(), admin({ password, staff: 'test:ada', audit: memoryAuditStore() })] })).toThrow(/@pexis\/auth/);
  });
});

describe('the audit log page', () => {
  it('shows staff changes, escaped, behind the admin password', async () => {
    const { app } = makeApp();
    const ada = await signIn(app, 'test:ada');
    await app.fetch(submit('edit_booking', { booking: '7', note: SECRET_NOTE }, ada));
    expect((await app.fetch(new Request(`${origin}/pexis/admin/audit`))).status).toBe(401);
    const res = await app.fetch(new Request(`${origin}/pexis/admin/audit`, { headers: { authorization: basic } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    const page = await res.text();
    expect(page).toContain('<h1>Audit log</h1>');
    expect(page).toContain('<code>test:ada</code>');
    expect(page).toContain('<code>booking:7</code>');
    expect(page).toContain('booking, note');
    expect(page).not.toContain('4242');
    expect(page).not.toContain('<script');
    // The admin's pages stay read-only.
    expect((await app.fetch(new Request(`${origin}/pexis/admin/audit`, { method: 'POST', headers: { authorization: basic } }))).status).toBe(405);
  });

  it('labels staff actions on the Actions page', async () => {
    const { app } = makeApp();
    const page = await (await app.fetch(new Request(`${origin}/pexis/admin/actions`, { headers: { authorization: basic } }))).text();
    expect(page).toContain('Signed-in staff, from a form on this site; recorded in the audit log');
    expect(page).toContain('Signed-in staff, from a form on this site, within 5 minutes of signing in; recorded in the audit log');
  });

  it('is left out when there is no audit log', async () => {
    const app = createApp({ origin, plugins: [admin({ password })] });
    const overview = await (await app.fetch(new Request(`${origin}/pexis/admin`, { headers: { authorization: basic } }))).text();
    expect(overview).not.toContain('Audit log');
    expect((await app.fetch(new Request(`${origin}/pexis/admin/audit`, { headers: { authorization: basic } }))).status).toBe(404);
  });
});
