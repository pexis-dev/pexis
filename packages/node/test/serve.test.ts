import { connect } from 'node:net';
import { createApp, definePage, definePlugin, redirect } from '@pexis/core';
import { describe, expect, it, vi } from 'vitest';
import { hostName, serve } from '../src/index.js';

// A raw request, so the Host header is exactly what we send.
function raw(port: number, host: string | null): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`GET / HTTP/1.1\r\n${host === null ? '' : `Host: ${host}\r\n`}Connection: close\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
    socket.on('error', reject);
  });
}

describe('hostName', () => {
  it('strips ports and lowercases, including IPv6', () => {
    expect(hostName('Example.COM:8080')).toBe('example.com');
    expect(hostName('[::1]:3000')).toBe('[::1]');
    expect(hostName(undefined)).toBeNull();
    expect(hostName('')).toBeNull();
  });
});

describe('serve: DNS rebinding protection', () => {
  it('answers its own and loopback hosts, and refuses all others', async () => {
    const app = createApp({ origin: 'https://shop.example', pages: [definePage({ path: '/', head: { title: 'T', description: 'D.' }, render: () => null })] });
    const server = serve(app, { port: 0, hostname: '127.0.0.1', allowedHosts: ['www.shop.example'] });
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      for (const ok of ['localhost', `127.0.0.1:${port}`, '[::1]', 'shop.example', 'www.shop.example:443']) expect(await raw(port, ok), ok).toBe(200);
      for (const bad of ['evil.example', 'localhost.evil.com', 'shop.example.evil.com']) expect(await raw(port, bad), bad).toBe(403);
      // HTTP/1.1 requires a Host header; a request without one is refused.
      expect([400, 403]).toContain(await raw(port, null));
    } finally {
      server.close();
    }
  });
});

describe('serve: client address', () => {
  const start = async (trustedProxies?: number) => {
    const seen: (string | undefined)[] = [];
    const server = serve((_request, connection) => {
      seen.push(connection?.clientAddress);
      return new Response('ok');
    }, { port: 0, hostname: '127.0.0.1', ...(trustedProxies === undefined ? {} : { trustedProxies }) });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const get = (forwardedFor?: string) => fetch(`http://127.0.0.1:${port}/`, { headers: forwardedFor ? { 'x-forwarded-for': forwardedFor } : {} });
    return { seen, get, close: () => new Promise((r) => server.close(r)) };
  };

  it('uses the socket address and ignores X-Forwarded-For by default', async () => {
    const s = await start();
    await s.get('6.6.6.6');
    expect(s.seen[0]).toMatch(/127\.0\.0\.1$/);
    await s.close();
  });

  it('reads the client behind the trusted number of proxies', async () => {
    const s = await start(1);
    await s.get('6.6.6.6, 203.0.113.7');
    expect(s.seen[0]).toBe('203.0.113.7');
    await s.close();
  });
});

describe('serve: request URL', () => {
  const rawRequest = (port: number, lines: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(`${lines}\r\nConnection: close\r\n\r\n`));
      let data = '';
      socket.on('data', (c) => (data += c));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });

  it('never takes the host from the path, a malformed Host, or a proxy-style target', async () => {
    const gate = definePage({ path: '/gate', head: { title: 'Gate', description: 'Redirects.' }, load: () => redirect('/sign-in'), render: () => null });
    const app = createApp({ origin: 'https://shop.example', pages: [gate] });
    const server = serve(app, { port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;

    const doubled = await rawRequest(port, `GET //evil.example/gate HTTP/1.1\r\nHost: localhost:${port}`);
    expect(doubled).toMatch(/^HTTP\/1\.1 308/);
    expect(doubled).toMatch(/location: \/evil\.example\/gate/i);

    // Requests for the app's own name get the public origin; others their own host.
    expect(await rawRequest(port, 'GET /gate HTTP/1.1\r\nHost: shop.example')).toMatch(/location: https:\/\/shop\.example\/sign-in/i);
    expect(await rawRequest(port, `GET /gate HTTP/1.1\r\nHost: localhost:${port}`)).toMatch(new RegExp(`location: http://localhost:${port}/sign-in`, 'i'));

    expect(await rawRequest(port, 'GET /gate HTTP/1.1\r\nHost: localhost:80@evil.example')).toMatch(/^HTTP\/1\.1 403/);
    expect(await rawRequest(port, 'GET http://evil.example/gate HTTP/1.1\r\nHost: localhost')).toMatch(/^HTTP\/1\.1 400/);
    await new Promise((r) => server.close(r));
  });
});

describe('serve: streamed responses', () => {
  it('cancels the body when the client goes away', async () => {
    let canceled = false;
    const server = serve(() => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('event: boot\ndata: 1\n\n'));
        },
        cancel() {
          canceled = true;
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    }, { port: 0, hostname: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      await new Promise<void>((resolve, reject) => {
        const socket = connect(port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n'));
        socket.on('data', (chunk) => {
          if (String(chunk).includes('data: 1')) {
            socket.destroy();
            resolve();
          }
        });
        socket.on('error', reject);
      });
      for (let i = 0; i < 50 && !canceled; i++) await new Promise((r) => setTimeout(r, 10));
      expect(canceled).toBe(true);
    } finally {
      server.close();
    }
  });
});

// A raw POST, so the Host header is exactly what we send.
function rawPost(port: number, path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`POST ${path} HTTP/1.1\r\nHost: ${host}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}`);
    });
    let data = '';
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
    socket.on('error', reject);
  });
}

describe('serve: background work', () => {
  const tickingApp = () => {
    let ticks = 0;
    const app = createApp({ origin: 'https://shop.example', plugins: [definePlugin({ name: 'count', setup: (api) => api.tick(async () => void ticks++) })] });
    return { app, ticks: () => ticks };
  };

  it('runs the app’s tick on a timer that does not keep the process alive', async () => {
    const spy = vi.spyOn(globalThis, 'setInterval');
    const { app } = tickingApp();
    const server = serve(app, { port: 0, hostname: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    try {
      expect(spy).toHaveBeenCalledWith(expect.any(Function), 30_000);
      const timer = spy.mock.results[0]!.value as NodeJS.Timeout;
      expect(timer.hasRef()).toBe(false);
    } finally {
      server.close();
      spy.mockRestore();
    }
  });

  it('on AWS Lambda, runs it for events Lambda Web Adapter passes to the loopback address, and sets no timer', async () => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'shop');
    const spy = vi.spyOn(globalThis, 'setInterval');
    const { app, ticks } = tickingApp();
    const server = serve(app, { port: 0, hostname: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      expect(spy).not.toHaveBeenCalled();
      expect(await rawPost(port, '/events', `127.0.0.1:${port}`)).toBe(204);
      expect(ticks()).toBe(1);
      // Only from the adapter on the same machine, and only on that path.
      expect(await rawPost(port, '/events', 'shop.example')).not.toBe(204);
      expect(await rawPost(port, '/other', `127.0.0.1:${port}`)).not.toBe(204);
      expect(ticks()).toBe(1);
    } finally {
      server.close();
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});
