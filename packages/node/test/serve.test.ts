import { IncomingMessage, ServerResponse } from 'node:http';
import { connect, Socket } from 'node:net';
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

  it('never runs a request without the address of a client that reset the connection', async () => {
    const s = await start();
    const port = Number(/:(\d+)\//.exec((await s.get()).url)![1]);
    s.seen.length = 0;
    for (let i = 0; i < 40; i++) {
      await new Promise<void>((resolve) => {
        const socket = connect(port, '127.0.0.1', () => {
          socket.write('POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n');
          socket.resetAndDestroy();
          setTimeout(resolve, 2);
        });
        socket.on('error', () => {});
      });
    }
    await new Promise((r) => setTimeout(r, 100));
    for (const address of s.seen) expect(address).toMatch(/127\.0\.0\.1$/);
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

  it('refuses a request with two Host headers, which a proxy in front might read differently', async () => {
    const server = serve(() => new Response('ok'), { port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      expect(await rawRequest(port, `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nHost: evil.example`)).toMatch(/^HTTP\/1\.1 400/);
      expect(await rawRequest(port, `GET / HTTP/1.1\r\nHost: localhost:${port}\r\nhost: localhost:${port}`)).toMatch(/^HTTP\/1\.1 400/);
      expect(await rawRequest(port, `GET / HTTP/1.1\r\nHost: localhost:${port}`)).toMatch(/^HTTP\/1\.1 200/);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  it('refuses a Host header whose port no URL can hold, with 400 and no stack trace', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = serve(() => new Response('ok'), { port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      for (const host of ['localhost:99999', 'localhost:0', '127.0.0.1:65536', '[::1]:70000']) {
        const reply = await rawRequest(port, `GET / HTTP/1.1\r\nHost: ${host}`);
        expect(reply, host).toMatch(/^HTTP\/1\.1 400/);
        expect(reply, host).not.toMatch(/at |TypeError/);
      }
      expect(await rawRequest(port, 'GET / HTTP/1.1\r\nHost: localhost:65535')).toMatch(/^HTTP\/1\.1 200/);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await new Promise((r) => server.close(r));
    }
  });

  it('answers methods no Request can carry (TRACE) with 501, without logging an error', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const server = serve(() => new Response('ok'), { port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    try {
      for (const method of ['TRACE', 'trace']) {
        const reply = await rawRequest(port, `${method} / HTTP/1.1\r\nHost: localhost:${port}`);
        // Node's parser refuses a lowercase method itself, with 400.
        expect(reply, method).toMatch(/^HTTP\/1\.1 (501|400)/);
        expect(reply, method).not.toMatch(/\n\s+at |TypeError/);
      }
      expect(await rawRequest(port, `TRACE / HTTP/1.1\r\nHost: localhost:${port}`)).toMatch(/^HTTP\/1\.1 501/);
      expect(await rawRequest(port, `GET / HTTP/1.1\r\nHost: localhost:${port}`)).toMatch(/^HTTP\/1\.1 200/);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await new Promise((r) => server.close(r));
    }
  });
});

describe('serve: behind a proxy that sends its own host name', () => {
  const secret = 'a-long-random-origin-secret';
  const start = async () => {
    const seen: Headers[] = [];
    const gate = definePage({ path: '/gate', head: { title: 'Gate', description: 'Redirects.' }, load: () => redirect('/sign-in'), render: () => null });
    const spy = definePlugin({ name: 'spy', setup: (api) => api.use((ctx, next) => (seen.push(ctx.request.headers), next())) });
    const app = createApp({ origin: 'https://shop.example', pages: [gate], plugins: [spy] });
    const server = serve(app, { port: 0, hostname: '127.0.0.1', originHosts: ['*.lambda-url.us-east-1.on.aws', 'exact.example'], originSecret: secret });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const get = (host: string, headers: Record<string, string> = {}) =>
      new Promise<string>((resolve, reject) => {
        const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
        const socket = connect(port, '127.0.0.1', () => socket.write(`GET /gate HTTP/1.1\r\nHost: ${host}\r\n${extra}Connection: close\r\n\r\n`));
        let data = '';
        socket.on('data', (c) => (data += c));
        socket.on('end', () => resolve(data));
        socket.on('error', reject);
      });
    return { seen, get, close: () => new Promise((r) => server.close(r)) };
  };

  it('answers the proxy’s host names as the public origin, and refuses others', async () => {
    const s = await start();
    const withSecret = { 'x-pexis-origin-secret': secret };
    expect(await s.get('abc123.lambda-url.us-east-1.on.aws', withSecret)).toMatch(/location: https:\/\/shop\.example\/sign-in/i);
    expect(await s.get('exact.example', withSecret)).toMatch(/location: https:\/\/shop\.example\/sign-in/i);
    // A wildcard matches names below the suffix, never the suffix itself or a lookalike.
    expect(await s.get('lambda-url.us-east-1.on.aws', withSecret)).toMatch(/^HTTP\/1\.1 403/);
    expect(await s.get('abc.lambda-url.us-east-1.on.aws.evil.example', withSecret)).toMatch(/^HTTP\/1\.1 403/);
    expect(await s.get('sub.exact.example', withSecret)).toMatch(/^HTTP\/1\.1 403/);
    await s.close();
  });

  it('refuses requests without the secret, even for the app’s own name, and hides it from the app', async () => {
    const s = await start();
    expect(await s.get('abc123.lambda-url.us-east-1.on.aws')).toMatch(/^HTTP\/1\.1 403/);
    expect(await s.get('shop.example', { 'x-pexis-origin-secret': 'a-long-random-origin-secreT' })).toMatch(/^HTTP\/1\.1 403/);
    expect(await s.get('shop.example', { 'x-pexis-origin-secret': `${secret}x` })).toMatch(/^HTTP\/1\.1 403/);
    expect(s.seen).toHaveLength(0);
    expect(await s.get('shop.example', { 'x-pexis-origin-secret': secret })).toMatch(/^HTTP\/1\.1 30[378]/);
    expect(s.seen).toHaveLength(1);
    expect(s.seen[0]!.has('x-pexis-origin-secret')).toBe(false);
    await s.close();
  });

  it('accepts a form posted to the public origin through the proxy', async () => {
    const { defineAction, field } = await import('@pexis/core');
    const hello = defineAction({ name: 'hello', title: 'Hello', description: 'Says hello.', risk: 'write', public: true, input: { name: field.text({ label: 'Name' }) }, run: () => ({ message: 'Hi' }) });
    const app = createApp({ origin: 'https://shop.example', actions: [hello] });
    const server = serve(app, { port: 0, hostname: '127.0.0.1', originHosts: ['*.on.aws'] });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const body = 'name=Ada';
    const reply = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () =>
        socket.write(
          `POST /actions/hello HTTP/1.1\r\nHost: abc.lambda-url.us-east-1.on.aws\r\nOrigin: https://shop.example\r\nSec-Fetch-Site: same-origin\r\nAccept: application/json\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n${body}`,
        ),
      );
      let data = '';
      socket.on('data', (c) => (data += c));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
    expect(reply).toMatch(/^HTTP\/1\.1 200/);
    await new Promise((r) => server.close(r));
  });

  it('needs a long secret', () => {
    expect(() => serve(() => new Response('ok'), { port: 0, originSecret: 'short' })).toThrow(/at least 16/);
  });
});

describe('serve: client address from the proxy or the platform', () => {
  const secret = 'a-long-random-origin-secret';
  const start = async (options: Parameters<typeof serve>[1]) => {
    const seen: (string | undefined)[] = [];
    const server = serve((_request, connection) => {
      seen.push(connection?.clientAddress);
      return new Response('ok');
    }, { port: 0, hostname: '127.0.0.1', ...options });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const get = (headers: Record<string, string>) => new Promise<string>((resolve, reject) => {
      const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
      const socket = connect(port, '127.0.0.1', () => socket.write(`GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n${extra}Connection: close\r\n\r\n`));
      let data = '';
      socket.on('data', (c) => (data += c));
      socket.on('end', () => resolve(data.slice(9, 12)));
      socket.on('error', reject);
    });
    return { seen, get, close: () => new Promise((r) => server.close(r)) };
  };

  it('reads CloudFront-Viewer-Address behind CloudFront, never X-Forwarded-For', async () => {
    const s = await start({ originSecret: secret, clientAddressFrom: 'cloudfront' });
    const via = (address: string, more: Record<string, string> = {}) => s.get({ 'x-pexis-origin-secret': secret, 'cloudfront-viewer-address': address, ...more });
    expect(await via('198.51.100.10:46532', { 'x-forwarded-for': '192.0.2.1, 198.51.100.10' })).toBe('200');
    expect(await via('2001:db8:85a3::8a2e:370:7334:443')).toBe('200');
    expect(await via('[2001:db8::1]:443')).toBe('200');
    expect(s.seen).toEqual(['198.51.100.10', '2001:db8:85a3::8a2e:370:7334', '2001:db8::1']);
    await s.close();
  });

  it('refuses with 502 when CloudFront sends no usable address, rather than sharing one', async () => {
    const s = await start({ originSecret: secret, clientAddressFrom: 'cloudfront' });
    expect(await s.get({ 'x-pexis-origin-secret': secret })).toBe('502');
    // No port, a name, or a second value appended to the first: none is CloudFront's form.
    for (const address of ['198.51.100.10', 'evil.example:443', '192.0.2.1:1, 198.51.100.10:2', '[nope]:443']) {
      expect(await s.get({ 'x-pexis-origin-secret': secret, 'cloudfront-viewer-address': address })).toBe('502');
    }
    // Without the secret the header is never read.
    expect(await s.get({ 'cloudfront-viewer-address': '192.0.2.1:1' })).toBe('403');
    expect(s.seen).toHaveLength(0);
    await s.close();
  });

  it('on Lambda, reads the caller from Lambda Web Adapter’s request context', async () => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'site');
    try {
      const s = await start({ clientAddressFrom: 'lambda' });
      const context = (sourceIp: unknown) => JSON.stringify({ accountId: 'anonymous', http: { method: 'GET', path: '/', sourceIp } });
      expect(await s.get({ 'x-amzn-request-context': context('203.0.113.7'), 'x-forwarded-for': '192.0.2.1' })).toBe('200');
      // The readiness check and anything without a usable context fall back to the socket.
      expect(await s.get({})).toBe('200');
      expect(await s.get({ 'x-amzn-request-context': context('not an address') })).toBe('200');
      expect(await s.get({ 'x-amzn-request-context': '{' })).toBe('200');
      expect(s.seen[0]).toBe('203.0.113.7');
      for (const address of s.seen.slice(1)) expect(address).toMatch(/127\.0\.0\.1$/);
      await s.close();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('off Lambda, never trusts a request context a client sends', async () => {
    const s = await start({ clientAddressFrom: 'lambda' });
    await s.get({ 'x-amzn-request-context': JSON.stringify({ http: { sourceIp: '192.0.2.1' } }) });
    expect(s.seen[0]).toMatch(/127\.0\.0\.1$/);
    await s.close();
  });

  it('refuses settings that would let a client choose its address', () => {
    const handler = () => new Response('ok');
    expect(() => serve(handler, { port: 0, clientAddressFrom: 'cloudfront' })).toThrow(/needs originSecret/);
    expect(() => serve(handler, { port: 0, originSecret: secret, clientAddressFrom: 'cloudfront', trustedProxies: 2 })).toThrow(/trustedProxies/);
    expect(() => serve(handler, { port: 0, clientAddressFrom: 'fastly' as 'lambda' })).toThrow(/"cloudfront" or "lambda"/);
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

describe('serve: backpressure', () => {
  it('reads no further ahead of a client that stops reading than the socket can hold', async () => {
    const chunk = new Uint8Array(64 * 1024);
    let produced = 0;
    const server = serve(() => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          // 256 MB at most, so a server that ignores backpressure still ends.
          if (produced >= 256 * 1024 * 1024) return controller.close();
          produced += chunk.byteLength;
          controller.enqueue(chunk);
        },
      });
      return new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
    }, { port: 0, hostname: '127.0.0.1' });
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    const socket = connect(port, '127.0.0.1', () => socket.write('GET / HTTP/1.1\r\nHost: localhost\r\n\r\n'));
    socket.pause();
    socket.on('error', () => {});
    try {
      await new Promise((r) => setTimeout(r, 500));
      expect(produced).toBeGreaterThan(0);
      expect(produced).toBeLessThan(16 * 1024 * 1024);
    } finally {
      socket.destroy();
      server.close();
    }
  });
});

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
    // The adapter sends scheduled events itself, without CloudFront's secret header.
    const server = serve(app, { port: 0, hostname: '127.0.0.1', originSecret: 'a-long-random-origin-secret' });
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
      // A loopback Host header from another machine is not the adapter.
      const socket = new Socket();
      Object.defineProperty(socket, 'remoteAddress', { value: '203.0.113.9' });
      const req = new IncomingMessage(socket);
      Object.assign(req, { method: 'POST', url: '/events', headers: { host: `127.0.0.1:${port}`, 'content-length': '0' } });
      const res = new ServerResponse(req);
      server.emit('request', req, res);
      await new Promise((r) => setTimeout(r, 20));
      expect(res.writableEnded).toBe(true);
      expect(res.statusCode).toBe(403);
      expect(ticks()).toBe(1);
    } finally {
      server.close();
      spy.mockRestore();
      vi.unstubAllEnvs();
    }
  });
});

describe('serve: work after the response', () => {
  const start = async () => {
    const seen: unknown[] = [];
    const server = serve((_request, connection) => {
      seen.push(connection?.waitUntil);
      return new Response('ok');
    }, { port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((r) => server.once('listening', r));
    const port = (server.address() as { port: number }).port;
    await fetch(`http://127.0.0.1:${port}/`);
    await new Promise((r) => server.close(r));
    return seen;
  };

  it('lets work go on after the response, since the server keeps running', async () => {
    const [waitUntil] = await start();
    expect(typeof waitUntil).toBe('function');
    // A failure is logged by name, never thrown at the process.
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    (waitUntil as (work: Promise<unknown>) => void)(Promise.reject(new TypeError('secret value')));
    await new Promise((r) => setTimeout(r, 0));
    expect(error).toHaveBeenCalledWith('[pexis] Work after a response failed:', 'TypeError');
    error.mockRestore();
  });

  it('offers none on Lambda, where the sandbox is frozen once it answers', async () => {
    vi.stubEnv('AWS_LAMBDA_FUNCTION_NAME', 'site');
    try {
      expect(await start()).toEqual([undefined]);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('serve: stopping', () => {
  it('on SIGTERM, aborts running requests’ ctx.signal, runs app.stop() and exits as the signal would', async () => {
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    // A process of its own, since the signal ends it.
    const script = `
      import { createApp, definePlugin } from '@pexis/core';
      import { serve } from '@pexis/node';
      const app = createApp({ origin: 'http://localhost', plugins: [definePlugin({ name: 'slow', setup(api) {
        api.route('GET', '/slow', (ctx) => new Promise((resolve) => {
          console.log('started');
          ctx.signal.addEventListener('abort', () => { console.log('aborted'); resolve(new Response('stopped')); });
        }));
        api.onStop(() => console.log('stop work'));
      } })] });
      const server = serve(app, { port: 0, hostname: '127.0.0.1' });
      server.on('listening', () => console.log('port ' + server.address().port));
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: fileURLToPath(new URL('../../..', import.meta.url)), stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    const seen = (text: string) => new Promise<void>((resolve) => {
      const check = () => out.includes(text) && resolve();
      child.stdout!.on('data', (chunk) => ((out += chunk), check()));
      check();
    });
    await seen('port ');
    const port = /port (\d+)/.exec(out)![1];
    void fetch(`http://127.0.0.1:${port}/slow`).catch(() => {});
    await seen('started');
    const exited = new Promise<NodeJS.Signals | null>((resolve) => child.on('exit', (_code, signal) => resolve(signal)));
    const sent = Date.now();
    child.kill('SIGTERM');
    expect(await exited).toBe('SIGTERM');
    expect(Date.now() - sent).toBeLessThan(2_000);
    expect(out).toContain('aborted');
    expect(out).toContain('stop work');
  });

  it('with stopOnSignals: false, leaves the stop to the app: it keeps answering until the app closes it', async () => {
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    // An app that lingers after SIGTERM, as one behind a load balancer does
    // while traffic moves to the new server, then stops on its own.
    const script = `
      import { createApp, definePlugin } from '@pexis/core';
      import { serve } from '@pexis/node';
      const app = createApp({ origin: 'http://localhost', plugins: [definePlugin({ name: 'slow', setup(api) {
        api.route('GET', '/slow', (ctx) => new Promise((resolve) => {
          console.log('started');
          ctx.signal.addEventListener('abort', () => { console.log('aborted'); resolve(new Response('stopped')); });
        }));
        api.route('GET', '/ping', () => new Response('pong'));
        api.onStop(() => console.log('stop work'));
      } })] });
      const server = serve(app, { port: 0, hostname: '127.0.0.1', stopOnSignals: false });
      server.on('listening', () => console.log('port ' + server.address().port));
      process.on('SIGTERM', () => console.log('lingering'));
      process.stdin.on('data', async () => { server.close(); server.closeAllConnections(); await app.stop(); console.log('stopped'); });
    `;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], { cwd: fileURLToPath(new URL('../../..', import.meta.url)), stdio: ['pipe', 'pipe', 'inherit'] });
    let out = '';
    child.stdout!.on('data', (chunk) => (out += chunk));
    const seen = (text: string) => vi.waitFor(() => expect(out).toContain(text), { timeout: 5_000 });
    await seen('port ');
    const port = /port (\d+)/.exec(out)![1];
    void fetch(`http://127.0.0.1:${port}/slow`).catch(() => {});
    await seen('started');
    child.kill('SIGTERM');
    await seen('lingering');
    // Past the two seconds the server would have taken on its own.
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    expect(child.exitCode).toBe(null);
    expect(await (await fetch(`http://127.0.0.1:${port}/ping`)).text()).toBe('pong');
    expect(out).not.toContain('aborted');
    expect(out).not.toContain('stop work');
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));
    child.stdin!.end('stop\n');
    expect(await exited).toBe(0);
    expect(out).toContain('aborted');
    expect(out).toContain('stop work');
    expect(out).toContain('stopped');
  }, 10_000);
});
