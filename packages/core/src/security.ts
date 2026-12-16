import type { CorsOptions } from './cors.js';
import type { RateLimitRule, RateLimitStore } from './rate-limit.js';
import { fromForm, type Fields } from './schema.js';

// Security defaults: request body limits, accepted content types, a per-request
// nonce, a strict Content Security Policy, and response headers.

/** The largest request body accepted by default: 1,000,000 bytes. Change it with `security.maxBodyBytes`. */
export const DEFAULT_MAX_BODY_BYTES = 1_000_000;

/**
 * A request body Pexis refused: too large, the wrong type, or unreadable.
 *
 * @category plugins
 */
export class BodyError extends Error {
  /** 400 for an unreadable body, 413 for one too large, 415 for an unsupported type. */
  readonly status: 400 | 413 | 415;
  /** A refused body, with the status to answer and a message safe to show. */
  constructor(status: 400 | 413 | 415, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Reads the body as text, refusing more than `max` bytes even without a
 * Content-Length. Throws BodyError.
 *
 * @category plugins
 * @param request The request.
 * @param max The most bytes to read.
 */
export async function readBodyText(request: Request, max: number): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null && Number(declared) > max) throw new BodyError(413, `The request body is larger than ${max} bytes.`);
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      throw new BodyError(413, `The request body is larger than ${max} bytes.`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

/**
 * Reads an action's input from a query string, a form body or JSON. Form
 * data is shaped by the fields (fromForm): several values for a group of
 * checkboxes, rows for a list.
 */
export async function readActionInput(request: Request, url: URL, max: number, fields: Fields = {}, fileBytes = 0): Promise<Record<string, unknown>> {
  if (request.method === 'GET' || request.method === 'HEAD') return fromForm(url.searchParams, fields);
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  // Only an action with a file field reads multipart bodies, and then only up
  // to its files' sizes on top of the usual limit.
  if (type === 'multipart/form-data' && fileBytes > 0) return fromForm(await readFormData(request, max + fileBytes), fields);
  // Refuse unsupported types before reading anything.
  if (type !== '' && type !== 'application/x-www-form-urlencoded' && type !== 'application/json') {
    await request.body?.cancel();
    throw new BodyError(415, 'Send application/x-www-form-urlencoded or application/json.');
  }
  let text: string;
  try {
    text = await readBodyText(request, max);
  } catch (error) {
    if (error instanceof BodyError) throw error;
    throw new BodyError(400, 'The request body could not be read as UTF-8 text.');
  }
  if (type === 'application/x-www-form-urlencoded' || (type === '' && text === '')) {
    return fromForm(new URLSearchParams(text), fields);
  }
  if (type === 'application/json') {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new BodyError(400, 'The request body is not valid JSON.');
    }
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new BodyError(400, 'The JSON body must be an object.');
    return body as Record<string, unknown>;
  }
  throw new BodyError(415, 'Send application/x-www-form-urlencoded or application/json.');
}

/**
 * Reads a form body, URL-encoded or multipart (with files), refusing more
 * than `max` bytes even when the sender leaves out or misstates the length.
 * For plugin routes that take uploads: request.formData() alone reads any
 * size. Throws BodyError: 413 when too large, 415 for another content type,
 * 400 when unreadable.
 *
 * @category plugins
 * @param request The request.
 * @param max The most bytes to read, files included.
 * @example
 * ```ts
 * api.route('POST', '/photos', async (ctx) => {
 *   const form = await readFormData(ctx.request, 200_000_000);
 *   const photos = form.getAll('photo').filter((v) => v instanceof File);
 *   // ...
 * });
 * ```
 */
export async function readFormData(request: Request, max: number): Promise<FormData> {
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type === 'application/x-www-form-urlencoded') {
    let text: string;
    try {
      text = await readBodyText(request, max);
    } catch (error) {
      throw error instanceof BodyError ? error : new BodyError(400, 'The form could not be read.');
    }
    const form = new FormData();
    for (const [key, value] of new URLSearchParams(text)) form.append(key, value);
    return form;
  }
  if (type !== 'multipart/form-data') {
    await request.body?.cancel();
    throw new BodyError(415, 'Send a form: multipart/form-data or application/x-www-form-urlencoded.');
  }
  const length = Number(request.headers.get('content-length') ?? NaN);
  if (length > max) {
    await request.body?.cancel();
    throw new BodyError(413, 'The request is too large.');
  }
  // Counted as it arrives too: a sender can leave out or misstate the length.
  let seen = 0;
  const limited = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) controller.error(new BodyError(413, 'The request is too large.'));
        else controller.enqueue(chunk);
      },
    }),
  );
  try {
    return await new Request(request.url, { method: 'POST', headers: { 'content-type': request.headers.get('content-type')! }, body: limited ?? null, duplex: 'half' } as RequestInit).formData();
  } catch (error) {
    if (seen > max) throw new BodyError(413, 'The request is too large.');
    throw error instanceof BodyError ? error : new BodyError(400, 'The form could not be read.');
  }
}

export function createNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** What createApp({ security }) takes: the Content Security Policy and request limits. Secure by default. */
export interface SecurityOptions {
  /**
   * Content Security Policy. On by default: scripts and styles must come from
   * this origin or carry the request's nonce, which Pexis adds to every
   * <script> and <style> it renders. Pass extra sources per directive, or
   * false to turn the policy off.
   */
  csp?: false | Partial<Record<CspDirective, string[]>>;
  /** Largest request body accepted, in bytes. Default 1,000,000. */
  maxBodyBytes?: number;
  /**
   * Cross-origin access to the API (action endpoints and /pexis/actions.json).
   * Off by default: other sites' scripts can neither read nor call it.
   */
  cors?: CorsOptions;
  /**
   * Limits how often one client can call actions. On by default: 60 reads
   * and 60 changes a minute per client address, counted separately, then 429
   * with Retry-After. A person's form post from a page of the site goes back
   * to that page instead, with a notice that says how long to wait. The
   * address comes from the adapter; requests without one share one count.
   * Counts are kept in memory per process unless you pass a shared store.
   * false turns it off.
   */
  rateLimit?: false | { actions?: RateLimitRule; store?: RateLimitStore };
  /**
   * How long a page, action or plugin route may take before the visitor gets
   * 503 "took too long". Default 30 seconds; false for no limit. ctx.signal
   * is aborted at the same moment, so calls given it stop too.
   */
  timeoutSeconds?: number | false;
  /**
   * `'people'`: changes are made by people on the site's pages. A JSON call
   * to a write or irreversible action made with a person's cookie, such as
   * a script or an assistant running in their browser (the browser
   * library's tools included), is refused with 403, so it cannot change
   * anything without the person sending the form. The page's forms, in
   * place or not, still run them, and so do actions approved through
   * `@pexis/approvals`. Agents with a token are governed by the scopes the
   * person granted and by `confirm`. Code running in the page can still send
   * the form itself: this stops callers that use the JSON endpoint, not a
   * script injected into the page, which the Content Security Policy guards
   * against.
   *
   * @experimental
   */
  writes?: 'people';
}

/** The default action rate limit: 60 calls a minute per client, reads and changes counted separately. */
export const DEFAULT_ACTION_RATE_LIMIT: RateLimitRule = { limit: 60, windowSeconds: 60 };

/**
 * The Content Security Policy directives an app may add sources to.
 *
 * @category plugins
 */
export type CspDirective =
  | 'default-src'
  | 'script-src'
  | 'style-src'
  | 'img-src'
  | 'font-src'
  | 'connect-src'
  | 'media-src'
  | 'frame-src'
  | 'form-action'
  | 'frame-ancestors';

/**
 * The Content Security Policy header value: same-origin by default, with the
 * request's nonce for scripts and styles, and any extra sources added. Throws
 * when a source would break the policy.
 *
 * @category plugins
 * @param nonce The request's nonce.
 * @param extra Sources to add, per directive.
 */
export function contentSecurityPolicy(nonce: string, extra: Partial<Record<CspDirective, string[]>> = {}): string {
  const base: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'nonce-${nonce}'`],
    'style-src': ["'self'", `'nonce-${nonce}'`],
    // style="..." attributes cannot run code; <style> elements still need the nonce.
    'style-src-attr': ["'unsafe-inline'"],
    'img-src': ["'self'", 'data:', 'https:'],
    'font-src': ["'self'"],
    'connect-src': ["'self'"],
    'media-src': ["'self'"],
    'frame-src': ["'self'"],
    'object-src': ["'none'"],
    'base-uri': ["'self'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'self'"],
  };
  for (const [directive, sources] of Object.entries(extra)) {
    for (const source of sources ?? []) {
      if (/[;,\r\n]/.test(source)) throw new Error(`CSP source "${source}" contains a character that would break the policy.`);
    }
    base[directive] = [...(base[directive] ?? []), ...(sources ?? [])];
  }
  return Object.entries(base)
    .map(([directive, sources]) => `${directive} ${sources.join(' ')}`)
    .join('; ');
}

/** Headers every HTML page gets. */
export function documentSecurityHeaders(headers: Headers, origin: string, csp: string | null): void {
  headers.set('x-content-type-options', 'nosniff');
  headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  headers.set('x-frame-options', 'SAMEORIGIN');
  if (csp) headers.set('content-security-policy', csp);
  // Browsers ignore this over plain HTTP, so it only matters for https origins.
  if (origin.startsWith('https://')) headers.set('strict-transport-security', 'max-age=15552000');
}
