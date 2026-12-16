// Pexis inside an existing Node server: it answers its own routes and passes
// everything else on, as Express or Connect middleware does.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, defineAction, definePage, field } from '@pexis/core';
import { toNodeHandler } from '../src/index.js';

const book = defineAction({ name: 'book', title: 'Book', description: 'Books.', risk: 'write', public: true, input: { name: field.text({ label: 'Name' }) }, run: (input) => ({ message: `Booked for ${input.name}.` }) });
const page = definePage({ path: '/book', head: { title: 'Book', description: 'Book a table.' }, render: () => <h1>Book with Pexis</h1> });

let server: Server;
let base = '';
beforeAll(async () => {
  const publicDir = mkdtempSync(join(tmpdir(), 'pexis-mount-'));
  writeFileSync(join(publicDir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const app = createApp({ origin: 'http://localhost', pages: [page], actions: [book] });
  const pexis = toNodeHandler(app, { publicDir });
  // The "existing site": a chain like Express's, where Pexis comes first.
  const existing = (_req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('content-type', 'text/plain');
    res.end('The existing site');
  };
  server = createServer((req, res) => pexis(req, res, () => existing(req, res)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(server.address() as { port: number }).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('toNodeHandler', () => {
  it('answers Pexis pages, actions and built-in routes', async () => {
    expect(await (await fetch(`${base}/book`)).text()).toContain('<h1>Book with Pexis</h1>');
    const json = await fetch(`${base}/actions/book`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', origin: 'http://localhost' }, body: JSON.stringify({ name: 'Ada' }) });
    expect(await json.json()).toEqual({ ok: true, message: 'Booked for Ada.' });
    expect((await (await fetch(`${base}/pexis/actions.json`)).json()).tools[0].name).toBe('book');
    expect(await (await fetch(`${base}/logo.svg`)).text()).toContain('<svg');
    // "/book/" redirects to the page, as when served alone.
    expect((await fetch(`${base}/book/`, { redirect: 'manual' })).status).toBe(308);
  });

  it('passes everything else to the existing site', async () => {
    for (const path of ['/', '/about', '/actions/no-such-action', '/book/extra']) {
      expect(await (await fetch(`${base}${path}`)).text(), path).toBe('The existing site');
    }
    // A request for a host Pexis does not answer to goes on as well (fetch
    // cannot set Host, so this one is sent with node:http).
    const other = await new Promise<string>((resolve, reject) => {
      const req = request(`${base}/book`, { headers: { host: 'other.example' } }, (res) => {
        let body = '';
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve(body));
      });
      req.on('error', reject);
      req.end();
    });
    expect(other).toBe('The existing site');
  });

  it('answers the wrong method on its own path itself, with 405', async () => {
    const res = await fetch(`${base}/book`, { method: 'DELETE', headers: { origin: 'http://localhost' } });
    expect(res.status).toBe(405);
  });
});

describe('toNodeHandler: requests that must not end the process', () => {
  const rawRequest = (port: number, lines: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = connect(port, '127.0.0.1', () => socket.write(`${lines}\r\nConnection: close\r\n\r\n`));
      let data = '';
      socket.on('data', (c) => (data += c));
      socket.on('end', () => resolve(data));
      socket.on('error', reject);
    });
  const mount = async (handler: ReturnType<typeof toNodeHandler>) => {
    const outer = createServer((req, res) => handler(req, res, () => res.end('The existing site')));
    await new Promise<void>((resolve) => outer.listen(0, '127.0.0.1', resolve));
    return { port: (outer.address() as { port: number }).port, close: () => new Promise<void>((resolve) => outer.close(() => resolve())) };
  };

  it('passes on a Host header whose port no URL can hold', async () => {
    const app = createApp({ origin: 'http://localhost', pages: [page] });
    const { port, close } = await mount(toNodeHandler(app));
    try {
      expect(await rawRequest(port, 'GET /book HTTP/1.1\r\nHost: localhost:99999')).toMatch(/The existing site$/);
      expect(await rawRequest(port, `GET /book HTTP/1.1\r\nHost: localhost:${port}`)).toContain('<h1>Book with Pexis</h1>');
    } finally {
      await close();
    }
    // Without next(), it is refused with 400.
    const alone = createServer(toNodeHandler(app));
    await new Promise<void>((resolve) => alone.listen(0, '127.0.0.1', resolve));
    try {
      expect(await rawRequest((alone.address() as { port: number }).port, 'GET /book HTTP/1.1\r\nHost: localhost:99999')).toMatch(/^HTTP\/1\.1 400/);
    } finally {
      await new Promise<void>((resolve) => alone.close(() => resolve()));
    }
  });

  it('passes on a request with two Host headers, and refuses it with 400 alone', async () => {
    const app = createApp({ origin: 'http://localhost', pages: [page] });
    const { port, close } = await mount(toNodeHandler(app));
    try {
      expect(await rawRequest(port, 'GET /book HTTP/1.1\r\nHost: localhost\r\nHost: evil.example')).toMatch(/The existing site$/);
    } finally {
      await close();
    }
    const alone = createServer(toNodeHandler(app));
    await new Promise<void>((resolve) => alone.listen(0, '127.0.0.1', resolve));
    try {
      expect(await rawRequest((alone.address() as { port: number }).port, 'GET /book HTTP/1.1\r\nHost: localhost\r\nHost: evil.example')).toMatch(/^HTTP\/1\.1 400/);
    } finally {
      await new Promise<void>((resolve) => alone.close(() => resolve()));
    }
  });

  it('passes on methods no Request can carry (TRACE), and refuses them with 501 alone', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ origin: 'http://localhost', pages: [page] });
    const { port, close } = await mount(toNodeHandler(app));
    try {
      expect(await rawRequest(port, 'TRACE /book HTTP/1.1\r\nHost: localhost')).toMatch(/The existing site$/);
    } finally {
      await close();
    }
    const alone = createServer(toNodeHandler(app));
    await new Promise<void>((resolve) => alone.listen(0, '127.0.0.1', resolve));
    try {
      expect(await rawRequest((alone.address() as { port: number }).port, 'TRACE /book HTTP/1.1\r\nHost: localhost')).toMatch(/^HTTP\/1\.1 501/);
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await new Promise<void>((resolve) => alone.close(() => resolve()));
    }
  });

  it('answers an error before the response with 500 and no stack trace', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = {
      fetch: () => new Response('ok'),
      matches: (): boolean => {
        throw new TypeError('broken route table');
      },
    };
    const { port, close } = await mount(toNodeHandler(app));
    try {
      const reply = await rawRequest(port, 'GET /book HTTP/1.1\r\nHost: localhost');
      expect(reply).toMatch(/^HTTP\/1\.1 500/);
      expect(reply).toMatch(/Internal server error$/);
      expect(reply).not.toContain('broken route table');
      expect(errors).toHaveBeenCalled();
    } finally {
      errors.mockRestore();
      await close();
    }
  });

  it('never runs a request without the address of a client that reset the connection', async () => {
    const seen: (string | undefined)[] = [];
    const { port, close } = await mount(toNodeHandler((_request, connection) => {
      seen.push(connection?.clientAddress);
      return new Response('ok');
    }));
    try {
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
      for (const address of seen) expect(address).toMatch(/127\.0\.0\.1$/);
      await fetch(`http://127.0.0.1:${port}/`);
      expect(seen.at(-1)).toMatch(/127\.0\.0\.1$/);
    } finally {
      await close();
    }
  });
});

describe('app.matches with plugins that answer paths themselves', () => {
  it('takes the admin and the Markdown copies of pages, and nothing else', async () => {
    const { admin } = await import('../../admin/src/admin.js');
    const { markdown } = await import('../../markdown/src/index.js');
    const app = createApp({ origin: 'http://localhost', pages: [page], actions: [book], plugins: [markdown(), admin({ password: 'correct-horse-battery' })] });
    const at = (path: string, method = 'GET') => app.matches(new Request(`http://localhost${path}`, { method }));
    expect(at('/pexis/admin')).toBe(true);
    expect(at('/pexis/admin/checks')).toBe(true);
    expect(at('/book.md')).toBe(true);
    expect(at('/pexis/administrator')).toBe(false);
    expect(at('/about')).toBe(false);
    expect(at('/book.md', 'POST')).toBe(false);
  });
});
