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

// PEX-161: the list mapped every staff action and its fields for anyone.
describe('the actions list for a caller', () => {
  it('lists only the actions whose permission allows this caller', async () => {
    const staffOnly = (ctx: { request: Request }) => (ctx.request.headers.get('cookie') ?? '').includes('staff=1');
    const refund = defineAction({ name: 'refund', title: 'Refund', description: 'Refunds an order.', risk: 'write', permission: staffOnly, input: { order: field.text({ label: 'Order' }) }, run: () => ({ message: 'Refunded.' }) });
    const broken = defineAction({ name: 'broken', title: 'Broken', description: 'Has a failing check.', risk: 'read', permission: () => { throw new Error('down'); }, input: {}, run: () => ({ message: 'x' }) });
    const hours = defineAction({ name: 'hours', title: 'Hours', description: 'Opening hours.', risk: 'read', public: true, input: {}, run: () => ({ message: 'Nine to five.' }) });
    const shop = createApp({ origin, actions: [refund, broken, hours] });
    const names = async (cookie?: string) => {
      const res = await shop.fetch(new Request(`${origin}/pexis/actions.json`, { headers: cookie ? { cookie } : {} }));
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      return (await res.json()).tools.map((t: { name: string }) => t.name);
    };
    expect(await names()).toEqual(['hours']);
    expect(await names('staff=1')).toEqual(['refund', 'hours']);
  });
});
