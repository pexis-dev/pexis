import { connect } from 'node:net';
import { createApp, definePage } from '@pexis/core';
import { describe, expect, it } from 'vitest';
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
