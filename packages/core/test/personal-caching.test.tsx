import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { definePage } from '../src/page.js';

const origin = 'https://shop.example';

// PEX-152: a page made for whoever is signed in was sent with no Cache-Control,
// so Back after signing out could show the last person's page.
describe('caching of answers that may be one person’s', () => {
  const account = definePage({
    path: '/account',
    head: { title: 'Account', description: 'Your account.' },
    load: (ctx) => ({ who: /(?:^|; )who=([^;]*)/.exec(ctx.request.headers.get('cookie') ?? '')?.[1] ?? 'nobody' }),
    render: ({ data }) => <p>Signed in as {data.who}</p>,
  });
  const news = definePage({
    path: '/news',
    head: { title: 'News', description: 'News.' },
    load: (ctx) => {
      ctx.response.headers.set('cache-control', 'public, max-age=60');
      return null;
    },
    render: () => <p>News</p>,
  });
  const welcome = definePage({
    path: '/welcome',
    head: { title: 'Welcome', description: 'Welcome.' },
    load: (ctx) => {
      ctx.response.headers.append('set-cookie', 'seen=1; Path=/; Secure; HttpOnly; SameSite=Lax');
      return null;
    },
    render: () => <p>Welcome</p>,
  });
  const app = createApp({ origin, pages: [account, news, welcome] });
  const get = (path: string, headers: Record<string, string> = {}) => app.fetch(new Request(`${origin}${path}`, { headers }));

  it('sends private, no-store when the request carried a cookie or credentials', async () => {
    const res = await get('/account', { cookie: 'who=ada' });
    expect(await res.text()).toContain('Signed in as ada');
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect((await get('/account', { authorization: 'Bearer x' })).headers.get('cache-control')).toBe('private, no-store');
  });

  it('sends private, no-store when the answer sets a cookie', async () => {
    expect((await get('/welcome')).headers.get('cache-control')).toBe('private, no-store');
  });

  it('leaves a page’s own Cache-Control, and an anonymous answer, as they are', async () => {
    expect((await get('/news', { cookie: 'who=ada' })).headers.get('cache-control')).toBe('public, max-age=60');
    expect((await get('/account')).headers.get('cache-control')).toBeNull();
  });
});
