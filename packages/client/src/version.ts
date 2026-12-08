// Script addresses that change with the script, so a browser never keeps
// running an old copy after an upgrade. Not part of the public API.

/** A short hash of a script's source (32-bit FNV-1a), for its address. Not a security measure. */
export function sourceVersion(source: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/**
 * Headers for a script served at `path?v=<version>`. The address with the
 * current version never changes, so browsers may keep it a year; any other
 * address, such as one from a page cached before an upgrade, is checked again
 * every time instead.
 */
export function versionedScriptHeaders(url: URL, version: string): Record<string, string> {
  return {
    'content-type': 'text/javascript; charset=utf-8',
    'cache-control': url.searchParams.get('v') === version ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  };
}
