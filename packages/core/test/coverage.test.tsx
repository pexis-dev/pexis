// Behavior that worked but had no test, found by the core review on
// 2 December 2026. Each test pins down one promise the docs make.
import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { html } from '../src/html.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { defineFieldKind, field } from '../src/schema.js';
import type { ActionEvent } from '../src/types.js';

const origin = 'https://example.com';
const get = (app: { fetch(r: Request): Promise<Response> }, path: string, init: RequestInit = {}) => app.fetch(new Request(`${origin}${path}`, init));
const page = (path: string, text: string, extra: Record<string, unknown> = {}) =>
  definePage({ path, head: { title: text, description: `${text}.` }, render: () => <h1>{text}</h1>, ...extra } as never);

describe('route precedence', () => {
  it('prefers a static segment to a parameter, and a parameter to a catch-all, in any order of definition', async () => {
    const app = createApp({
      origin,
      pages: [page('/menu/*', 'Rest', { entries: () => [] }), page('/menu/:dish', 'Dish', { entries: () => [] }), page('/menu/specials', 'Specials'), page('/menu', 'Menu')],
    });
    expect(await (await get(app, '/menu/specials')).text()).toContain('<h1>Specials</h1>');
    expect(await (await get(app, '/menu/soup')).text()).toContain('<h1>Dish</h1>');
    expect(await (await get(app, '/menu/soup/photos')).text()).toContain('<h1>Rest</h1>');
    expect(await (await get(app, '/menu')).text()).toContain('<h1>Menu</h1>');
  });
});

describe('permission checks', () => {
  const secret = defineAction({ name: 'secret', title: 'Secret', description: 'Members only.', risk: 'write', permission: (ctx) => ctx.request.headers.get('cookie') === 'member=1', input: {}, run: () => ({ message: 'ok' }) });
  const app = createApp({ origin, actions: [secret] });
  const call = (accept: string, cookie?: string) =>
    get(app, '/actions/secret', { method: 'POST', headers: { accept, origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: '{}' });

  it('refuse with 403, as JSON for agents and as a page for people', async () => {
    const asJson = await call('application/json');
    expect(asJson.status).toBe(403);
    expect(await asJson.json()).toEqual({ ok: false, message: 'You are not allowed to do this.' });
    const asPage = await call('text/html');
    expect(asPage.status).toBe(403);
    expect(await asPage.text()).toContain('<h1>Not allowed</h1>');
    expect((await call('application/json', 'member=1')).status).toBe(200);
  });
});

describe('plugin API', () => {
  it('rewrites paths before routing and passes context fields on', async () => {
    let seenLang: string | undefined;
    const probe = definePage({ path: '/menu', head: { title: 'Menu', description: 'Menu.' }, render: ({ ctx }) => ((seenLang = ctx.lang), <h1>Menu</h1>) });
    const french = definePlugin({
      name: 'french',
      setup: (api) => api.rewrite((url) => (url.pathname.startsWith('/fr/') ? { pathname: url.pathname.slice(3), context: { lang: 'fr' } } : null)),
    });
    const app = createApp({ origin, pages: [probe], plugins: [french] });
    const body = await (await get(app, '/fr/menu')).text();
    expect(body).toContain('<h1>Menu</h1>');
    expect(body).toContain('<html lang="fr">');
    expect(seenLang).toBe('fr');
  });

  it('transforms the public page list, and says which plugins are installed', async () => {
    let has: [boolean, boolean] = [false, false];
    const copies = definePlugin({
      name: 'copies',
      setup: (api) => {
        api.transformEntries((paths) => [...paths, ...paths.map((p) => `/fr${p}`)]);
        api.use(async (_ctx, next) => ((has = [api.hasPlugin('copies'), api.hasPlugin('missing')]), next()));
      },
    });
    const app = createApp({ origin, pages: [page('/', 'Home'), page('/about', 'About')], plugins: [copies] });
    expect(await app.entries()).toEqual(['/', '/about', '/fr/', '/fr/about']);
    await get(app, '/');
    expect(has).toEqual([true, false]);
  });

  it('lets a plugin trust one https origin for posts, and nothing looser', async () => {
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
    const apple = definePlugin({ name: 'apple', setup: (api) => api.trustOrigin('https://appleid.apple.com') });
    const app = createApp({ origin, actions: [ping], plugins: [apple] });
    const post = (from: string) => get(app, '/actions/ping', { method: 'POST', headers: { accept: 'application/json', origin: from, 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' }, body: '{}' });
    expect((await post('https://appleid.apple.com')).status).toBe(200);
    expect((await post('https://evil.example')).status).toBe(403);
    for (const bad of ['http://appleid.apple.com', 'https://appleid.apple.com/path', '*']) {
      expect(() => createApp({ origin, plugins: [definePlugin({ name: 'loose', setup: (api) => api.trustOrigin(bad) })] }), bad).toThrow(/give one https origin/);
    }
  });

  it('keeps an action working when an event listener throws', async () => {
    const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'read', input: {}, run: () => ({ message: 'pong' }) });
    const seen: ActionEvent[] = [];
    const broken = definePlugin({ name: 'broken', setup: (api) => api.onAction(() => { throw new Error('listener bug'); }) });
    const good = definePlugin({ name: 'good', setup: (api) => api.onAction((e) => seen.push(e)) });
    const app = createApp({ origin, actions: [ping], plugins: [broken, good] });
    const error = console.error;
    console.error = () => {};
    try {
      const res = await get(app, '/actions/ping', { headers: { accept: 'application/json' } });
      expect(await res.json()).toMatchObject({ ok: true, message: 'pong' });
    } finally {
      console.error = error;
    }
    expect(seen).toHaveLength(1);
  });
});

describe('languages', () => {
  it('uses the page language over the app language', async () => {
    const app = createApp({ origin, lang: 'en', pages: [page('/', 'Home'), page('/hola', 'Hola', { lang: 'es' })] });
    expect(await (await get(app, '/')).text()).toContain('<html lang="en">');
    expect(await (await get(app, '/hola')).text()).toContain('<html lang="es">');
  });
});

describe('ActionForm', () => {
  const book = defineAction({ name: 'book', title: 'Book', description: 'Books.', risk: 'write', public: true, input: { name: field.text({ label: 'Name' }) }, run: () => ({ message: '' }) });

  it('takes values, errors, a submit address and an id prefix', () => {
    const out = (<ActionForm action={book} values={{ name: 'Ada' }} errors={{ name: 'Too short.' }} url="/custom" idPrefix="second" />).toString();
    expect(out).toContain('action="/custom"');
    expect(out).toContain('id="second-name"');
    expect(out).toContain('value="Ada"');
    expect(out).toContain('Too short.');
    expect(out).toContain('aria-invalid="true"');
  });
});

describe('custom field kinds over HTTP', () => {
  const slug = defineFieldKind({
    name: 'slug',
    schema: () => ({ type: 'string', pattern: '^[a-z0-9-]+$' }),
    control: (_f, p) => html`<input type="text"${p.attributes} pattern="[a-z0-9-]+">`,
    parse: (raw) => (typeof raw === 'string' && /^[a-z0-9-]+$/.test(raw) ? { value: raw } : { error: 'Use lowercase letters, digits and hyphens.' }),
  });

  it('validate on the server with the kind’s own parser', async () => {
    const save = defineAction({ name: 'save', title: 'Save', description: 'Saves.', risk: 'write', public: true, input: { slug: slug({ label: 'Slug' }) }, run: (i) => ({ message: `Saved ${String(i.slug)}.` }) });
    const app = createApp({ origin, actions: [save] });
    const post = (value: string) => get(app, '/actions/save', { method: 'POST', headers: { accept: 'application/json', origin, 'content-type': 'application/json' }, body: JSON.stringify({ slug: value }) });
    expect(await (await post('leek-soup')).json()).toMatchObject({ ok: true, message: 'Saved leek-soup.' });
    const bad = await post('Leek Soup');
    expect(bad.status).toBe(422);
    expect((await bad.json()).errors).toEqual({ slug: 'Use lowercase letters, digits and hyphens.' });
  });
});


describe('time limits', () => {
  it('answer 503 when a page takes too long, and abort ctx.signal for work that listens', async () => {
    let aborted = false;
    const slow = definePage({
      path: '/slow',
      head: { title: 'Slow', description: 'Slow.' },
      load: (ctx) =>
        new Promise<string>((resolve) => {
          ctx.signal.addEventListener('abort', () => (aborted = true));
          setTimeout(() => resolve('late'), 300);
        }),
      render: () => <p>late</p>,
    });
    const app = createApp({ origin, pages: [slow], security: { timeoutSeconds: 0.05 } });
    const error = console.error;
    console.error = () => {};
    try {
      const res = await get(app, '/slow');
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('5');
      expect(await res.text()).toContain('This took too long');
      expect(aborted).toBe(true);
      const asJson = await get(app, '/slow', { headers: { accept: 'application/json' } });
      expect(await asJson.json()).toEqual({ ok: false, message: 'This took too long. Please try again in a moment.' });
    } finally {
      console.error = error;
    }
    const patient = createApp({ origin, pages: [slow], security: { timeoutSeconds: false } });
    expect((await get(patient, '/slow')).status).toBe(200);
    expect(() => createApp({ origin, security: { timeoutSeconds: 0 } })).toThrow(/timeoutSeconds/);
  });
});

describe('time limits per action and per route (PEX-125)', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const render = defineAction({ name: 'render_video', title: 'Render', description: 'Renders a video.', risk: 'write', public: true, timeoutSeconds: 1, input: {}, run: async () => (await wait(150), { message: 'Rendered.' }) });
  const quick = defineAction({ name: 'quick', title: 'Quick', description: 'Should be quick.', risk: 'write', public: true, input: {}, run: async () => (await wait(150), { message: 'Done.' }) });
  const streaming = definePlugin({
    name: 'slow-routes',
    setup(api) {
      api.route('GET', '/read-site', async () => (await wait(150), new Response('read')), { timeoutSeconds: false });
      api.route('GET', '/strict', async () => (await wait(150), new Response('late')));
      // The limit stops at the returned Response: a stream keeps going after it.
      api.route('GET', '/stream', () => {
        let n = 0;
        const body = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await wait(40);
            controller.enqueue(new TextEncoder().encode(`data: ${n}\n\n`));
            if (++n === 4) controller.close();
          },
        });
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
      });
    },
  });
  const app = createApp({ origin, actions: [render, quick], plugins: [streaming], security: { timeoutSeconds: 0.05 } });
  const post = (name: string) => app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', headers: { origin, 'sec-fetch-site': 'same-origin', accept: 'application/json' } }));

  it("uses the action's or route's own limit in place of the app's", async () => {
    const error = console.error;
    console.error = () => {};
    try {
      expect(await (await post('render_video')).json()).toMatchObject({ ok: true, message: 'Rendered.' });
      expect((await post('quick')).status).toBe(503);
      expect(await (await get(app, '/read-site')).text()).toBe('read');
      expect((await get(app, '/strict')).status).toBe(503);
      // 160 ms of events, past the app's 50 ms limit.
      expect(await (await get(app, '/stream')).text()).toBe('data: 0\n\ndata: 1\n\ndata: 2\n\ndata: 3\n\n');
    } finally {
      console.error = error;
    }
  });

  it('checks the value when the action or route is defined', () => {
    expect(() => defineAction({ name: 'bad', title: 'Bad', description: 'Bad.', risk: 'read', input: {}, timeoutSeconds: 0, run: () => ({ message: '' }) })).toThrow(/timeoutSeconds/);
    const bad = definePlugin({ name: 'bad', setup: (api) => api.route('GET', '/x', () => new Response(''), { timeoutSeconds: -1 }) });
    expect(() => createApp({ origin, plugins: [bad] })).toThrow(/timeoutSeconds/);
  });
});

describe('refusing values', () => {
  const order = defineAction({
    name: 'order_cake',
    title: 'Order a cake',
    description: 'Orders a cake for pickup.',
    risk: 'write',
    public: true,
    input: { pickup: field.date({ label: 'Pickup date' }), cake: field.choice({ label: 'Cake', options: [{ value: 'lemon', label: 'Lemon drizzle, £18.00' }, { value: 'carrot', label: 'Carrot, £20.00' }] }), note: field.text({ label: 'Note', optional: true }) },
    run: (input) => (input.pickup < '2026-12-03' ? invalid({ pickup: 'Choose a date from tomorrow on.' }) : { message: 'Ordered.' }),
  });
  const app = createApp({ origin, actions: [order] });
  const post = (body: string, type: string, accept = 'application/json') =>
    get(app, '/actions/order_cake', { method: 'POST', headers: { accept, origin, 'content-type': type }, body });

  it('from run() with invalid(), as 422 for agents and the form again for people', async () => {
    const asJson = await post(JSON.stringify({ pickup: '2026-12-01', cake: 'lemon' }), 'application/json');
    expect(asJson.status).toBe(422);
    expect(await asJson.json()).toEqual({ ok: false, message: 'Some values need fixing.', errors: { pickup: 'Choose a date from tomorrow on.' } });
    const asForm = await post('pickup=2026-12-01&cake=lemon', 'application/x-www-form-urlencoded', 'text/html');
    expect(asForm.status).toBe(422);
    const page = await asForm.text();
    expect(page).toContain('Choose a date from tomorrow on.');
    expect(page).toContain('value="2026-12-01"');
    expect((await post(JSON.stringify({ pickup: '2026-12-24', cake: 'lemon' }), 'application/json')).status).toBe(200);
    expect(() => invalid({})).toThrow(/name at least one field/);
  });

  it('that JSON callers send but the action does not have, so a misspelling is not silently dropped', async () => {
    const res = await post(JSON.stringify({ pickup: '2026-12-24', cake: 'lemon', nots: 'no nuts' }), 'application/json');
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual({ nots: 'Not a field of this action.' });
    // A form may carry extra fields, such as a button's name.
    expect((await post('pickup=2026-12-24&cake=lemon&submit=Order', 'application/x-www-form-urlencoded')).status).toBe(200);
  });

  it('by naming the accepted values for a choice', async () => {
    const res = await post(JSON.stringify({ pickup: '2026-12-24', cake: 'sponge' }), 'application/json');
    expect((await res.json()).errors).toEqual({ cake: 'Cake must be one of: lemon, carrot.' });
  });
});
