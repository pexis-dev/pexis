import { expect, test } from './fixtures.js';

// redirect: true from an in-place form (PEX-126): the in-place script's fetch
// follows the 303 and then loads the page, which must show the message once.
test('a result with redirect: true takes the person to its page, with the message', async ({ page }) => {
  await page.goto('http://localhost:3932/post');
  await page.getByRole('button', { name: 'Post it for me' }).click();
  await expect(page).toHaveURL('http://localhost:3932/browser?id=7');
  await expect(page.locator('.px-notice')).toHaveText('Your browser is ready.');
  await expect(page.locator('.px-notice')).toBeFocused();
  await page.reload();
  await expect(page.locator('.px-notice')).toHaveCount(0);
});
