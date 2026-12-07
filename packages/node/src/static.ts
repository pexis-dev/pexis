// Files from a public/ folder, served as they are: images, fonts, icons,
// downloads. Used by the Node and Bun adapters (Bun runs node:fs too), which
// try it before the app. Cloudflare serves the same folder through Workers
// static assets instead.
//
// Only files inside the folder, and only these:
// - no path with "..", a backslash or a NUL, and nothing a link points to
//   outside the folder (checked on the real path);
// - no dotfiles or dotfolders (.env, .git), on the request's path and again
//   on the real path;
// - no HTML: a page belongs in pages/, where it gets the Content Security
//   Policy, head tags and the checks. An .html file here would skip all three.

import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { Readable } from 'node:stream';

const TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.pdf': 'application/pdf',
  '.zip': 'application/zip',
};

const REFUSED = new Set(['.html', '.htm', '.xhtml']);

// A file name carrying a content hash (app.3f9a2c1b.css) never changes, so
// browsers may keep it for a year; anything else is checked again after an hour.
const HASHED = /\.[0-9a-f]{8,}\./i;

/**
 * A handler for a folder of public files, as publicFiles() returns it: call
 * it with a request before the app.
 *
 * @category plugins
 */
export interface PublicFiles {
  /** The folder's real path. */
  readonly dir: string;
  /** A response for the file at the request's path, or null to let the app answer. */
  (request: Request): Promise<Response | null>;
}

/**
 * Serves files from a folder, such as public/, as they are. Nothing is read
 * until a request comes.
 *
 * Only GET and HEAD requests for files inside the folder are answered. Paths
 * with "..", dotfiles and dotfolders (.env, .git), and HTML files are never
 * served; a page belongs in pages/. Files with a content hash in their name
 * (app.3f9a2c1b.css) are cached for a year, others for an hour.
 *
 * serve() and toNodeHandler() call this for you when given publicDir.
 *
 * @category plugins
 * @param dir The folder to serve. A missing folder serves nothing.
 */
export function publicFiles(dir: string): PublicFiles {
  let root: Promise<string | null> | undefined;
  const realRoot = () => (root ??= realpath(dir).catch(() => null));

  const handler = async (request: Request): Promise<Response | null> => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return null;
    const base = await realRoot();
    if (!base) return null;
    let path: string;
    try {
      path = decodeURIComponent(new URL(request.url).pathname);
    } catch {
      return null;
    }
    const segments = path.split('/').filter(Boolean);
    if (segments.length === 0 || path.includes('\\') || path.includes('\0') || segments.some((s) => s === '..' || s.startsWith('.'))) return null;
    if (REFUSED.has(extname(path).toLowerCase())) return null;

    let file: string;
    try {
      file = await realpath(join(base, ...segments));
    } catch {
      return null;
    }
    if (!file.startsWith(base + sep)) return null;
    // The same rules again on the path that will be read: a link inside the
    // folder, or a Windows short name (GIT~1 for .git), can lead to a
    // dotfile or an HTML file that the request's own path did not name.
    if (relative(base, file).split(sep).some((s) => s.startsWith('.')) || REFUSED.has(extname(file).toLowerCase())) return null;
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return null;

    const etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
    const headers = new Headers({
      'content-type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': HASHED.test(file) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      etag,
      'last-modified': info.mtime.toUTCString(),
      'x-content-type-options': 'nosniff',
    });
    // An SVG or XML file can hold script that runs if someone opens it
    // directly on this site. As an image it needs none of that.
    const ext = extname(file).toLowerCase();
    if (ext === '.svg' || ext === '.xml') headers.set('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox");
    if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
    headers.set('content-length', String(info.size));
    if (request.method === 'HEAD') return new Response(null, { headers });
    return new Response(Readable.toWeb(createReadStream(file)) as ReadableStream<Uint8Array>, { headers });
  };
  return Object.assign(handler, { dir });
}
