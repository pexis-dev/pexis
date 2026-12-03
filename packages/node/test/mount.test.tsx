// Pexis inside an existing Node server: it answers its own routes and passes
// everything else on, as Express or Connect middleware does.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer, request, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
