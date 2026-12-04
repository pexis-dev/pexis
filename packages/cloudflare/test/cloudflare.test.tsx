import { createApp, definePage, definePlugin } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { cloudflare, worker } from '../src/index.js';

describe('@pexis/cloudflare', () => {
  it('passes each request to the app and exposes bindings as ctx.cloudflare', async () => {
    const waited: Promise<unknown>[] = [];
    const page = definePage({
      path: '/',
      head: { title: 'T', description: 'D.' },
      render: ({ ctx }) => {
        ctx.cloudflare?.waitUntil(Promise.resolve('logged'));
        return <p>{String(ctx.cloudflare?.env.GREETING)}</p>;
      },
    });
    const app = createApp({ origin: 'https://site.example', pages: [page], plugins: [cloudflare()] });
    const res = await worker(app).fetch(new Request('https://site.example/'), { GREETING: 'hello from env' }, { waitUntil: (p) => waited.push(p) });
    expect(await res.text()).toContain('<p>hello from env</p>');
    expect(waited).toHaveLength(1);
  });

  it('passes the client address Cloudflare sets at its edge', async () => {
    const page = definePage({ path: '/', head: { title: 'T', description: 'D.' }, render: ({ ctx }) => <p>{ctx.clientAddress ?? 'none'}</p> });
    const w = worker(createApp({ origin: 'https://site.example', pages: [page] }));
    const res = await w.fetch(new Request('https://site.example/', { headers: { 'cf-connecting-ip': '203.0.113.7' } }), {}, { waitUntil() {} });
    expect(await res.text()).toContain('<p>203.0.113.7</p>');
  });

  it('keeps bindings to their own request', async () => {
    const page = definePage({ path: '/', head: { title: 'T', description: 'D.' }, render: ({ ctx }) => <p>{String(ctx.cloudflare?.env.N)}</p> });
    const w = worker(createApp({ origin: 'https://site.example', pages: [page], plugins: [cloudflare()] }));
    const bodies = await Promise.all([1, 2, 3].map(async (n) => (await w.fetch(new Request('https://site.example/'), { N: n }, { waitUntil() {} })).text()));
    bodies.forEach((body, i) => expect(body).toContain(`<p>${i + 1}</p>`));
  });

  it('runs the app’s background work on a Cron Trigger, with the bindings', async () => {
    const seen: unknown[] = [];
    const app = createApp({
      origin: 'https://site.example',
      plugins: [
        cloudflare(),
        definePlugin({
          name: 'work',
          setup(api) {
            api.route('POST', '/work', (ctx) => (seen.push(ctx.cloudflare?.env.N), new Response(null, { status: 204 })));
            // Work outside requests reaches the app through requests it makes to itself.
            api.tick(async () => void (await api.fetch(new Request('https://site.example/work', { method: 'POST', headers: { origin: 'https://site.example' } }))));
          },
        }),
      ],
    });
    await worker(app).scheduled({}, { N: 7 }, { waitUntil() {} });
    expect(seen).toEqual([7]);
  });
});
