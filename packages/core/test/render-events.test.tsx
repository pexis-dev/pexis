// api.onRender (PEX-158): how long a page's load() and async components took,
// by name only, for tracing.
import { describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin } from '../src/app.js';
import { definePage } from '../src/page.js';
import type { RenderEvent } from '../src/types.js';

const origin = 'https://example.com';

function listening() {
  const events: RenderEvent[] = [];
  return { events, plugin: definePlugin({ name: 'listen', setup: (api) => api.onRender((event) => void events.push(event)) }) };
}

describe('api.onRender', () => {
  it('reports the load by the page’s path pattern and each async component by name', async () => {
    const { events, plugin } = listening();
    async function Status() {
      await new Promise((r) => setTimeout(r, 15));
      return <p>Up</p>;
    }
    const page = definePage({ path: '/shops/:id', head: { title: 'Shop', description: 'A shop.' }, load: async () => ({ name: 'Aster' }), render: () => <><h1>Shop</h1><Status /></> });
    const res = await createApp({ origin, pages: [page], plugins: [plugin] }).fetch(new Request(`${origin}/shops/7`));
    expect(await res.text()).toContain('<p>Up</p>');
    expect(events.map((e) => [e.kind, e.name, e.failed])).toEqual([['load', '/shops/:id', false], ['component', 'Status', false]]);
    expect(events[1]!.durationMs).toBeGreaterThanOrEqual(10);
  });

  it('reports a load that throws, and a listener that throws never breaks the page', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { events, plugin } = listening();
    const throwing = definePlugin({ name: 'throwing', setup: (api) => api.onRender(() => { throw new Error('listener bug'); }) });
    const broken = definePage({ path: '/broken', head: { title: 'Broken', description: 'Broken.' }, load: async () => { throw new Error('down'); }, render: () => <p>Never</p> });
    const fine = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, load: async () => ({}), render: () => <p>Home</p> });
    const app = createApp({ origin, pages: [broken, fine], plugins: [throwing, plugin] });
    expect((await app.fetch(new Request(`${origin}/broken`))).status).toBe(500);
    expect((await app.fetch(new Request(`${origin}/`))).status).toBe(200);
    expect(events.map((e) => [e.name, e.failed])).toEqual([['/broken', true], ['/', false]]);
    expect(error.mock.calls.some((c) => String(c[0]).includes('onRender listener failed'))).toBe(true);
    vi.restoreAllMocks();
  });
});
