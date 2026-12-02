import { describe, expect, it } from 'vitest';
import { createApp, defineAction, definePage, definePlugin, redirect } from '../src/index.js';

const origin = 'https://site.example';
const slug = definePage({ path: '/:slug', head: (_d, ctx) => ({ title: `Page ${ctx.params.slug}`, description: 'A page with a parameter.' }), render: ({ params }) => <a href="/account">{params.slug}</a> });
const gate = definePage({ path: '/gate', head: { title: 'Gate', description: 'Redirects.' }, load: () => redirect('/sign-in'), render: () => null });
const del = defineAction({ name: 'del', title: 'Delete', description: 'Deletes.', risk: 'irreversible', public: true, input: {}, run: () => ({ message: 'deleted' }) });

describe('paths with empty segments ("//host")', () => {
  it('are sent to their collapsed form before routing, redirects or the cross-site check', async () => {
    let rendered: Response | null | undefined;
    const probe = definePlugin({ name: 'probe', setup: (api) => api.use(async (ctx, next) => ((rendered = await api.renderPage('//evil.example', ctx)), next())) });
    const app = createApp({ origin, pages: [gate, slug], actions: [del], plugins: [probe] });

    const page = await app.fetch(new Request(`${origin}//evil.example?x=1`));
    expect(page.status).toBe(308);
    expect(page.headers.get('location')).toBe('/evil.example?x=1');

    const attack = await app.fetch(
      new Request(`${origin}//evil.example/actions/del`, { method: 'POST', body: '', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' } }),
    );
    expect(attack.status).toBe(308);

    expect((await app.fetch(new Request(`${origin}/gate`))).headers.get('location')).toBe(`${origin}/sign-in`);
    // renderPage refuses anything that is not a path on this site.
    await app.fetch(new Request(`${origin}/hello`));
    expect(rendered).toBeNull();
  });
});
