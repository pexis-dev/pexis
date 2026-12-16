// Emailed links with the token in the fragment (PEX-150).
import { expect, test } from './fixtures.js';

test('sends the token from the fragment, and leaves it out of the address and history', async ({ page }) => {
  const posted = page.waitForRequest((r) => r.method() === 'POST' && r.url() === 'http://localhost:3932/actions/verify_email');
  await page.goto('http://localhost:3932/verify#token=good-token');
  const request = await posted;
  expect(request.postData()).toBe('token=good-token');
  await expect(page).toHaveURL('http://localhost:3932/post');
  await expect(page.getByText('Your email is verified.')).toBeVisible();
  await page.goBack();
  expect(page.url()).not.toContain('good-token');
});

test('shows the message when the address has no token', async ({ page }) => {
  await page.goto('http://localhost:3932/verify');
  await expect(page.getByText('Turn on JavaScript and open the link again.')).toBeVisible();
});

test.describe('with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });
  test('shows the message and sends nothing', async ({ page }) => {
    await page.goto('http://localhost:3932/verify#token=good-token');
    await expect(page.getByText('Turn on JavaScript and open the link again.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify email' })).toBeHidden();
  });
});
