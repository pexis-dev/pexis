import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fetchPinned, isPublicAddress, publicFetch } from '../src/public-fetch.js';

const opts = () => ({ signal: AbortSignal.timeout(5000), maxBytes: 10_240 });

describe('isPublicAddress', () => {
  it('refuses every private, local, metadata and special range, in both families', () => {
    for (const address of [
      '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1',
      '::1', '::', '::ffff:127.0.0.1', '::ffff:8.8.8.8', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:0:4136:e378::1', 'fd00:ec2::254', 'fc00::1', 'fe80::1', 'ff02::1', '2001:db8::1',
      'not-an-ip', '',
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '2a00:1450:4009:81f::200e']) expect(isPublicAddress(address), address).toBe(true);
  });

  it('refuses IPv4-compatible IPv6, segment routing and the newer documentation range', () => {
    for (const address of ['::7f00:1', '::127.0.0.1', '::a9fe:a9fe', '::8.8.8.8', '5f00::1', '5f00:1234::1', '3fff::1', '3fff:fff:ffff::1']) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    // Just outside those ranges.
    for (const address of ['5f01::1', '3fff:1000::1', '1::1']) expect(isPublicAddress(address), address).toBe(true);
  });
});

describe('publicFetch', () => {
  it('refuses URLs that are not plain https names on port 443', async () => {
    await expect(publicFetch(new URL('http://example.com/c.json'), opts())).rejects.toThrow('https');
    await expect(publicFetch(new URL('https://example.com:8443/c.json'), opts())).rejects.toThrow('443');
    await expect(publicFetch(new URL('https://user:pw@example.com/c.json'), opts())).rejects.toThrow('user names');
    // new URL normalizes other spellings of 127.0.0.1 before the check.
    for (const host of ['127.0.0.1', '2130706433', '0x7f.1', '[::1]']) await expect(publicFetch(new URL(`https://${host}/c.json`), opts())).rejects.toThrow('IP addresses');
  });

  it('refuses names that resolve to a private address', async () => {
    await expect(publicFetch(new URL('https://localhost/c.json'), opts())).rejects.toThrow('not public');
  });
});

// A real TLS server on loopback, reached by name through the pinned address.
let hasOpenssl = true;
try {
  execFileSync('openssl', ['version'], { stdio: 'ignore' });
} catch {
  hasOpenssl = false;
}

describe.skipIf(!hasOpenssl)('fetchPinned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pexis-tls-'));
  let server: Server;
  let port = 0;
  let cert = '';
  beforeAll(async () => {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'), '-subj', '/CN=meta.test', '-addext', 'subjectAltName=DNS:meta.test', '-days', '1'], { stdio: 'ignore' });
    cert = readFileSync(join(dir, 'cert.pem'), 'utf8');
    server = createServer({ key: readFileSync(join(dir, 'key.pem')), cert }, (req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"client_id":"x"}');
      } else if (req.url === '/big') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('x'.repeat(20_000));
      } else if (req.url === '/gzip') {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
        res.end('');
      } else {
        res.writeHead(302, { location: 'https://169.254.169.254/' });
        res.end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as { port: number }).port;
  });
  afterAll(() => {
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const get = (path: string, maxBytes = 10_240) => fetchPinned(new URL(`https://meta.test${path}`), { address: '127.0.0.1', family: 4 }, { signal: AbortSignal.timeout(5000), maxBytes, ca: cert, port });

  it('connects to the checked address, with the name for TLS', async () => {
    const res = await get('/ok');
    expect(res.status).toBe(200);
    expect(new TextDecoder().decode(res.body)).toBe('{"client_id":"x"}');
    expect(res.headers.get('content-type')).toBe('application/json');
  });

  it('does not follow redirects', async () => {
    expect((await get('/redirect')).status).toBe(302);
  });

  it('refuses large and compressed bodies', async () => {
    await expect(get('/big')).rejects.toThrow('larger than');
    await expect(get('/gzip')).rejects.toThrow('Compressed');
  });
});
