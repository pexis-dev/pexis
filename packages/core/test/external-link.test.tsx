// An action that sends a person to another site, such as "Connect GitHub",
// whose run() gets the install address from a backend: link.external.
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { ActionForm, Region } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const INSTALL = 'https://github.com/apps/acme/installations/new?state=s1';

/** Runs fn with console.error collected, and returns what was logged. */
async function logsOf(fn: () => Promise<unknown>): Promise<string> {
  const logged: string[] = [];
  const { error } = console;
  console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
  try {
    await fn();
  } finally {
    console.error = error;
  }
  return logged.join('\n');
}

const connect = defineAction({
  name: 'connect_github',
  title: 'Connect GitHub',
  description: 'Starts installing the GitHub app. Returns the address to finish it on GitHub.',
  risk: 'write',
  public: true,
  input: {},
  // The address comes from the server (a backend call), never from the input.
  run: async () => ({ message: 'Finish on GitHub.', link: { href: INSTALL, text: 'Install on GitHub', external: true }, redirect: true }),
});
const page = definePage({ path: '/', head: { title: 'GitHub', description: 'GitHub.' }, render: () => <Region id="gh"><ActionForm action={connect} target="gh" /></Region> });
const app = createApp({ origin, pages: [page], actions: [connect] });
const post = (name: string, headers: Record<string, string> = {}, body: Record<string, string> = {}) =>
  app.fetch(new Request(`${origin}/actions/${name}`, { method: 'POST', body: new URLSearchParams(body), headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...headers } }));

describe('a link to another site from an action', () => {
  // PEX-148: a 303 to another site falls under form-action, which stays 'self'.
  it('sends a plain form post on from a page of this site, and leaves no notice behind', async () => {
    const res = await post('connect_github');
    expect(res.status).toBe(200);
    expect(res.headers.get('location')).toBeNull();
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toContain("form-action 'self'");
    const page = await res.text();
    const escaped = INSTALL.replaceAll('&', '&amp;');
    expect(page).toContain(`<meta http-equiv="refresh" content="0; url=${escaped}">`);
    expect(page).toContain(`<a href="${escaped}" rel="noreferrer">continue to ${new URL(INSTALL).host}</a>`);
    expect(page).toContain('<h1>Install on GitHub</h1>');
  });

  it('gives agents and scripts the URL, and keeps a form sent in place on its page with the link', async () => {
    expect(await (await post('connect_github', { accept: 'application/json' })).json()).toEqual({ ok: true, message: 'Finish on GitHub.', link: { href: INSTALL, text: 'Install on GitHub' } });
    const fragment = await post('connect_github', { 'px-target': 'gh', 'px-page': '/' });
    expect(fragment.status).toBe(200);
    expect(fragment.headers.get('location')).toBeNull();
    expect(await fragment.text()).toContain(`<p class="px-result" data-kind="ok" tabindex="-1">Finish on GitHub. <a href="${INSTALL.replaceAll('&', '&amp;')}">Install on GitHub</a></p>`);
  });

  it('cannot be set off from another site, which the cross-site check refuses', async () => {
    const res = await post('connect_github', { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
    expect(res.status).toBe(403);
    expect(res.headers.get('location')).toBeNull();
  });

  it('is dropped and logged from a read action, which anyone can link to', async () => {
    const look = defineAction({ name: 'look', title: 'Look', description: 'Looks.', risk: 'read', public: true, input: { to: field.text({ label: 'To' }) }, run: (input) => ({ message: 'Looked.', link: { href: input.to, text: 'Go', external: true }, redirect: true }) });
    const reads = createApp({ origin, pages: [page], actions: [connect, look] });
    const logged = await logsOf(async () => {
      const res = await reads.fetch(new Request(`${origin}/actions/look?to=${encodeURIComponent('https://evil.example/x')}`));
      expect(res.headers.get('location')).toBeNull();
      expect(await res.text()).not.toContain('evil.example');
    });
    expect(logged).toMatch(/read action/);
  });

  it('must be a full http or https URL with no user name in it', async () => {
    const go = defineAction({ name: 'go', title: 'Go', description: 'Goes.', risk: 'write', public: true, input: { to: field.text({ label: 'To' }) }, run: (input) => ({ message: 'Gone.', link: { href: input.to, text: 'Go', external: true }, redirect: true }) });
    const site = createApp({ origin, pages: [page], actions: [go] });
    const send = (to: string, accept = 'text/html') => site.fetch(new Request(`${origin}/actions/go`, { method: 'POST', body: new URLSearchParams({ to }), headers: { origin, accept, 'content-type': 'application/x-www-form-urlencoded' } }));
    await logsOf(async () => {
      for (const to of ['javascript:alert(1)', 'data:text/html,hi', '//evil.example/x', '/local', 'https://github.com@evil.example/', 'https://user:pass@evil.example/']) {
        const res = await send(to);
        expect(res.headers.get('location'), to).toBeNull();
        expect(await (await send(to, 'application/json')).json(), to).toEqual({ ok: true, message: 'Gone.' });
      }
    });
    // A URL on this site marked external is an ordinary link, stored as a path.
    expect((await send(`${origin}/menu?x=1`)).headers.get('location')).toBe('/menu?x=1');
  });

  it('still needs external: without it, another site is dropped as before', async () => {
    const plain = defineAction({ name: 'plain', title: 'Plain', description: 'Plain.', risk: 'write', public: true, input: {}, run: () => ({ message: 'Done.', link: { href: INSTALL, text: 'Go' }, redirect: true }) });
    const site = createApp({ origin, pages: [page], actions: [plain] });
    const logged = await logsOf(async () => {
      const res = await site.fetch(new Request(`${origin}/actions/plain`, { method: 'POST', body: '', headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } }));
      expect(res.headers.get('location')).toBeNull();
    });
    expect(logged).toMatch(/not on this site/);
  });

  it('is left out of a people-only notice without redirect, which carries only paths', async () => {
    const leave = defineAction({ name: 'leave', title: 'Leave', description: 'Leaves.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'Left.', link: { href: INSTALL, text: 'Go', external: true } }) });
    const site = createApp({ origin, pages: [page], actions: [leave] });
    const logged = await logsOf(async () => {
      const res = await site.fetch(new Request(`${origin}/actions/leave`, { method: 'POST', body: '', headers: { origin, referer: `${origin}/`, 'content-type': 'application/x-www-form-urlencoded' } }));
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/');
      expect(res.headers.get('set-cookie')).toContain('__Host-pexis_notice=');
    });
    expect(logged).toMatch(/without redirect: true/);
  });
});
