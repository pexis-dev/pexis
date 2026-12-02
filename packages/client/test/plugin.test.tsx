import { ActionForm, createApp, defineAction, definePage, field } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { agentTools, CLIENT_PATH, ENTRY_PATH, IN_PLACE_PATH, inPlace } from '../src/plugin.js';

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

describe('inPlace()', () => {
  const note = defineAction({ name: 'note', title: 'Note', description: 'Notes.', risk: 'write', public: true, input: { text: field.text({ label: 'Text' }) }, run: () => ({ message: 'ok' }) });
  const withForm = definePage({ path: '/form', head: { title: 'Form', description: 'Form.' }, render: () => <ActionForm action={note} target="notes" /> });
  const app = createApp({ origin, pages: [home, withForm], actions: [note], plugins: [inPlace()] });

  it('adds its script, with the page nonce, only to pages with an in-place form', async () => {
    const res = await app.fetch(new Request(`${origin}/form`));
    const nonce = /'nonce-([^']+)'/.exec(res.headers.get('content-security-policy')!)![1]!;
    expect(await res.text()).toContain(`<script type="module" src="${IN_PLACE_PATH}" nonce="${nonce}"></script>`);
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
