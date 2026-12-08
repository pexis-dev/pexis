import { ActionForm, createApp, defineAction, definePage, field } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { agentTools, CLIENT_PATH, ENTRY_PATH, IN_PLACE_PATH, inPlace } from '../src/plugin.js';

const origin = 'https://example.com';
// A nonce is base64, so it can hold + and /.
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => null });

describe('agentTools()', () => {
  const app = createApp({ origin, pages: [home], plugins: [agentTools()] });

  it('adds one module script, with the page nonce, to every page', async () => {
    const res = await app.fetch(new Request(`${origin}/`));
    const csp = res.headers.get('content-security-policy')!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    // Versioned once the library has been read at setup; the plain address before that is never kept.
    expect(await res.text()).toMatch(new RegExp(`<script type="module" src="${ENTRY_PATH}(\\?v=[0-9a-f]{8})?" nonce="${escaped(nonce)}"></script>`));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const later = await (await app.fetch(new Request(`${origin}/`))).text();
    const src = new RegExp(`src="(${ENTRY_PATH}\\?v=[0-9a-f]{8})"`).exec(later)?.[1];
    expect(src).toBeDefined();
    expect((await app.fetch(new Request(`${origin}${src}`))).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await app.fetch(new Request(`${origin}${ENTRY_PATH}`))).headers.get('cache-control')).toBe('no-cache');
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

describe('inPlace()', () => {
  const note = defineAction({ name: 'note', title: 'Note', description: 'Notes.', risk: 'write', public: true, input: { text: field.text({ label: 'Text' }) }, run: () => ({ message: 'ok' }) });
  const withForm = definePage({ path: '/form', head: { title: 'Form', description: 'Form.' }, render: () => <ActionForm action={note} target="notes" /> });
  const app = createApp({ origin, pages: [home, withForm], actions: [note], plugins: [inPlace()] });

  it('adds its script, with the page nonce, only to pages with an in-place form', async () => {
    const res = await app.fetch(new Request(`${origin}/form`));
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy')!)![1]!;
    const html = await res.text();
    const src = new RegExp(`<script type="module" src="(${IN_PLACE_PATH}\\?v=[0-9a-f]{8})" nonce="${escaped(nonce)}"></script>`).exec(html)?.[1];
    expect(src).toBeDefined();
    // The address changes with the script, so the current one may be kept a year.
    expect((await app.fetch(new Request(`${origin}${src}`))).headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await app.fetch(new Request(`${origin}${IN_PLACE_PATH}`))).headers.get('cache-control')).toBe('no-cache');
    expect(await (await app.fetch(new Request(`${origin}/`))).text()).not.toContain(IN_PLACE_PATH);
  });

  it('serves a standalone script that runs the browser function', async () => {
    const res = await app.fetch(new Request(`${origin}${IN_PLACE_PATH}`));
    expect(res.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    const code = await res.text();
    expect(code).toMatch(/^\(function updateInPlace\(doc = document\) \{/);
    expect(code.trimEnd().endsWith(')(document);')).toBe(true);
    expect(code).not.toContain('import ');
    // It parses as a script on its own.
    expect(() => new Function(code)).not.toThrow();
  });
});
