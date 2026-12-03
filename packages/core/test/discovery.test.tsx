// An agent finds a site's actions without loading a page: every page names the
// list in a Link header, and each tool in the list says where to send it.
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { definePage } from '../src/page.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const search = defineAction({ name: 'search', title: 'Search', description: 'Searches the menu.', risk: 'read', public: true, input: { q: field.text({ label: 'Search' }) }, run: () => ({ message: 'Found nothing.' }) });
const join = defineAction({ name: 'join', title: 'Join', description: 'Joins.', risk: 'write', public: true, agents: false, input: {}, run: () => ({ message: 'Joined.' }) });
const home = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <h1>Home</h1> });

describe('finding the actions', () => {
  it('names the list in a Link header on every page, HEAD included', async () => {
    const app = createApp({ origin, pages: [home], actions: [search, join] });
    for (const method of ['GET', 'HEAD']) {
      const res = await app.fetch(new Request(`${origin}/`, { method }));
      expect(res.headers.get('link')).toContain('</pexis/actions.json>; rel="service-desc"; type="application/json"');
    }
  });

  it('lists each tool with where and how to send it, leaving out people-only actions', async () => {
    const app = createApp({ origin, pages: [home], actions: [search, join] });
    const list = await (await app.fetch(new Request(`${origin}/pexis/actions.json`))).json();
    expect(list.tools.map((t: { name: string; url: string; method: string }) => [t.name, t.url, t.method])).toEqual([['search', '/actions/search', 'GET']]);
  });

  it('sends no Link header when no action is offered to agents', async () => {
    const app = createApp({ origin, pages: [home], actions: [join] });
    expect((await app.fetch(new Request(`${origin}/`))).headers.get('link')).toBeNull();
  });
});
