// Cross-site request forgery protection with Fetch Metadata, so forms need no
// tokens and stay plain HTML. A state-changing request is refused when the
// browser says it came from another site, unless its Origin is trusted. When
// the browser sends no Sec-Fetch-Site, the Origin header must match. Requests
// with neither header come from non-browser clients, which CSRF does not
// affect, so they pass.

export function crossSiteRefusal(request: Request, url: URL, trusted: ReadonlySet<string>): Response | null {
  const origin = request.headers.get('origin');
  const allowed = origin !== null && (origin === url.origin || trusted.has(origin));
  const site = request.headers.get('sec-fetch-site');

  if (site !== null) {
    if (site === 'same-origin' || site === 'none' || allowed) return null;
    return refuse();
  }
  if (origin === null || allowed) return null;
  return refuse();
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
