import { expect, test } from './fixtures.js';

// redirect: true (PEX-126): a plain form goes to the link, whose page shows the
// message once; the same action sent in place stays on the page, with the link
// in the message.
test('a result with redirect: true takes the person to its page, with the message', async ({ page }) => {
  await page.goto('http://localhost:3932/post');
  await page.getByRole('button', { name: 'Post and open it' }).click();
  await expect(page).toHaveURL('http://localhost:3932/browser?id=7');
  await expect(page.locator('.px-notice')).toHaveText('Your browser is ready.');
  await expect(page.locator('.px-notice')).toBeFocused();
  await page.reload();
  await expect(page.locator('.px-notice')).toHaveCount(0);
});

test('the same result sent in place stays on the page, with the link in the message', async ({ page }) => {
  await page.goto('http://localhost:3932/post');
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  await page.locator('#post').getByRole('button', { name: 'Post it for me' }).click();
  const message = page.locator('#post .px-result');
  await expect(message).toHaveText('Your browser is ready. Open your browser');
  await expect(message).toBeFocused();
  await expect(page).toHaveURL('http://localhost:3932/post');
  await message.getByRole('link', { name: 'Open your browser' }).click();
  await expect(page).toHaveURL('http://localhost:3932/browser?id=7');
});
