/** @jsxImportSource pexis */
import { createApp, definePage, getContext } from 'pexis';
import { serve } from 'pexis/node';
import { devtools, markdown, openapi, sessions, siteFiles } from 'pexis/plugins';
import { describe, expect, it } from 'vitest';

describe('the pexis bundle', () => {
  it('gives an app the core, the default plugins and JSX from one package', async () => {
    const home = definePage({
      path: '/',
      head: { title: 'Home', description: 'A page built only from the pexis package.' },
      render: () => <p>Served from {getContext().url.pathname}</p>,
    });
    const app = createApp({ origin: 'https://example.com', pages: [home], plugins: [markdown(), siteFiles(), openapi(), sessions(), devtools({ enabled: false })] });
    expect(await (await app.fetch(new Request('https://example.com/'))).text()).toContain('<p>Served from /</p>');
    expect((await app.fetch(new Request('https://example.com/sitemap.xml'))).status).toBe(200);
    expect((await app.fetch(new Request('https://example.com/index.md'))).status).toBe(200);
    expect(typeof serve).toBe('function');
  });
});
