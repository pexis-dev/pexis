import { describe, expect, it } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://admin.example';

// PEX-160: a script in a staff member's browser could make a change with their cookie, with no click.
describe("security.writes: 'people'", () => {
  const rename = defineAction({ name: 'rename', title: 'Rename', description: 'Renames a customer.', risk: 'write', public: true, input: { name: field.text({ label: 'Name' }) }, run: ({ name }) => ({ message: `Renamed to ${name}.` }) });
  const look = defineAction({ name: 'look', title: 'Look up', description: 'Finds a customer.', risk: 'read', public: true, input: {}, run: () => ({ message: 'Found.' }) });
  let viaPlugin: Response | undefined;
  const runner = definePlugin({
    name: 'runner',
    setup(api) {
      api.route('POST', '/run-approved', async (ctx) => {
        viaPlugin = await api.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', cookie: ctx.request.headers.get('cookie') ?? '' }, body: JSON.stringify({ name: 'Grace' }) }), { external: true });
        return new Response('ok');
      });
    },
  });
  const app = createApp({ origin, actions: [rename, look], plugins: [runner], security: { writes: 'people' } });
  const headers = { origin, cookie: 'sid=staff', 'sec-fetch-site': 'same-origin' };

  it('refuses a JSON call to a write made with a person’s cookie', async () => {
    const res = await app.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada' }) }));
    expect(res.status).toBe(403);
    expect((await res.json()).message).toContain('Use the form on the page');
    // A form body asking for JSON, as the browser library's tools send it, too.
    const tool = await app.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { ...headers, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Ada' }));
    expect(tool.status).toBe(403);
  });

  it('runs the person’s form, in place or not, and reads from scripts', async () => {
    const form = await app.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { ...headers, accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Ada' }));
    expect(form.status).toBe(200);
    expect(await form.text()).toContain('Renamed to Ada.');
    const inPlace = await app.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { ...headers, accept: 'text/html', 'px-target': 'customer', 'px-page': '', 'content-type': 'application/x-www-form-urlencoded' }, body: 'name=Ada' }));
    expect(await inPlace.text()).toContain('Renamed to Ada.');
    const read = await app.fetch(new Request(`${origin}/actions/look`, { headers: { ...headers, accept: 'application/json' } }));
    expect(read.status).toBe(200);
  });

  it('runs a change a plugin makes through api.fetch, such as an approved one', async () => {
    await app.fetch(new Request(`${origin}/run-approved`, { method: 'POST', headers }));
    expect(viaPlugin!.status).toBe(200);
    expect((await viaPlugin!.json()).message).toBe('Renamed to Grace.');
  });

  it('changes nothing when left out, and takes only people', async () => {
    const open = createApp({ origin, actions: [rename] });
    const res = await open.fetch(new Request(`${origin}/actions/rename`, { method: 'POST', headers: { ...headers, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada' }) }));
    expect(res.status).toBe(200);
    expect(() => createApp({ origin, actions: [rename], security: { writes: 'agents' as 'people' } })).toThrow(/security.writes/);
  });
});
