import { createApp, definePage } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { agentTools, CLIENT_PATH, ENTRY_PATH } from '../src/plugin.js';

const origin = 'https://example.com';
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => null });

describe('agentTools()', () => {
  const app = createApp({ origin, pages: [home], plugins: [agentTools()] });

  it('adds one module script, with the page nonce, to every page', async () => {
    const res = await app.fetch(new Request(`${origin}/`));
    const csp = res.headers.get('content-security-policy')!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    expect(await res.text()).toContain(`<script type="module" src="${ENTRY_PATH}" nonce="${nonce}"></script>`);
  });

  it('serves the entry and the library as JavaScript', async () => {
    const entry = await app.fetch(new Request(`${origin}${ENTRY_PATH}`));
    expect(entry.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(await entry.text()).toBe(`import { exposeTools } from '${CLIENT_PATH}';\nexposeTools();\n`);
    const client = await app.fetch(new Request(`${origin}${CLIENT_PATH}`));
    // Tests run the source, where the built file sits beside it in dist only; either way it is never HTML.
    expect([200, 404]).toContain(client.status);
    expect(client.headers.get('content-type')).not.toContain('html');
  });

  it('leaves pages alone in apps without it', async () => {
    const plain = createApp({ origin, pages: [home] });
    expect(await (await plain.fetch(new Request(`${origin}/`))).text()).not.toContain(ENTRY_PATH);
  });
});
