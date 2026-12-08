import { expect, test } from './fixtures.js';

// A long grid of cards, one in-place form each: the message goes into the card
// that was used and focus moves there, so a screen reader still reads it and
// the person stays where they were instead of jumping to the top of the grid.
test('a button far down a grid of cards keeps the person in place', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto('http://localhost:3932/cards');
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  const card = page.getByRole('article', { name: 'Listing 9' });
  const button = card.getByRole('button', { name: 'Save listing 9' });
  await button.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(1000);
  await button.click();
  const message = card.locator('.px-result');
  await expect(message).toHaveText('Saved listing 9 to your shortlist.');
  await expect(message).toBeFocused();
  await expect(message).toBeInViewport();
  await expect(page.locator('#cards .px-result')).toHaveCount(1);
  // At most the message's own height, not the thousand pixels back to the top.
  const after = await page.evaluate(() => window.scrollY);
  expect(Math.abs(after - before)).toBeLessThan(200);
  // The next Tab goes on from this card's button, not from the top of the grid.
  // (WebKit on macOS moves to buttons with Option+Tab.)
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(card.getByRole('button', { name: 'Save listing 9' })).toBeFocused();
});
