// <Later> on a streamed page (PEX-157): the rest of the page shows at once,
// and the late section moves into place when it arrives.
import { expect, test } from './fixtures.js';

test('shows the fallback first, then moves the section into place', async ({ page }) => {
  await page.goto('http://localhost:3932/later', { waitUntil: 'commit' });
  const status = page.getByRole('region', { name: 'Status' });
  await expect(status).toHaveText('Checking the status…');
  await expect(page.getByText('Your products')).toBeVisible();
  await expect(status).toHaveText('All services are up.');
  await expect(status).not.toHaveAttribute('aria-busy');
  await expect(page.locator('[px-late-for]')).toHaveCount(0);
});

test.describe('with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });
  test('shows the section at the end of the page', async ({ page }) => {
    await page.goto('http://localhost:3932/later');
    await expect(page.getByText('All services are up.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Status' })).toHaveText('Checking the status…');
  });
});
