// Links that page a region in place, in real browsers: the page keeps its
// scroll position, the address bar and history follow, and Back shows the
// list as it was. With JavaScript off, the link loads its page, and the
// #fragment opens it at the list instead of the top.
import { expect, test } from './fixtures.js';

test.describe('links that page a region in place', () => {
  test('the list changes where it is, with the address, history and focus a link would give', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      // WebKit refuses the demo's hover prefetch over plain HTTP, as on any link.
      if (m.type() === 'error' && !m.text().startsWith('Prefetch request denied')) problems.push(m.text());
    });
    await page.goto('/menu');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const region = page.locator('#earlier');
    const older = region.getByRole('link', { name: 'Older menus' });
    await older.scrollIntoViewIfNeeded();
    const before = await page.evaluate(() => window.scrollY);
    expect(before).toBeGreaterThan(0);
    // Marks this document, which a page load would replace.
    await page.evaluate(() => ((window as Window & { stayed?: boolean }).stayed = true));
    await older.click();
    await expect(region.getByRole('listitem').first()).toHaveText('Peas and mint');
    await expect(page).toHaveURL(/\/menu\?earlier=2#earlier$/);
    expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed)).toBe(true);
    await expect(region).toBeFocused();
    // Not sent back to the top of the page.
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(region).not.toHaveAttribute('aria-busy', 'true');

    await page.goBack();
    await expect(page).toHaveURL(/\/menu$/);
    await expect(region.getByRole('listitem').first()).toHaveText('Spring greens and lamb');
    await page.goForward();
    await expect(region.getByRole('listitem').first()).toHaveText('Peas and mint');
    expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed)).toBe(true);

    // A click meant for a new tab stays the browser's.
    const [popup] = await Promise.all([page.context().waitForEvent('page'), region.getByRole('link', { name: 'Older menus' }).click({ modifiers: [process.platform === 'darwin' ? 'Meta' : 'Control'] })]);
    await popup.close();
    await expect(region.getByRole('listitem').first()).toHaveText('Peas and mint');
    expect(problems).toEqual([]);
  });

  test('a search outside the list updates it in place and keeps what was typed', async ({ page }) => {
    const problems: string[] = [];
    page.on('pageerror', (e) => problems.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Prefetch request denied')) problems.push(m.text());
    });
    await page.goto('/menu');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    await page.evaluate(() => ((window as Window & { stayed?: boolean }).stayed = true));
    const search = page.getByRole('search', { name: 'Earlier menus' });
    await search.getByLabel('Search earlier menus').fill('beef');
    await search.getByRole('button', { name: 'Search' }).click();
    const region = page.locator('#earlier');
    await expect(region.getByRole('listitem')).toHaveText(['Roots and beef']);
    await expect(page).toHaveURL(/\/menu\?q=beef#earlier$/);
    expect(await page.evaluate(() => (window as Window & { stayed?: boolean }).stayed)).toBe(true);
    await expect(search.getByLabel('Search earlier menus')).toHaveValue('beef');
    // The person lands on the list the search changed.
    await expect(region).toBeFocused();
    expect(problems).toEqual([]);
  });

  test.describe('with JavaScript off', () => {
    test.use({ javaScriptEnabled: false });

    test('the link loads its page, opened at the list', async ({ page }) => {
      await page.goto('/menu');
      await page.locator('#earlier').getByRole('link', { name: 'Older menus' }).click();
      await expect(page).toHaveURL(/\/menu\?earlier=2#earlier$/);
      await expect(page.locator('#earlier').getByRole('listitem').first()).toHaveText('Peas and mint');
      await expect(page.locator('#earlier')).toBeInViewport();
      expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    });

    test('the search loads its page, opened at the list', async ({ page }) => {
      await page.goto('/menu');
      const search = page.getByRole('search', { name: 'Earlier menus' });
      await search.getByLabel('Search earlier menus').fill('beef');
      await search.getByRole('button', { name: 'Search' }).click();
      await expect(page).toHaveURL(/\/menu\?q=beef#earlier$/);
      await expect(page.locator('#earlier').getByRole('listitem')).toHaveText(['Roots and beef']);
      await expect(page.getByLabel('Search earlier menus')).toHaveValue('beef');
    });
  });
});
