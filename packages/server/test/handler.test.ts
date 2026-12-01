import { describe, expect, it } from 'vitest';
import { createHandler } from '../src/handler.js';
import { escapeHtml, html } from '../src/html.js';
import { createRegistry, defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const greet = defineAction({
  name: 'greet',
  title: 'Say hello',
  description: 'Greets a person by name.',
  risk: 'write',
  input: { name: field.text({ label: 'Name', min: 1 }) },
  permission: ({ request }) => request.headers.get('x-blocked') !== 'yes',
  run: ({ name }) => ({ message: `Hello, ${name}.`, data: { name } }),
});

const lookup = defineAction({
  name: 'lookup',
  title: 'Look up',
  description: 'Looks something up.',
  risk: 'read',
  input: { q: field.text({ label: 'Query' }) },
  run: ({ q }) => ({ message: `Results for ${q}` }),
});

const handler = createHandler({ registry: createRegistry([greet, lookup]) });
const base = 'http://localhost';

function post(path: string, body: Record<string, string>, headers: Record<string, string> = {}): Request {
  return new Request(base + path, { method: 'POST', body: new URLSearchParams(body), headers });
}

describe('createHandler', () => {
  it('runs an action and replies with JSON when asked', async () => {
    const res = await handler(post('/actions/greet', { name: 'Ada' }, { accept: 'application/json' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, message: 'Hello, Ada.', data: { name: 'Ada' } });
  });

  it('replies with HTML for a person, escaping the message', async () => {
    const res = await handler(post('/actions/greet', { name: '<script>x</script>' }));
    const text = await res.text();
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(text).toContain('Hello, &lt;script&gt;x&lt;/script&gt;.');
    expect(text).not.toContain('<script>x');
  });

  it('returns 422 with field errors', async () => {
    const res = await handler(post('/actions/greet', { name: '' }, { accept: 'application/json' }));
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual({ name: 'Name is required.' });
  });

  it('re-renders the form with errors for a person', async () => {
    const res = await handler(post('/actions/greet', { name: '' }));
    const text = await res.text();
    expect(res.status).toBe(422);
    expect(text).toContain('aria-invalid="true"');
    expect(text).toContain('Name is required.');
  });

  it('enforces the permission check', async () => {
    const res = await handler(post('/actions/greet', { name: 'Ada' }, { accept: 'application/json', 'x-blocked': 'yes' }));
    expect(res.status).toBe(403);
  });

  it('uses GET for read actions and rejects the wrong method', async () => {
    const ok = await handler(new Request(`${base}/actions/lookup?q=pasta`, { headers: { accept: 'application/json' } }));
    expect((await ok.json()).message).toBe('Results for pasta');
    const wrong = await handler(post('/actions/lookup', { q: 'pasta' }));
    expect(wrong.status).toBe(405);
  });

  it('returns 404 for an unknown action', async () => {
    const res = await handler(post('/actions/nope', {}, { accept: 'application/json' }));
    expect(res.status).toBe(404);
  });

  it('publishes tool descriptors', async () => {
    const res = await handler(new Request(`${base}/pexis/actions.json`));
    const body = await res.json();
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(['greet', 'lookup']);
  });
});

describe('defineAction', () => {
  it('rejects bad names', () => {
    expect(() =>
      defineAction({ name: 'Bad-Name', title: 't', description: 'd', risk: 'read', input: {}, run: () => ({ message: '' }) }),
    ).toThrow();
  });

  it('forces confirmation for irreversible actions', () => {
    const a = defineAction({
      name: 'delete_all',
      title: 'Delete',
      description: 'Deletes everything.',
      risk: 'irreversible',
      confirm: false,
      input: {},
      run: () => ({ message: '' }),
    });
    expect(a.confirm).toBe(true);
  });
});

describe('html', () => {
  it('escapes interpolated values, including quotes', () => {
    expect(html`<a title="${'" onmouseover="x'}">${'<b>'}</a>`.value).toBe(
      `<a title="${escapeHtml('" onmouseover="x')}">&lt;b&gt;</a>`,
    );
  });
});
