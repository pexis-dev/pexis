import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { ActionForm } from '../src/components.js';
import { definePage } from '../src/page.js';
import { defineAction, invalid } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://accounts.example';
const SECRET = 'cs_live_51Hx9QzSuperSecretValue';

// PEX-146: an app's own form that takes a secret had no supported way to do it.
describe('a secret field', () => {
  const received: string[] = [];
  const connect = defineAction({
    name: 'connect_sso',
    title: 'Connect single sign-on',
    description: 'Saves the identity provider’s client.',
    risk: 'write',
    public: true,
    agents: false,
    input: { client: field.text({ label: 'Client ID', max: 100 }), secret: field.text({ label: 'Client secret', secret: true, max: 200, autocomplete: 'new-password' }) },
    run: ({ client, secret }) => {
      received.push(secret);
      return client === 'taken' ? invalid({ client: 'That client is already connected.' }) : { message: 'Connected.' };
    },
  });
  const page = definePage({ path: '/sso', head: { title: 'Single sign-on', description: 'Connect it.' }, render: () => <ActionForm action={connect} /> });
  const app = createApp({ origin, pages: [page], actions: [connect] });
  const post = (body: Record<string, string>) =>
    app.fetch(new Request(`${origin}/actions/connect_sso`, { method: 'POST', body: new URLSearchParams(body), headers: { origin, referer: `${origin}/sso`, 'sec-fetch-site': 'same-origin', accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' } }));

  it('renders a password input that never holds a value', async () => {
    const html = await (await app.fetch(new Request(`${origin}/sso`))).text();
    expect(html).toMatch(/<input type="password" id="[^"]+-secret" name="secret"[^>]*required[^>]*maxlength="200" autocomplete="new-password" value="">/);
    expect(html).toContain('px-agent="exclude"');
  });

  it('reaches run, and a refused form comes back with the other values but never the secret', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await post({ client: 'taken', secret: SECRET });
    expect(received.at(-1)).toBe(SECRET);
    expect(res.status).toBe(422);
    const html = await res.text();
    expect(html).toContain('That client is already connected.');
    expect(html).toMatch(/name="client"[^>]*value="taken"/);
    expect(html).not.toContain(SECRET);
    expect(res.headers.get('set-cookie') ?? '').not.toContain(SECRET);
    for (const call of [...log.mock.calls, ...error.mock.calls]) expect(JSON.stringify(call)).not.toContain(SECRET);
    log.mockRestore();
    error.mockRestore();
  });

  it('is never offered to agents or scripts', async () => {
    const list = await (await app.fetch(new Request(`${origin}/pexis/actions.json`))).json();
    expect(list.tools).toEqual([]);
    const script = await app.fetch(new Request(`${origin}/actions/connect_sso`, { method: 'POST', body: JSON.stringify({ client: 'a', secret: SECRET }), headers: { origin, 'content-type': 'application/json', accept: 'application/json' } }));
    expect(script.status).toBe(403);
  });

  it('is refused where an agent or an address could see it', () => {
    const base = { title: 'X', description: 'X.', public: true as const, run: () => ({ message: 'x' }) };
    expect(() => defineAction({ ...base, name: 'agentish', risk: 'write', input: { s: field.text({ label: 'S', secret: true }) } })).toThrow(/people-only write actions/);
    expect(() => defineAction({ ...base, name: 'readish', risk: 'read', agents: false, input: { s: field.text({ label: 'S', secret: true }) } })).toThrow(/people-only write actions/);
    expect(() => defineAction({ ...base, name: 'multi', risk: 'write', agents: false, input: { s: field.text({ label: 'S', secret: true, multiline: true }) } })).toThrow(/cannot be multiline/);
    expect(() => defineAction({ ...base, name: 'rows', risk: 'write', agents: false, input: { l: field.list({ label: 'L', itemLabel: 'Row', fields: { s: field.text({ label: 'S', secret: true }) } }) } })).toThrow(/rows cannot hold/);
    // Without secret, a password field is still refused.
    expect(() => defineAction({ ...base, name: 'pw', risk: 'write', agents: false, input: { p: field.text({ label: 'P', autocomplete: 'current-password' }) } })).toThrow(/never take passwords/);
  });
});
