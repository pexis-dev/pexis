// Cross-site request forgery protection with Fetch Metadata, so forms need no
// tokens and stay plain HTML. The same approach as Go's CrossOriginProtection,
// which OWASP's CSRF cheat sheet cites as a built-in Fetch Metadata defense:
//
// 1. Sec-Fetch-Site, the primary signal: same-origin and none (typed by the
//    person) pass; same-site (a subdomain) and cross-site are refused, unless
//    the Origin is trusted.
// 2. Without it, the Origin header must match or be trusted. "null" never is.
// 3. Without either, the Referer must match when there is one.
// 4. With none of the three, the request passes. Every supported browser has
//    sent Origin on cross-site posts since 2020 and Fetch Metadata since 2023,
//    so such a request did not come from a browser page and cannot carry a
//    victim's ambient cookies across sites. Refusing it would break agents,
//    MCP clients and scripts. OWASP would refuse these too unless another
//    defense applies; this is a deliberate difference (ARCHITECTURE.md).

/**
 * The CSRF check, with Fetch Metadata: a 403 response for a write from
 * another site, or null when the request may go on. Forms need no tokens.
 *
 * @category plugins
 * @param request The request.
 * @param url The request's URL.
 * @param trusted Other origins allowed to send writes.
 */
export function crossSiteRefusal(request: Request, url: URL, trusted: ReadonlySet<string>): Response | null {
  const origin = request.headers.get('origin');
  const allowed = origin !== null && (origin === url.origin || trusted.has(origin));
  const site = request.headers.get('sec-fetch-site');

  if (site !== null) {
    if (site === 'same-origin' || site === 'none' || allowed) return null;
    return refuse();
  }
  if (origin !== null) return allowed ? null : refuse();
  const referer = request.headers.get('referer');
  if (referer === null) return null;
  const from = URL.canParse(referer) ? new URL(referer).origin : null;
  return from !== null && (from === url.origin || trusted.has(from)) ? null : refuse();
}

function refuse(): Response {
  return new Response('This request came from another site, so it was refused.', {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8', vary: 'Origin, Sec-Fetch-Site' },
  });
}

export function isSafeMethod(method: string): boolean {
  return method === 'GET' || method === 'HEAD' || method === 'OPTIONS';
}
