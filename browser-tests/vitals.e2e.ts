// The browser checks (@pexis/checks/browser) in each engine: contrast from
// computed styles everywhere, and the Core Web Vitals each engine reports.
import { checkInBrowser, measurePage } from '../packages/checks/dist/browser.js';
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

test('the demo has no contrast or vitals warnings', async ({ page }) => {
  const findings = await checkInBrowser({ page, baseUrl: 'http://localhost:3931', paths: ['/', '/menu', '/menu/leek-soup'], settleMs: 300 });
  expect(findings).toEqual([]);
});
