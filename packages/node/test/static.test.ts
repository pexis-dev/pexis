import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { publicFiles } from '../src/static.js';

const root = mkdtempSync(join(tmpdir(), 'pexis-static-'));
const dir = join(root, 'public');
mkdirSync(join(dir, 'img'), { recursive: true });
mkdirSync(join(dir, '.git'), { recursive: true });
writeFileSync(join(dir, 'img', 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
writeFileSync(join(dir, 'app.3f9a2c1b.css'), 'body{}');
const bigCss = Array.from({ length: 400 }, (_, i) => `.card-${i} { padding: ${i % 8}px; color: #1b3a5c; }`).join('\n');
writeFileSync(join(dir, 'ui.9c0ffee1.css'), bigCss);
writeFileSync(join(dir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
writeFileSync(join(dir, 'page.html'), '<script>alert(1)</script>');
writeFileSync(join(dir, '.env'), 'SECRET=1');
writeFileSync(join(dir, '.git', 'config'), '[core]');
writeFileSync(join(dir, 'notes.unknownext'), 'x');
writeFileSync(join(root, 'outside.txt'), 'private');
symlinkSync(join(root, 'outside.txt'), join(dir, 'link.txt'));
// Links that stay inside the folder but lead to what its rules refuse, as a
// Windows short name (GIT~1 for .git) does.
symlinkSync(join(dir, '.git'), join(dir, 'GIT~1'));
symlinkSync(join(dir, '.env'), join(dir, 'ENV~1.txt'));
symlinkSync(join(dir, 'page.html'), join(dir, 'page.png'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const files = publicFiles(dir);
const get = (path: string, init: RequestInit = {}) => files(new Request(`https://example.com${path}`, init));

describe('publicFiles', () => {
  it('serves files with their type, caching and nosniff', async () => {
    const png = (await get('/img/logo.png'))!;
    expect(png.status).toBe(200);
    expect(png.headers.get('content-type')).toBe('image/png');
    expect(png.headers.get('cache-control')).toBe('public, max-age=3600');
    expect(png.headers.get('x-content-type-options')).toBe('nosniff');
    expect(png.headers.get('content-length')).toBe('4');
    expect(new Uint8Array(await png.arrayBuffer())).toEqual(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    expect((await get('/app.3f9a2c1b.css'))!.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect((await get('/notes.unknownext'))!.headers.get('content-type')).toBe('application/octet-stream');
  });

  it('answers a matching ETag with 304, and HEAD without a body', async () => {
    const first = (await get('/img/logo.png'))!;
    const etag = first.headers.get('etag')!;
    expect((await get('/img/logo.png', { headers: { 'if-none-match': etag } }))!.status).toBe(304);
    const head = (await get('/img/logo.png', { method: 'HEAD' }))!;
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
  });

  it('keeps SVG from running script when opened directly', async () => {
    expect((await get('/icon.svg'))!.headers.get('content-security-policy')).toContain('sandbox');
  });

  it('never serves HTML, dotfiles, folders, paths outside, or links that leave the folder', async () => {
    for (const path of ['/page.html', '/.env', '/.git/config', '/img', '/', '/link.txt', '/../outside.txt', '/%2e%2e/outside.txt', '/img/..%2F..%2Foutside.txt', '/img%5Clogo.png', '/missing.png', '/%E0%A4%A']) {
      expect(await get(path), path).toBeNull();
    }
    expect(await get('/img/logo.png', { method: 'POST' })).toBeNull();
  });

  it('checks the real path too, so another name for a dotfile or an HTML file is refused', async () => {
    for (const path of ['/GIT~1/config', '/ENV~1.txt', '/page.png']) expect(await get(path), path).toBeNull();
    expect(await get('/img/logo.png')).not.toBeNull();
    expect(await publicFiles(join(root, 'no-such-folder'))(new Request('https://example.com/x.png'))).toBeNull();
  });
});

// PEX-163: behind a host that streams responses, a CDN sees no Content-Length
// and will not compress, so the files went out uncompressed.
describe('compression', () => {
  it('sends brotli, then gzip, by Accept-Encoding, with Vary and a length', async () => {
    const { brotliDecompressSync, gunzipSync } = await import('node:zlib');
    const br = (await get('/ui.9c0ffee1.css', { headers: { 'accept-encoding': 'gzip, deflate, br' } }))!;
    expect(br.headers.get('content-encoding')).toBe('br');
    expect(br.headers.get('vary')).toBe('accept-encoding');
    const brBytes = new Uint8Array(await br.arrayBuffer());
    expect(Number(br.headers.get('content-length'))).toBe(brBytes.byteLength);
    expect(brBytes.byteLength).toBeLessThan(bigCss.length / 4);
    expect(brotliDecompressSync(brBytes).toString()).toBe(bigCss);
    const gz = (await get('/ui.9c0ffee1.css', { headers: { 'accept-encoding': 'gzip, br;q=0' } }))!;
    expect(gz.headers.get('content-encoding')).toBe('gzip');
    expect(gunzipSync(new Uint8Array(await gz.arrayBuffer())).toString()).toBe(bigCss);
    expect(gz.headers.get('etag')).not.toBe(br.headers.get('etag'));
  });

  it('sends the file as it is when the client takes neither, or it is small or an image', async () => {
    const plain = (await get('/ui.9c0ffee1.css'))!;
    expect(plain.headers.get('content-encoding')).toBeNull();
    expect(plain.headers.get('vary')).toBe('accept-encoding');
    expect(await plain.text()).toBe(bigCss);
    expect((await get('/app.3f9a2c1b.css', { headers: { 'accept-encoding': 'br' } }))!.headers.get('content-encoding')).toBeNull();
    expect((await get('/img/logo.png', { headers: { 'accept-encoding': 'br' } }))!.headers.get('content-encoding')).toBeNull();
  });

  it('answers 304 for the same compressed copy, and HEAD with its length', async () => {
    const first = (await get('/ui.9c0ffee1.css', { headers: { 'accept-encoding': 'br' } }))!;
    const etag = first.headers.get('etag')!;
    expect((await get('/ui.9c0ffee1.css', { headers: { 'accept-encoding': 'br', 'if-none-match': etag } }))!.status).toBe(304);
    const head = (await get('/ui.9c0ffee1.css', { method: 'HEAD', headers: { 'accept-encoding': 'br' } }))!;
    expect(head.headers.get('content-length')).toBe(first.headers.get('content-length'));
    expect(await head.text()).toBe('');
  });
});
