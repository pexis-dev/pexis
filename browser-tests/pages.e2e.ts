import { expect, test } from './fixtures.js';

const pages = ['/', '/menu', '/menu/leek-soup'];

test.describe('every page', () => {
  for (const path of pages) {
    test(`${path} loads with no Content Security Policy violations or script errors`, async ({ page }) => {
      const problems: string[] = [];
      await page.addInitScript(() => {
        document.addEventListener('securitypolicyviolation', (event) => {
          (window as unknown as { __violations: string[] }).__violations ??= [];
          (window as unknown as { __violations: string[] }).__violations.push(`${event.violatedDirective} ${event.blockedURI}`);
        });
      });
      page.on('pageerror', (error) => problems.push(error.message));
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      const violations = await page.evaluate(() => (window as unknown as { __violations?: string[] }).__violations ?? []);
      expect([...problems, ...violations]).toEqual([]);
    });
  }

  test('the dev toolbar runs the checks and reports the page clean', async ({ page }) => {
    await page.goto('/');
    const toggle = page.locator('pexis-devtools').getByRole('button', { name: /Pexis:/ });
    await expect(toggle).toContainText('0 errors');
    await toggle.click();
    await expect(page.locator('pexis-devtools').getByRole('region', { name: 'Pexis dev toolbar' })).toBeVisible();
  });
});
