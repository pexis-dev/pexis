import { describe, expect, it } from 'vitest';
import { clientKey, createApp, defineAction, definePage, definePlugin, field, forwardedClient, memoryRateStore, rateLimiter } from '../src/index.js';

const origin = 'https://example.com';
const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Says pong.', risk: 'write', public: true, input: { note: field.text({ label: 'Note', optional: true }) }, run: () => ({ message: 'pong' }) });
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home page.' }, render: () => <p>Home</p> });

const call = (app: ReturnType<typeof createApp>, clientAddress?: string, accept = 'application/json') =>
  app.fetch(
    new Request(`${origin}/actions/ping`, { method: 'POST', body: new URLSearchParams({ note: 'hi' }), headers: { accept, 'content-type': 'application/x-www-form-urlencoded' } }),
    clientAddress ? { clientAddress } : {},
  );

describe('action rate limiting', () => {
  it('is on by default: 60 calls a minute per client, then 429 with Retry-After', async () => {
    const app = createApp({ origin, pages: [home], actions: [ping] });
    for (let i = 0; i < 60; i++) expect((await call(app, '203.0.113.7')).status).toBe(200);
    const refused = await call(app, '203.0.113.7');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(((await refused.json()) as { message: string }).message).toMatch(/Too many requests/);
    // Another client is not affected.
    expect((await call(app, '198.51.100.1')).status).toBe(200);
  });

  it('shows people a page, not JSON', async () => {
    const app = createApp({ origin, pages: [home], actions: [ping], security: { rateLimit: { actions: { limit: 1, windowSeconds: 60 } } } });
    await call(app, '203.0.113.7', 'text/html');
    const refused = await call(app, '203.0.113.7', 'text/html');
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain('<h1>Too many requests</h1>');
  });

  it('sends a person\'s form post back to the page it came from, with how long to wait', async () => {
    const contact = defineAction({ name: 'contact', title: 'Contact', description: 'Sends a message.', risk: 'write', public: true, agents: false, input: { message: field.text({ label: 'Message' }) }, run: () => ({ message: 'Sent.' }) });
    const page = definePage({ path: '/contact', head: { title: 'Contact', description: 'Contact us.' }, render: () => <h1>Contact</h1> });
    const events: { outcome: string; status: number }[] = [];
    const listen = definePlugin({ name: 'listen', setup: (api) => api.onAction((e) => events.push(e)) });
    const app = createApp({ origin, pages: [home, page], actions: [ping, contact], plugins: [listen], security: { rateLimit: { actions: { limit: 1, windowSeconds: 60 } } } });
    const post = (name: string, headers: Record<string, string>) =>
      app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', body: new URLSearchParams({ message: 'Private words', note: 'Private words' }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...headers } }), { clientAddress: '203.0.113.7' });
    const from = { referer: `${origin}/contact?topic=cloud` };
    expect((await post('contact', from)).status).toBe(303);
    for (const name of ['contact', 'ping']) {
      const refused = await post(name, from);
      expect(refused.status, name).toBe(303);
      expect(refused.headers.get('location')).toBe('/contact?topic=cloud');
      expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
      expect(refused.headers.get('cache-control')).toBe('no-store');
      const cookie = refused.headers.getSetCookie()[0]!.split(';')[0]!;
      const shown = await (await app.fetch(new Request(`${origin}/contact?topic=cloud`, { headers: { cookie } }))).text();
      expect(shown).toMatch(/<p class="px-notice" data-kind="error" tabindex="-1" autofocus>Too many requests\. Please wait \d+ seconds? and try again\.<\/p><h1>Contact<\/h1>/);
      // What was typed is never carried in the cookie or the address.
      expect(atob(cookie.split('=')[1]!.replaceAll('-', '+').replaceAll('_', '/'))).not.toContain('Private');
    }
    // The admin still sees a flood: recorded as refused with 429, not as the redirect.
    expect(events.filter((e) => e.outcome === 'refused').map((e) => e.status)).toEqual([429, 429]);
    // Scripts and agents still get 429 with Retry-After.
    const json = await post('ping', { ...from, accept: 'application/json' });
    expect(json.status).toBe(429);
    expect(json.headers.get('retry-after')).toBeTruthy();
    // A fetch from a script, or no page of this site to go back to: the 429 page, with a way back.
    for (const headers of [{ ...from, 'sec-fetch-mode': 'cors' }, { referer: 'https://evil.example/contact' }, { referer: `${origin}/actions/contact` }, {}]) {
      const res = await post('contact', headers);
      expect(res.status, JSON.stringify(headers)).toBe(429);
      expect(res.headers.get('retry-after')).toBeTruthy();
      const body = await res.text();
      expect(body).toContain('<h1>Too many requests</h1>');
      expect(body).toMatch(/<p><a href="(\/|\/contact\?topic=cloud)">Back<\/a><\/p>/);
      expect(body).not.toContain('evil.example');
    }
  });

  it('counts an IPv6 client by its /64, so rotating addresses does not help', async () => {
    const app = createApp({ origin, pages: [home], actions: [ping], security: { rateLimit: { actions: { limit: 2, windowSeconds: 60 } } } });
    expect((await call(app, '2001:db8:1:2::1')).status).toBe(200);
    expect((await call(app, '2001:db8:1:2:aaaa:bbbb:cccc:dddd')).status).toBe(200);
    expect((await call(app, '2001:db8:1:2::ffff')).status).toBe(429);
    expect((await call(app, '2001:db8:1:3::1')).status).toBe(200);
  });

  it('counts requests without a client address together, rather than not at all', async () => {
    const tight = { rateLimit: { actions: { limit: 2, windowSeconds: 60 } } };
    const app = createApp({ origin, pages: [home], actions: [ping], security: tight });
    expect((await call(app)).status).toBe(200);
    expect((await call(app)).status).toBe(200);
    expect((await call(app)).status).toBe(429);
    // A client with an address has its own count.
    expect((await call(app, '203.0.113.7')).status).toBe(200);
  });

  it('does not count the app\'s own requests through api.fetch without an address, but does count them with one', async () => {
    const tight = { rateLimit: { actions: { limit: 1, windowSeconds: 60 } } };
    let inner: ((clientAddress?: string) => Promise<Response>) | undefined;
    const caller = definePlugin({
      name: 'caller',
      setup: (api) => {
        inner = (clientAddress) =>
          api.fetch(new Request(`${origin}/actions/ping`, { method: 'POST', body: new URLSearchParams({ note: 'job' }), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }), clientAddress ? { clientAddress } : {});
      },
    });
    const app = createApp({ origin, pages: [home], actions: [ping], plugins: [caller], security: tight });
    // Outside traffic without an address has used up the shared count...
    expect((await call(app)).status).toBe(200);
    expect((await call(app)).status).toBe(429);
    // ...but a job or plugin calling the site still works.
    for (let i = 0; i < 3; i++) expect((await inner!()).status).toBe(200);
    // Passing the visitor's address on counts it as that visitor.
    expect((await inner!('198.51.100.9')).status).toBe(200);
    expect((await inner!('198.51.100.9')).status).toBe(429);
  });

  it('applies to plugin rate limiters too: no address shares one count, the app\'s own requests are not counted', async () => {
    const limiter = rateLimiter({ limit: 1, windowSeconds: 60 });
    let internal: (() => Promise<Response>) | undefined;
    const limited = definePlugin({
      name: 'limited',
      setup: (api) => {
        api.route('GET', '/limited', async (ctx) => new Response(null, { status: (await limiter.hit(ctx.clientAddress, 'x')).allowed ? 204 : 429 }));
        internal = () => api.fetch(new Request(`${origin}/limited`));
      },
    });
    const app = createApp({ origin, pages: [home], plugins: [limited] });
    expect((await app.fetch(new Request(`${origin}/limited`))).status).toBe(204);
    expect((await app.fetch(new Request(`${origin}/limited`))).status).toBe(429);
    expect((await internal!()).status).toBe(204);
    expect((await internal!()).status).toBe(204);
  });

  it('can be turned off', async () => {
    const off = createApp({ origin, pages: [home], actions: [ping], security: { rateLimit: false } });
    for (let i = 0; i < 3; i++) expect((await call(off, '203.0.113.7')).status).toBe(200);
    for (let i = 0; i < 3; i++) expect((await call(off)).status).toBe(200);
  });

  it('puts the address on the context for pages and plugins', async () => {
    const who = definePage({ path: '/', head: { title: 'Who', description: 'Who is asking.' }, render: ({ ctx }) => <p>{ctx.clientAddress ?? 'unknown'}</p> });
    const app = createApp({ origin, pages: [who] });
    expect(await (await app.fetch(new Request(`${origin}/`), { clientAddress: '203.0.113.7' })).text()).toContain('<p>203.0.113.7</p>');
    expect(await (await app.fetch(new Request(`${origin}/`, { headers: { 'x-forwarded-for': '1.2.3.4' } }))).text()).toContain('<p>unknown</p>');
  });
});

describe('rate limit building blocks', () => {
  it('groups addresses the way clients hold them', () => {
    expect(clientKey('203.0.113.7')).toBe('203.0.113.7');
    expect(clientKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
    expect(clientKey('2001:DB8:0001:0002:0:0:0:1')).toBe('2001:db8:1:2::/64');
    expect(clientKey('[2001:db8::1]')).toBe('2001:db8:0:0::/64');
  });

  it('reads the client behind exactly the trusted number of proxies, never a forged entry', () => {
    expect(forwardedClient('10.0.0.1', '6.6.6.6, 203.0.113.7', 0)).toBe('10.0.0.1');
    expect(forwardedClient('10.0.0.1', '6.6.6.6, 203.0.113.7', 1)).toBe('203.0.113.7');
    expect(forwardedClient('10.0.0.2', '6.6.6.6, 203.0.113.7, 10.0.0.1', 2)).toBe('203.0.113.7');
    expect(forwardedClient('10.0.0.1', null, 1)).toBe('10.0.0.1');
  });

  it('caps how many clients the memory store tracks', async () => {
    const store = memoryRateStore({ maxKeys: 3 });
    for (const k of ['a', 'b', 'c', 'd']) await store.hit(k, 60_000);
    expect(await store.get('a')).toBeNull();
    expect((await store.get('d'))?.count).toBe(1);
  });

  it('checks without counting', async () => {
    const limiter = rateLimiter({ limit: 1, windowSeconds: 60 });
    expect((await limiter.check('203.0.113.7')).allowed).toBe(true);
    expect((await limiter.hit('203.0.113.7')).allowed).toBe(true);
    expect((await limiter.check('203.0.113.7')).allowed).toBe(false);
    expect(() => rateLimiter({ limit: 0, windowSeconds: 1 })).toThrow();
  });
});

describe('event handler props', () => {
  it('are refused in any letter case', async () => {
    const { jsx } = await import('../src/jsx-runtime.js');
    for (const name of ['onclick', 'onClick', 'ONCLICK', 'OnLoad']) expect(() => jsx('button', { [name]: 'x' }), name).toThrow(/event handler/);
  });
});

describe('fairness under load', () => {
  it('keeps the counts of clients near their limit when a flood fills the store', async () => {
    const { memoryRateStore } = await import('../src/rate-limit.js');
    const store = memoryRateStore({ maxKeys: 10 });
    for (let i = 0; i < 5; i++) await store.hit('abuser', 60_000);
    for (let i = 0; i < 50; i++) await store.hit(`flood-${i}`, 60_000);
    expect((await store.get('abuser'))?.count).toBe(5);
  });

  it('counts reads and changes separately', async () => {
    const { createApp } = await import('../src/app.js');
    const { defineAction } = await import('../src/registry.js');
    const search = defineAction({ name: 'search', title: 'Search', description: 'Searches.', risk: 'read', input: {}, run: () => ({ message: 'found' }) });
    const book = defineAction({ name: 'book', title: 'Book', description: 'Books.', risk: 'write', public: true, input: {}, run: () => ({ message: 'booked' }) });
    const app = createApp({ origin: 'https://example.com', actions: [search, book], security: { rateLimit: { actions: { limit: 2, windowSeconds: 60 } } } });
    const call = (name: string, method: string) =>
      app.fetch(new Request(`https://example.com/actions/${name}`, { method, headers: { accept: 'application/json', 'content-type': 'application/json' }, ...(method === 'POST' ? { body: '{}' } : {}) }), { clientAddress: '203.0.113.8' });
    for (let i = 0; i < 2; i++) expect((await call('search', 'GET')).status).toBe(200);
    expect((await call('search', 'GET')).status).toBe(429);
    expect((await call('book', 'POST')).status).toBe(200);
  });
});
