// Shared by the server adapters, which check the Host header against the
// names a server answers to before building the request URL from it.

// A whole Host header: a name or IPv4 address, or a bracketed IPv6 address,
// with an optional port and nothing else. Anything more ("a:80@evil.com",
// "a/path") is malformed and refused, because the header becomes part of a URL.
const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:.]+\])(?::\d{1,5})?$/;

/**
 * The host name from a Host header, without the port, lowercased; null if the header is malformed.
 *
 * @category plugins
 * @param header The Host header's value.
 */
export function hostFromHeader(header: string | undefined): string | null {
  if (!header) return null;
  const value = header.trim().toLowerCase();
  if (!HOST.test(value)) return null;
  return value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : value.split(':')[0]!;
}
