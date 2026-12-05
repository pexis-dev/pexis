// @vitest-environment happy-dom
import { createApp, defineAction, definePage, field, type Action } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { checkPage } from '../../checks/src/engine.js';
import { admin, createAdmin } from '../src/admin.js';

const origin = 'https://example.com';
const password = 'correct-horse-battery';

const book = defineAction({
  name: 'book',
  title: 'Book',
  description: 'Books a table.',
  risk: 'write',
  input: { name: field.text({ label: 'Name' }), email: field.text({ label: 'Email', format: 'email' }) },
  run: ({ name }) => ({ message: `Booked for ${name}.` }),
});
const lookup = defineAction({ name: 'lookup', title: 'Look up', description: 'Reads.', risk: 'read', input: { q: field.text({ label: 'Query' }) }, run: () => ({ message: 'ok' }) });
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> });

const quiet = <T,>(fn: () => T): T => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return fn();
  } finally {
    console.warn = warn;
  }
};
const makeApp = (actions: Action[] = [book, lookup]) => quiet(() => createApp({ origin, pages: [home], actions, plugins: [admin({ password })] }));
const auth = (pw: string) => ({ authorization: `Basic ${btoa(`anyone:${pw}`)}` });
const get = (app: ReturnType<typeof makeApp>, path: string, headers: Record<string, string> = auth(password)) =>
  app.fetch(new Request(`${origin}${path}`, { headers }));

describe('admin plugin', () => {
  it('needs a password of at least 12 characters', () => {
    expect(() => createApp({ origin, plugins: [admin({ password: undefined })] })).toThrow(/set a password/);
    expect(() => createApp({ origin, plugins: [admin({ password: 'short' })] })).toThrow(/12 characters/);
  });

  it('asks for the password and rejects a wrong one', async () => {
    const app = makeApp();
    const none = await get(app, '/pexis/admin', {});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toMatch(/^Basic/);
    expect((await get(app, '/pexis/admin', auth('wrong-password-xyz'))).status).toBe(401);
    expect((await get(app, '/pexis/admin', { authorization: 'Basic !!!' })).status).toBe(401);
  });

  it('serves every page with no-index and a script-free security policy', async () => {
    const app = makeApp();
    for (const path of ['', '/checks', '/actions', '/activity']) {
      const res = await get(app, `/pexis/admin${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect((await get(app, '/pexis/admin/nope')).status).toBe(404);
  });

  it('leaves the rest of the site alone', async () => {
    const app = makeApp();
    expect((await get(app, '/', {})).status).toBe(200);
    expect((await get(app, '/pexis/administrator', {})).status).toBe(404);
  });

  it('flags write actions that are neither guarded nor declared public', async () => {
    const app = makeApp();
    expect(await (await get(app, '/pexis/admin')).text()).toContain('Needs attention');
    const actions = await (await get(app, '/pexis/admin/actions')).text();
    expect(actions).toContain('Anyone: no permission check and not declared public');
    expect(actions).toContain('Anyone (read-only)');
    const open = makeApp([defineAction({ ...book, public: true })]);
    expect(await (await get(open, '/pexis/admin')).text()).not.toContain('Needs attention');
  });

  it('describes a list field’s rows and limits', async () => {
    const order = defineAction({
      name: 'order',
      title: 'Order',
      description: 'Orders.',
      risk: 'write',
      public: true,
      input: { lines: field.list({ label: 'Lines', itemLabel: 'Line', min: 1, max: 9, fields: { sku: field.text({ label: 'SKU', max: 12 }), qty: field.integer({ label: 'Quantity', min: 1 }) } }) },
      run: () => ({ message: 'ok' }),
    });
    const actions = await (await get(makeApp([order]), '/pexis/admin/actions')).text();
    expect(actions).toContain('<tr><td><code>lines</code></td><td>Lines</td><td>Yes</td><td>1 to 9 rows of sku (text, at most 12 characters); qty (whole number, from 1)</td></tr>');
  });

  it('logs action calls with field names but never values', async () => {
    const app = makeApp();
    await app.fetch(
      new Request(`${origin}/actions/book`, {
        method: 'POST',
        headers: { accept: 'application/json' },
        body: new URLSearchParams({ name: 'Secret Name', email: 'secret@example.com', csrf: 'x' }),
      }),
    );
    const activity = await (await get(app, '/pexis/admin/activity')).text();
    expect(activity).toContain('Agent or script (JSON)');
    expect(activity).toContain('name, email');
    expect(activity).not.toContain('Secret Name');
    expect(activity).not.toContain('secret@example.com');
    expect(activity).not.toContain('csrf');
  });

  it('runs the site checks on the app’s own pages', async () => {
    const checks = await (await get(makeApp(), '/pexis/admin/checks')).text();
    expect(checks).toMatch(/\d+ errors?, \d+ warnings?/);
    expect(checks).toContain('Page /');
    expect(checks).toContain('site/sitemap');
  });

  it('passes its own accessibility checks', async () => {
    const app = makeApp();
    for (const path of ['', '/checks', '/actions', '/activity']) {
      const document = new DOMParser().parseFromString(await (await get(app, `/pexis/admin${path}`)).text(), 'text/html');
      const problems = checkPage({ url: new URL(`${origin}/pexis/admin${path}`), document }).filter(
        (f) => f.category === 'accessibility' || f.rule === 'seo/heading-order' || f.rule === 'seo/h1',
      );
      expect(problems, path).toEqual([]);
    }
  });

  it('keeps only the most recent calls', async () => {
    const instance = createAdmin({ registry: { get: () => undefined, list: () => [], describe: () => [] }, password, historySize: 2 });
    for (const n of [1, 2, 3]) {
      instance.record({ action: `a${n}`, at: '2026-12-01T00:00:00Z', via: 'form', outcome: 'done', status: 200, durationMs: 1, fields: [], userAgent: null });
    }
    const res = await instance.extension(new Request(`${origin}/pexis/admin/activity`, { headers: auth(password) }));
    const text = await res!.text();
    expect(text).not.toContain('<code>a1</code>');
    expect(text).toContain('<code>a3</code>');
  });
});
