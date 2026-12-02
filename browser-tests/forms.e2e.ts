import { expect, test } from './fixtures.js';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

test.describe('forms with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('a person books a table with the plain HTML form', async ({ page }) => {
    await page.goto('/');
    const form = page.getByRole('form', { name: 'Book a table' });
    await form.getByLabel('Your name').fill('Grace Hopper');
    await form.getByLabel('Email').fill('grace@example.com');
    await form.getByLabel('Date').fill(tomorrow);
    await form.getByLabel('Time').fill('19:30');
    await form.getByLabel('Number of guests').fill('2');
    await form.getByLabel('Terrace').check();
    await form.getByRole('button', { name: 'Book a table' }).click();
    await expect(page.getByRole('status')).toContainText('Booked a table for 2');
  });

  test('the browser refuses an empty required radio group before sending', async ({ page }) => {
    // happy-dom does not check this, so only a real browser test covers it.
    await page.goto('/');
    const form = page.getByRole('form', { name: 'Book a table' });
    await form.getByLabel('Your name').fill('Grace Hopper');
    await form.getByLabel('Email').fill('grace@example.com');
    await form.getByLabel('Date').fill(tomorrow);
    await form.getByLabel('Time').fill('19:30');
    await form.getByLabel('Number of guests').fill('2');
    await form.getByRole('button', { name: 'Book a table' }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(await form.getByLabel('Inside').evaluate((radio: HTMLInputElement) => radio.validity.valueMissing)).toBe(true);
  });

  test('a search is a GET form that works without JavaScript', async ({ page }) => {
    await page.goto('/menu');
    const form = page.getByRole('form', { name: 'Search the menu' });
    await form.getByRole('textbox').fill('cod');
    await form.getByRole('button', { name: 'Search the menu' }).click();
    await expect(page).toHaveURL(/\/actions\/find_dishes\?words=cod/);
    await expect(page.getByRole('status')).toContainText('Roast cod');
  });
});
