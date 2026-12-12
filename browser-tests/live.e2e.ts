// Live regions in real browsers: the script loads under the page's CSP,
// fetches the region again and swaps it in.
import { expect, test } from './fixtures.js';

test('a live region updates from the server', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  await page.goto('http://localhost:3932/live');
  const region = page.getByRole('status', { name: 'Counter' });
  await expect(region).toHaveText(/Updates: \d+/);
  const first = Number((await region.textContent())!.match(/\d+/)![0]);
  await expect(async () => {
    const now = Number((await region.textContent())!.match(/\d+/)![0]);
    expect(now).toBeGreaterThan(first);
  }).toPass({ timeout: 12_000 });
  expect(problems).toEqual([]);
});

test('a live region keeps updating after an in-place update replaces it (PEX-81)', async ({ page }) => {
  await page.goto('http://localhost:3932/live-in-place');
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  await page.getByRole('button', { name: 'Touch' }).click();
  await expect(page.locator('#box .px-result')).toHaveText('Touched.');
  const region = page.getByRole('status', { name: 'Counter' });
  const first = Number((await region.textContent())!.match(/\d+/)![0]);
  await expect(async () => {
    const now = Number((await region.textContent())!.match(/\d+/)![0]);
    expect(now).toBeGreaterThan(first);
  }).toPass({ timeout: 12_000 });
});

// A live region empty at load: its first update uses a class the page has no
// rules for, and brings them, allowed by the page's CSP through its nonce.
test('a live region that was empty shows its first update styled', async ({ page }) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  const board = `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto(`http://localhost:3932/first-live?board=${board}`);
  const news = page.getByRole('status', { name: 'News' }).locator('p');
  await expect(news).toHaveText(/News \d+/, { timeout: 12_000 });
  await expect(news).toHaveCSS('color', 'rgb(102, 51, 153)');
  expect(await page.locator('head style[px-sheets]').count()).toBe(1);
  expect(problems).toEqual([]);
});

// An open <details> is the person's, not the server's: a refresh that changed
// nothing leaves the region alone, and one that did keeps menus open and focus.
test('a live region keeps menus the person opened, and focus', async ({ page }) => {
  const board = `m${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto(`http://localhost:3932/live-menus?board=${board}`);
  const region = page.getByRole('status', { name: 'Menus' });
  await region.getByText('Filters').click();
  await region.getByText('Sort').click();
  await region.getByRole('button', { name: 'Apply' }).focus();
  await page.evaluate(() => ((document.querySelector('#filters') as HTMLElement & { mark?: boolean }).mark = true));
  // The first update brings the same content: nothing is swapped.
  await page.waitForResponse((r) => r.url().includes('/pexis/live/menus'), { timeout: 12_000 });
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (document.querySelector('#filters') as HTMLElement & { mark?: boolean }).mark)).toBe(true);
  // The next brings new content: new elements, the same menus open, the same control focused.
  await expect(region.getByText('Version 2')).toBeVisible({ timeout: 12_000 });
  expect(await page.evaluate(() => (document.querySelector('#filters') as HTMLElement & { mark?: boolean }).mark)).toBeUndefined();
  await expect(region.locator('#filters')).toHaveAttribute('open', '');
  await expect(region.locator('details').nth(1)).toHaveAttribute('open', '');
  await expect(region.getByRole('button', { name: 'Apply' })).toBeFocused();
});

// Push (PEX-94): a change reaches an open page over the stream within a
// second or two. The region polls once an hour, so only the stream can explain it.
test('a pushed live region updates as soon as the server says it changed', async ({ page, context }) => {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  const board = `push-${test.info().project.name}-${Date.now()}`;
  const streamOpen = page.waitForResponse((r) => r.url().includes('/pexis/live-events') && r.status() === 200);
  await page.goto(`http://localhost:3932/board?board=${board}`);
  const region = page.getByRole('status', { name: 'Posts' });
  await expect(region).toHaveText('Posts: 0');
  await streamOpen;
  const other = await context.newPage();
  await other.goto(`http://localhost:3932/board?board=${board}`);
  await other.getByRole('button', { name: 'Post' }).click();
  await expect(region).toHaveText('Posts: 1', { timeout: 2_000 });
  expect(problems).toEqual([]);
});

// Where the stream cannot be had, the page polls instead.
test('a pushed live region falls back to polling when the stream fails', async ({ page, context }) => {
  const board = `fallback-${test.info().project.name}-${Date.now()}`;
  await page.route('**/pexis/live-events**', (route) => route.abort());
  await page.goto(`http://localhost:3932/board?board=${board}&fallback`);
  const region = page.getByRole('status', { name: 'Posts' });
  await expect(region).toHaveText('Posts: 0');
  const other = await context.newPage();
  await other.goto(`http://localhost:3932/board?board=${board}&fallback`);
  await other.getByRole('button', { name: 'Post' }).click();
  await expect(region).toHaveText('Posts: 1', { timeout: 12_000 });
});
