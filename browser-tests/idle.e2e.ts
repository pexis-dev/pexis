// The idle warning (PEX-149): a dialog before a session ends for want of a
// visit, "Stay signed in", and a return to the same page after signing in.
import { expect, test } from './fixtures.js';

test('warns before an idle session ends, and staying keeps it', async ({ page }) => {
  await page.goto('http://localhost:3932/test/sign-in-briefly');
  await expect(page).toHaveURL('http://localhost:3932/post');
  const dialog = page.getByRole('dialog', { name: 'Are you still there?' });
  await expect(dialog).toBeVisible({ timeout: 6000 });
  await expect(dialog.getByRole('timer')).toHaveText(/^0:0\d$/);
  await expect(dialog.getByRole('button', { name: 'Stay signed in' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Stay signed in' }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL('http://localhost:3932/post');
});

test('sends the person to sign in when the time runs out, and back to the same page', async ({ page }) => {
  const signIn = page.waitForRequest('http://localhost:3932/auth/sign-in?returnTo=%2Fpost', { timeout: 15000 });
  await page.goto('http://localhost:3932/test/sign-in-briefly');
  await expect(page.getByRole('dialog', { name: 'Are you still there?' })).toBeVisible({ timeout: 6000 });
  await signIn;
  // The stand-in sign-in page signs in a person with a week's limit and returns.
  await expect(page).toHaveURL('http://localhost:3932/post');
  await expect(page.getByRole('dialog', { name: 'Are you still there?' })).toBeHidden();
});

test('no warning for visitors who are not signed in', async ({ page }) => {
  await page.goto('http://localhost:3932/post');
  await expect(page.locator('#px-idle')).toHaveCount(0);
});
