// The browser checks (@pexis/checks/browser) in each engine: contrast from
// computed styles and pages wider than a phone everywhere, and the Core Web
// Vitals each engine reports.
import { checkInBrowser, measureOverflow, measurePage } from '../packages/checks/dist/browser.js';
import { expect, test } from './fixtures.js';

const POOR = `<!doctype html><html lang="en"><head><title>Poor</title><meta name="viewport" content="width=device-width"></head>
<body style="background:#fff;margin:0">
  <p style="color:#bbb">Faint words</p>
  <p style="color:oklch(0.3 0 0)">Dark words</p>
  <h1 style="color:#888;font-size:32px">Large gray heading</h1>
  <div style="background:#222"><span style="color:#333">Dark on dark</span></div>
  <span style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);color:#eee">Screen reader only</span>
  <button disabled style="color:#ddd">Disabled</button>
  <div id="late"></div>
  <div style="height:600px;background:#eef">Pushed down</div>
  <script>setTimeout(() => { document.getElementById('late').style.height = '400px'; }, 100);</script>
</body></html>`;

test('finds poor contrast, and layout shift where the engine reports it', async ({ page, browserName }) => {
  await page.route('http://localhost:3931/__poor', (route) => route.fulfill({ contentType: 'text/html', body: POOR }));
  const m = await measurePage(page, 'http://localhost:3931/__poor', 600);
  expect(m.contrast.map((c) => c.text).sort()).toEqual(['Dark on dark', 'Faint words']);
  expect(m.contrast.find((c) => c.text === 'Faint words')?.ratio).toBeCloseTo(1.92, 1);
  if (browserName === 'chromium') {
    expect(m.cls).toBeGreaterThan(0.1);
    expect(m.lcp).toBeGreaterThan(0);
  }
});

const WIDE = `<!doctype html><html lang="en"><head><title>Wide</title><meta name="viewport" content="width=device-width"></head>
<body style="margin:0">
  <main>
    <div class="cards" style="display:flex;gap:16px"><div style="flex:0 0 300px">One</div><div style="flex:0 0 300px">Two</div></div>
    <div style="overflow-x:auto"><table style="width:900px"><tr><td>A table that scrolls in its own box</td></tr></table></div>
    <nav style="position:fixed;top:0;left:0;width:800px">Fixed, so never scrolled to</nav>
  </main>
</body></html>`;

const NARROW = WIDE.replace('flex:0 0 300px">One', 'flex:1 1 0">One').replace('flex:0 0 300px">Two', 'flex:1 1 0">Two');

test('finds a page wider than a phone, and names the element past the edge', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route('http://localhost:3931/__wide', (route) => route.fulfill({ contentType: 'text/html', body: WIDE }));
  await page.route('http://localhost:3931/__narrow', (route) => route.fulfill({ contentType: 'text/html', body: NARROW }));
  const wide = await measureOverflow(page, 'http://localhost:3931/__wide');
  expect(wide.viewport).toBeLessThanOrEqual(375);
  expect(wide.width).toBe(616);
  // The card that sticks out of the row, not the table in its scrolling box or the fixed bar.
  expect(wide.farthest).toEqual({ element: 'div.cards > div', past: 616 - wide.viewport });
  const narrow = await measureOverflow(page, 'http://localhost:3931/__narrow');
  expect(narrow.width).toBeLessThanOrEqual(narrow.viewport);
  expect(narrow.farthest).toBeUndefined();
});

test('the demo has no contrast, vitals or reflow warnings', async ({ page, context }) => {
  const phone = await context.newPage();
  await phone.setViewportSize({ width: 375, height: 812 });
  const findings = await checkInBrowser({ page, phone, baseUrl: 'http://localhost:3931', paths: ['/', '/menu', '/menu/leek-soup'], settleMs: 300 });
  expect(findings).toEqual([]);
});
