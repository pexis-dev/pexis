import { describe, expect, it } from 'vitest';
import { ClientError, clientIdUrl, clientLoader, checkRedirectUri, redirectAllowed, type MetadataFetch } from '../src/server/client.js';

const ID = 'https://client.example.com/oauth/meta.json';
const doc = (over: Record<string, unknown> = {}) => ({ client_id: ID, client_name: 'Example Client', redirect_uris: ['http://127.0.0.1:3333/callback', 'https://client.example.com/cb'], ...over });
const respond = (body: unknown, init: { status?: number; type?: string; cache?: string } = {}): MetadataFetch => async () => ({
  status: init.status ?? 200,
  headers: new Headers({ 'content-type': init.type ?? 'application/json', ...(init.cache ? { 'cache-control': init.cache } : {}) }),
  body: new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body)),
});

describe('client_id URLs', () => {
  it('accept public https names with a path', () => {
    expect(clientIdUrl(ID).hostname).toBe('client.example.com');
  });

  it('refuse anything that could point inside the network', () => {
    for (const bad of [
      'http://client.example.com/m.json',
      'https://client.example.com',
      'https://client.example.com/',
      'https://client.example.com:8443/m.json',
      'https://u:p@client.example.com/m.json',
      'https://client.example.com/m.json#x',
      'https://127.0.0.1/m.json',
      'https://2130706433/m.json',
      'https://0x7f.1/m.json',
      'https://[::1]/m.json',
      'https://localhost/m.json',
      'https://localhost./m.json',
      'https://intranet/m.json',
      'https://printer.local/m.json',
      'https://metadata.google.internal/m.json',
      'https://db.svc/m.json',
      'https://router.home.arpa/m.json',
      'not a url',
    ]) {
      expect(() => clientIdUrl(bad), bad).toThrow(ClientError);
    }
  });
});

describe('redirect URIs', () => {
  it('allow https and loopback addresses, localhost included (the MCP spec allows it)', () => {
    expect(checkRedirectUri('https://app.example.com/cb').href).toBe('https://app.example.com/cb');
    expect(checkRedirectUri('http://127.0.0.1:9000/cb').port).toBe('9000');
    expect(checkRedirectUri('http://[::1]/cb').hostname).toBe('[::1]');
    expect(checkRedirectUri('http://localhost:9000/callback').hostname).toBe('localhost');
    expect(checkRedirectUri('http://LOCALHOST:9000/callback').hostname).toBe('localhost');
    for (const bad of ['http://localhost.:9000/cb', 'http://app.localhost/cb', 'http://localhost.evil.example/cb', 'https://localhost:9000/cb#frag', 'http://app.example.com/cb', 'https://app.example.com/cb#frag', 'javascript:alert(1)', 'myapp://cb']) expect(() => checkRedirectUri(bad), bad).toThrow(ClientError);
  });

  it('match exactly, except a loopback port', () => {
    const client = { clientId: ID, name: 'x', redirectUris: doc().redirect_uris as string[] };
    expect(redirectAllowed(client, 'https://client.example.com/cb')).toBe(true);
    expect(redirectAllowed(client, 'https://client.example.com/cb/')).toBe(false);
    expect(redirectAllowed(client, 'https://client.example.com/cb?x=1')).toBe(false);
    expect(redirectAllowed(client, 'http://127.0.0.1:51234/callback')).toBe(true);
    expect(redirectAllowed(client, 'http://127.0.0.1:51234/other')).toBe(false);
    expect(redirectAllowed(client, 'http://[::1]:51234/callback')).toBe(false);
    expect(redirectAllowed(client, 'https://evil.example/cb')).toBe(false);
    // localhost gets the same port freedom, and stays distinct from the IP literals.
    const local = { clientId: ID, name: 'x', redirectUris: ['http://localhost/callback'] };
    expect(redirectAllowed(local, 'http://localhost:60123/callback')).toBe(true);
    expect(redirectAllowed(local, 'http://localhost:60123/other')).toBe(false);
    expect(redirectAllowed(local, 'http://127.0.0.1:60123/callback')).toBe(false);
  });
});

describe('clientLoader', () => {
  it('loads and caches a valid document', async () => {
    let calls = 0;
    const fetch: MetadataFetch = async (...args) => {
      calls++;
      return respond(doc(), { cache: 'max-age=600' })(...args);
    };
    const loader = clientLoader({ fetch });
    expect(await loader.load(ID)).toEqual({ clientId: ID, name: 'Example Client', redirectUris: doc().redirect_uris });
    await loader.load(ID);
    expect(calls).toBe(1);
  });

  it('refuses documents that are not what they claim', async () => {
    const cases: [MetadataFetch, string][] = [
      [respond(doc({ client_id: 'https://other.example.com/meta.json' })), 'different client_id'],
      [respond(doc({ client_name: '' })), 'client_name'],
      [respond(doc({ redirect_uris: [] })), 'redirect_uris'],
      [respond(doc({ redirect_uris: ['http://app.example.com/cb'] })), 'redirect URI'],
      [respond(doc(), { type: 'text/html' }), 'application/json'],
      [respond(doc(), { status: 302 }), 'HTTP 302'],
      [respond('{not json'), 'valid JSON'],
      [respond([1, 2]), 'JSON object'],
    ];
    for (const [fetch, message] of cases) await expect(clientLoader({ fetch }).load(ID)).rejects.toThrow(message);
  });

  it('remembers a failure for a minute instead of fetching again', async () => {
    let calls = 0;
    const loader = clientLoader({
      fetch: async () => {
        calls++;
        throw new Error('connection refused to 10.0.0.1');
      },
    });
    await expect(loader.load(ID)).rejects.toThrow('could not be fetched');
    await expect(loader.load(ID)).rejects.toThrow('could not be fetched');
    expect(calls).toBe(1);
  });

  it('refuses to start more fetches than allowed, rather than queueing them', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const loader = clientLoader({
      perHost: 1,
      fetch: async (url, opts) => {
        await gate;
        return respond(doc({ client_id: url.href }))(url, opts);
      },
    });
    const first = loader.load(ID);
    await expect(loader.load('https://client.example.com/oauth/second.json')).rejects.toThrow('Too many');
    release();
    await first;
  });
});
