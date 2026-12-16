// In-place updates: forms name a <Region> as their target, and the action
// endpoint answers a person's Px-Target request with that region as the page
// now renders it, through the same registry, checks and events as a page.
import { describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { ActionForm, Region, hasInPlaceForms } from '../src/components.js';
import { raw } from '../src/html.js';
import { css } from '../src/styles.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { renderForm } from '../src/form.js';
import { field } from '../src/schema.js';
import type { ActionEvent, AgentIdentity } from '../src/types.js';

const origin = 'https://example.com';

// The page's own data: the list the region shows, changed by the action.
const notes: string[] = [];

const save = defineAction({
  name: 'save_note',
  title: 'Save a note',
  description: 'Saves a note.',
  risk: 'write',
  public: true,
  input: { title: field.text({ label: 'Title', min: 1, max: 40 }), pinned: field.boolean({ label: 'Pinned' }) },
  run: (input) => {
    if (input.title === 'taken') return invalid({ title: 'That title is taken.' });
    if (input.title === 'boom') throw new Error('boom');
    notes.push(input.title);
    return { message: `Saved “${input.title}”.` };
  },
});
const find = defineAction({ name: 'find_notes', title: 'Find notes', description: 'Finds notes.', risk: 'read', input: { words: field.text({ label: 'Words' }) }, run: (input) => ({ message: `Nothing matches ${input.words}.` }) });
const locked = defineAction({ name: 'locked', title: 'Locked', description: 'Nobody may.', risk: 'write', permission: () => false, input: { title: field.text({ label: 'Title' }) }, run: () => ({ message: 'no' }) });
// One-click forms, one per row: each copy carries its row's values.
const rows = ['a', 'b', 'c'];
const remove = defineAction({ name: 'remove_row', title: 'Remove', description: 'Removes a row.', risk: 'write', public: true, input: { row: field.text({ label: 'Row', max: 1 }) }, run: (input) => { rows.splice(rows.indexOf(input.row), 1); return { message: `Removed ${input.row}.` }; } });
const peopleOnly = defineAction({ name: 'people_only', title: 'People only', description: 'For people.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'hello' }) });

const page = definePage({
  path: '/',
  head: { title: 'Notes', description: 'Notes.' },
  render: ({ ctx }) => {
    const q = ctx.url.searchParams.get('q') ?? '';
    return (
      <>
        <h1>Notes</h1>
        <Region id="note">
          <ul>{notes.map((n) => <li>{n}</li>)}</ul>
          <ActionForm action={save} target="note" />
        </Region>
        <Region id="search">
          <ActionForm action={find} target="search" />
          <ActionForm action={locked} target="search" idPrefix="locked" />
        </Region>
        <Region id="rows">
          {rows.map((r) => <ActionForm action={remove} target="rows" idPrefix={`row-${r}`} values={{ row: r }} />)}
        </Region>
        <Region id="filter">
          <form method="get" action="/" px-target="filter" aria-label="Filter">
            <label for="q">Filter</label>
            <input id="q" name="q" value={q} />
          </form>
          <p>Showing {q || 'everything'}.</p>
        </Region>
      </>
    );
  },
});

const events: ActionEvent[] = [];
const app = createApp({
  origin,
  pages: [page],
  actions: [save, find, locked, peopleOnly, remove],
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
    new Request(`${origin}/actions/${name}`, { method: 'POST', body, headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'note', 'px-page': '/', ...headers } }),
    connection,
  );

describe('<Region> and <ActionForm target>', () => {
  it('renders the region, and the form inside it with ids from the target', async () => {
    const html = await (await app.fetch(new Request(`${origin}/`))).text();
    expect(html).toContain('<div id="note"><ul></ul><form method="post" action="/actions/save_note"');
    expect(html).toMatch(/px-action="save_note"[^>]*px-target="note">/);
    expect(html).toContain('id="note-title"');
    expect(html).toContain('id="locked-title"');
    expect(html).toContain('<!-- in place -->');
  });

  it('tells plugins when a page has none', async () => {
    const plain = createApp({ origin, pages: [definePage({ path: '/', head: { title: 'T', description: 'T.' }, render: () => <ActionForm action={find} /> })], actions: [find], plugins: [definePlugin({ name: 'probe', setup: (api) => api.bodyEnd((ctx) => raw(hasInPlaceForms(ctx) ? 'yes' : 'no')) })] });
    expect(await (await plain.fetch(new Request(`${origin}/`))).text()).toContain('\nno\n');
  });

  it('refuses a bad id, a people-only action and a region id used twice', async () => {
    expect(() => renderForm(save, {}, { target: '1bad' })).toThrow(/must start with a letter/);
    expect(() => renderForm(save, {}, { target: 'x" onclick="y' })).toThrow(/must start with a letter/);
    expect(() => Region({ id: 'x" onclick="y' })).toThrow(/must start with a letter/);
    expect(() => ActionForm({ action: peopleOnly, target: 'a' })).toThrow(/people only/);
    const twice = definePage({ path: '/', head: { title: 'T', description: 'T.' }, render: () => <><Region id="same">a</Region><Region id="same">b</Region></> });
    const bad = createApp({ origin, pages: [twice], actions: [save] });
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      expect((await bad.fetch(new Request(`${origin}/`))).status).toBe(500);
    } finally {
      console.error = original;
    }
    expect(String(errors.flat())).toMatch(/use the id "same"/);
  });
});

describe('the fragment', () => {
  it('answers success with the message, then the region as the page now renders it', async () => {
    const res = await post('save_note', form({ title: 'Shopping', pinned: 'on' }));
    expect(res.status).toBe(200);
    expect(res.headers.get('px-target')).toBe('note');
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    const body = await res.text();
    // The list shows the new note, and the form comes back as the person left it.
    expect(body.startsWith('<ul><li>Shopping</li></ul><p class="px-result" data-kind="ok" tabindex="-1">Saved “Shopping”.</p><form method="post" action="/actions/save_note"')).toBe(true);
    expect(body).not.toContain('<html');
    expect(body).not.toContain('<h1>');
    expect(body).toContain('px-target="note"');
    expect(body).toContain('id="note-title" name="title" required minlength="1" maxlength="40" value="Shopping"');
    expect(body).toMatch(/id="note-pinned"[^>]*checked/);
  });

  it('answers invalid values with the form showing each error, and no alert to compete with focus', async () => {
    const res = await post('save_note', form({ title: '' }));
    expect(res.status).toBe(422);
    const body = await res.text();
    expect(body).toMatch(/^<ul>[\s\S]*<\/ul><p class="px-result" data-kind="error" tabindex="-1">Some values need fixing\.<\/p><form/);
    expect(body).not.toContain('role="alert"');
    expect(body).toMatch(/id="note-title"[^>]*aria-invalid="true"/);
    expect(body).toContain('<p class="px-error" id="note-title-error">');
    // invalid() from run() comes back the same way, with the value kept.
    const taken = await (await post('save_note', form({ title: 'taken', pinned: 'on' }))).text();
    expect(taken).toContain('That title is taken.');
    expect(taken).toMatch(/id="note-pinned"[^>]*checked/);
  });

  it('answers a refusal and a failure with the message and the region, values kept', async () => {
    const refused = await post('locked', form({ title: 'Mine' }), { 'px-target': 'search' });
    expect(refused.status).toBe(403);
    expect(await refused.text()).toMatch(/^<form[\s\S]*id="search-words"[\s\S]*<\/form>\n?<p class="px-result" data-kind="error" tabindex="-1">You are not allowed to do this.<\/p><form[\s\S]*id="locked-title"[^>]*value="Mine"/);
    const original = console.error;
    console.error = () => {};
    try {
      const failed = await post('save_note', form({ title: 'boom' }));
      expect(failed.status).toBe(500);
      expect(await failed.text()).toMatch(/^<ul>[\s\S]*<\/ul><p class="px-result" data-kind="error" tabindex="-1">Something went wrong. Nothing was changed. Please try again.<\/p><form[\s\S]*value="boom"/);
    } finally {
      console.error = original;
    }
  });

  it('marks the message data-kind="ok" or "error", as the notice after a people-only action is marked', async () => {
    const kind = async (res: Response) => (await res.text()).match(/<p class="px-result"( data-kind="(?:ok|error)")? tabindex="-1">/)?.[1];
    expect(await kind(await post('save_note', form({ title: 'Marked' })))).toBe(' data-kind="ok"');
    expect(await kind(await post('save_note', form({ title: '' })))).toBe(' data-kind="error"');
    expect(await kind(await post('locked', form({ title: 'Mine' }), { 'px-target': 'search' }))).toBe(' data-kind="error"');
    expect(await kind(await post('save_note', form({ title: 'Alone' }), { 'px-page': '' }))).toBe(' data-kind="ok"');
  });

  it('keeps a search’s words for a GET read', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/find_notes?words=soup`, { headers: { 'px-target': 'search', 'px-page': '/' } }));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('Nothing matches soup.');
    expect(body).toContain('id="search-words" name="words" required value="soup"');
    expect(body).toContain('action="/actions/find_notes"');
  });

  it('sends the message alone when the page or its region cannot be rendered, so the page keeps its form', async () => {
    for (const page of [null, '/no-such-page', '//evil.example/', 'https://evil.example/']) {
      const res = await post('save_note', form({ title: 'Kept' }), page === null ? { 'px-page': '' } : { 'px-page': page });
      expect(await res.text(), String(page)).toBe('<p class="px-result" data-kind="ok" tabindex="-1">Saved “Kept”.</p>');
    }
    expect(await (await post('save_note', form({ title: 'Elsewhere' }), { 'px-target': 'nowhere' })).text()).toBe('<p class="px-result" data-kind="ok" tabindex="-1">Saved “Elsewhere”.</p>');
  });
});

describe('rendering the page again', () => {
  const secret = definePage({
    path: '/secret',
    head: { title: 'Secret', description: 'Secret.' },
    load: (ctx) => {
      // A page's caching, status and cookies belong to a page load, never to the reply.
      ctx.response.headers.set('cache-control', 'public, max-age=300');
      ctx.response.status = 203;
      return null;
    },
    render: () => (
      <Region id="note">
        <p>Only for staff.</p>
        <ActionForm action={save} target="note" />
      </Region>
    ),
  });
  const guarded = createApp({
    origin,
    pages: [page, secret],
    actions: [save],
    // The app's own middleware guards /secret, as it would a GET of that page.
    middleware: [async (ctx, next) => (ctx.url.pathname === '/secret' && ctx.request.headers.get('x-staff') !== 'yes' ? new Response('No.', { status: 403 }) : next())],
  });
  const send = (pagePath: string, headers: Record<string, string> = {}) =>
    guarded.fetch(new Request(`${origin}/actions/save_note`, { method: 'POST', body: form({ title: 'Guarded' }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'px-target': 'note', 'px-page': pagePath, ...headers } }));

  it('runs the app’s own middleware for the page, so a page it guards stays guarded', async () => {
    const refused = await send('/secret');
    expect(await refused.text()).toBe('<p class="px-result" data-kind="ok" tabindex="-1">Saved “Guarded”.</p>');
    expect(refused.headers.get('px-swap')).toBeNull();
    const allowed = await send('/secret', { 'x-staff': 'yes' });
    expect(allowed.headers.get('px-swap')).toBe('region');
    expect(await allowed.text()).toContain('Only for staff.');
  });

  it('never takes the page’s caching, status or cookies', async () => {
    const res = await send('/secret', { 'x-staff': 'yes' });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});

describe('several forms in one region', () => {
  it('keeps each row’s own values after success, and shows a refusal only on the copy that was sent', async () => {
    const tooLong = await post('remove_row', form({ row: 'bb' }), { 'px-target': 'rows', 'px-form': '1' });
    expect(tooLong.status).toBe(422);
    const body = await tooLong.text();
    expect(body).toMatch(/id="row-b-row"[^>]*aria-invalid="true"/);
    expect(body).toMatch(/id="row-b-row"[^>]*value="bb"/);
    expect(body).toMatch(/id="row-a-row"[^>]*value="a"/);
    expect(body).not.toMatch(/id="row-a-row"[^>]*aria-invalid/);
    const done = await (await post('remove_row', form({ row: 'b' }), { 'px-target': 'rows', 'px-form': '1' })).text();
    expect(done).toContain('Removed b.');
    expect(done).not.toContain('id="row-b-row"');
    expect(done).toMatch(/id="row-c-row"[^>]*value="c"/);
  });

  it('puts the message just before the copy that was sent, where the person is, and at the top when that copy is gone', async () => {
    // Rows a and c are left. A long grid keeps the message in the card that was used.
    const refused = await (await post('remove_row', form({ row: 'cc' }), { 'px-target': 'rows', 'px-form': '1' })).text();
    expect(refused).toMatch(/^<form[^>]*>[\s\S]*id="row-a-row"[\s\S]*<\/form>\n?<p class="px-result" data-kind="error" tabindex="-1">Some values need fixing\.<\/p><form[^>]*>[\s\S]*id="row-c-row"/);
    expect(refused.match(/px-result/g)).toHaveLength(1);
    const done = await (await post('remove_row', form({ row: 'c' }), { 'px-target': 'rows', 'px-form': '1' })).text();
    expect(done.startsWith('<p class="px-result" data-kind="ok" tabindex="-1">Removed c.</p><form')).toBe(true);
    expect(done.match(/px-result/g)).toHaveLength(1);
  });
});

// A grid of deals, one card each. A card's Shortlist form becomes Move back
// once its deal is shortlisted, so the copy that was sent is gone from the
// new markup, while the cards after it still have theirs.
describe('cards whose form changes after the action', () => {
  const shortlisted = new Set<number>();
  const shortlist = defineAction({
    name: 'shortlist_deal',
    title: 'Shortlist',
    description: 'Adds a deal to the shortlist.',
    risk: 'write',
    public: true,
    input: { listing: field.integer({ label: 'Listing', min: 1, hidden: true }), note: field.text({ label: 'Note', max: 5, optional: true }) },
    run: ({ listing }) => {
      shortlisted.add(listing);
      return { message: `Shortlisted deal ${listing}.` };
    },
  });
  const moveBack = defineAction({ name: 'move_back', title: 'Move back to new', description: 'Takes a deal off the shortlist.', risk: 'write', public: true, input: { listing: field.integer({ label: 'Listing', min: 1, hidden: true }) }, run: ({ listing }) => ({ message: `Moved deal ${listing} back.` }) });
  const deals = definePage({
    path: '/deals',
    head: { title: 'Deals', description: 'Deals.' },
    render: () => (
      <Region id="deals">
        {[1, 2, 3].map((n) => (
          <article id={`deal-${n}`}>
            {shortlisted.has(n) ? <ActionForm action={moveBack} values={{ listing: n }} idPrefix={`back-${n}`} target="deals" /> : <ActionForm action={shortlist} values={{ listing: n }} idPrefix={`deal-${n}-f`} target="deals" />}
          </article>
        ))}
      </Region>
    ),
  });
  const grid = createApp({ origin, pages: [deals], actions: [shortlist, moveBack] });
  const send = (values: Record<string, string>, index: string) =>
    grid.fetch(new Request(`${origin}/actions/shortlist_deal`, { method: 'POST', body: form(values), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'deals', 'px-page': '/deals', 'px-form': index } }));

  it('shows a refusal on the copy for the same record, never on the next card', async () => {
    // Card 2 sent, counted as the first copy by a page whose card 1 changed since it loaded.
    const body = await (await send({ listing: '2', note: 'too long' }, '0')).text();
    expect(body).toMatch(/<article id="deal-1"><form[^>]*>[\s\S]*?<\/form>\n?<\/article><article id="deal-2"><p class="px-result" data-kind="error"/);
    expect(body).toMatch(/id="deal-2-f-note"[^>]*aria-invalid="true"[^>]*value="too long"/);
    expect(body).not.toMatch(/id="deal-1-f-note"[^>]*value="too long"/);
  });

  // PEX-153: a random request id made each copy unmatched, so a refusal lost the errors and what was typed.
  it('keeps the errors, the values and the same request id with a once-only field', async () => {
    const seen: string[] = [];
    const note = defineAction({
      name: 'add_deal_note',
      title: 'Add a note',
      description: 'Adds a note to a deal.',
      risk: 'write',
      public: true,
      input: { listing: field.integer({ label: 'Listing', min: 1, hidden: true }), request: field.text({ label: 'Request', hidden: 'once' }), note: field.text({ label: 'Note', max: 5 }) },
      run: ({ request }) => {
        seen.push(request);
        return { message: 'Added.' };
      },
    });
    const page = definePage({ path: '/notes', head: { title: 'Notes', description: 'Notes.' }, render: () => <Region id="notes">{[1, 2].map((n) => <ActionForm action={note} values={{ listing: n }} idPrefix={`n${n}`} target="notes" />)}</Region> });
    const notes = createApp({ origin, pages: [page], actions: [note] });
    const html = await (await notes.fetch(new Request(`${origin}/notes`))).text();
    const ids = [...html.matchAll(/name="request"[^>]*value="([0-9a-f-]{36})"/g)].map((m) => m[1]);
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
    const sendNote = (values: Record<string, string>) => notes.fetch(new Request(`${origin}/actions/add_deal_note`, { method: 'POST', body: form(values), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'notes', 'px-page': '/notes', 'px-form': '1' } }));
    const refused = await (await sendNote({ listing: '2', request: ids[1]!, note: 'too long' })).text();
    expect(refused).toMatch(/<p class="px-result" data-kind="error"[^>]*>[^<]*<\/p><form[^>]*>[\s\S]*?id="n2-note"[^>]*aria-invalid="true"[^>]*value="too long"/);
    expect(refused).toContain(`value="${ids[1]}"`);
    // A caller that sends none, such as a script, gets one.
    await notes.fetch(new Request(`${origin}/actions/add_deal_note`, { method: 'POST', body: JSON.stringify({ listing: 1, note: 'ok' }), headers: { origin, 'content-type': 'application/json', accept: 'application/json', 'sec-fetch-site': 'same-origin' } }));
    expect(seen.at(-1)).toMatch(/^[0-9a-f-]{36}$/);
    expect(() => defineAction({ name: 'bad_once', title: 'Bad', description: 'Bad.', risk: 'write', public: true, input: { n: field.integer({ label: 'N', hidden: 'once' }) }, run: () => ({ message: 'x' }) })).toThrow(/only text fields/);
  });

  it('puts the message at the top of the region when the copy that was sent is gone', async () => {
    const body = await (await send({ listing: '1' }, '0')).text();
    expect(body.startsWith('<p class="px-result" data-kind="ok" tabindex="-1">Shortlisted deal 1.</p>')).toBe(true);
    expect(body.match(/px-result/g)).toHaveLength(1);
    // Card 2's form keeps its own record.
    expect(body).toMatch(/id="deal-2-f-listing"[^>]*value="2"/);
  });
});

describe('a page sent in place', () => {
  it('answers a GET form that goes to a page with its region, and the address it shows', async () => {
    const res = await app.fetch(new Request(`${origin}/?q=soup`, { headers: { 'px-target': 'filter', accept: 'text/html' } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('px-target')).toBe('filter');
    expect(res.headers.get('px-url')).toBe('/?q=soup');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.text();
    expect(body).toContain('<p>Showing soup.</p>');
    expect(body).toContain('value="soup"');
    expect(body).not.toContain('<h1>');
  });

  it('is the whole page without the header, or for a region the page does not have', async () => {
    expect(await (await app.fetch(new Request(`${origin}/?q=soup`))).text()).toContain('<!doctype html>');
    const missing = await app.fetch(new Request(`${origin}/?q=soup`, { headers: { 'px-target': 'nowhere' } }));
    expect(missing.headers.get('px-target')).toBeNull();
    expect(await missing.text()).toContain('<!doctype html>');
  });
});

describe('the fragment, continued', () => {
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
    expect(await large.text()).toMatch(/^<p class="px-result" data-kind="error" tabindex="-1">[^<]+<\/p>$/);
    const limited = await send('title=x');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).not.toBeNull();
    expect(await limited.text()).toMatch(/^<p class="px-result" data-kind="error" tabindex="-1">Too many requests\. Please wait \d+ seconds and try again\.<\/p>$/);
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
      expect(await res.text()).toBe('<p class="px-result" data-kind="error" tabindex="-1">This took too long. Please try again in a moment.</p>');
    } finally {
      console.error = original;
    }
  });
});

describe('a link in the result', () => {
  const launch = defineAction({
    name: 'launch',
    title: 'Launch',
    description: 'Launches.',
    risk: 'write',
    public: true,
    input: { to: field.text({ label: 'To', optional: true }) },
    run: (input) => ({ message: 'Launched.', link: { href: input.to ?? '/launches/L-1?from=form#top', text: 'See the report' } }),
  });
  const reportPage = definePage({ path: '/', head: { title: 'R', description: 'R.' }, render: () => <Region id="go"><ActionForm action={launch} target="go" /></Region> });
  const linked = createApp({ origin, pages: [reportPage], actions: [launch] });
  const send = (body: Record<string, string>, headers: Record<string, string>) =>
    linked.fetch(new Request(`${origin}/actions/launch`, { method: 'POST', body: new URLSearchParams(body), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers } }));

  it('shows it with the message on the page and in place, and gives agents an absolute URL', async () => {
    const page = await (await send({}, {})).text();
    expect(page).toContain('<p><a href="/launches/L-1?from=form#top">See the report</a></p>');
    const fragment = await (await send({}, { 'px-target': 'go', 'px-page': '/' })).text();
    expect(fragment.startsWith('<p class="px-result" data-kind="ok" tabindex="-1">Launched. <a href="/launches/L-1?from=form#top">See the report</a></p>')).toBe(true);
    const agent = await (await send({}, { accept: 'application/json' })).json();
    expect(agent).toEqual({ ok: true, message: 'Launched.', link: { href: `${origin}/launches/L-1?from=form#top`, text: 'See the report' } });
  });

  it('drops a link that leaves the site, and logs it', async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      for (const to of ['javascript:alert(1)', 'https://evil.example/x', '//evil.example/x', 'data:text/html,hi']) {
        const res = await send({ to }, { accept: 'application/json' });
        expect(await res.json(), to).toEqual({ ok: true, message: 'Launched.' });
        const page = await (await send({ to }, {})).text();
        expect(page, to).not.toContain('See the report');
      }
    } finally {
      console.error = original;
    }
    expect(String(errors.flat())).toMatch(/not on this site/);
  });
});

// A class first used by the new content (a list empty at load) has no rules on
// the page yet: the fragment brings them, once.
describe('styles for content that is new to the page', () => {
  const row = css`padding: 0.5rem; color: rebeccapurple;`;
  const heading = css`font-weight: 700;`;
  const saved: string[] = [];
  const add = defineAction({ name: 'add_row', title: 'Add', description: 'Adds a row.', risk: 'write', public: true, input: { title: field.text({ label: 'Title' }) }, run: (input) => { saved.push(input.title); return { message: 'Added.' }; } });
  const listPage = definePage({
    path: '/rows',
    head: { title: 'Rows', description: 'Rows.' },
    render: () => (
      <Region id="list">
        <h2 class={heading}>Rows</h2>
        <ul>{saved.map((t) => <li class={row}>{t}</li>)}</ul>
        <ActionForm action={add} target="list" />
      </Region>
    ),
  });
  const styled = createApp({ origin, pages: [listPage], actions: [add] });
  const send = (headers: Record<string, string> = {}) =>
    styled.fetch(new Request(`${origin}/actions/add_row`, { method: 'POST', body: form({ title: 'One' }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'list', 'px-page': '/rows', ...headers } }));

  it('names the sheets a page has on its style element', async () => {
    saved.length = 0;
    const html = await (await styled.fetch(new Request(`${origin}/rows`))).text();
    expect(html).toMatch(new RegExp(`<style nonce="[^"]+" px-sheets="${heading.className}">`));
    expect(html).not.toContain(row.className);
  });

  it('sends the rules for a class the page does not have, before the region', async () => {
    saved.length = 0;
    const body = await (await send({ 'px-sheets': heading.className })).text();
    expect(body.startsWith(`<style px-sheets="${row.className}">${row.text}</style>`)).toBe(true);
    // Only once, and never what the page already has.
    expect(body.split(row.text)).toHaveLength(2);
    expect(body).not.toContain(heading.text);
  });

  it('sends nothing the page says it has', async () => {
    saved.length = 0;
    const body = await (await send({ 'px-sheets': `${heading.className} ${row.className}` })).text();
    expect(body).not.toContain('<style');
  });

  it('sends the rules with a page sent in place', async () => {
    saved.length = 1;
    const res = await styled.fetch(new Request(`${origin}/rows`, { headers: { 'px-target': 'list', 'px-sheets': heading.className } }));
    expect(await res.text()).toMatch(new RegExp(`^<style px-sheets="${row.className}">`));
  });
});

// An action that shows its text as it goes: in place, with JavaScript on.
describe('text shown while an action runs', () => {
  let cookie = false;
  let wait = 0;
  const steps = defineAction({
    name: 'ask_assistant',
    title: 'Ask',
    description: 'Answers a question.',
    risk: 'write',
    public: true,
    timeoutSeconds: 0.2,
    input: { question: field.text({ label: 'Question', max: 200 }) },
    run: async (input, ctx) => {
      if (input.question === 'quick') return { message: 'Quick answer.' };
      ctx.partial('Maple');
      ctx.partial('Maple Street <b>');
      ctx.partial('Oak');
      if (cookie) ctx.response.headers.append('set-cookie', 'late=1; Path=/');
      if (wait) await new Promise((r) => setTimeout(r, wait));
      return { message: `Answered ${input.question}.` };
    },
  });
  const assistantPage = definePage({ path: '/assistant', head: { title: 'Assistant', description: 'Assistant.' }, render: () => <><Region id="badge">Ready</Region><Region id="chat"><ActionForm action={steps} target="chat" also={['badge']} /></Region></> });
  const streamed = createApp({ origin, pages: [assistantPage], actions: [steps] });
  const ask = (question: string, headers: Record<string, string> = {}) =>
    streamed.fetch(new Request(`${origin}/actions/ask_assistant`, { method: 'POST', body: form({ question }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', accept: 'text/html', 'px-target': 'chat', 'px-page': '/assistant', 'px-stream': '1', ...headers } }));
  const eventsOf = (text: string) => text.split('\n\n').filter(Boolean).filter((b) => !b.startsWith(':')).map((b) => {
    const [event, data] = b.split('\n');
    return [event!.replace('event: ', ''), JSON.parse(data!.replace('data: ', ''))] as const;
  });

  it('streams the text as it changes, then the region as the page renders it', async () => {
    const res = await ask('yield');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('px-target')).toBe('chat');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toBe("default-src 'none'; frame-ancestors 'none'");
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    const events = eventsOf(await res.text());
    // Only the added text while it grows; the whole text when it starts over.
    expect(events.slice(0, 3)).toEqual([['append', 'Maple'], ['append', ' Street <b>'], ['replace', 'Oak']]);
    const [kind, done] = events[3]!;
    expect(kind).toBe('done');
    expect(done.status).toBe(200);
    expect(done.swap).toBe('region');
    // The same fragment the action sends without streaming.
    const plain = await (await ask('yield', { 'px-stream': '' })).text();
    expect(done.html).toBe(plain);
    expect(done.html).toContain('Answered yield.');
    expect(events).toHaveLength(4);
  });

  // PEX-159: a script asking for JSON got no text, only the whole result at the end.
  it('streams the text to a script that asks for JSON, then the action’s JSON result', async () => {
    const json = (question: string, stream: string) =>
      streamed.fetch(new Request(`${origin}/actions/ask_assistant`, { method: 'POST', body: JSON.stringify({ question }), headers: { origin, 'content-type': 'application/json', accept: 'application/json', 'px-stream': stream } }));
    const res = await json('yield', '1');
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('px-target')).toBeNull();
    const events = eventsOf(await res.text());
    expect(events.slice(0, 3)).toEqual([['append', 'Maple'], ['append', ' Street <b>'], ['replace', 'Oak']]);
    const plain = await (await json('yield', '')).json();
    expect(events[3]).toEqual(['done', { status: 200, result: plain }]);
    expect(plain).toMatchObject({ ok: true, message: 'Answered yield.' });
    // An action that finishes before any text answers with plain JSON.
    const quick = await json('quick', '1');
    expect(quick.headers.get('content-type')).toContain('application/json');
    expect(await quick.json()).toMatchObject({ ok: true, message: 'Quick answer.' });
  });

  it('names the other regions it added in the last event', async () => {
    const events = eventsOf(await (await ask('yield', { 'px-also': 'badge' })).text());
    const [kind, done] = events.at(-1)!;
    expect(kind).toBe('done');
    expect(done.also).toBe('badge');
    expect(done.html.endsWith('<template px-region="badge">Ready</template>')).toBe(true);
    expect(eventsOf(await (await ask('yield')).text()).at(-1)![1].also).toBeNull();
  });

  it('answers as before when the action finishes without text, or the script cannot read a stream', async () => {
    const quick = await ask('quick');
    expect(quick.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(await quick.text()).toContain('Quick answer.');
    const plain = await ask('yield', { 'px-stream': '' });
    expect(plain.headers.get('content-type')).toBe('text/html; charset=utf-8');
    // A form sent without JavaScript, a script asking for JSON without Px-Stream, an agent: the whole result, no text on the way.
    const noScript = await streamed.fetch(new Request(`${origin}/actions/ask_assistant`, { method: 'POST', body: form({ question: 'yield' }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'px-stream': '1' } }));
    expect(noScript.headers.get('content-type')).not.toContain('event-stream');
    const json = await ask('yield', { accept: 'application/json', 'px-stream': '' });
    expect(await json.json()).toMatchObject({ ok: true, message: 'Answered yield.' });
  });

  it('ends with the time limit’s message when the action runs too long', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    wait = 400;
    try {
      const events = eventsOf(await (await ask('slow')).text());
      expect(events.at(-1)![0]).toBe('done');
      expect(events.at(-1)![1]).toMatchObject({ status: 503 });
      expect(events.at(-1)![1].html).toContain('This took too long.');
    } finally {
      wait = 0;
      error.mockRestore();
    }
  });

  it('says so when a cookie was set after the text went out, without its value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    cookie = true;
    try {
      await (await ask('yield')).text();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0])).toContain('ask_assistant');
      expect(String(warn.mock.calls[0])).not.toContain('late=1');
    } finally {
      cookie = false;
      warn.mockRestore();
    }
  });
});
