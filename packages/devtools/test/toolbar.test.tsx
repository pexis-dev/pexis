// @vitest-environment happy-dom
import { createApp, definePage } from '@pexis/core';
import { describe, expect, it, vi } from 'vitest';
import { admin } from '../../admin/src/admin.js';
import { devtools } from '../src/index.js';
import { collect, render, type ToolbarData } from '../src/toolbar.js';

const data: ToolbarData = {
  findings: [
    { rule: 'seo/canonical', category: 'seo', evidence: 'platform', severity: 'error', path: '/', message: 'No canonical <b>URL</b>.' },
    { rule: 'geo/markdown-alternate', category: 'geo', evidence: 'emerging', severity: 'warning', path: '/', message: 'No Markdown.', element: 'link' },
  ],
  tools: [],
  markdownHref: null,
  adminHref: '/pexis/admin',
  ai: null,
};

describe('toolbar panel', () => {
  it('summarizes findings and lists them errors first, as text', () => {
    const host = document.createElement('pexis-devtools');
    document.body.append(host);
    const root = render(host, data);
    expect(root.querySelector('button.toggle')?.textContent).toContain('1 error, 1 warning');
    const items = [...root.querySelectorAll('.panel ul li')].map((li) => li.textContent);
    expect(items[0]).toMatch(/^Errorseo\/canonical/);
    expect(root.querySelector('.panel b')).toBeNull();
    expect(items[0]).toContain('<b>URL</b>');
    host.remove();
  });

  it('shows the page’s AI use when the server reported it', () => {
    const host = document.createElement('pexis-devtools');
    document.body.append(host);
    expect(render(host, data).textContent).not.toContain('AI on this page');
    const root = render(host, { ...data, ai: '1 AI answer: 0 rule, 0 cached, 1 model, 0 fallback; 120 in, 30 out tokens' });
    expect(root.textContent).toContain('AI on this page1 AI answer: 0 rule, 0 cached, 1 model, 0 fallback; 120 in, 30 out tokens.');
    host.remove();
  });

  it('opens and closes, keeping aria-expanded in step', () => {
    const host = document.createElement('pexis-devtools');
    document.body.append(host);
    const root = render(host, data);
    const toggle = root.querySelector<HTMLButtonElement>('button.toggle')!;
    const panel = root.querySelector<HTMLElement>('.panel')!;
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, composed: true }));
    expect(panel.hidden).toBe(true);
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
    expect(result.findings.map((f) => f.rule)).toContain('seo/canonical');
  });

  it('reports a failure instead of throwing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    const result = await collect(new URL('https://example.com/'), null);
    vi.unstubAllGlobals();
    expect(result.error).toBe('offline');
  });
});

describe('devtools plugin', () => {
  const origin = 'https://example.com';
  const pages = [
    definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> }),
    definePage({ path: '/drafts', index: false, head: { title: 'Drafts', description: 'Drafts.' }, render: () => <p>x</p> }),
  ];
  const get = (app: ReturnType<typeof createApp>, path: string, headers: Record<string, string> = {}) =>
    app.fetch(new Request(`${origin}${path}`, { headers }));

  it('adds the import map in <head> and the toolbar script at the end of <body>, on indexed pages only', async () => {
    const app = createApp({ origin, pages, plugins: [devtools({ enabled: true })] });
    const body = await (await get(app, '/')).text();
    expect(body.indexOf('type="importmap"')).toBeLessThan(body.indexOf('</head>'));
    expect(body).toMatch(/<script type="module" src="\/pexis\/dev\/toolbar-entry\.js" data-pexis-toolbar><\/script>\n<\/body>/);
    expect(await (await get(app, '/drafts')).text()).not.toContain('data-pexis-toolbar');
    expect(await (await get(app, '/', { 'x-pexis-devtools': 'off' })).text()).not.toContain('data-pexis-toolbar');
  });

  it('links the admin only when the admin plugin is installed', async () => {
    const withAdmin = createApp({ origin, pages, plugins: [devtools({ enabled: true }), admin({ password: 'correct-horse-battery' })] });
    expect(await (await get(withAdmin, '/')).text()).toContain('data-admin="/pexis/admin"');
  });

  it('serves only its own module files', async () => {
    const app = createApp({ origin, pages, plugins: [devtools({ enabled: true })] });
    expect((await get(app, '/pexis/dev/checks/engine.js')).headers.get('content-type')).toContain('javascript');
    expect((await get(app, '/pexis/dev/checks/runner.js')).status).toBe(404);
    for (const path of ['/pexis/dev/../../package.json', '/pexis/dev/%2e%2e/%2e%2e/package.json']) {
      const res = await get(app, path);
      expect(res.headers.get('content-type')).not.toContain('javascript');
      expect(await res.text()).not.toContain('pexis-monorepo');
    }
  });

  it('adds the reload script to every page, with or without the toolbar', async () => {
    const app = createApp({ origin, pages, plugins: [devtools({ enabled: true })] });
    const script = '<script type="module" src="/pexis/dev/reload-entry.js"></script>';
    expect(await (await get(app, '/')).text()).toContain(script);
    expect(await (await get(app, '/drafts')).text()).toContain(script);
    expect(await (await get(app, '/', { 'x-pexis-devtools': 'off' })).text()).not.toContain(script);
  });

  it('streams the name of this server run, different for each run', async () => {
    const first = async () => {
      const app = createApp({ origin, pages, plugins: [devtools({ enabled: true })] });
      const res = await get(app, '/pexis/dev/reload');
      expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
      expect(res.headers.get('cache-control')).toBe('no-store');
      const reader = res.body!.getReader();
      const text = new TextDecoder().decode((await reader.read()).value);
      // Closing the connection cancels the stream and its timer.
      await reader.cancel();
      return /^retry: 500\n\nevent: boot\ndata: ([0-9a-f-]{36})\n\n$/.exec(text)![1];
    };
    const [a, b] = [await first(), await first()];
    expect(a).not.toBe(b);
  });

  it('does nothing when disabled', async () => {
    const app = createApp({ origin, pages, plugins: [devtools({ enabled: false })] });
    expect(await (await get(app, '/')).text()).not.toContain('importmap');
    expect((await get(app, '/pexis/dev/toolbar.js')).status).toBe(404);
    expect((await get(app, '/pexis/dev/reload')).status).toBe(404);
    expect(await (await get(app, '/')).text()).not.toContain('reload-entry');
  });
});
