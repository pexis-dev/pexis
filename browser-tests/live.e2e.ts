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
