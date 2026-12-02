// Checks a deployed copy of examples/deploy-trial from the outside, the way
// visitors, crawlers and agents reach it. The same checks on every host.
//
//   node scripts/smoke.mjs https://trial.example.workers.dev [--database]
//
// --database also checks that a note saved on one request is read back on
// later ones, which only a real database (not memory) passes on a host with
// several instances. Exits 1 if any check fails.

const args = process.argv.slice(2);
const base = args.find((a) => !a.startsWith('--'));
const wantDatabase = args.includes('--database');
if (!base || !URL.canParse(base)) {
  console.error('Usage: node scripts/smoke.mjs <url of the deployed trial> [--database]');
  process.exit(2);
}
const origin = new URL(base).origin;
const url = (path) => new URL(path, origin).href;

let failed = 0;
const results = [];
async function check(name, fn) {
  try {
    const note = await fn();
    results.push(`ok    ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    results.push(`FAIL  ${name}: ${error.message}`);
  }
  console.log(results.at(-1));
}
function expect(condition, message) {
  if (!condition) throw new Error(message);
}
async function get(path, headers = {}) {
  const res = await fetch(url(path), { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
  return { res, text: await res.text() };
}

console.log(`Smoke test of ${origin}\n`);

let home = '';
await check('home page is HTML with the security headers', async () => {
  const { res, text } = await get('/');
  home = text;
  expect(res.status === 200, `status ${res.status}`);
  expect((res.headers.get('content-type') ?? '').includes('text/html'), `content-type ${res.headers.get('content-type')}`);
  const csp = res.headers.get('content-security-policy') ?? '';
  expect(/'nonce-[^']+'/.test(csp), 'no nonce in the Content Security Policy');
  expect(csp.includes("frame-ancestors"), 'the CSP does not limit framing');
  expect(res.headers.get('x-content-type-options') === 'nosniff', 'no x-content-type-options: nosniff');
  if (origin.startsWith('https:')) expect(Boolean(res.headers.get('strict-transport-security')), 'no Strict-Transport-Security on https');
  expect(/<html lang="[a-z-]+"/i.test(text), 'no <html lang>');
});

await check('canonical link matches this address (SITE_ORIGIN)', async () => {
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(home)?.[1];
  expect(canonical, 'no canonical link');
  expect(new URL(canonical).origin === origin, `canonical is ${canonical}; set SITE_ORIGIN to ${origin}`);
});

await check('static file from public/', async () => {
  const { res, text } = await get('/static-check.txt');
  expect(res.status === 200 && text.includes('Static files work.'), `status ${res.status}`);
});

await check('robots.txt and sitemap', async () => {
  const robots = await get('/robots.txt');
  expect(robots.res.status === 200, `robots.txt status ${robots.res.status}`);
  const sitemap = await get('/sitemap.xml');
  expect(sitemap.res.status === 200 && sitemap.text.includes('<urlset'), `sitemap status ${sitemap.res.status}`);
});

await check('Markdown version for AI readers', async () => {
  const href = /<link rel="alternate" type="text\/markdown" href="([^"]+)"/.exec(home)?.[1];
  expect(href, 'no Markdown alternate link');
  const { res, text } = await get(href);
  expect(res.status === 200 && (res.headers.get('content-type') ?? '').includes('text/markdown'), `status ${res.status}, ${res.headers.get('content-type')}`);
  expect(text.includes('Deploy trial'), 'the Markdown does not contain the page');
});

await check('unknown path answers 404', async () => {
  const { res } = await get('/no-such-page');
  expect(res.status === 404, `status ${res.status}`);
});

await check('form submission (a read action, as a browser sends it)', async () => {
  const { res, text } = await get('/actions/say_hello?name=Trial', { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' });
  expect(res.status === 200 && text.includes('Hello, Trial.'), `status ${res.status}`);
});

await check('cross-site form posts are refused (CSRF)', async () => {
  const res = await fetch(url('/actions/add_note'), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate' },
    body: 'text=planted',
    redirect: 'manual',
  });
  expect(res.status === 403, `status ${res.status}`);
});

await check('published tools', async () => {
  const { res, text } = await get('/pexis/actions.json');
  const names = res.status === 200 ? JSON.parse(text).tools.map((t) => t.name) : [];
  expect(names.includes('say_hello') && names.includes('add_note'), `status ${res.status}, tools ${names.join(', ')}`);
});

await check('MCP: list and call a tool', async () => {
  const rpc = async (body) => {
    const res = await fetch(url('/pexis/mcp'), { method: 'POST', headers: { 'content-type': 'application/json', 'mcp-protocol-version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) });
    expect(res.status === 200, `status ${res.status}`);
    return (await res.json()).result;
  };
  const list = await rpc({ method: 'tools/list', params: {} });
  expect(list.tools.some((t) => t.name === 'say_hello'), 'say_hello is not listed');
  const call = await rpc({ method: 'tools/call', params: { name: 'say_hello', arguments: { name: 'Agent' } } });
  expect(JSON.stringify(call.content).includes('Hello, Agent.'), `unexpected result ${JSON.stringify(call).slice(0, 200)}`);
});

await check('live region: fragment and script', async () => {
  expect(home.includes('px-live="clock"'), 'the home page has no live region');
  const fragment = await get('/pexis/live/clock');
  expect(fragment.res.status === 200 && fragment.text.includes('Server time:'), `fragment status ${fragment.res.status}`);
  expect((fragment.res.headers.get('cache-control') ?? '').includes('no-store'), 'the fragment may be cached');
  const script = await get('/pexis/live.js');
  expect(script.res.status === 200 && (script.res.headers.get('content-type') ?? '').includes('javascript'), `script status ${script.res.status}`);
});

/** How long before the end the head of /stream arrives, in ms; small means the response was held back. */
async function streamGap(encoding) {
  const started = performance.now();
  const res = await fetch(url('/stream'), { headers: { 'accept-encoding': encoding }, signal: AbortSignal.timeout(20_000) });
  expect(res.status === 200, `status ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let firstAt = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
    // The head and the layout's start go out first; the page's own content follows in order.
    if (!firstAt && text.includes('<title>Streamed page')) firstAt = performance.now();
  }
  const endAt = performance.now();
  expect(text.includes('The slow part arrived.') && text.trimEnd().endsWith('</html>'), 'the page is incomplete');
  return { gap: Math.round(endAt - firstAt), start: Math.round(firstAt - started), end: Math.round(endAt - started) };
}

await check('streaming: the head arrives before the slow part, compressed as browsers ask', async () => {
  // The slow part takes 1.5 s; a response held back arrives all at once.
  const browser = await streamGap('gzip, deflate, br');
  if (browser.gap >= 800) return `start ${browser.start} ms, end ${browser.end} ms`;
  const plain = await streamGap('identity');
  expect(
    false,
    plain.gap >= 800
      ? `held back only when compressed (${browser.gap} ms apart; uncompressed ${plain.gap} ms): the host's compression buffers the stream`
      : `the head arrived only ${browser.gap} ms before the end, compressed or not: the host or a proxy buffers responses`,
  );
});

await check(wantDatabase ? 'database: a saved note is read back' : 'no database expected', async () => {
  const notes = await get('/notes');
  const has = /Database: yes/.test(notes.text);
  if (!wantDatabase) {
    return has ? 'this deployment has one anyway' : 'none, as expected';
  }
  expect(has, 'the notes page says there is no database');
  const text = `smoke ${crypto.randomUUID().slice(0, 8)}`;
  const res = await fetch(url('/actions/add_note'), { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify({ text }) });
  expect(res.status === 200, `saving answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
  // Several reads, which may reach different instances.
  for (let i = 0; i < 5; i++) expect((await get('/notes')).text.includes(text), `read ${i + 1} did not find the note`);
});

console.log(`\n${failed ? `${failed} failed` : 'All checks passed'} (${results.length} checks).`);
process.exit(failed ? 1 : 0);
