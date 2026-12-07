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

  it('gives the app a URL with the checked host, never one from the request target', async () => {
    const seen: string[] = [];
    const handler = guarded((request) => (seen.push(request.url), new Response('ok')));
    // As Bun would build request.url from "GET http://evil.example/a?b=1 HTTP/1.1" with "Host: localhost:3000".
    expect((await handler(new Request('http://evil.example/a?b=1', { headers: { host: 'localhost:3000' } }))).status).toBe(200);
    expect(seen.pop()).toBe('http://localhost:3000/a?b=1');
    // A path that looks like a host stays a path.
    await handler(new Request('http://evil.example//other.example/x', { headers: { host: 'localhost' } }));
    expect(seen.pop()).toBe('http://localhost//other.example/x');
    // A request whose URL already matches passes through unchanged, body and all.
    const post = new Request('http://localhost:3000/form', { method: 'POST', headers: { host: 'localhost:3000' }, body: 'a=1' });
    const echo = guarded(async (request) => new Response(`${request.url} ${await request.text()}`));
    expect(await (await echo(post)).text()).toBe('http://localhost:3000/form a=1');
    const moved = new Request('http://evil.example/form', { method: 'POST', headers: { host: 'localhost' }, body: 'a=2' });
    expect(await (await echo(moved)).text()).toBe('http://localhost/form a=2');
  });

  it('refuses a Host header whose port no URL can hold', async () => {
    const handler = guarded(app);
    for (const host of ['localhost:99999', 'localhost:0', '[::1]:65536']) expect((await handler(req(host))).status, host).toBe(400);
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
