// People-only actions cannot update in place, so after one the person goes
// back to the page they were on and sees the outcome there once (PEX-83).
import { describe, expect, it } from 'vitest';
import { createApp, definePlugin, setNotice } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const join = defineAction({
  name: 'join',
  title: 'Join',
  description: 'Joins a crew.',
  risk: 'write',
  public: true,
  agents: false,
  input: { name: field.text({ label: 'Name', max: 20 }) },
  run: (input) => ({ message: `Welcome aboard, ${input.name}.`, link: { href: '/crew', text: 'Your crew' } }),
});
const demo = definePage({ path: '/demo', head: { title: 'Demo', description: 'Demo.' }, render: () => <><h1>Demo</h1><ActionForm action={join} /></> });
const app = createApp({ origin, pages: [demo], actions: [join] });

const send = (headers: Record<string, string>, name = 'Grace') =>
  app.fetch(new Request(`${origin}/actions/join`, { method: 'POST', body: new URLSearchParams({ name }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...headers } }));
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('__Host-pexis_notice='))!;

describe('after a people-only action', () => {
  it('goes back to the page it was sent from, which shows the message once, focused', async () => {
    const res = await send({ referer: `${origin}/demo?tab=2` });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/demo?tab=2');
    const set = res.headers.getSetCookie()[0]!;
    expect(set).toMatch(/^__Host-pexis_notice=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60; Secure$/);
    // Never in the URL: messages can hold personal details.
    expect(res.headers.get('location')).not.toContain('Welcome');

    const page = await app.fetch(new Request(`${origin}/demo?tab=2`, { headers: { cookie: cookieOf(res) } }));
    const html = await page.text();
    expect(html).toContain('<p class="px-notice" data-kind="ok" tabindex="-1" autofocus>Welcome aboard, Grace. <a href="/crew">Your crew</a></p><h1>Demo</h1>');
    expect(page.headers.get('cache-control')).toContain('no-store');
    // Shown once: the same response clears the cookie.
    expect(page.headers.getSetCookie().some((c) => c.startsWith('__Host-pexis_notice=;') && c.includes('Max-Age=0'))).toBe(true);
    expect(await (await app.fetch(new Request(`${origin}/demo`))).text()).not.toContain('px-notice');
  });

  it('shows the full result page without a usable page to go back to', async () => {
    for (const referer of [undefined, 'https://evil.example/demo', `${origin}/actions/join`, 'not a url']) {
      const res = await send(referer ? { referer } : {});
      expect(res.status, String(referer)).toBe(200);
      expect(await res.text()).toContain('Welcome aboard, Grace.');
    }
  });

  it('shows invalid values on the form, as before', async () => {
    const res = await send({ referer: `${origin}/demo` }, 'x'.repeat(30));
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('aria-invalid="true"');
  });

  it('goes back with an error notice when run() refuses a hand-written form, or fails', async () => {
    const sell = defineAction({
      name: 'sell',
      title: 'Sell',
      description: 'Marks a car sold.',
      risk: 'write',
      public: true,
      agents: false,
      errorsGoBack: true,
      input: { car: field.text({ label: 'Car', max: 20 }) },
      run: (input) => {
        if (input.car === 'boom') throw new Error('database down');
        return input.car === 'sold' ? invalid('That car was sold an hour ago. Nothing was changed.') : { message: 'Sold.' };
      },
    });
    const shop = createApp({ origin, pages: [demo], actions: [join, sell] });
    const post = (car: string, accept = 'text/html') =>
      shop.fetch(new Request(`${origin}/actions/sell`, { method: 'POST', body: new URLSearchParams({ car }), headers: { origin, accept, referer: `${origin}/demo`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } }));
    const shown = async (res: Response) => (await (await shop.fetch(new Request(`${origin}/demo`, { headers: { cookie: cookieOf(res) } }))).text()).match(/<p class="px-notice"[^>]*>.*?<\/p>/)![0];

    const refused = await post('sold');
    expect(refused.status).toBe(303);
    expect(await shown(refused)).toBe('<p class="px-notice" data-kind="error" tabindex="-1" autofocus>That car was sold an hour ago. Nothing was changed.</p>');
    expect(await shown(await post('boom'))).toBe('<p class="px-notice" data-kind="error" tabindex="-1" autofocus>Something went wrong. Nothing was changed. Please try again.</p>');
    expect(await shown(await post('ok'))).toBe('<p class="px-notice" data-kind="ok" tabindex="-1" autofocus>Sold.</p>');
  });

  it('answers scripts and other callers with the refusal message', async () => {
    const hold = defineAction({
      name: 'hold',
      title: 'Hold',
      description: 'Holds a car for a buyer.',
      risk: 'write',
      public: true,
      input: { car: field.text({ label: 'Car', max: 20 }) },
      run: () => invalid('That car is already on hold.'),
    });
    const shop = createApp({ origin, actions: [hold] });
    const res = await shop.fetch(new Request(`${origin}/actions/hold`, { method: 'POST', body: JSON.stringify({ car: 'a' }), headers: { origin, accept: 'application/json', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' } }));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ ok: false, message: 'That car is already on hold.', errors: {} });
    expect(() => invalid('  ')).toThrow(/say what is wrong/);
  });

  // PEX-156: refused with only a message, the person kept nothing they typed.
  it('shows the form again with what was typed when refused with only a message', async () => {
    const book = defineAction({ name: 'book', title: 'Book', description: 'Books a slot.', risk: 'write', public: true, agents: false, input: { name: field.text({ label: 'Name', max: 20 }), note: field.text({ label: 'Note', optional: true }) }, run: () => invalid('That slot was just taken.') });
    const shop = createApp({ origin, pages: [demo], actions: [join, book] });
    const res = await shop.fetch(new Request(`${origin}/actions/book`, { method: 'POST', body: new URLSearchParams({ name: 'Grace', note: 'Window seat' }), headers: { origin, referer: `${origin}/demo`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate' } }));
    expect(res.status).toBe(422);
    const html = await res.text();
    expect(html).toContain('<p role="alert">That slot was just taken.</p>');
    expect(html).toMatch(/name="name"[^>]*value="Grace"/);
    expect(html).toContain('Window seat');
    // A hand-written form still goes back, with the message in the notice.
    const handWritten = defineAction({ ...book, name: 'book_by_hand', errorsGoBack: true });
    const back = await createApp({ origin, pages: [demo], actions: [join, handWritten] }).fetch(new Request(`${origin}/actions/book_by_hand`, { method: 'POST', body: new URLSearchParams({ name: 'Grace' }), headers: { origin, referer: `${origin}/demo`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } }));
    expect(back.status).toBe(303);
  });

  it('sends invalid values back to a hand-written form when asked, naming each field', async () => {
    const note = defineAction({ name: 'note', title: 'Note', description: 'Adds a note.', risk: 'write', public: true, agents: false, errorsGoBack: true, input: { text: field.text({ label: 'Note', max: 5 }) }, run: () => ({ message: 'Saved.' }) });
    const shop = createApp({ origin, pages: [demo], actions: [join, note] });
    const res = await shop.fetch(new Request(`${origin}/actions/note`, { method: 'POST', body: new URLSearchParams({ text: 'far too long' }), headers: { origin, referer: `${origin}/demo`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } }));
    expect(res.status).toBe(303);
    const html = await (await shop.fetch(new Request(`${origin}/demo`, { headers: { cookie: cookieOf(res) } }))).text();
    expect(html).toMatch(/<p class="px-notice" data-kind="error" tabindex="-1" autofocus>Some values need fixing\. Note: [^<]+<\/p>/);
    expect(() => defineAction({ name: 'x', title: 'X', description: 'X.', risk: 'write', public: true, errorsGoBack: true, input: {}, run: () => ({ message: 'ok' }) })).toThrow(/only for people-only actions/);
  });

  it('shows the message beside the element the form names, so a long page opens where the person was', async () => {
    const list = definePage({ path: '/cars', head: { title: 'Cars', description: 'Cars.' }, render: () => <><h1>Cars</h1><section id="car-12"><h2>Car 12</h2></section></> });
    const shop = createApp({ origin, pages: [list], actions: [join] });
    const post = (near: string) =>
      shop.fetch(new Request(`${origin}/actions/join`, { method: 'POST', body: new URLSearchParams({ name: 'Grace', 'px-near': near }), headers: { origin, referer: `${origin}/cars`, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin' } }));
    const shown = async (res: Response) => (await (await shop.fetch(new Request(`${origin}/cars`, { headers: { cookie: cookieOf(res) } }))).text()).match(/<main>.*<\/main>|<body>.*<\/body>/s)![0];
    const near = await post('car-12');
    expect(near.headers.get('location')).toBe('/cars');
    expect(await shown(near)).toContain('<h1>Cars</h1><p class="px-notice" data-kind="ok" tabindex="-1" autofocus>Welcome aboard, Grace. <a href="/crew">Your crew</a></p><section id="car-12">');
    // An id the page lacks, or one that is not a plain id, leaves the message at the top.
    expect(await shown(await post('car-99'))).toMatch(/<p class="px-notice"[^>]*>Welcome[^]*<h1>Cars<\/h1>/);
    expect(await shown(await post('x" onfocus="alert(1)'))).toMatch(/<p class="px-notice"[^>]*>Welcome[^]*<h1>Cars<\/h1>/);
  });

  it('renders an edited cookie only as text, and never a link off the site', async () => {
    const forged = (notice: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(notice));
      return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    };
    const page = (value: string) => app.fetch(new Request(`${origin}/demo`, { headers: { cookie: `__Host-pexis_notice=${value}` } })).then((r) => r.text());
    const html = await page(forged({ message: '<script>alert(1)</script>', link: { href: 'javascript:alert(1)', text: 'x' } }));
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(html).not.toContain('javascript:');
    expect(await page(forged({ message: 'Hi', link: { href: '//evil.example/', text: 'x' } }))).not.toContain('evil.example');
    expect(await page('!!not-base64!!')).not.toContain('px-notice');
  });
});

describe('setNotice() in a plugin route (PEX-122)', () => {
  const upload = definePlugin({
    name: 'upload',
    setup(api) {
      api.route('POST', '/photos', (ctx) => {
        setNotice(ctx, { message: 'Added 3 photos.', link: { href: `${origin}/crew?tab=photos`, text: 'See them' } });
        return new Response(null, { status: 303, headers: { location: '/demo' } });
      });
      api.route('POST', '/bad-link', (ctx) => {
        setNotice(ctx, { message: 'Hi', link: { href: 'https://evil.example/', text: 'Go' } });
        return new Response('never');
      });
    },
  });
  const withUpload = createApp({ origin, pages: [demo], actions: [join], plugins: [upload] });
  const post = (path: string) => withUpload.fetch(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin' } }));

  it('shows the message on the next page, once, with its link as a path', async () => {
    const res = await post('/photos');
    expect(res.status).toBe(303);
    expect(res.headers.getSetCookie()[0]).toMatch(/^__Host-pexis_notice=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60; Secure$/);
    const html = await (await withUpload.fetch(new Request(`${origin}/demo`, { headers: { cookie: cookieOf(res) } }))).text();
    expect(html).toContain('<p class="px-notice" data-kind="ok" tabindex="-1" autofocus>Added 3 photos. <a href="/crew?tab=photos">See them</a></p>');
  });

  it('refuses a link off the site, and anywhere but a plugin route', async () => {
    expect((await post('/bad-link')).status).toBe(500);
    const inAction = defineAction({ name: 'shout', title: 'Shout', description: 'Shouts.', risk: 'write', public: true, input: {}, run: (_input, ctx) => (setNotice(ctx, { message: 'x' }), { message: 'y' }) });
    const other = createApp({ origin, actions: [inAction] });
    const res = await other.fetch(new Request(`${origin}/actions/shout`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin', accept: 'application/json' } }));
    expect(res.status).toBe(500);
  });
});

describe('a result with redirect: true (PEX-126)', () => {
  const post = defineAction({
    name: 'post_it',
    title: 'Post it for me',
    description: 'Opens a browser to post a listing.',
    risk: 'write',
    public: true,
    input: {},
    run: () => ({ message: 'Your browser is ready.', link: { href: '/demo?id=7', text: 'Open your browser' }, redirect: true }),
  });
  const keep = defineAction({ name: 'keep', title: 'Keep', description: 'Keeps.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'Kept.', link: { href: '/crew', text: 'Crew' }, redirect: true }) });
  const lost = defineAction({ name: 'lost', title: 'Lost', description: 'No link.', risk: 'write', public: true, input: {}, run: () => ({ message: 'Done, no link.', redirect: true }) });
  const crew = definePage({ path: '/crew', head: { title: 'Crew', description: 'Crew.' }, render: () => <h1>Crew</h1> });
  const site = createApp({ origin, pages: [demo, crew], actions: [post, keep, lost] });
  const submit = (name: string, headers: Record<string, string> = {}) =>
    site.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', referer: `${origin}/demo`, ...headers } }));

  it('sends a person to the link, which shows the message once', async () => {
    const res = await submit('post_it');
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/demo?id=7');
    const html = await (await site.fetch(new Request(`${origin}/demo?id=7`, { headers: { cookie: cookieOf(res), 'sec-fetch-mode': 'navigate' } }))).text();
    expect(html).toContain('<p class="px-notice" data-kind="ok" tabindex="-1" autofocus>Your browser is ready.</p>');
  });

  it('stays in place for a form sent in place, with the link in the message', async () => {
    // One action serves a card that updates in place and a form that goes to the link.
    const res = await submit('post_it', { 'px-target': 'box' });
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('px-target')).toBe('box');
    expect(res.headers.getSetCookie().some((c) => c.includes('pexis_notice='))).toBe(false);
    expect(await res.text()).toContain('Your browser is ready. <a href="/demo?id=7">Open your browser</a>');
  });

  it('goes to the link from a people-only form, not back to the page', async () => {
    const res = await submit('keep');
    expect(res.headers.get('location')).toBe('/crew');
  });

  it('gives agents the link as usual, and stays put without a link', async () => {
    const asJson = await submit('post_it', { accept: 'application/json' });
    expect(await asJson.json()).toMatchObject({ ok: true, message: 'Your browser is ready.', link: { href: `${origin}/demo?id=7`, text: 'Open your browser' } });
    const error = console.error;
    console.error = () => {};
    try {
      const res = await submit('lost');
      expect(res.status).toBe(200);
      expect(await res.text()).toContain('Done, no link.');
    } finally {
      console.error = error;
    }
  });
});
