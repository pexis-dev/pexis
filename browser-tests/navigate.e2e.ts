// Pages loaded into the layout (<Region navigate>), in real browsers: a link
// to another page changes only the page's content, with the title, address,
// history, focus and scroll a page load would give, and the header stays the
// same element. With JavaScript off, links load pages as always.
import { expect, test } from './fixtures.js';

test.describe('pages loaded into the layout', () => {
  test('a link changes the page’s content and keeps the header, with the title, history, focus and scroll of a page load', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      // WebKit refuses the demo's hover prefetch over plain HTTP, as on any link.
      if (m.type() === 'error' && !m.text().startsWith('Prefetch request denied')) problems.push(m.text());
    });
    await page.goto('/');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    // Marks this document and its header, which a page load would replace.
    await page.evaluate(() => Object.assign(window, { stayed: true, header: document.querySelector('header') }));
    const nav = page.getByRole('navigation', { name: 'Main' });

    await nav.getByRole('link', { name: 'Menu' }).click();
    await expect(page).toHaveURL(/\/menu$/);
    await expect(page).toHaveTitle('Menu at Aster');
    const heading = page.getByRole('heading', { level: 1, name: 'Menu' });
    await expect(heading).toBeFocused();
    await expect(nav.getByRole('link', { name: 'Menu' })).toHaveAttribute('aria-current', 'page');
    await expect(nav.getByRole('link', { name: 'Aster' })).not.toHaveAttribute('aria-current', 'page');
    expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed && (window as Window & { header?: Element }).header === document.querySelector('header'))).toBe(true);

    // A dish further down: the new page shows from its top, and Back returns
    // to the menu where the person left it.
    const dish = page.locator('#page').getByRole('link', { name: 'Plum tart' });
    // A short window, so the page scrolls, with the dish at its top.
    await page.setViewportSize({ width: 800, height: 400 });
    await dish.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    await dish.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Plum tart' })).toBeFocused();
    await expect(page).toHaveTitle('Plum tart at Aster');
    expect(await page.evaluate(() => window.scrollY)).toBe(0);

    await page.goBack();
    await expect(page).toHaveURL(/\/menu$/);
    await expect(heading).toBeVisible();
    await expect(page).toHaveTitle('Menu at Aster');
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(before);
    await page.goBack();
    await expect(page).toHaveURL(/\/$/);
    await expect(nav.getByRole('link', { name: 'Aster' })).toHaveAttribute('aria-current', 'page');
    await page.goForward();
    await expect(heading).toBeVisible();
    expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed)).toBe(true);
    expect(problems).toEqual([]);
  });

  test.describe('with JavaScript off', () => {
    test.use({ javaScriptEnabled: false });
    test('links load their pages', async ({ page }) => {
      await page.goto('/');
      await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Menu' }).click();
      await expect(page).toHaveURL(/\/menu$/);
      await expect(page).toHaveTitle('Menu at Aster');
      await expect(page.getByRole('heading', { level: 1, name: 'Menu' })).toBeVisible();
    });
  });
});
