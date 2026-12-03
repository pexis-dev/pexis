import { describe, expect, it } from 'vitest';
import { createApp, defineAction, definePage, redirect } from '../src/index.js';

const origin = 'https://site.example';
const slug = definePage({ path: '/:slug', head: (_d, ctx) => ({ title: `Page ${ctx.params.slug}`, description: 'A page with a parameter.' }), render: ({ params }) => <a href="/account">{params.slug}</a> });
const gate = definePage({ path: '/gate', head: { title: 'Gate', description: 'Redirects.' }, load: () => redirect('/sign-in'), render: () => null });
const del = defineAction({ name: 'del', title: 'Delete', description: 'Deletes.', risk: 'irreversible', public: true, input: {}, run: () => ({ message: 'deleted' }) });

describe('paths with empty segments ("//host")', () => {
  it('are sent to their collapsed form before routing, redirects or the cross-site check', async () => {
    const app = createApp({ origin, pages: [gate, slug], actions: [del] });

    const page = await app.fetch(new Request(`${origin}//evil.example?x=1`));
    expect(page.status).toBe(308);
    expect(page.headers.get('location')).toBe('/evil.example?x=1');

    const attack = await app.fetch(
      new Request(`${origin}//evil.example/actions/del`, { method: 'POST', body: '', headers: { origin: 'http://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded' } }),
    );
    expect(attack.status).toBe(308);

    expect((await app.fetch(new Request(`${origin}/gate`))).headers.get('location')).toBe(`${origin}/sign-in`);
  });
});
