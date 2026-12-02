import { createApp, definePage } from '@pexis/core';
import { afterEach, describe, expect, it } from 'vitest';
import { guarded, serve } from '../src/index.js';

const app = createApp({ origin: 'https://shop.example', pages: [definePage({ path: '/', head: { title: 'T', description: 'D.' }, render: () => null })] });
const req = (host: string) => new Request('http://x/', { headers: { host } });

describe('@pexis/bun', () => {
  afterEach(() => {
    delete (globalThis as { Bun?: unknown }).Bun;
  });

  it('answers its own and loopback hosts only', async () => {
    const handler = guarded(app, { allowedHosts: ['www.shop.example'] });
    for (const ok of ['localhost:3000', '127.0.0.1', '[::1]:3000', 'shop.example', 'WWW.shop.example']) expect((await handler(req(ok))).status, ok).toBe(200);
    for (const bad of ['evil.example', 'localhost.evil.com']) expect((await handler(req(bad))).status, bad).toBe(403);
  });

  it('serves through Bun.serve with the guarded handler', async () => {
    let captured: { port: number; hostname: string; fetch: (r: Request) => Response | Promise<Response> } | undefined;
    (globalThis as { Bun?: unknown }).Bun = { serve: (o: typeof captured) => ((captured = o), { port: o!.port, stop() {} }) };
    serve(app, { port: 4000 });
    expect(captured?.port).toBe(4000);
    expect(captured?.hostname).toBe('localhost');
    expect((await captured!.fetch(req('evil.example'))).status).toBe(403);
    expect((await captured!.fetch(req('localhost'))).status).toBe(200);
  });

  it('explains when not running on Bun', () => {
    expect(() => serve(app)).toThrow(/run this with Bun/);
  });
});
