// People-only actions cannot update in place, so after one the person goes
// back to the page they were on and sees the outcome there once (PEX-83).
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const join = defineAction({
  name: 'join',
  title: 'Join',
  description: 'Joins a crew.',
  risk: 'write',
  public: true,
  agents: false,
  input: { name: field.text({ label: 'Name', max: 20 }) },
  run: (input) => ({ message: `Welcome aboard, ${input.name}.`, link: { href: '/crew', text: 'Your crew' } }),
});
const demo = definePage({ path: '/demo', head: { title: 'Demo', description: 'Demo.' }, render: () => <><h1>Demo</h1><ActionForm action={join} /></> });
const app = createApp({ origin, pages: [demo], actions: [join] });

const send = (headers: Record<string, string>, name = 'Grace') =>
  app.fetch(new Request(`${origin}/actions/join`, { method: 'POST', body: new URLSearchParams({ name }), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', ...headers } }));
const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('__Host-pexis_notice='))!;

describe('after a people-only action', () => {
  it('goes back to the page it was sent from, which shows the message once, focused', async () => {
    const res = await send({ referer: `${origin}/demo?tab=2` });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/demo?tab=2');
    const set = res.headers.getSetCookie()[0]!;
    expect(set).toMatch(/^__Host-pexis_notice=[A-Za-z0-9_-]+; Path=\/; HttpOnly; SameSite=Lax; Max-Age=60; Secure$/);
    // Never in the URL: messages can hold personal details.
    expect(res.headers.get('location')).not.toContain('Welcome');

    const page = await app.fetch(new Request(`${origin}/demo?tab=2`, { headers: { cookie: cookieOf(res) } }));
    const html = await page.text();
    expect(html).toContain('<p class="px-notice" tabindex="-1" autofocus>Welcome aboard, Grace. <a href="/crew">Your crew</a></p><h1>Demo</h1>');
    expect(page.headers.get('cache-control')).toContain('no-store');
    // Shown once: the same response clears the cookie.
    expect(page.headers.getSetCookie().some((c) => c.startsWith('__Host-pexis_notice=;') && c.includes('Max-Age=0'))).toBe(true);
    expect(await (await app.fetch(new Request(`${origin}/demo`))).text()).not.toContain('px-notice');
  });

  it('shows the full result page without a usable page to go back to', async () => {
    for (const referer of [undefined, 'https://evil.example/demo', `${origin}/actions/join`, 'not a url']) {
      const res = await send(referer ? { referer } : {});
      expect(res.status, String(referer)).toBe(200);
      expect(await res.text()).toContain('Welcome aboard, Grace.');
    }
  });

  it('shows invalid values on the form, as before', async () => {
    const res = await send({ referer: `${origin}/demo` }, 'x'.repeat(30));
    expect(res.status).toBe(422);
    expect(await res.text()).toContain('aria-invalid="true"');
  });

  it('renders an edited cookie only as text, and never a link off the site', async () => {
    const forged = (notice: unknown) => {
      const bytes = new TextEncoder().encode(JSON.stringify(notice));
      return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
    };
    const page = (value: string) => app.fetch(new Request(`${origin}/demo`, { headers: { cookie: `__Host-pexis_notice=${value}` } })).then((r) => r.text());
    const html = await page(forged({ message: '<script>alert(1)</script>', link: { href: 'javascript:alert(1)', text: 'x' } }));
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;</p>');
    expect(html).not.toContain('javascript:');
    expect(await page(forged({ message: 'Hi', link: { href: '//evil.example/', text: 'x' } }))).not.toContain('evil.example');
    expect(await page('!!not-base64!!')).not.toContain('px-notice');
  });
});
