// In-place updates: <ActionForm target> renders a region around the form, and
// the action endpoint answers a person's Px-Target request with an HTML
// fragment for it, through the same registry, checks and events as a page.
import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { ActionForm, hasInPlaceForms } from '../src/components.js';
import { raw } from '../src/html.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { renderForm } from '../src/form.js';
import { field } from '../src/schema.js';
import type { ActionEvent, AgentIdentity } from '../src/types.js';

const origin = 'https://example.com';

const save = defineAction({
  name: 'save_note',
  title: 'Save a note',
  description: 'Saves a note.',
  risk: 'write',
  public: true,
  input: { title: field.text({ label: 'Title', min: 1, max: 40 }), pinned: field.boolean({ label: 'Pinned' }) },
  run: (input) => (input.title === 'taken' ? invalid({ title: 'That title is taken.' }) : input.title === 'boom' ? (() => { throw new Error('boom'); })() : { message: `Saved “${input.title}”.` }),
});
const find = defineAction({ name: 'find_notes', title: 'Find notes', description: 'Finds notes.', risk: 'read', input: { words: field.text({ label: 'Words' }) }, run: (input) => ({ message: `Nothing matches ${input.words}.` }) });
const locked = defineAction({ name: 'locked', title: 'Locked', description: 'Nobody may.', risk: 'write', permission: () => false, input: { title: field.text({ label: 'Title' }) }, run: () => ({ message: 'no' }) });
const peopleOnly = defineAction({ name: 'people_only', title: 'People only', description: 'For people.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'hello' }) });

const page = definePage({
  path: '/',
  head: { title: 'Notes', description: 'Notes.' },
  render: () => (
    <>
      <ActionForm action={save} target="note" />
      <ActionForm action={find} />
    </>
  ),
});

const events: ActionEvent[] = [];
const app = createApp({
  origin,
  pages: [page],
  actions: [save, find, locked, peopleOnly],
  plugins: [
    definePlugin({
      name: 'probe',
      setup(api) {
        api.onAction((e) => events.push(e));
        api.bodyEnd((ctx) => raw(hasInPlaceForms(ctx) ? '<!-- in place -->' : '<!-- none -->'));
      },
    }),
  ],
});

const form = (values: Record<string, string>) => new URLSearchParams(values);
const post = (name: string, body: URLSearchParams | string, headers: Record<string, string> = {}, connection = {}) =>
  app.fetch(
    new Request(`${origin}/actions/${name}`, { method: 'POST', body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'note', ...headers } }),
    connection,
  );

describe('<ActionForm target>', () => {
  it('renders the region around the form, with ids from the target', async () => {
    const html = await (await app.fetch(new Request(`${origin}/`))).text();
    expect(html).toContain('<div id="note"><form method="post" action="/actions/save_note"');
    expect(html).toMatch(/px-action="save_note"[^>]*px-target="note">/);
    expect(html).toContain('id="note-title"');
    expect(html).toContain('<!-- in place -->');
  });

  it('tells plugins when a page has none', async () => {
    const plain = createApp({ origin, pages: [definePage({ path: '/', head: { title: 'T', description: 'T.' }, render: () => <ActionForm action={find} /> })], actions: [find], plugins: [definePlugin({ name: 'probe', setup: (api) => api.bodyEnd((ctx) => raw(hasInPlaceForms(ctx) ? 'yes' : 'no')) })] });
    expect(await (await plain.fetch(new Request(`${origin}/`))).text()).toContain('\nno\n');
  });

  it('refuses a bad id, idPrefix as well, a people-only action and an id used twice', async () => {
    expect(() => renderForm(save, {}, { target: '1bad' })).toThrow(/must start with a letter/);
    expect(() => renderForm(save, {}, { target: 'x" onclick="y' })).toThrow(/must start with a letter/);
    expect(() => ActionForm({ action: save, target: 'a', idPrefix: 'b' })).toThrow(/not both/);
    expect(() => ActionForm({ action: peopleOnly, target: 'a' })).toThrow(/people only/);
    const twice = definePage({ path: '/', head: { title: 'T', description: 'T.' }, render: () => <><ActionForm action={save} target="same" /><ActionForm action={find} target="same" /></> });
    const bad = createApp({ origin, pages: [twice], actions: [save, find] });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      expect((await bad.fetch(new Request(`${origin}/`))).status).toBe(500);
    } finally {
      console.error = original;
    }
    expect(String(errors.flat())).toMatch(/use the target "same"/);
  });

});

describe('the fragment', () => {
  it('answers success with the message, then the form with the values sent', async () => {
    const res = await post('save_note', form({ title: 'Shopping', pinned: 'on' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('px-target')).toBe('note');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    const body = await res.text();
    expect(body.startsWith('<p class="px-result" role="status" tabindex="-1">Saved “Shopping”.</p><form method="post" action="/actions/save_note"')).toBe(true);
    expect(body).not.toContain('<html');
    expect(body).toContain('px-target="note"');
    expect(body).toContain('id="note-title" name="title" required minlength="1" maxlength="40" value="Shopping"');
    expect(body).toMatch(/id="note-pinned"[^>]*checked/);
  });

  it('answers invalid values with the form showing each error, and no alert to compete with focus', async () => {
    const res = await post('save_note', form({ title: '' }));
    expect(res.status).toBe(422);
    const body = await res.text();
    expect(body.startsWith('<p class="px-result" tabindex="-1">Some values need fixing.</p><form')).toBe(true);
    expect(body).not.toContain('role="alert"');
    expect(body).toMatch(/id="note-title"[^>]*aria-invalid="true"/);
    expect(body).toContain('<p class="px-error" id="note-title-error">');
    // invalid() from run() comes back the same way.
    expect(await (await post('save_note', form({ title: 'taken' }))).text()).toContain('That title is taken.');
  });

  it('answers a refusal and a failure with the message and the form, values kept', async () => {
    const refused = await post('locked', form({ title: 'Mine' }));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toMatch(/^<p class="px-result" tabindex="-1">You are not allowed to do this.<\/p><form[\s\S]*value="Mine"/);
    const original = console.error;
    console.error = () => {};
    try {
      const failed = await post('save_note', form({ title: 'boom' }));
      expect(failed.status).toBe(500);
      expect(await failed.text()).toMatch(/^<p class="px-result" tabindex="-1">Something went wrong. Nothing was changed. Please try again.<\/p><form/);
    } finally {
      console.error = original;
    }
  });

  it('keeps a search’s words for a GET read', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/find_notes?words=soup`, { headers: { 'px-target': 'search' } }));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('Nothing matches soup.');
    expect(body).toContain('id="search-words" name="words" required value="soup"');
    expect(body).toContain('action="/actions/find_notes"');
  });

  it('goes through the same registry: one event, as a form', async () => {
    events.length = 0;
    await post('save_note', form({ title: 'Once' }));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ action: 'save_note', via: 'form', outcome: 'done', status: 200, fields: ['title'] });
  });

  it('is a page without the header, JSON when asked for JSON, and a page for an unusable id', async () => {
    const page = await post('save_note', form({ title: 'A' }), { 'px-target': '' });
    expect(page.headers.get('px-target')).toBeNull();
    expect(await page.text()).toContain('<!doctype html>');
    const json = await post('save_note', form({ title: 'A' }), { accept: 'application/json' });
    expect(await json.json()).toEqual({ ok: true, message: 'Saved “A”.' });
    const odd = await post('save_note', form({ title: 'A' }), { 'px-target': 'no spaces allowed' });
    expect(odd.headers.get('px-target')).toBeNull();
    expect(await odd.text()).toContain('<!doctype html>');
  });

  it('never goes to a token agent or a people-only action', async () => {
    const agent: AgentIdentity = { user: { id: 'u1' }, clientId: 'https://client.example/meta.json', scopes: ['actions:write'], grantId: 'g1' };
    const res = await post('save_note', form({ title: 'A' }), {}, { agent });
    // A token agent gets what it would without the header: never a fragment.
    expect(res.headers.get('px-target')).toBeNull();
    expect(await res.text()).toContain('<!doctype html>');
    const person = await post('people_only', form({}));
    expect(person.headers.get('px-target')).toBeNull();
    expect(await person.text()).toContain('<!doctype html>');
  });

  it('is still refused across sites', async () => {
    const res = await post('save_note', form({ title: 'A' }), { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
    expect(res.headers.get('px-target')).toBeNull();
  });

  it('sends the message alone when the input was never read, so the page keeps its form', async () => {
    const tight = createApp({ origin, actions: [save], security: { maxBodyBytes: 20, rateLimit: { actions: { limit: 1, windowSeconds: 60 } } } });
    const send = (body: string) =>
      tight.fetch(new Request(`${origin}/actions/save_note`, { method: 'POST', body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'px-target': 'note' } }), { clientAddress: '203.0.113.7' });
    const large = await send('title=far+too+long+for+the+limit');
    expect(large.status).toBe(413);
    expect(large.headers.get('px-target')).toBe('note');
    expect(await large.text()).toMatch(/^<p class="px-result" tabindex="-1">[^<]+<\/p>$/);
    const limited = await send('title=x');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect(await limited.text()).toMatch(/^<p class="px-result" tabindex="-1">Too many requests\. Please wait \d+ seconds and try again\.<\/p>$/);
  });

  it('sends the message alone past the time limit', async () => {
    const slow = defineAction({ name: 'slow', title: 'Slow', description: 'Slow.', risk: 'write', public: true, input: {}, run: () => new Promise((resolve) => setTimeout(() => resolve({ message: 'late' }), 200)) });
    const timed = createApp({ origin, actions: [slow], security: { timeoutSeconds: 0.05 } });
    const original = console.error;
    console.error = () => {};
    try {
      const res = await timed.fetch(new Request(`${origin}/actions/slow`, { method: 'POST', body: '', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'px-target': 'slow-region' } }));
      expect(res.status).toBe(503);
      expect(res.headers.get('px-target')).toBe('slow-region');
      expect(await res.text()).toBe('<p class="px-result" tabindex="-1">This took too long. Please try again in a moment.</p>');
    } finally {
      console.error = original;
    }
  });
});
