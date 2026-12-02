// @vitest-environment happy-dom
import { createHandler, createRegistry, defineAction, field, type ActionEvent } from '@pexis/server';
import { describe, expect, it, vi } from 'vitest';
import { checkPage } from '../../checks/src/engine.js';
import { createAdmin } from '../src/admin.js';

const password = 'correct-horse-battery';

const book = defineAction({
  name: 'book',
  title: 'Book',
  description: 'Books a table.',
  risk: 'write',
  input: { name: field.text({ label: 'Name' }), email: field.text({ label: 'Email', format: 'email' }) },
  run: ({ name }) => ({ message: `Booked for ${name}.` }),
});
const lookup = defineAction({
  name: 'lookup',
  title: 'Look up',
  description: 'Reads something.',
  risk: 'read',
  input: { q: field.text({ label: 'Query' }) },
  run: () => ({ message: 'ok' }),
});
const registry = createRegistry([book, lookup]);

function setup() {
  const page = '<!doctype html><html lang="en"><head><title>Home</title></head><body><main><h1>Home</h1></main></body></html>';
  const admin = createAdmin({ registry, password, site: { handler: () => handler, origin: 'https://example.com', paths: ['/'] } });
  const handler = createHandler({
    registry,
    onAction: admin.record,
    extensions: [admin.extension],
    routes: { 'GET /': () => new Response(page, { headers: { 'content-type': 'text/html' } }) },
  });
  return { handler };
}

const auth = (pw: string) => ({ authorization: `Basic ${btoa(`anyone:${pw}`)}` });
const get = (handler: (r: Request) => Promise<Response>, path: string, headers: Record<string, string> = auth(password)) =>
  handler(new Request(`https://example.com${path}`, { headers }));

describe('createAdmin', () => {
  it('refuses short passwords', () => {
    expect(() => createAdmin({ registry, password: 'short' })).toThrow(/12 characters/);
  });

  it('asks for a password and rejects a wrong one', async () => {
    const { handler } = setup();
    const none = await get(handler, '/pexis/admin', {});
    expect(none.status).toBe(401);
    expect(none.headers.get('www-authenticate')).toMatch(/^Basic/);
    expect((await get(handler, '/pexis/admin', auth('wrong-password-xyz'))).status).toBe(401);
    expect((await get(handler, '/pexis/admin', { authorization: 'Basic !!!' })).status).toBe(401);
  });

  it('serves every page with no-index and a script-free security policy', async () => {
    const { handler } = setup();
    for (const path of ['', '/checks', '/actions', '/activity']) {
      const res = await get(handler, `/pexis/admin${path}`);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect((await get(handler, '/pexis/admin/nope')).status).toBe(404);
    expect((await handler(new Request('https://example.com/pexis/admin', { method: 'POST', headers: auth(password) }))).status).toBe(405);
  });

  it('leaves other paths alone', async () => {
    const { handler } = setup();
    expect((await get(handler, '/', {})).status).toBe(200);
    expect((await get(handler, '/pexis/administrator', {})).status).toBe(404);
  });

  it('flags write actions with no permission check', async () => {
    const { handler } = setup();
    const overview = await (await get(handler, '/pexis/admin')).text();
    expect(overview).toContain('no permission check');
    const actions = await (await get(handler, '/pexis/admin/actions')).text();
    expect(actions).toContain('Anyone: no permission check and not declared public');
    expect(actions).toContain('Anyone (read-only)');
  });

  it('accepts a write action declared public, and rejects public plus a permission check', async () => {
    const open = defineAction({ ...book, public: true });
    const handler = createHandler({
      registry: createRegistry([open]),
      extensions: [createAdmin({ registry: createRegistry([open]), password }).extension],
    });
    expect(await (await get(handler, '/pexis/admin')).text()).not.toContain('Needs attention');
    expect(await (await get(handler, '/pexis/admin/actions')).text()).toContain('Anyone (declared public)');
    expect(() => defineAction({ ...book, public: true, permission: () => true })).toThrow(/choose one/);
  });

  it('logs action calls with field names but never values', async () => {
    const { handler } = setup();
    await handler(
      new Request('https://example.com/actions/book', {
        method: 'POST',
        headers: { accept: 'application/json' },
        body: new URLSearchParams({ name: 'Secret Name', email: 'secret@example.com', csrf: 'x' }),
      }),
    );
    const activity = await (await get(handler, '/pexis/admin/activity')).text();
    expect(activity).toContain('Agent or script (JSON)');
    expect(activity).toContain('name, email');
    expect(activity).not.toContain('Secret Name');
    expect(activity).not.toContain('secret@example.com');
    expect(activity).not.toContain('csrf');
  });

  it('runs the site checks', async () => {
    const { handler } = setup();
    const checks = await (await get(handler, '/pexis/admin/checks')).text();
    expect(checks).toMatch(/\d+ errors?, \d+ warnings?/);
    expect(checks).toContain('seo/canonical');
  });

  it('keeps only the most recent calls', () => {
    const admin = createAdmin({ registry, password, historySize: 2 });
    const event = (n: number): ActionEvent => ({
      action: `a${n}`, at: '2026-12-01T00:00:00Z', via: 'form', outcome: 'done', status: 200, durationMs: 1, fields: [], userAgent: null,
    });
    [1, 2, 3].forEach((n) => admin.record(event(n)));
    return get(createHandler({ registry, extensions: [admin.extension] }), '/pexis/admin/activity')
      .then((r) => r.text())
      .then((text) => {
        expect(text).not.toContain('<code>a1</code>');
        expect(text).toContain('<code>a3</code>');
      });
  });

  it('passes its own accessibility checks', async () => {
    const { handler } = setup();
    for (const path of ['', '/checks', '/actions', '/activity']) {
      const document = new DOMParser().parseFromString(await (await get(handler, `/pexis/admin${path}`)).text(), 'text/html');
      const problems = checkPage({ url: new URL(`https://example.com/pexis/admin${path}`), document }).filter(
        (f) => f.category === 'accessibility' || f.rule === 'seo/heading-order' || f.rule === 'seo/h1',
      );
      expect(problems, path).toEqual([]);
    }
  });

  it('keeps working when the activity logger throws', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const handler = createHandler({ registry, onAction: () => { throw new Error('boom'); } });
    const res = await handler(new Request('https://example.com/actions/lookup?q=x', { headers: { accept: 'application/json' } }));
    expect(res.status).toBe(200);
    error.mockRestore();
  });
});
