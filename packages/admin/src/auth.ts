// HTTP Basic authentication for the admin. Web-standard APIs only.
// Basic auth sends the password with every request, so the admin must only be
// served over HTTPS outside local development.

function constantTimeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/**
 * True if the request carries Basic credentials with this password (any user name).
 * The comparison takes the same time whether or not the password matches.
 *
 * @param request The incoming request, read for its Authorization header.
 * @param password The password to compare with.
 * @category plugins
 */
export function hasPassword(request: Request, password: string): boolean {
  const match = /^Basic\s+([A-Za-z0-9+/]+=*)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return false;
  let decoded: string;
  try {
    // atob gives one character per byte; decode those bytes as UTF-8, which
    // the admin's WWW-Authenticate header asks browsers to use.
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(match[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return false;
  }
  const colon = decoded.indexOf(':');
  return colon !== -1 && constantTimeEqual(decoded.slice(colon + 1), password);
}

/** The shortest admin password allowed, in characters. */
export const MIN_PASSWORD_LENGTH = 12;
