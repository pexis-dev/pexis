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
    type Server = { requestIP(r: Request): { address: string } | null };
    let captured: { port: number; hostname: string; fetch: (r: Request, server: Server) => Response | Promise<Response> } | undefined;
    (globalThis as { Bun?: unknown }).Bun = { serve: (o: typeof captured) => ((captured = o), { port: o!.port, stop() {} }) };
    serve(app, { port: 4000 });
    const server: Server = { requestIP: () => ({ address: '203.0.113.7' }) };
    expect(captured?.port).toBe(4000);
    expect(captured?.hostname).toBe('localhost');
    expect((await captured!.fetch(req('evil.example'), server)).status).toBe(403);
    expect((await captured!.fetch(req('localhost'), server)).status).toBe(200);
  });

  it('passes the client address from Bun, behind the trusted number of proxies', async () => {
    const seen: (string | undefined)[] = [];
    type Server = { requestIP(r: Request): { address: string } | null };
    let captured: { fetch: (r: Request, server: Server) => Response | Promise<Response> } | undefined;
    (globalThis as { Bun?: unknown }).Bun = { serve: (o: typeof captured) => ((captured = o), { port: 0, stop() {} }) };
    const handler = (_r: Request, c?: { clientAddress?: string }) => (seen.push(c?.clientAddress), new Response('ok'));
    const server: Server = { requestIP: () => ({ address: '10.0.0.1' }) };
    const forwarded = new Request('http://x/', { headers: { host: 'localhost', 'x-forwarded-for': '6.6.6.6, 203.0.113.7' } });
    serve(handler);
    await captured!.fetch(forwarded, server);
    serve(handler, { trustedProxies: 1 });
    await captured!.fetch(forwarded, server);
    expect(seen).toEqual(['10.0.0.1', '203.0.113.7']);
  });

  it('explains when not running on Bun', () => {
    expect(() => serve(app)).toThrow(/run this with Bun/);
  });
});
