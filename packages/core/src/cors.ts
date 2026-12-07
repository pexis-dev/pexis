// Cross-origin resource sharing for the app's API surface: action endpoints
// and /pexis/actions.json. Off unless configured. Pages are never shared.
//
// Rules:
// - Named origins may read and write, optionally with cookies. The CSRF check
//   trusts them only on the API paths, and without cookies unless
//   credentials is set.
// - "*" means anyone may read (GET), never with cookies. Writes from another
//   site always need that site named, because a write is what CSRF abuses.
// - Only the Content-Type and Accept request headers are allowed.

/**
 * Cross-origin access to the API (action endpoints, `/pexis/actions.json`,
 * `/pexis/openapi.json`), for createApp({ security: { cors } }). Pages are never shared.
 *
 * @category plugins
 */
export interface CorsOptions {
  /** Origins allowed to call the API from a browser, such as "https://app.example.com", or "*" for read-only access from anywhere. */
  origins: string[];
  /**
   * Allow cookies on requests from the named origins. Default false: their
   * writes to the API are then accepted only without cookies, so a form on
   * that origin cannot act as a signed-in person. Never allowed with "*".
   */
  credentials?: boolean;
  /** How long browsers may cache a preflight answer. Default 600 seconds. */
  maxAgeSeconds?: number;
}

export interface Cors {
  /** Whether a path is part of the shared API surface. */
  covers(pathname: string): boolean;
  /** The answer to a preflight request, or null when this is not one. */
  preflight(request: Request, pathname: string): Response | null;
  /** Adds CORS headers to a response, when the request's origin is allowed. */
  decorate(request: Request, pathname: string, response: Response): Response;
  /** Origins that may also send state-changing requests, for the CSRF check, on the paths this covers. */
  writers: readonly string[];
  /** Whether the writers may send cookies. Without, the CSRF check trusts them only for requests with no cookies. */
  credentials: boolean;
}

const API_PATH = /^\/(?:actions\/[a-z][a-z0-9_]{0,63}|pexis\/actions\.json|pexis\/openapi\.json)$/;
const ALLOWED_HEADERS = ['content-type', 'accept'];

/**
 * CORS for the API surface: answers preflights and adds headers for allowed
 * origins. Throws for a configuration that would be unsafe, such as cookies
 * with "*".
 *
 * @category plugins
 * @param options The allowed origins and settings.
 */
export function createCors(options: CorsOptions): Cors {
  const credentials = options.credentials === true;
  const wildcard = options.origins.includes('*');
  if (wildcard && credentials) throw new Error('cors: "*" cannot be combined with credentials. Name the origins that may send cookies.');
  const named = options.origins
    .filter((o) => o !== '*')
    .map((o) => {
      if (!/^https?:\/\//.test(o) || !URL.canParse(o)) throw new Error(`cors: "${o}" is not an origin such as https://app.example.com.`);
      const origin = new URL(o).origin;
      if (origin !== o.replace(/\/$/, '')) throw new Error(`cors: "${o}" must be an origin only, without a path.`);
      return origin;
    });
  const namedSet = new Set(named);
  const maxAge = String(options.maxAgeSeconds ?? 600);

  const allowed = (origin: string | null, method: string): boolean => {
    if (origin === null) return false;
    if (namedSet.has(origin)) return true;
    return wildcard && (method === 'GET' || method === 'HEAD');
  };

  const headersFor = (origin: string): Headers => {
    const headers = new Headers({ vary: 'Origin' });
    headers.set('access-control-allow-origin', namedSet.has(origin) ? origin : '*');
    if (credentials && namedSet.has(origin)) headers.set('access-control-allow-credentials', 'true');
    return headers;
  };

  return {
    writers: named,
    credentials,
    covers: (pathname) => API_PATH.test(pathname),
    preflight(request, pathname) {
      if (request.method !== 'OPTIONS' || !API_PATH.test(pathname)) return null;
      const origin = request.headers.get('origin');
      const method = (request.headers.get('access-control-request-method') ?? '').toUpperCase();
      if (!method) return null;
      const requested = (request.headers.get('access-control-request-headers') ?? '')
        .split(',')
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean);
      const headersOk = requested.every((h) => ALLOWED_HEADERS.includes(h));
      if (!origin || !allowed(origin, method) || !['GET', 'POST', 'HEAD'].includes(method) || !headersOk) {
        return new Response(null, { status: 403, headers: { vary: 'Origin' } });
      }
      const headers = headersFor(origin);
      headers.set('access-control-allow-methods', namedSet.has(origin) ? 'GET, POST' : 'GET');
      headers.set('access-control-allow-headers', ALLOWED_HEADERS.join(', '));
      headers.set('access-control-max-age', maxAge);
      return new Response(null, { status: 204, headers });
    },
    decorate(request, pathname, response) {
      if (!API_PATH.test(pathname)) return response;
      const origin = request.headers.get('origin');
      if (!origin || !allowed(origin, request.method)) return response;
      const headers = new Headers(response.headers);
      for (const [k, v] of headersFor(origin)) {
        if (k === 'vary') {
          const current = headers.get('vary');
          headers.set('vary', current && !/\borigin\b/i.test(current) ? `${current}, Origin` : current ?? 'Origin');
        } else headers.set(k, v);
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    },
  };
}
