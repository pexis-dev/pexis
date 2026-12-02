import { describe, expect, it } from 'vitest';
import { createHandler } from '../src/handler.js';
import { createRegistry } from '../src/registry.js';

const page = '<!doctype html><html><head><title>Menu</title><link rel="canonical" href="https://example.com/menu"></head><body><main><h1>Menu</h1><p>Soup</p></main></body></html>';
const routes = {
  'GET /menu': () => new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
  'GET /data.json': () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
};
const handler = createHandler({ registry: createRegistry([]), routes });
const get = (path: string, accept = 'text/html') => handler(new Request(`https://example.com${path}`, { headers: { accept } }));

describe('Markdown views', () => {
  it('serve a Markdown version at <path>.md', async () => {
    const res = await get('/menu.md');
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('link')).toBe('<https://example.com/menu>; rel="canonical"');
    expect(await res.text()).toContain('# Menu\n\nSoup');
  });

  it('serve Markdown at the page URL when the client prefers it', async () => {
    const res = await get('/menu', 'text/markdown, text/html;q=0.5');
    expect(res.headers.get('content-type')).toContain('text/markdown');
    expect(res.headers.get('vary')).toBe('Accept');
  });

  it('serve HTML when HTML is preferred or equal', async () => {
    for (const accept of ['text/html', 'text/html, text/markdown', '*/*']) {
      const res = await get('/menu', accept);
      expect(res.headers.get('content-type'), accept).toContain('text/html');
    }
  });

  it('advertise the Markdown version on the HTML page', async () => {
    const res = await get('/menu');
    expect(res.headers.get('link')).toBe('</menu.md>; rel="alternate"; type="text/markdown"');
    expect(await res.text()).toContain('<link rel="alternate" type="text/markdown" href="/menu.md">\n</head>');
  });

  it('only convert HTML pages', async () => {
    expect((await get('/data.json.md')).status).toBe(404);
    expect((await get('/nope.md')).status).toBe(404);
    expect((await get('/data.json', 'text/markdown')).headers.get('content-type')).toBe('application/json');
  });

  it('can be turned off', async () => {
    const plain = createHandler({ registry: createRegistry([]), routes, markdown: false });
    const res = await plain(new Request('https://example.com/menu'));
    expect(res.headers.get('link')).toBeNull();
    expect((await plain(new Request('https://example.com/menu.md'))).status).toBe(404);
  });
});
