// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { injectToolbar, withDevToolbar } from '../src/dev.js';
import { collect, render, type ToolbarData } from '../src/toolbar.js';

const data: ToolbarData = {
  findings: [
    { rule: 'seo/canonical', category: 'seo', evidence: 'platform', severity: 'error', path: '/', message: 'No canonical <b>URL</b>.' },
    { rule: 'geo/markdown-alternate', category: 'geo', evidence: 'emerging', severity: 'warning', path: '/', message: 'No Markdown.', element: 'link' },
  ],
  tools: [],
  markdownHref: null,
  adminHref: '/pexis/admin',
};

describe('toolbar panel', () => {
  it('summarises findings and lists them errors first, as text', () => {
    const host = document.createElement('pexis-devtools');
    document.body.append(host);
    const root = render(host, data);
    expect(root.querySelector('button.toggle')?.textContent).toContain('1 error, 1 warning');
    const items = [...root.querySelectorAll('.panel ul li')].map((li) => li.textContent);
    expect(items[0]).toMatch(/^Errorseo\/canonical/);
    // Messages are inserted as text, never parsed as HTML.
    expect(root.querySelector('.panel b')).toBeNull();
    expect(items[0]).toContain('<b>URL</b>');
    host.remove();
  });

  it('opens and closes, keeping aria-expanded in step', () => {
    const host = document.createElement('pexis-devtools');
    document.body.append(host);
    const root = render(host, data);
    const toggle = root.querySelector<HTMLButtonElement>('button.toggle')!;
    const panel = root.querySelector<HTMLElement>('.panel')!;
    expect(panel.hidden).toBe(true);
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    root.querySelector('.panel')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(panel.hidden).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    host.remove();
  });
});

describe('collect', () => {
  it('checks the HTML the server sends and fetches the linked Markdown', async () => {
    const page =
      '<!doctype html><html lang="en"><head><title>T</title><link rel="alternate" type="text/markdown" href="/index.md"></head><body><main><h1>T</h1>' +
      '<form method="post" action="/a" aria-label="Ask" px-action="ask" px-description="Asks."><label for="q">Q</label><input id="q" name="q"></form></main></body></html>';
    const fetch = vi.fn(async (url: URL) =>
      url.pathname === '/index.md'
        ? new Response('# T\n\nAsks.', { headers: { 'content-type': 'text/markdown' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
    );
    vi.stubGlobal('fetch', fetch);
    const result = await collect(new URL('https://example.com/'), '/pexis/admin');
    vi.unstubAllGlobals();

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.tools.map((t) => t.name)).toEqual(['ask']);
    expect(result.markdownHref).toBe('https://example.com/index.md');
    expect(result.findings.map((f) => f.rule)).toContain('seo/canonical');
    expect(result.error).toBeUndefined();
  });

  it('reports a failure instead of throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const result = await collect(new URL('https://example.com/'), null);
    vi.unstubAllGlobals();
    expect(result.error).toBe('offline');
  });
});

describe('withDevToolbar', () => {
  const page = '<!doctype html><html><head><title>T</title></head><body><p>Hi</p></body></html>';
  const app = async (request: Request) =>
    new URL(request.url).pathname === '/private'
      ? new Response(page, { headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex' } })
      : new URL(request.url).pathname === '/data'
        ? new Response('{}', { headers: { 'content-type': 'application/json' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } });

  it('puts the import map first in <head> and the script before </body>', () => {
    const out = injectToolbar(page, '/pexis/admin');
    expect(out.indexOf('type="importmap"')).toBeLessThan(out.indexOf('<title>'));
    expect(out).toContain('data-admin="/pexis/admin"></script>\n</body>');
    expect(injectToolbar(out, null)).toBe(out);
  });

  it('injects into HTML pages only, and not into noindex pages or its own fetches', async () => {
    const dev = withDevToolbar(app, { enabled: true });
    const body = async (path: string, headers: Record<string, string> = {}) =>
      (await dev(new Request(`https://example.com${path}`, { headers }))).text();
    expect(await body('/')).toContain('data-pexis-toolbar');
    expect(await body('/private')).not.toContain('data-pexis-toolbar');
    expect(await body('/data')).toBe('{}');
    expect(await body('/', { 'x-pexis-devtools': 'off' })).not.toContain('data-pexis-toolbar');
  });

  it('serves only its own module files', async () => {
    const dev = withDevToolbar(app, { enabled: true });
    const status = async (path: string) => (await dev(new Request(`https://example.com${path}`))).status;
    expect(await status('/pexis/dev/checks/engine.js')).toBe(200);
    expect(await status('/pexis/dev/checks/runner.js')).toBe(404);
    // URLs normalise "..", so this reaches the app as /package.json, never a file on disk.
    for (const path of ['/pexis/dev/../../package.json', '/pexis/dev/%2e%2e/%2e%2e/package.json']) {
      const res = await dev(new Request(`https://example.com${path}`));
      expect(res.headers.get('content-type')).not.toContain('javascript');
      expect(await res.text()).not.toContain('pexis-monorepo');
    }
  });

  it('does nothing when disabled', async () => {
    const dev = withDevToolbar(app, { enabled: false });
    expect(dev).toBe(app);
  });
});
