// Repeated groups of fields in real browsers: Add and Remove change the rows
// in the page with JavaScript on, go to the server and back with it off, and
// Enter in a field sends the form, never a row's Remove button.
import { expect, test } from './fixtures.js';
import type { Locator, Page } from '@playwright/test';

function watchForProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

const orderForm = (page: Page) => page.getByRole('form', { name: 'Order ahead for a group' });
const row = (form: Locator, n: number) => form.getByRole('group', { name: `Dish ${n}`, exact: true });

async function fillRow(form: Locator, n: number, dish: string, quantity: string) {
  await row(form, n).getByRole('combobox').selectOption({ label: dish });
  await row(form, n).getByRole('spinbutton', { name: 'How many' }).fill(quantity);
}

test.describe('a list of rows with JavaScript on', () => {
  test('Add and Remove change the rows in the page, keep them numbered, and move focus', async ({ page }) => {
    const problems = watchForProblems(page);
    await page.goto('/menu');
    const form = orderForm(page);
    await form.getByLabel('Name on the booking').fill('Grace Hopper');
    await fillRow(form, 1, 'Roast cod', '2');
    // One row is the fewest, so it cannot be removed yet.
    await expect(row(form, 1).getByRole('button', { name: 'Remove Dish 1' })).toBeHidden();

    await form.getByRole('button', { name: 'Add dish' }).click();
    await expect(row(form, 2)).toBeVisible();
    await expect(row(form, 2).getByRole('combobox')).toBeFocused();
    await expect(page).toHaveURL(/\/menu$/);
    await fillRow(form, 2, 'Plum tart', '3');
    await form.getByRole('button', { name: 'Add dish' }).click();
    await fillRow(form, 3, 'Leek and potato soup', '1');

    // Removing the first row numbers the others again, and focus goes to the
    // row that took its place.
    await row(form, 1).getByRole('button', { name: 'Remove Dish 1' }).click();
    await expect(form.getByRole('group', { name: /^Dish \d$/ })).toHaveCount(2);
    await expect(row(form, 1).getByRole('combobox')).toBeFocused();
    await expect(row(form, 1).getByRole('combobox')).toHaveValue('plum-tart');
    await expect(row(form, 2).getByRole('spinbutton')).toHaveAttribute('name', 'lines.1.quantity');

    await form.getByRole('button', { name: 'Order ahead for a group' }).click();
    // 3 tarts at £8 and 1 soup at £7.
    await expect(page.locator('#preorder .px-result')).toContainText('Ordered 4 dishes ahead for Grace Hopper, £31.00 in all.');
    expect(problems).toEqual([]);
  });

  test('Enter in a row’s field sends the form, not the row’s Remove button', async ({ page }) => {
    await page.goto('/menu');
    const form = orderForm(page);
    await form.getByLabel('Name on the booking').fill('Ada Lovelace');
    await fillRow(form, 1, 'Roast cod', '1');
    await form.getByRole('button', { name: 'Add dish' }).click();
    await fillRow(form, 2, 'Plum tart', '2');
    await row(form, 2).getByRole('spinbutton').press('Enter');
    await expect(page.locator('#preorder .px-result')).toContainText('Ordered 3 dishes ahead for Ada Lovelace, £35.00 in all.');
  });

  test('the browser checks the fields in each row before sending', async ({ page }) => {
    await page.goto('/menu');
    const form = orderForm(page);
    await form.getByLabel('Name on the booking').fill('Ada Lovelace');
    await fillRow(form, 1, 'Roast cod', '1');
    await form.getByRole('button', { name: 'Add dish' }).click();
    await form.getByRole('button', { name: 'Order ahead for a group' }).click();
    // The new row's dish is required, so nothing was sent.
    await expect(page.locator('#preorder .px-result')).toHaveCount(0);
    expect(await row(form, 2).getByRole('combobox').evaluate((s: HTMLSelectElement) => s.validity.valueMissing)).toBe(true);
  });
});

test.describe('a list of rows with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('Add and Remove go to the server and back, keeping what was typed', async ({ page }) => {
    await page.goto('/menu');
    let form = orderForm(page);
    await form.getByLabel('Name on the booking').fill('Grace Hopper');
    await fillRow(form, 1, 'Roast cod', '2');
    await form.getByRole('button', { name: 'Add dish' }).click();
    // The form comes back with a second row, scrolled to the list.
    await expect(page).toHaveURL(/\/actions\/preorder#preorder-lines$/);
    form = orderForm(page);
    await expect(form.getByLabel('Name on the booking')).toHaveValue('Grace Hopper');
    await expect(row(form, 1).getByRole('combobox')).toHaveValue('roast-cod');
    await expect(row(form, 2)).toBeVisible();
    await fillRow(form, 2, 'Plum tart', '1');

    await row(form, 1).getByRole('button', { name: 'Remove Dish 1' }).click();
    form = orderForm(page);
    await expect(form.getByRole('group', { name: /^Dish \d$/ })).toHaveCount(1);
    await expect(row(form, 1).getByRole('combobox')).toHaveValue('plum-tart');

    await form.getByRole('button', { name: 'Order ahead for a group' }).click();
    await expect(page.getByRole('status')).toContainText('Ordered 1 dish ahead for Grace Hopper, £8.00 in all.');
  });

  test('Enter in a row’s field sends the form, not the row’s Remove button', async ({ page }) => {
    await page.goto('/menu');
    let form = orderForm(page);
    await form.getByLabel('Name on the booking').fill('Ada Lovelace');
    await fillRow(form, 1, 'Roast cod', '1');
    await form.getByRole('button', { name: 'Add dish' }).click();
    form = orderForm(page);
    await fillRow(form, 2, 'Plum tart', '1');
    await row(form, 1).getByRole('spinbutton').press('Enter');
    await expect(page.getByRole('status')).toContainText('Ordered 2 dishes ahead for Ada Lovelace, £27.00 in all.');
  });
});
