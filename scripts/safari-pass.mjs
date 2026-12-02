// A pass in real Safari, through safaridriver (built into macOS) and plain
// WebDriver requests: no dependencies. Playwright's WebKit is close to Safari
// but not Safari; this checks the demo in the browser people actually use.
//
// Needs, once: Safari > Settings > Advanced > Show features for web
// developers, then Develop > Allow Remote Automation (and, on some macOS
// versions, `safaridriver --enable`). Then, after `npm run build`:
//
//   npm run test:safari
//
// Safari opens a window marked as automated while it runs.

import { spawn } from 'node:child_process';

const driverPort = 4448;
const sitePort = 3932;
const site = `http://localhost:${sitePort}`;
const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
const children = [];
const results = [];

async function wd(method, path, body) {
  const res = await fetch(`http://localhost:${driverPort}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${path}: ${json.value?.message ?? res.status}`);
  return json.value;
}

async function waitFor(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    if (await fetch(url).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Nothing answered at ${url}.`);
}

async function eventually(fn, timeout = 5000) {
  const until = Date.now() + timeout;
  for (;;) {
    try {
      const value = await fn();
      if (value) return value;
    } catch {
      // not yet
    }
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, 150));
  }
}

async function check(name, fn) {
  try {
    const ok = await fn();
    results.push([name, ok === true, ok === true ? '' : String(ok)]);
  } catch (error) {
    results.push([name, false, error.message]);
  }
}

let session;
try {
  children.push(spawn(process.execPath, ['examples/basic/dist/server.js'], { env: { ...process.env, PORT: String(sitePort), SITE_ORIGIN: site, PEXIS_ADMIN_PASSWORD: 'safari-pass-password', NODE_ENV: 'development' }, stdio: 'ignore' }));
  children.push(spawn('safaridriver', ['-p', String(driverPort)], { stdio: 'ignore' }));
  await waitFor(site);
  await waitFor(`http://localhost:${driverPort}/status`);
  session = (await wd('POST', '/session', { capabilities: { alwaysMatch: { browserName: 'safari' } } })).sessionId;
  const s = `/session/${session}`;
  const go = (path) => wd('POST', `${s}/url`, { url: `${site}${path}` });
  const find = async (css) => (await wd('POST', `${s}/element`, { using: 'css selector', value: css }))[ELEMENT];
  const run = (script, args = []) => wd('POST', `${s}/execute/sync`, { script, args });
  const click = async (css) => wd('POST', `${s}/element/${await find(css)}/click`, {});
  const type = async (css, text) => wd('POST', `${s}/element/${await find(css)}/value`, { text });
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  const fillBooking = async ({ seating }) => {
    await type('form[px-action="book_table"] input[name="name"]', 'Grace Hopper');
    await type('form[px-action="book_table"] input[name="email"]', 'grace@example.com');
    // Date and time controls take typing in the Mac's own format; set them directly.
    await run(`const f = document.querySelector('form[px-action="book_table"]'); f.date.value = arguments[0]; f.time.value = '19:30'; f.party_size.value = '2';`, [tomorrow]);
    if (seating) await click(`form[px-action="book_table"] input[name="seating"][value="${seating}"]`);
  };

  await check('a person books a table with the form', async () => {
    await go('/');
    await fillBooking({ seating: 'terrace' });
    await click('form[px-action="book_table"] button[type="submit"]');
    return (await eventually(async () => (await run('return document.querySelector("[role=status]")?.textContent ?? ""')).includes('Booked a table for 2'))) || 'no booking message';
  });

  await check('Safari refuses an empty required radio group before sending', async () => {
    await go('/');
    await fillBooking({});
    await click('form[px-action="book_table"] button[type="submit"]');
    await new Promise((r) => setTimeout(r, 500));
    const state = await run('return { path: location.pathname, missing: document.querySelector(\'input[name="seating"]\').validity.valueMissing }');
    return (state.path === '/' && state.missing === true) || `went to ${state.path}`;
  });

  await check('the agent asks in an in-page dialog and books when allowed', async () => {
    await go('/');
    await click('#agent-demo');
    const open = await eventually(() => run('return [...document.querySelectorAll("dialog")].some((d) => d.open && d.textContent.includes("An assistant wants to"))'));
    if (!open) return 'no approval dialog';
    await run('[...document.querySelectorAll("dialog[open] button")].find((b) => b.textContent === "Allow").click()');
    return (await eventually(async () => (await run('return document.getElementById("agent-result").textContent')).includes('Booked a table for 2'))) || 'no booking after Allow';
  });

  await check('the approvals page takes a decision from Safari (Fetch Metadata)', async () => {
    const staged = await fetch(`${site}/pexis/approvals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'book_table', input: { name: 'Ada Lovelace', email: 'ada@example.com', date: tomorrow, time: '19:30', party_size: 2, seating: 'inside' } }),
    });
    const { approval } = await staged.json();
    await wd('POST', `${s}/url`, { url: approval.url });
    await click('button[value="approve"]');
    return (await eventually(async () => (await run('return document.querySelector("[role=status]")?.textContent ?? ""')) === 'Approved and done.')) || 'not approved';
  });

  await check('a dialog opens from its button (invoker commands) and closes with Escape', async () => {
    await go('/menu');
    await click('button[commandfor][command="show-modal"]');
    const opened = await eventually(() => run('return document.querySelector("dialog")?.open === true'));
    if (!opened) return 'did not open';
    await wd('POST', `${s}/actions`, { actions: [{ type: 'key', id: 'keyboard', actions: [{ type: 'keyDown', value: '' }, { type: 'keyUp', value: '' }] }] });
    return (await eventually(() => run('return document.querySelector("dialog")?.open === false'))) || 'did not close';
  });

  await check('an accordion keeps one section open at a time', async () => {
    await go('/menu');
    const count = await run('return document.querySelectorAll("details[name]").length');
    if (count < 2) return 'fewer than two sections';
    await run('document.querySelectorAll("details[name] summary")[0].click(); document.querySelectorAll("details[name] summary")[1].click();');
    const open = await run('return [...document.querySelectorAll("details[name]")].map((d) => d.open)');
    return (open[0] === false && open[1] === true) || JSON.stringify(open);
  });

  await check('the dev toolbar runs the checks and reports 0 errors', async () => {
    await go('/');
    const text = await eventually(() => run('return document.querySelector("pexis-devtools")?.shadowRoot?.querySelector("button.toggle")?.textContent ?? ""'));
    return (typeof text === 'string' && text.includes('0 errors')) || `toolbar said: ${text}`;
  });
} catch (error) {
  results.push(['setting up Safari', false, error.message]);
} finally {
  if (session) await wd('DELETE', `/session/${session}`).catch(() => {});
  for (const child of children) child.kill();
}

for (const [name, ok, detail] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`);
const failed = results.filter(([, ok]) => !ok).length;
console.log(failed ? `\n${failed} of ${results.length} failed in Safari.` : `\nAll ${results.length} passed in Safari.`);
process.exit(failed ? 1 : 0);
