import { expect, test } from './fixtures.js';

for (const javaScriptEnabled of [true, false]) {
  test.describe(`components with JavaScript ${javaScriptEnabled ? 'on' : 'off'}`, () => {
    test.use({ javaScriptEnabled });

    test('a dialog opens from its button and closes with Escape', async ({ page }) => {
      await page.goto('/menu');
      await page.getByRole('button', { name: 'Allergens' }).click();
      const dialog = page.getByRole('dialog', { name: 'Allergen information' });
      await expect(dialog).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();
    });

    test('an accordion keeps one section open at a time', async ({ page }) => {
      await page.goto('/menu');
      const sections = page.locator('details[name]');
      await expect(sections).not.toHaveCount(0);
      const count = await sections.count();
      test.skip(count < 2, 'needs two sections');
      await sections.nth(0).locator('summary').click();
      await sections.nth(1).locator('summary').click();
      await expect(sections.nth(0)).not.toHaveAttribute('open', '');
      await expect(sections.nth(1)).toHaveAttribute('open', '');
    });
  });
}
