// Fixes from a security review: each test fails without its fix.
import { describe, expect, it } from 'vitest';
import { createApp, definePlugin, setNotice } from '../src/app.js';
import { HumanOnly, Untrusted } from '../src/components.js';
import { html, raw, renderToString } from '../src/html.js';
import { jsx } from '../src/jsx-runtime.js';
import { definePage, redirect } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field, fromForm } from '../src/schema.js';
import { css } from '../src/styles.js';
import type { AgentWriteRecorder, Middleware } from '../src/types.js';

const origin = 'https://example.com';
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Home</p> });

/** Runs fn with console.error and console.warn collected, and returns what was logged. */
async function logsOf(fn: () => Promise<unknown>): Promise<string> {
  const logged: string[] = [];
  const { error, warn } = console;
  console.error = (...args: unknown[]) => void logged.push(args.map((a) => (a instanceof Error ? `${a.stack} ${a.message}` : String(a))).join(' '));
  console.warn = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.error = error;
    console.warn = warn;
  }
  return logged.join('\n');
}

// Paths that look local but resolve to "//evil.example/x", which a browser reads as another host.
const DOT_SEGMENT_ESCAPES = ['/.//evil.example/x', '/a/..//evil.example/x', '/%2e//evil.example/x', '..//evil.example/x', '/\t/evil.example/x'];

describe('same-site links cannot be turned into another host (open redirects)', () => {
  const go = defineAction({
    name: 'go',
    title: 'Go',
    description: 'Goes.',
    risk: 'write',
    public: true,
    input: { to: field.text({ label: 'To' }) },
    run: (input) => ({ message: 'Done.', link: { href: input.to, text: 'Next' }, redirect: true }),
  });
  const app = createApp({ origin, pages: [home], actions: [go] });
  const send = (to: string, accept = 'text/html') =>
    app.fetch(new Request(`${origin}/actions/go`, { method: 'POST', body: new URLSearchParams({ to }), headers: { origin, accept, 'content-type': 'application/x-www-form-urlencoded' } }));

  it('drops an action link whose path resolves to another host, for redirects, pages and agents', async () => {
    await logsOf(async () => {
      for (const to of DOT_SEGMENT_ESCAPES) {
        const res = await send(to);
        expect(res.headers.get('location'), to).toBeNull();
        expect(await res.text(), to).not.toContain('evil.example');
        expect(await (await send(to, 'application/json')).json(), to).toEqual({ ok: true, message: 'Done.' });
      }
    });
    // An ordinary path with dot segments still works, written as its resolved path.
    expect((await send('/a/../menu')).headers.get('location')).toBe('/menu');
  });

  it('does not go back to a Referer whose path resolves to another host', async () => {
    const leave = defineAction({ name: 'leave', title: 'Leave', description: 'Leaves.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'Left.' }) });
    const people = createApp({ origin, pages: [home], actions: [leave] });
    for (const path of ['/.//evil.example/x', '/%2e//evil.example/x']) {
      const res = await people.fetch(new Request(`${origin}/actions/leave`, { method: 'POST', body: '', headers: { origin, referer: `${origin}${path}`, 'content-type': 'application/x-www-form-urlencoded' } }));
      expect(res.headers.get('location') ?? '', path).not.toMatch(/^\/\//);
      expect(res.status, path).toBe(200);
    }
  });

  it('never renders a notice cookie link that a browser would read as another host', async () => {
    const forged = (notice: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(notice));
      return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    };
    for (const href of ['/\t/evil.example/x', '/\n/evil.example', '/.//evil.example/x']) {
      const page = await (await app.fetch(new Request(`${origin}/`, { headers: { cookie: `__Host-pexis_notice=${forged({ message: 'Hi', link: { href, text: 'x' } })}` } }))).text();
      expect(page, JSON.stringify(href)).toContain('px-notice');
      expect(page, JSON.stringify(href)).not.toContain('evil.example');
    }
  });

  it('refuses such a link in setNotice()', async () => {
    const seen: string[] = [];
    const plugin = definePlugin({
      name: 'notices',
      setup: (api) =>
        api.route('POST', '/notice', (ctx) => {
          try {
            setNotice(ctx, { message: 'Hi', link: { href: new URL(ctx.request.url).searchParams.get('to')!, text: 'Go' } });
            seen.push('set');
          } catch (error) {
            seen.push((error as Error).message);
          }
          return new Response(null, { status: 204 });
        }),
    });
    const site = createApp({ origin, pages: [home], plugins: [plugin] });
    for (const to of DOT_SEGMENT_ESCAPES) await site.fetch(new Request(`${origin}/notice?to=${encodeURIComponent(to)}`, { method: 'POST', headers: { origin } }));
    expect(seen.every((s) => /must be a path or URL on this site/.test(s))).toBe(true);
  });
});

describe('rewrites and the routed address', () => {
  const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
  // A rewrite like i18n's: "/x/..." is served as "/...".
  const prefix = definePlugin({
    name: 'prefix',
    setup: (api) => {
      api.rewrite((url) => (url.pathname.startsWith('/x/') ? { pathname: url.pathname.slice(2) } : null));
      api.noPrefetch('/private/');
    },
  });
  const secret = definePage({ path: '/private/page', head: { title: 'Private', description: 'Private.' }, render: () => <p>Private</p> });

  it('never routes a rewritten address to an action or a /pexis/ path', async () => {
    const app = createApp({ origin, pages: [home], actions: [ping], plugins: [prefix] });
    const post = await app.fetch(new Request(`${origin}/x/actions/ping`, { method: 'POST', body: '', headers: { origin, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));
    expect(post.status).toBe(404);
    expect((await app.fetch(new Request(`${origin}/x/pexis/actions.json`))).status).toBe(404);
    // The actions themselves still answer at their own address.
    expect((await app.fetch(new Request(`${origin}/actions/ping`, { method: 'POST', body: '', headers: { origin, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }))).status).toBe(200);
  });

  it('lets middleware guard by ctx.route, which is the routed page, whatever the address', async () => {
    const guard: Middleware = async (ctx, next) => (ctx.route.kind === 'page' && ctx.route.page.path.startsWith('/private') ? new Response('Sign in first.', { status: 403 }) : next());
    const app = createApp({ origin, pages: [home, secret], plugins: [prefix], middleware: [guard] });
    expect((await app.fetch(new Request(`${origin}/private/page`))).status).toBe(403);
    expect((await app.fetch(new Request(`${origin}/x/private/page`))).status).toBe(403);
  });

  it('refuses a prefetch of a page kept from prefetching, at an address that leads there', async () => {
    const app = createApp({ origin, pages: [home, secret], plugins: [prefix] });
    expect((await app.fetch(new Request(`${origin}/x/private/page`, { headers: { 'sec-purpose': 'prefetch' } }))).status).toBe(503);
    expect((await app.fetch(new Request(`${origin}/x/private/page`))).status).toBe(200);
  });
});

describe('origins CORS lets write are trusted by the CSRF check only where CORS applies', () => {
  const ping = defineAction({ name: 'ping', title: 'Ping', description: 'Pings.', risk: 'write', public: true, input: {}, run: () => ({ message: 'pong' }) });
  const signOut = definePlugin({ name: 'sign-out', setup: (api) => api.route('POST', '/sign-out', () => new Response('signed out')) });
  const make = (credentials: boolean) => createApp({ origin, pages: [home], actions: [ping], plugins: [signOut], security: { cors: { origins: ['https://app.example.com'], credentials } } });
  const post = (app: ReturnType<typeof make>, path: string, cookie?: string) =>
    app.fetch(
      new Request(`${origin}${path}`, {
        method: 'POST',
        body: '',
        headers: { origin: 'https://app.example.com', 'sec-fetch-site': 'same-site', 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', ...(cookie ? { cookie } : {}) },
      }),
    );

  it('never on paths CORS does not cover, such as a plugin route', async () => {
    for (const credentials of [false, true]) {
      expect((await post(make(credentials), '/sign-out', 'session=abc')).status, String(credentials)).toBe(403);
      expect((await post(make(credentials), '/sign-out')).status, String(credentials)).toBe(403);
    }
  });

  it('without credentials: true, only for requests that carry no cookies', async () => {
    const app = make(false);
    expect((await post(app, '/actions/ping', 'session=abc')).status).toBe(403);
    expect((await post(app, '/actions/ping')).status).toBe(200);
  });

  it('with credentials: true, on the API paths, cookies included', async () => {
    expect((await post(make(true), '/actions/ping', 'session=abc')).status).toBe(200);
  });
});

describe('logs hold no secrets from addresses, redirect targets or recorders', () => {
  it('names the page pattern, not the address, when a request fails', async () => {
    const approval = definePage({
      path: '/approve/:token',
      head: { title: 'Approve', description: 'Approve.' },
      render: () => {
        throw new Error('broken');
      },
    });
    const app = createApp({ origin, pages: [home, approval] });
    const log = await logsOf(() => app.fetch(new Request(`${origin}/approve/s3cr3t-t0ken-value`)));
    expect(log).toContain('/approve/:token');
    expect(log).not.toContain('s3cr3t-t0ken-value');
  });

  it('does not quote a redirect target in its error', async () => {
    const go = definePage({ path: '/go', head: { title: 'Go', description: 'Go.' }, load: (ctx) => redirect(ctx.url.searchParams.get('to')!), render: () => null });
    const app = createApp({ origin, pages: [home, go] });
    const log = await logsOf(() => app.fetch(new Request(`${origin}/go?to=${encodeURIComponent('https://other.example/?email=jane.private@example.com')}`)));
    expect(log).toContain('redirect()');
    expect(log).not.toContain('jane.private');
    expect(log).not.toContain('other.example');
  });

  it('logs only the name of an error from the recorder of agent writes', async () => {
    const cancel = defineAction({ name: 'cancel', title: 'Cancel', description: 'Cancels.', risk: 'write', public: true, input: { ref: field.text({ label: 'Ref' }) }, run: () => ({ message: 'Canceled.' }) });
    const book = defineAction({
      name: 'book',
      title: 'Book',
      description: 'Books.',
      risk: 'write',
      public: true,
      input: { name: field.text({ label: 'Name' }) },
      run: () => ({ message: 'Booked.' }),
      undo: { action: cancel, input: () => ({ ref: 'R-1' }) },
    });
    const recorder: AgentWriteRecorder = {
      record: (write) => {
        throw new TypeError(`could not store ${JSON.stringify(write)}`);
      },
      undone: () => {},
    };
    const app = createApp({ origin, actions: [cancel, book], plugins: [definePlugin({ name: 'recorder', setup: (api) => api.recordAgentWrites(recorder) })] });
    const agent = { user: { id: 'u1' }, clientId: 'https://client.example/m.json', scopes: ['actions:write'], grantId: 'g1' };
    const log = await logsOf(() =>
      app.fetch(new Request(`${origin}/actions/book`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Jane Private' }) }), { agent }),
    );
    expect(log).toContain('Could not record the agent write "book": TypeError');
    expect(log).not.toContain('could not store');
  });

  it('removes short values where they stand alone, and file names, from a failed action\'s error', async () => {
    const save = defineAction({
      name: 'save',
      title: 'Save',
      description: 'Saves.',
      risk: 'write',
      public: true,
      agents: false,
      input: { code: field.text({ label: 'Code' }), photo: field.file({ label: 'Photo', accept: ['text/plain'], maxBytes: 1000 }) },
      run: (input) => {
        throw new Error(`Key (code)=(${input.code}) exists; could not store ${input.photo.name}`);
      },
    });
    const app = createApp({ origin, actions: [save] });
    const form = new FormData();
    form.set('code', 'QZ');
    form.set('photo', new File(['hello'], 'jane-private-passport.txt', { type: 'text/plain' }));
    const log = await logsOf(() => app.fetch(new Request(`${origin}/actions/save`, { method: 'POST', headers: { origin }, body: form })));
    expect(log).toContain('Action "save" failed');
    expect(log).toContain('Key (code)=([value removed]) exists');
    expect(log).not.toContain('QZ');
    expect(log).not.toContain('jane-private-passport');
  });
});

describe('keys such as __proto__ in what a client sends', () => {
  const echo = defineAction({ name: 'echo', title: 'Echo', description: 'Echoes.', risk: 'write', public: true, input: { text: field.text({ label: 'Text' }) }, run: (i) => ({ message: i.text }) });
  const app = createApp({ origin, actions: [echo] });

  it('reports __proto__ in a JSON body as a field the action does not have', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/echo`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: '{"text":"hi","__proto__":{"x":1}}' }));
    expect(res.status).toBe(422);
    expect((await res.json()).errors).toEqual(JSON.parse('{"__proto__":"Not a field of this action."}'));
  });

  it('keeps a form\'s __proto__ entry as an ordinary key, never as the prototype', () => {
    const form = new FormData();
    form.set('text', 'hi');
    form.set('__proto__', new File(['x'], 'evil.txt', { type: 'text/plain' }));
    const out = fromForm(form, echo.input);
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(Object.hasOwn(out, '__proto__')).toBe(true);
    expect((out as { name?: unknown }).name).toBeUndefined();
  });
});

describe('html`` reads the markup as a browser does', () => {
  it('follows quotes, so a ">" in an earlier attribute does not hide the tag', () => {
    expect(() => html`<a title="a>b" onclick="${'alert(1)'}">x</a>`).toThrow(/event handler/);
    expect(() => html`<a title='a>b' href=${'/x'}>x</a>`).toThrow(/not in quotes/);
    expect(() => html`<a title="a>b" ${'onclick=alert(1)'}>x</a>`).toThrow(/between attributes/);
    // Text after the tag is still text.
    expect(html`<a title="a>b">${'<b>'}</a>`.value).toBe('<a title="a>b">&lt;b&gt;</a>');
  });

  it('refuses a value where an element name goes', () => {
    expect(() => html`<${'script'}>alert(1)</script>`).toThrow(/name of an element/);
    expect(() => html`<p>x</${'p'}>`).toThrow(/name of an element/);
    // Trusted markup for a tag's attributes still works.
    expect(html`<input${raw(' checked')}>`.value).toBe('<input checked>');
  });

  it('checks a URL attribute whole, literal text and values together', async () => {
    const log = await logsOf(async () => {
      expect(html`<a href="${'javascript'}:${'alert(1)'}">x</a>`.value).toBe('<a href="about:blank#blocked">x</a>');
      expect(html`<a href="java${'script:alert(1)'}">x</a>`.value).toBe('<a href="about:blank#blocked">x</a>');
      expect(html`<a href="&#106;avascript:${'alert(1)'}">x</a>`.value).toBe('<a href="about:blank#blocked">x</a>');
      expect(html`<object data="${'javascript:alert(1)'}"></object>`.value).toBe('<object data="about:blank#blocked"></object>');
      expect(html`<set attributeName="href" to="${'javascript:alert(1)'}"></set>`.value).toBe('<set attributeName="href" to="about:blank#blocked"></set>');
    });
    expect(log).toContain('Blocked a javascript: URL');
    // Ordinary URLs made of several values are kept.
    expect(html`<a href="${'/docs'}/${'intro'}?q=${'javascript:'}">x</a>`.value).toBe('<a href="/docs/intro?q=javascript:">x</a>');
  });
});

describe('URL-like attributes in JSX', () => {
  it('blocks javascript: in <object data> and in SVG animation values', async () => {
    await logsOf(async () => {
      expect(await renderToString(jsx('object', { data: 'javascript:alert(1)' }))).toBe('<object data="about:blank#blocked"></object>');
      expect(await renderToString(jsx('set', { attributeName: 'href', to: 'javascript:alert(1)' }))).toBe('<set attributeName="href" to="about:blank#blocked"></set>');
      expect(await renderToString(jsx('animate', { attributeName: 'href', from: ' JavaScript:x' }))).toContain('from="about:blank#blocked"');
      expect(await renderToString(jsx('animate', { attributeName: 'href', values: '#a;javascript:alert(1)' }))).toContain('values="about:blank#blocked"');
    });
    // Ordinary animation values are untouched.
    expect(await renderToString(jsx('animate', { attributeName: 'opacity', values: '0;1', to: '1' }))).toBe('<animate attributeName="opacity" values="0;1" to="1"></animate>');
  });
});

describe('css`` values', () => {
  it('refuses quotes, backslashes and url(', () => {
    for (const value of ['"x', "x'", 'a\\62 c', 'url(https://tracker.example/p.gif)', 'URL(x)']) {
      expect(() => css`background: ${value};`, value).toThrow(/quote, a backslash or url\(/);
    }
    expect(css`color: ${'#bf542c'}; width: ${'calc(100% - 2rem)'};`.text).toContain('calc(100% - 2rem)');
  });
});

describe('<Untrusted> as an element that holds only inline content', () => {
  it('renders untrusted text as a description or a table cell, and refuses content that would leave it', async () => {
    expect(await renderToString(<dl><dt>Notes</dt><Untrusted as="dd">{'<dd>x'}</Untrusted></dl>)).toBe('<dl><dt>Notes</dt><dd px-trust="untrusted">&lt;dd&gt;x</dd></dl>');
    expect(await renderToString(<table><tbody><tr><Untrusted as="th">Name</Untrusted><Untrusted as="td">{'<td>'}</Untrusted></tr></tbody></table>)).toBe('<table><tbody><tr><th px-trust="untrusted">Name</th><td px-trust="untrusted">&lt;td&gt;</td></tr></tbody></table>');
    // Blocks are fine in both.
    expect(await renderToString(Untrusted({ as: 'dd', children: raw('<p>One</p><ul><li>Two</li></ul>') }))).toBe('<dd px-trust="untrusted"><p>One</p><ul><li>Two</li></ul></dd>');
    expect(await renderToString(Untrusted({ as: 'td', children: raw('<p>One</p>') }))).toBe('<td px-trust="untrusted"><p>One</p></td>');
    // A stray item or cell would end the element early.
    expect(() => Untrusted({ as: 'dd', children: raw('<p>a</p><dt>b</dt>') })).toThrow(/<dd> or <dt> of its own.*as="div" inside the <dd>/);
    expect(() => Untrusted({ as: 'td', children: raw('a<td>b</td>') })).toThrow(/cell or row of its own/);
    expect(() => HumanOnly({ as: 'th', children: raw('<tr>') })).toThrow(/<HumanOnly as="th">/);
    // Unless it belongs to a list or table of its own inside.
    expect(await renderToString(Untrusted({ as: 'dd', children: raw('<dl><dt>a</dt><dd>b</dd></dl>') }))).toContain('<dd px-trust="untrusted"><dl>');
    expect(await renderToString(Untrusted({ as: 'td', children: raw('<table><tr><td>b</td></tr></table>') }))).toContain('<td px-trust="untrusted"><table>');
  });

  it('throws on block content in p, li or span, which the browser would move outside', async () => {
    expect(() => Untrusted({ as: 'p', children: raw('<p>escaped</p>') })).toThrow(/as="div"/);
    expect(() => Untrusted({ as: 'li', children: raw('<li>x</li>') })).toThrow(/as="div"/);
    expect(() => Untrusted({ as: 'span', children: raw('<div>x</div>') })).toThrow(/as="div"/);
    for (const as of ['b', 'strong', 'em', 's', 'code'] as const) {
      expect(() => Untrusted({ as, children: raw('<p>x</p>') }), as).toThrow(new RegExp(`<Untrusted as="${as}">`));
      expect(() => Untrusted({ as, children: raw('<ul><li>x</li></ul>') }), as).toThrow(/as="div"/);
    }
    const later = async () => raw('<ul><li>x</li></ul>');
    await expect(renderToString(Untrusted({ as: 'p', children: jsx(later, {}) }))).rejects.toThrow(/as="div"/);
  });

  it('keeps text and inline markup in them, and anything in block elements', async () => {
    expect(await renderToString(Untrusted({ as: 'p', children: ['<p>', raw('<em>hi</em>')] }))).toBe('<p px-trust="untrusted">&lt;p&gt;<em>hi</em></p>');
    expect(await renderToString(Untrusted({ as: 'div', children: raw('<p>a</p><ul><li>b</li></ul>') }))).toBe('<div px-trust="untrusted"><p>a</p><ul><li>b</li></ul></div>');
    // Inline tags for a name, a label or a code from a third party, inside a sentence.
    expect(await renderToString(Untrusted({ as: 'strong', children: 'Maple <Street>' }))).toBe('<strong px-trust="untrusted">Maple &lt;Street&gt;</strong>');
    expect(await renderToString(Untrusted({ as: 'code', class: 'ref', children: ['AB-12 ', raw('<em>x</em>')] }))).toBe('<code class="ref" px-trust="untrusted">AB-12 <em>x</em></code>');
    for (const as of ['b', 'em', 's'] as const) expect(await renderToString(Untrusted({ as, children: 'x' }))).toBe(`<${as} px-trust="untrusted">x</${as}>`);
  });
});
