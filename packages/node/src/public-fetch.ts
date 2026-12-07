// A fetch for URLs that other people choose, such as an OAuth client's
// metadata document: it reaches only the public internet. Every address the
// name resolves to must be public, and the connection goes to the address
// that was checked, so a name cannot resolve to something public for the
// check and something private for the request (DNS rebinding).
//
// Node and Bun only (node:dns, node:https, node:net). Experimental.

import { lookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

// One list per family: a single BlockList checks IPv4 addresses against
// IPv4-mapped IPv6 rules too, so ::ffff:0:0/96 would block every IPv4 address.
const blocked4 = new BlockList();
const blocked6 = new BlockList();
// IPv4: this network, private, shared (CGNAT), loopback, link-local (cloud
// metadata), protocol assignments, documentation, 6to4 relay, benchmarking,
// multicast and reserved.
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked4.addSubnet(net, prefix, 'ipv4');
}
// IPv6: unspecified, loopback, IPv4-compatible (::7f00:1 is 127.0.0.1 to
// some stacks), IPv4-mapped (which would reach any IPv4 address), NAT64,
// discard, Teredo, documentation (2001:db8::/32 and 3fff::/20), 6to4,
// segment routing (5f00::/16), unique local (including the EC2 metadata
// address fd00:ec2::254), link-local, the old site-local and multicast.
for (const [net, prefix] of [
  ['::', 96],
  ['::ffff:0:0', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 32],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) {
  blocked6.addSubnet(net, prefix, 'ipv6');
}

/**
 * Whether an IP address is on the public internet: not private, loopback,
 * link-local (cloud metadata), documentation, multicast or otherwise reserved.
 * Anything that is not an IP address is not public.
 *
 * @experimental
 * @category plugins
 * @param address An IPv4 or IPv6 address, without brackets.
 */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return false;
  return family === 4 ? !blocked4.check(address, 'ipv4') : !blocked6.check(address, 'ipv6');
}

/**
 * Limits for publicFetch(): both are required, so no fetch runs without them.
 *
 * @experimental
 * @category plugins
 */
export interface PublicFetchOptions {
  /** Stops the request, body included. */
  signal: AbortSignal;
  /** Bytes of body to read at most; more is an error. */
  maxBytes: number;
}

/**
 * A response from publicFetch(), with the whole body already read.
 *
 * @experimental
 * @category plugins
 */
export interface PublicResponse {
  /** The HTTP status code. A redirect is returned as is, never followed. */
  status: number;
  /** The response headers. */
  headers: Headers;
  /** The body's bytes, at most maxBytes of them. */
  body: Uint8Array;
}

/**
 * GETs an https URL on the public internet. Refuses IP literals, ports other
 * than 443, names resolving to any non-public address, compressed bodies and
 * bodies over maxBytes. Never follows redirects (a 3xx is returned as is),
 * ignores proxy settings and sends no cookies.
 *
 * For URLs that other people choose, such as an OAuth client's metadata
 * document: the connection goes to the address that was checked, so a name
 * cannot resolve to a public address for the check and a private one for the
 * request. Node and Bun only.
 *
 * @example
 * ```ts
 * import { publicFetch } from '@pexis/node/public-fetch';
 *
 * const response = await publicFetch(new URL('https://example.com/client.json'), {
 *   signal: AbortSignal.timeout(5000),
 *   maxBytes: 64 * 1024,
 * });
 * ```
 *
 * @experimental
 * @category plugins
 * @param url The https URL to GET.
 * @param options The time limit, through signal, and the largest body accepted.
 * @returns The status, headers and body. Throws when the URL is refused, the request fails or a limit is reached.
 */
export async function publicFetch(url: URL, options: PublicFetchOptions): Promise<PublicResponse> {
  if (url.protocol !== 'https:') throw new Error('Only https URLs are fetched.');
  if (url.port !== '' && url.port !== '443') throw new Error('Only port 443 is fetched.');
  if (url.username || url.password) throw new Error('URLs with user names or passwords are not fetched.');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) !== 0) throw new Error('IP addresses are not fetched; use a name.');
  const addresses = await new Promise<LookupAddress[]>((resolve, reject) =>
    lookup(host, { all: true, verbatim: true }, (error, found) => (error ? reject(error) : resolve(found))),
  );
  options.signal.throwIfAborted();
  if (addresses.length === 0) throw new Error(`${host} has no address.`);
  // Every address, not just the first: a name with one public and one
  // private address could otherwise be steered to the private one.
  const bad = addresses.find((a) => !isPublicAddress(a.address));
  if (bad) throw new Error(`${host} resolves to an address that is not public.`);
  return fetchPinned(url, addresses[0]!, options);
}

/**
 * The request itself, to an address already checked. Exported for tests: use
 * publicFetch(), which checks the address first.
 *
 * @experimental
 * @category plugins
 * @param url The https URL to GET.
 * @param target The checked address to connect to.
 * @param options The limits, plus `ca` (a certificate authority to trust, for a test server) and `port`. Default port: 443.
 */
export function fetchPinned(url: URL, target: LookupAddress, options: PublicFetchOptions & { ca?: string; port?: number }): Promise<PublicResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: url.hostname.replace(/^\[|\]$/g, ''),
        servername: url.hostname,
        port: options.port ?? 443,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { accept: 'application/json', 'accept-encoding': 'identity', 'user-agent': 'Pexis' },
        // The connection goes to the checked address and nowhere else.
        lookup: (_hostname, opts, callback) => {
          if ((opts as { all?: boolean }).all) (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, [target]);
          else callback(null, target.address, target.family);
        },
        // No shared agent: no pooled connections and no proxy.
        agent: false,
        signal: options.signal,
        ...(options.ca ? { ca: options.ca } : {}),
      },
      (res) => {
        const encoding = (res.headers['content-encoding'] ?? 'identity').toString().toLowerCase();
        if (encoding !== 'identity') {
          res.destroy();
          reject(new Error('Compressed responses are not accepted.'));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > options.maxBytes) {
            res.destroy();
            reject(new Error(`The response is larger than ${options.maxBytes} bytes.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          const headers = new Headers();
          for (const [name, value] of Object.entries(res.headers)) {
            if (value === undefined) continue;
            for (const v of Array.isArray(value) ? value : [value]) headers.append(name, v);
          }
          resolve({ status: res.statusCode ?? 0, headers, body: new Uint8Array(Buffer.concat(chunks)) });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}
