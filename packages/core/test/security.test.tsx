import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { raw } from '../src/html.js';
import { definePage, redirect } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';
import type { ActionEvent } from '../src/types.js';

const origin = 'https://example.com';
const events: ActionEvent[] = [];
const echo = defineAction({
  name: 'echo',
  title: 'Echo',
  description: 'Echoes.',
  risk: 'write',
  public: true,
  input: { text: field.text({ label: 'Text' }) },
  run: ({ text }) => ({ message: text }),
});
const page = definePage({
  path: '/',
  head: { title: 'Home', description: 'Home.' },
  render: () => (
    <>
      <h1>Home</h1>
      <script type="module">{raw('console.log(1)')}</script>
    </>
  ),
});
const app = createApp({
  origin,
  pages: [page],
  actions: [echo],
  plugins: [definePlugin({ name: 'log', setup: (api) => api.onAction((e) => events.push(e)) })],
  security: { maxBodyBytes: 100 },
});
const post = (body: BodyInit, type: string | null, extra: Record<string, string> = {}) =>
  app.fetch(
    new Request(`${origin}/actions/echo`, {
      method: 'POST',
      body,
      headers: { accept: 'application/json', ...(type ? { 'content-type': type } : {}), ...extra },
    }),
  );

describe('request bodies', () => {
  it('accepts URL-encoded forms and JSON', async () => {
    expect((await post('text=hi', 'application/x-www-form-urlencoded')).status).toBe(200);
    expect((await post(JSON.stringify({ text: 'hi' }), 'application/json; charset=utf-8')).status).toBe(200);
  });

  it('refuses bodies over the limit, with or without a Content-Length', async () => {
    expect((await post(`text=${'x'.repeat(200)}`, 'application/x-www-form-urlencoded')).status).toBe(413);
    const stream = new ReadableStream({
      start(controller) {
        for (let i = 0; i < 10; i++) controller.enqueue(new TextEncoder().encode('x'.repeat(50)));
        controller.close();
      },
    });
    const res = await app.fetch(
      new Request(`${origin}/actions/echo`, {
        method: 'POST',
        body: stream,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        duplex: 'half',
      } as RequestInit),
    );
    expect(res.status).toBe(413);
  });

  it('refuses multipart, unknown types, bad JSON and non-object JSON', async () => {
    const form = new FormData();
    form.set('text', 'hi');
    expect((await post(form, null)).status).toBe(415);
    expect((await post('hi', 'text/plain')).status).toBe(415);
    expect((await post('{nope', 'application/json')).status).toBe(400);
    expect((await post('[1,2]', 'application/json')).status).toBe(400);
  });

  it('logs only declared, own field names', async () => {
    await post(JSON.stringify({ text: 'hi', constructor: 'x', toString: 'y', __proto__: { admin: true } }), 'application/json');
    expect(events.at(-1)?.fields).toEqual(['text']);
  });
});

describe('pages', () => {
  it('send a strict CSP whose nonce matches every script and style, plus safe headers', async () => {
    const res = await app.fetch(new Request(`${origin}/`));
    const csp = res.headers.get('content-security-policy')!;
    const nonce = /'nonce-([^']+)'/.exec(csp)![1]!;
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("script-src 'self' 'nonce-");
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    const body = await res.text();
    expect(body).toContain(`<script type="module" nonce="${nonce}">`);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res.headers.get('strict-transport-security')).toBe('max-age=15552000');
  });

  it('use a fresh nonce on every request', async () => {
    const nonceOf = async () => /'nonce-([^']+)'/.exec((await app.fetch(new Request(`${origin}/`))).headers.get('content-security-policy')!)![1];
    expect(await nonceOf()).not.toBe(await nonceOf());
  });

  it('let apps add CSP sources, refuse sources that would break the policy, or turn it off', async () => {
    const extended = createApp({ origin, pages: [page], security: { csp: { 'img-src': ['https://cdn.example.com'] } } });
    expect((await extended.fetch(new Request(`${origin}/`))).headers.get('content-security-policy')).toContain('https://cdn.example.com');
    expect(() => createApp({ origin, security: { csp: { 'script-src': ["'self'; script-src *"] } } })).toThrow(/break the policy/);
    const off = createApp({ origin, pages: [page], security: { csp: false } });
    expect((await off.fetch(new Request(`${origin}/`))).headers.get('content-security-policy')).toBeNull();
  });
});

describe('XSS through URLs', () => {
  it('blocks javascript: URLs in JSX link and source attributes, even disguised', async () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const evil of ['javascript:alert(1)', '  JavaScript:alert(1)', 'java\tscript:alert(1)', '\u0001javascript:alert(1)', 'jav\nascript:x']) {
        const out = (<a href={evil}>x</a>).toString();
        expect(out, JSON.stringify(evil)).toBe('<a href="about:blank#blocked">x</a>');
      }
      expect((<form action="javascript:x" />).toString()).toContain('action="about:blank#blocked"');
      expect((<img src="javascript:x" alt="" />).toString()).toContain('src="about:blank#blocked"');
    } finally {
      console.warn = warn;
    }
    // Ordinary URLs, and the word in other attributes, are untouched.
    expect((<a href="/docs/javascript:intro">x</a>).toString()).toContain('href="/docs/javascript:intro"');
    expect((<a href="https://example.com/?q=javascript:">x</a>).toString()).toContain('q=javascript:');
    expect((<p title="javascript:fine">x</p>).toString()).toContain('title="javascript:fine"');
  });
});

describe('open redirects', () => {
  const go = (to: string, external = false) =>
    definePage({ path: '/go', head: { title: 'Go', description: 'Go.' }, load: () => redirect(to, 302, { external }), render: () => null });
  const status = async (page: ReturnType<typeof go>) => {
    const error = console.error;
    console.error = () => {};
    try {
      return (await createApp({ origin, pages: [page] }).fetch(new Request(`${origin}/go`))).status;
    } finally {
      console.error = error;
    }
  };

  it('allows same-site targets and explicit external ones', async () => {
    expect(await status(go('/elsewhere'))).toBe(302);
    expect(await status(go('https://partner.example', true))).toBe(302);
  });

  it('refuses other sites unless allowed, and non-web schemes always', async () => {
    expect(await status(go('https://evil.example'))).toBe(500);
    expect(await status(go('//evil.example/path'))).toBe(500);
    expect(await status(go('javascript:alert(1)', true))).toBe(500);
  });
});
