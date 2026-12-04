import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { ActionForm, HumanOnly } from '../src/components.js';
import { html, raw } from '../src/html.js';
import { definePage, redirect } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';
import { readFormData } from '../src/security.js';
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

  it('blocks them the same way in html`` templates', () => {
    const warn = console.warn;
    console.warn = () => {};
    try {
      for (const evil of ['javascript:alert(1)', '  JavaScript:alert(1)', 'java\tscript:alert(1)', '\u0001javascript:alert(1)']) {
        expect(html`<a href="${evil}">x</a>`.value, JSON.stringify(evil)).toBe('<a href="about:blank#blocked">x</a>');
      }
      expect(html`<a href='${'javascript:x'}'>x</a>`.value).toBe("<a href='about:blank#blocked'>x</a>");
      expect(html`<form action = "${'javascript:x'}"></form>`.value).toContain('"about:blank#blocked"');
      // A scheme split across values is still one URL.
      expect(html`<a href="${''}${'javascript:x'}">x</a>`.value).toBe('<a href="about:blank#blocked">x</a>');
      expect(html`<a href="${'java'}${'script:x'}">x</a>`.value).toContain('about:blank#blocked');
    } finally {
      console.warn = warn;
    }
    // Values after the scheme, other attributes and text are untouched.
    expect(html`<a href="/docs/${'javascript:intro'}">x</a>`.value).toBe('<a href="/docs/javascript:intro">x</a>');
    expect(html`<a href="${'https://example.com'}/${'javascript:'}">x</a>`.value).toContain('https://example.com/javascript:');
    expect(html`<p title="${'javascript:fine'}">${'javascript:text'}</p>`.value).toBe('<p title="javascript:fine">javascript:text</p>');
    // Trusted markup passed with raw() is the developer's own and is left alone.
    expect(html`<a href="${raw('/home')}">x</a>`.value).toBe('<a href="/home">x</a>');
  });

  it('refuses values where escaping does not protect them, as JSX does', () => {
    const evil = 'x" autofocus onfocus="alert(1)';
    // In an event handler attribute, any value runs as code: refused, even trusted.
    expect(() => html`<button onclick="${'alert(1)'}">x</button>`).toThrow(/event handler/);
    expect(() => html`<img ONERROR='${raw('go()')}' src="x" alt="">`).toThrow(/event handler/);
    expect(() => html`<button onclick="go(${'1'})">x</button>`).toThrow(/event handler/);
    // Unquoted values: a space would add attributes.
    expect(() => html`<img src=${'javascript:x'} alt="">`).toThrow(/not in quotes/);
    expect(() => html`<input value=${evil}>`).toThrow(/not in quotes/);
    // Between attributes, a value could add its own attributes.
    expect(() => html`<input ${evil}>`).toThrow(/between attributes/);
    expect(html`<input ${html`checked`} ${false} ${''}>`.value).toBe('<input checked  >');
    // Inside script and style the browser does not decode entities.
    expect(() => html`<script>const name = "${'</script><script>alert(1)//'}";</script>`).toThrow(/inside <script>/);
    expect(() => html`<STYLE>p { color: ${'red}</style><script>alert(1)</script>'} }</STYLE>`).toThrow(/inside <style>/);
    expect(html`<script type="application/ld+json">${raw('{"a":1}')}</script>`.value).toContain('{"a":1}');
    // After the element closes, text is text again.
    expect(html`<script>x()</script><p>${'<b>'}</p>`.value).toBe('<script>x()</script><p>&lt;b&gt;</p>');
    // srcdoc is a whole document: only trusted markup.
    expect(() => html`<iframe title="x" srcdoc="${'<script>alert(1)</script>'}"></iframe>`).toThrow(/srcdoc/);
    // Ordinary places still work: text, quoted attributes, after a closed attribute.
    expect(html`<p class="a" title="${evil}">${evil}</p>`.value).toBe('<p class="a" title="x&quot; autofocus onfocus=&quot;alert(1)">x&quot; autofocus onfocus=&quot;alert(1)</p>');
    expect(html`<a data-x='1' href="/${'a b'}">${'t'}</a>`.value).toBe(`<a data-x='1' href="/a b">t</a>`);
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

describe('CORS', () => {
  const read = defineAction({ name: 'menu', title: 'Menu', description: 'Lists dishes.', risk: 'read', input: {}, run: () => ({ message: 'soup' }) });
  const make = (cors: Parameters<typeof createApp>[0]['security'] extends infer S ? S extends { cors?: infer C } ? C : never : never) =>
    createApp({ origin, pages: [page], actions: [echo, read], security: { cors } });
  const call = (app: ReturnType<typeof createApp>, path: string, init: RequestInit) => app.fetch(new Request(`${origin}${path}`, init));
  const preflight = (app: ReturnType<typeof createApp>, from: string, method: string, headers = 'content-type') =>
    call(app, '/actions/echo', { method: 'OPTIONS', headers: { origin: from, 'access-control-request-method': method, 'access-control-request-headers': headers } });

  it('is off by default: no CORS headers, preflights go nowhere', async () => {
    const res = await call(app, '/pexis/actions.json', { headers: { origin: 'https://app.example.com' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('lets named origins read and write, with cookies only when enabled', async () => {
    const shared = make({ origins: ['https://app.example.com'], credentials: true });
    const ok = await preflight(shared, 'https://app.example.com', 'POST');
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(ok.headers.get('access-control-allow-credentials')).toBe('true');
    expect(ok.headers.get('access-control-allow-methods')).toBe('GET, POST');
    // The named origin also passes the CSRF check.
    const post = await call(shared, '/actions/echo', {
      method: 'POST',
      body: 'text=hi',
      headers: { origin: 'https://app.example.com', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    });
    expect(post.status).toBe(200);
    expect(post.headers.get('access-control-allow-origin')).toBe('https://app.example.com');
    expect(post.headers.get('vary')).toContain('Origin');
  });

  it('refuses other origins, other methods and extra headers', async () => {
    const shared = make({ origins: ['https://app.example.com'] });
    expect((await preflight(shared, 'https://evil.example', 'POST')).status).toBe(403);
    expect((await preflight(shared, 'https://app.example.com', 'DELETE')).status).toBe(403);
    expect((await preflight(shared, 'https://app.example.com', 'POST', 'content-type, authorization')).status).toBe(403);
    const get = await call(shared, '/pexis/actions.json', { headers: { origin: 'https://evil.example' } });
    expect(get.headers.get('access-control-allow-origin')).toBeNull();
  });

  it('treats "*" as read-only and never with cookies', async () => {
    const open = make({ origins: ['*'] });
    const get = await call(open, '/actions/menu', { headers: { origin: 'https://any.example', accept: 'application/json' } });
    expect(get.headers.get('access-control-allow-origin')).toBe('*');
    expect(get.headers.get('access-control-allow-credentials')).toBeNull();
    expect((await preflight(open, 'https://any.example', 'POST')).status).toBe(403);
    expect(() => make({ origins: ['*'], credentials: true })).toThrow(/cannot be combined/);
    expect(() => make({ origins: ['https://app.example.com/path'] })).toThrow(/origin only/);
  });

  it('never shares pages', async () => {
    const open = make({ origins: ['https://app.example.com'] });
    const res = await call(open, '/', { headers: { origin: 'https://app.example.com' } });
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('people-only content and actions', () => {
  const remove = defineAction({
    name: 'delete_account',
    title: 'Delete my account',
    description: 'Deletes the account.',
    risk: 'irreversible',
    public: true,
    agents: false,
    input: {},
    run: () => ({ message: 'Deleted.' }),
  });
  const people = createApp({
    origin,
    actions: [echo, remove],
    pages: [definePage({ path: '/settings', head: { title: 'Settings', description: 'Settings.' }, render: () => <ActionForm action={remove} /> })],
  });

  it('keeps people-only actions out of the tool list and renders a plain form', async () => {
    const tools = (await (await people.fetch(new Request(`${origin}/pexis/actions.json`))).json()).tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(['echo']);
    const html = await (await people.fetch(new Request(`${origin}/settings`))).text();
    expect(html).toContain('px-agent="exclude"');
    expect(html).not.toContain('px-action="delete_account"');
  });

  it('refuses agent-style JSON calls but accepts the form', async () => {
    const json = await people.fetch(new Request(`${origin}/actions/delete_account`, { method: 'POST', headers: { accept: 'application/json' } }));
    expect(json.status).toBe(403);
    const form = await people.fetch(new Request(`${origin}/actions/delete_account`, { method: 'POST' }));
    expect(form.status).toBe(200);
  });

  it('HumanOnly marks content for people only', async () => {
    expect((<HumanOnly as="section">x</HumanOnly>).toString()).toBe('<section px-agent="exclude">x</section>');
  });
});

describe('action errors', () => {
  const quiet = async (fn: () => Promise<void>) => {
    const error = console.error;
    console.error = () => {};
    try {
      await fn();
    } finally {
      console.error = error;
    }
  };

  it('from a permission check or a field parser fail the call as the caller asked, and are recorded', async () => {
    const events: ActionEvent[] = [];
    const broken = defineAction({
      name: 'broken_check',
      title: 'Broken',
      description: 'Its permission check throws.',
      risk: 'write',
      permission: () => {
        throw new Error('database down');
      },
      input: {},
      run: () => ({ message: 'ok' }),
    });
    const app = createApp({ origin, actions: [broken], plugins: [definePlugin({ name: 'listen', setup: (api) => api.onAction((e) => events.push(e)) })] });
    const call = (accept: string) =>
      app.fetch(new Request(`${origin}/actions/broken_check`, { method: 'POST', headers: { accept, 'content-type': 'application/json', origin }, body: '{}' }));
    await quiet(async () => {
      const asJson = await call('application/json');
      expect(asJson.status).toBe(500);
      expect(asJson.headers.get('content-type')).toContain('application/json');
      expect(await asJson.json()).toEqual({ ok: false, message: 'Something went wrong. Nothing was changed.' });
      const asPage = await call('text/html');
      expect(asPage.status).toBe(500);
      expect(asPage.headers.get('content-type')).toContain('text/html');
    });
    expect(events.map((e) => e.outcome)).toEqual(['failed', 'failed']);
  });

  it('from a broken pattern are caught when the action is defined, not on the first request', () => {
    expect(() =>
      defineAction({ name: 'bad', title: 'Bad', description: 'Bad.', risk: 'read', input: { code: field.text({ label: 'Code', pattern: '[a-' }) }, run: () => ({ message: '' }) }),
    ).toThrow(/Field "code" in action "bad" has a pattern that is not a valid regular expression/);
  });
});

describe('error logs', () => {
  it('never hold the values a person submitted, even when the error quotes them', async () => {
    const signUp = defineAction({
      name: 'sign_up',
      title: 'Sign up',
      description: 'Signs up.',
      risk: 'write',
      public: true,
      input: { email: field.text({ label: 'Email', format: 'email' }), name: field.text({ label: 'Name' }) },
      run: (i) => {
        throw new Error('insert failed', { cause: new Error(`Key (email)=(${i.email}) already exists for ${i.name}.`) });
      },
    });
    const app = createApp({ origin, actions: [signUp] });
    const logged: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => logged.push(args.map(String).join(' '));
    try {
      await app.fetch(
        new Request(`${origin}/actions/sign_up`, {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'jane.private@example.com', name: 'Jane Private' }),
        }),
      );
    } finally {
      console.error = error;
    }
    const log = logged.join('\n');
    expect(log).toContain('Action "sign_up" failed');
    expect(log).toContain('Key (email)=([value removed]) already exists for [value removed].');
    expect(log).not.toContain('jane.private');
    expect(log).not.toContain('Jane Private');
  });
});

describe('readFormData (PEX-124)', () => {
  const multipart = (form: FormData) => new Request('https://example.com/photos', { method: 'POST', body: form });
  // A body with no Content-Length, as a sender may stream it.
  const streamed = async (form: FormData) => {
    const sent = multipart(form);
    return new Request(sent.url, { method: 'POST', headers: { 'content-type': sent.headers.get('content-type')! }, body: sent.body, duplex: 'half' } as RequestInit);
  };

  it('reads files and fields within the limit', async () => {
    const form = new FormData();
    form.append('note', 'hello');
    form.append('photo', new File([new Uint8Array(100)], 'a.jpg', { type: 'image/jpeg' }));
    form.append('photo', new File([new Uint8Array(100)], 'b.jpg', { type: 'image/jpeg' }));
    const read = await readFormData(multipart(form), 10_000);
    expect(read.get('note')).toBe('hello');
    expect(read.getAll('photo').map((f) => (f as File).name)).toEqual(['a.jpg', 'b.jpg']);
  });

  it('refuses more than the limit, with or without a Content-Length', async () => {
    const form = new FormData();
    form.append('photo', new File([new Uint8Array(5000)], 'big.jpg'));
    await expect(readFormData(multipart(form), 1000)).rejects.toMatchObject({ status: 413 });
    await expect(readFormData(await streamed(form), 1000)).rejects.toMatchObject({ status: 413 });
  });

  it('reads URL-encoded forms, and refuses other types', async () => {
    const encoded = new Request('https://example.com/x', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'a=1&a=2&b=3' });
    expect((await readFormData(encoded, 100)).getAll('a')).toEqual(['1', '2']);
    const json = new Request('https://example.com/x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await expect(readFormData(json, 100)).rejects.toMatchObject({ status: 415 });
  });
});
