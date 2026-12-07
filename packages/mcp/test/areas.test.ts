// A site split into separately deployed areas: the app serving /pexis/mcp
// lists the other areas' tools and passes calls to them on to the area.
import { createApp, defineAction, definePlugin, field } from '@pexis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mcp } from '../src/index.js';

const ORIGIN = 'https://aster.example';
const MENU = 'http://menu.internal:3001';
const META = 'io.modelcontextprotocol/';

const search = defineAction({ name: 'search', title: 'Search', description: 'Finds pages.', risk: 'read', input: { q: field.text({ label: 'Words' }) }, run: ({ q }) => ({ message: `Pages for ${q}.` }) });

const checkDish = defineAction({
  name: 'check_dish',
  title: 'Check a dish',
  description: 'Says whether a dish is available today.',
  risk: 'read',
  input: { dish: field.text({ label: 'Dish' }) },
  run: ({ dish }) => ({ message: `${dish} is available.`, data: { available: true } }),
});
const members = defineAction({
  name: 'member_price',
  title: 'Member price',
  description: 'Shows the member price.',
  risk: 'read',
  permission: (ctx) => ctx.request.headers.get('cookie') === 'sid=member' || ctx.request.headers.get('authorization') === 'Bearer member-token',
  input: {},
  run: () => ({ message: '9 euros.' }),
});
const order = defineAction({ name: 'order', title: 'Order', description: 'Orders.', risk: 'write', confirm: true, public: true, input: {}, run: () => ({ message: 'Ordered.' }) });
// Same name as the front app's own tool: the front app's wins.
const clash = defineAction({ name: 'search', title: 'Menu search', description: 'Finds dishes.', risk: 'read', input: {}, run: () => ({ message: 'dishes' }) });

/** What oauthServer() publishes: the MCP endpoint its tokens are for. */
const resourceMetadata = (resource: string) =>
  definePlugin({ name: 'resource-metadata', setup: (api) => api.route('GET', '/.well-known/oauth-protected-resource/pexis/mcp', () => Response.json({ resource })) });

function setup(options: { menuDown?: boolean; menuSignIn?: 'required'; menuResource?: string | null } = {}) {
  // The menu area: its own app, same public origin, its own /pexis/mcp.
  const resource = options.menuResource === undefined ? `${ORIGIN}/pexis/mcp` : options.menuResource;
  const menu = createApp({
    origin: ORIGIN,
    actions: [checkDish, members, order, clash],
    plugins: [mcp(options.menuSignIn ? { signIn: options.menuSignIn } : {}), ...(resource ? [resourceMetadata(resource)] : [])],
  });
  const seen: Request[] = [];
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    seen.push(request.clone());
    if (options.menuDown) throw new TypeError('fetch failed');
    const url = new URL(request.url);
    if (url.origin !== MENU) throw new Error(`unexpected fetch to ${url.origin}`);
    return menu.fetch(new Request(new URL(url.pathname + url.search, ORIGIN), request));
  });
  const front = createApp({ origin: ORIGIN, actions: [search], plugins: [mcp({ areas: [{ url: MENU }] })] });
  return { front, seen };
}

function call(method: string, params: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return new Request(`${ORIGIN}/pexis/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'mcp-protocol-version': '2026-07-28',
      'mcp-method': method,
      ...(typeof params.name === 'string' ? { 'mcp-name': params.name } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { ...params, _meta: { [`${META}protocolVersion`]: '2026-07-28', [`${META}clientCapabilities`]: {} } } }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('mcp areas', () => {
  it('lists the other areas’ tools after its own, without ones that need approval or clash', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { front } = setup();
    const { result } = await (await front.fetch(call('tools/list'))).json();
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(['search', 'check_dish', 'member_price']);
    expect(result.tools[1]).toMatchObject({ title: 'Check a dish', annotations: { readOnlyHint: true }, inputSchema: { required: ['dish'] } });
    expect(result.tools[0].description).toBe('Finds pages.');
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('both have a tool named "search"'));
  });

  it('passes a call to the area that has the tool, and returns its answer', async () => {
    const { front, seen } = setup();
    const { result } = await (await front.fetch(call('tools/call', { name: 'check_dish', arguments: { dish: 'leek soup' } }))).json();
    expect(result).toMatchObject({ resultType: 'complete', structuredContent: { message: 'leek soup is available.', data: { available: true } } });
    const passed = seen.find((r) => r.url === `${MENU}/pexis/mcp`)!;
    expect(passed.method).toBe('POST');
    expect(passed.headers.get('mcp-protocol-version')).toBe('2025-06-18');
  });

  it('passes the token, or else the cookies, never both', async () => {
    const { front, seen } = setup();
    const withToken = await (await front.fetch(call('tools/call', { name: 'member_price' }, { authorization: 'Bearer member-token', cookie: 'sid=member' }))).json();
    expect(withToken.result.content[0].text).toBe('9 euros.');
    let passed = seen.filter((r) => r.url.endsWith('/pexis/mcp')).at(-1)!;
    expect(passed.headers.get('authorization')).toBe('Bearer member-token');
    expect(passed.headers.get('cookie')).toBeNull();
    const withCookie = await (await front.fetch(call('tools/call', { name: 'member_price' }, { cookie: 'sid=member' }))).json();
    expect(withCookie.result.content[0].text).toBe('9 euros.');
    passed = seen.filter((r) => r.url.endsWith('/pexis/mcp')).at(-1)!;
    expect(passed.headers.get('cookie')).toBe('sid=member');
  });

  it('passes the token only to an area that publishes this site’s own endpoint as its resource', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const menuResource of [null, 'https://elsewhere.example/pexis/mcp']) {
      const { front, seen } = setup({ menuResource });
      const res = await (await front.fetch(call('tools/call', { name: 'member_price' }, { authorization: 'Bearer member-token', cookie: 'sid=member' }))).json();
      const passed = seen.filter((r) => r.url.endsWith('/pexis/mcp')).at(-1)!;
      expect(passed.headers.get('authorization')).toBeNull();
      expect(passed.headers.get('cookie')).toBeNull();
      expect(res.result.content[0].text).not.toBe('9 euros.');
    }
    expect(errors).toHaveBeenCalledWith(expect.stringContaining('tokens are not passed on to it'));
  });

  it('answers with the area’s sign-in challenge', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { front } = setup({ menuSignIn: 'required' });
    const res = await front.fetch(call('tools/call', { name: 'check_dish', arguments: { dish: 'soup' } }));
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer resource_metadata="https:\/\/aster\.example\/\.well-known\/oauth-protected-resource\/pexis\/mcp", scope="actions:read"$/);
  });

  it('still lists its own tools when an area is down, and refuses its tools', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { front } = setup({ menuDown: true });
    const { result } = await (await front.fetch(call('tools/list'))).json();
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(['search']);
    const res = await front.fetch(call('tools/call', { name: 'check_dish', arguments: { dish: 'soup' } }));
    expect(res.status).toBe(400);
  });

  it('needs each area’s address', () => {
    expect(() => mcp({ areas: [{ url: 'menu.internal' }] })).toThrow(/url of another app/);
  });
});
