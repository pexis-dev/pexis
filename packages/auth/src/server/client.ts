// OAuth clients identified by a Client ID Metadata Document: the client_id is
// an https URL, and the document there names the client and where codes may
// be sent. Fetching a URL someone else chose is a server-side request forgery
// risk, so every rule here is about what may be fetched and what is believed.

/**
 * What the loader's fetch returns.
 *
 * @experimental
 */
export interface MetadataResponse {
  /** The HTTP status. */
  status: number;
  /** The response headers. */
  headers: Headers;
  /** The body, at most maxBytes. */
  body: Uint8Array;
}

/**
 * Fetches a metadata URL. Must not follow redirects, and must stop at maxBytes
 * and when the signal aborts. publicFetch from @pexis/node/public-fetch also
 * refuses names that resolve to non-public addresses; the default (web fetch)
 * cannot see addresses, so it is accepted only for clients the app lists.
 *
 * @experimental
 */
export type MetadataFetch = (url: URL, options: { signal: AbortSignal; maxBytes: number }) => Promise<MetadataResponse>;

/**
 * An OAuth client, from its Client ID Metadata Document.
 *
 * @experimental
 */
export interface ClientMetadata {
  /** The client's id: the URL of its metadata document. */
  clientId: string;
  /** What the client calls itself. Untrusted text: show it escaped, never as the client's identity. */
  name: string;
  /** Where codes may be sent, as the document lists them. */
  redirectUris: string[];
}

/**
 * A client that cannot be used, with a reason safe to show the person.
 *
 * @experimental
 */
export class ClientError extends Error {}

const MAX_BYTES = 10 * 1024;
const TIME_LIMIT_MS = 5000;
const MIN_CACHE_S = 5 * 60;
const MAX_CACHE_S = 24 * 60 * 60;
const FAILURE_CACHE_S = 60;
const BLOCKED_SUFFIXES = ['localhost', 'local', 'internal', 'test', 'lan', 'corp', 'home.arpa', 'svc', 'example', 'invalid', 'onion'];

const isIpHost = (host: string) => host.startsWith('[') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host);

/**
 * The client_id as a URL, or a ClientError saying why it cannot be one.
 *
 * @experimental
 * @param raw The client_id as sent.
 */
export function clientIdUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClientError('The client_id is not a URL.');
  }
  // Checked on the parsed URL, so other spellings of an address (2130706433,
  // 0x7f.1) are already normalized to the dotted form.
  const host = url.hostname;
  if (url.protocol !== 'https:') throw new ClientError('The client_id must be an https URL.');
  if (url.port !== '' || url.username || url.password || url.hash) throw new ClientError('The client_id must have no port, user name or fragment.');
  if (url.pathname === '/' || url.pathname === '') throw new ClientError('The client_id must have a path.');
  if (isIpHost(host)) throw new ClientError('The client_id must use a name, not an IP address.');
  if (host.endsWith('.') || !host.includes('.')) throw new ClientError('The client_id must use a full domain name.');
  if (BLOCKED_SUFFIXES.some((suffix) => host === suffix || host.endsWith(`.${suffix}`))) throw new ClientError('The client_id must be on the public internet.');
  return url;
}

// Addresses on the person's own computer. RFC 8252 prefers the IP literals,
// since a name can be remapped, but the MCP authorization spec allows
// localhost and MCP clients such as Claude Code use it. Browsers and operating
// systems resolve localhost to the computer itself (RFC 6761), and whoever
// could change that already controls the computer. Exactly "localhost": no
// subdomains, no trailing dot. One risk the IP literals do not have:
// localhost may resolve to 127.0.0.1 or ::1, so another program listening on
// the other address at the same port could receive the code (RFC 8252 §8.3);
// PKCE makes a code useless without the client's verifier.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]', 'localhost']);

/**
 * A redirect URI a client may list: https, or http on a loopback address for
 * apps on the person's computer (RFC 8252). Throws ClientError otherwise.
 *
 * @experimental
 * @param raw The redirect URI as listed.
 */
export function checkRedirectUri(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ClientError('A redirect URI is not a URL.');
  }
  if (url.hash || url.username || url.password) throw new ClientError('A redirect URI must have no fragment, user name or password.');
  if (url.protocol === 'https:') return url;
  if (isLoopback(url)) return url;
  throw new ClientError('A redirect URI must be https, or http on localhost, 127.0.0.1 or [::1].');
}

/**
 * Whether a URL is http on a loopback address: an app on the person's own computer.
 *
 * @experimental
 */
export const isLoopback = (url: URL) => url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);

/**
 * Whether a requested redirect URI is one the client listed: exact, except the port of a loopback URI (RFC 8252 §7.3).
 *
 * @experimental
 * @param client The client.
 * @param requested The redirect URI in the request.
 */
export function redirectAllowed(client: ClientMetadata, requested: string): boolean {
  let want: URL;
  try {
    want = checkRedirectUri(requested);
  } catch {
    return false;
  }
  return client.redirectUris.some((listed) => {
    if (listed === requested) return true;
    const have = new URL(listed);
    if (!isLoopback(have) || !isLoopback(want)) return false;
    return have.hostname === want.hostname && have.pathname === want.pathname && have.search === want.search;
  });
}

/**
 * Web fetch, for clients the app lists by name. No redirects, a byte limit counted after decompression.
 *
 * @experimental
 */
export const webMetadataFetch: MetadataFetch = async (url, { signal, maxBytes }) => {
  const res = await fetch(url, { redirect: 'error', signal, credentials: 'omit', headers: { accept: 'application/json' } });
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      throw new ClientError(`The client metadata is larger than ${maxBytes} bytes.`);
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return { status: res.status, headers: res.headers, body };
};

function cacheSeconds(headers: Headers): number {
  const control = headers.get('cache-control') ?? '';
  if (/\bno-store\b|\bno-cache\b/i.test(control)) return MIN_CACHE_S;
  const maxAge = /\bmax-age=(\d+)/i.exec(control);
  const seconds = maxAge ? Number(maxAge[1]) : MIN_CACHE_S;
  return Math.min(MAX_CACHE_S, Math.max(MIN_CACHE_S, seconds));
}

function parse(clientId: string, response: MetadataResponse): ClientMetadata {
  if (response.status !== 200) throw new ClientError(`The client metadata could not be read (HTTP ${response.status}).`);
  const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') throw new ClientError('The client metadata is not application/json.');
  let doc: unknown;
  try {
    doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(response.body));
  } catch {
    throw new ClientError('The client metadata is not valid JSON.');
  }
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new ClientError('The client metadata is not a JSON object.');
  const d = doc as Record<string, unknown>;
  // Exactly the URL it was fetched from: a document cannot speak for another client.
  if (d.client_id !== clientId) throw new ClientError('The client metadata names a different client_id.');
  if (typeof d.client_name !== 'string' || d.client_name.trim() === '' || d.client_name.length > 100) throw new ClientError('The client metadata needs a client_name of at most 100 characters.');
  if (!Array.isArray(d.redirect_uris) || d.redirect_uris.length === 0 || d.redirect_uris.length > 10 || !d.redirect_uris.every((u) => typeof u === 'string')) {
    throw new ClientError('The client metadata needs redirect_uris: one to ten URLs.');
  }
  for (const uri of d.redirect_uris as string[]) checkRedirectUri(uri);
  return { clientId, name: d.client_name.trim(), redirectUris: [...(d.redirect_uris as string[])] };
}

/**
 * What clientLoader() takes.
 *
 * @experimental
 */
export interface ClientLoaderOptions {
  /** How metadata documents are fetched. */
  fetch: MetadataFetch;
  /** Cached clients and failures, at most. Default 1000. */
  maxEntries?: number;
  /** Fetches running at once, in all. Default 8. */
  concurrency?: number;
  /** Fetches running at once to one host. Default 2. */
  perHost?: number;
}

/**
 * Loads and caches client metadata, with limits on fetches at once.
 *
 * @experimental
 */
export interface ClientLoader {
  /** The client, from the cache or fetched. Throws ClientError. */
  load(clientId: string): Promise<ClientMetadata>;
}

/**
 * A cached, rate-limited loader of client metadata documents.
 *
 * @experimental
 * @param options The fetch, and cache and concurrency limits.
 */
export function clientLoader(options: ClientLoaderOptions): ClientLoader {
  const maxEntries = options.maxEntries ?? 1000;
  const concurrency = options.concurrency ?? 8;
  const perHost = options.perHost ?? 2;
  const cache = new Map<string, { until: number; client?: ClientMetadata; error?: string }>();
  const inFlight = new Map<string, Promise<ClientMetadata>>();
  const hosts = new Map<string, number>();
  let running = 0;

  const remember = (clientId: string, entry: { until: number; client?: ClientMetadata; error?: string }) => {
    cache.delete(clientId);
    cache.set(clientId, entry);
    while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
  };

  async function fetchClient(clientId: string, url: URL): Promise<ClientMetadata> {
    const host = url.hostname;
    // Refused rather than queued, so a flood of client_ids cannot pile up requests.
    if (running >= concurrency || (hosts.get(host) ?? 0) >= perHost) throw new ClientError('Too many clients are being checked right now. Try again in a moment.');
    running++;
    hosts.set(host, (hosts.get(host) ?? 0) + 1);
    try {
      const response = await options.fetch(url, { signal: AbortSignal.timeout(TIME_LIMIT_MS), maxBytes: MAX_BYTES });
      const client = parse(clientId, response);
      remember(clientId, { until: Date.now() + cacheSeconds(response.headers) * 1000, client });
      return client;
    } catch (error) {
      const message = error instanceof ClientError ? error.message : 'The client metadata could not be fetched.';
      // A failure is remembered briefly, so a bad client_id cannot make the server fetch in a loop.
      remember(clientId, { until: Date.now() + FAILURE_CACHE_S * 1000, error: message });
      throw new ClientError(message);
    } finally {
      running--;
      const left = (hosts.get(host) ?? 1) - 1;
      if (left === 0) hosts.delete(host);
      else hosts.set(host, left);
    }
  }

  return {
    async load(clientId) {
      const url = clientIdUrl(clientId);
      const cached = cache.get(clientId);
      if (cached && cached.until > Date.now()) {
        if (cached.client) return cached.client;
        throw new ClientError(cached.error ?? 'The client could not be used.');
      }
      const pending = inFlight.get(clientId);
      if (pending) return pending;
      const started = fetchClient(clientId, url).finally(() => inFlight.delete(clientId));
      inFlight.set(clientId, started);
      return started;
    },
  };
}
