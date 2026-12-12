// In-place updates in real browsers: the script loads under the page's CSP,
// sends the form with fetch, swaps the server's fragment into the region and
// moves focus. With JavaScript off, the same form loads the full result page.
import { expect, test } from './fixtures.js';
import type { Page } from '@playwright/test';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

function watchForProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text());
  });
  page.on('pageerror', (e) => problems.push(e.message));
  return problems;
}

async function fillBooking(page: Page) {
  const form = page.getByRole('form', { name: 'Book a table' });
  await form.getByLabel('Your name').fill('Grace Hopper');
  await form.getByLabel('Email', { exact: true }).fill('grace@example.com');
  await form.getByLabel('Date').fill(tomorrow);
  await form.getByLabel('Time').fill('19:30');
  await form.getByLabel('Number of guests').fill('2');
  await form.getByLabel('Terrace').check();
  return form;
}

test.describe('forms that update in place', () => {
  test('a booking replaces its part of the page, and focus moves to the result', async ({ page }) => {
    const problems = watchForProblems(page);
    await page.goto('/');
    // Wait for the module script, which a person would not notice.
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const form = await fillBooking(page);
    await form.getByRole('button', { name: 'Book a table' }).click();
    const region = page.locator('#booking');
    // The message has no role: focus carries it, which NVDA and VoiceOver both read (PEX-74).
    const status = region.locator('.px-result');
    await expect(status).toContainText('Booked a table for 2');
    await expect(status).toBeFocused();
    // Still the home page: nothing else on it was reloaded.
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'What guests say' })).toBeVisible();
    // The region came back as the page now renders it: the new booking is in
    // the list, and the form is back as it was sent (PEX-76).
    await expect(region.getByRole('listitem').filter({ hasText: `2 guests on ${tomorrow}` }).first()).toBeVisible();
    await expect(region.getByRole('form', { name: 'Book a table' }).getByLabel('Your name')).toHaveValue('Grace Hopper');
    await expect(region).not.toHaveAttribute('aria-busy', 'true');
    expect(problems).toEqual([]);
  });

  test('a booking also updates the count in the header, from the same reply', async ({ page }) => {
    const problems = watchForProblems(page);
    await page.goto('/');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const count = page.locator('header #booked');
    // Compare with the count this reply carries, not with the count before:
    // other tests book and cancel on the same server, so the total can be
    // back where it started by the time the reply is rendered.
    // A marker in the header shows it was replaced, even when the total is unchanged.
    await count.evaluate((element) => {
      element.textContent = 'not updated';
    });
    const reply = page.waitForResponse((r) => r.url().endsWith('/actions/book_table'));
    const form = await fillBooking(page);
    await form.getByRole('button', { name: 'Book a table' }).click();
    const response = await reply;
    expect(response.headers()['px-also']).toBe('booked');
    const sent = /<template px-region="booked">([^<]*)<\/template>/.exec(await response.text())?.[1]?.trim();
    expect(sent).toMatch(/^\d+ tables? booked$/);
    await expect(page.locator('#booking .px-result')).toBeFocused();
    await expect(count).toHaveText(sent!);
    expect(await page.locator('template').count()).toBe(0);
    expect(problems).toEqual([]);
  });

  test('the server’s errors appear on the fields, and focus moves to the first one', async ({ page }) => {
    await page.goto('/');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const form = page.getByRole('form', { name: 'Book a table' });
    // Past the browser's own checks, so the server decides.
    await form.evaluate((f: HTMLFormElement) => (f.noValidate = true));
    await form.getByLabel('Your name').fill('Grace Hopper');
    await form.getByRole('button', { name: 'Book a table' }).click();
    const region = page.locator('#booking');
    await expect(region.locator('.px-result')).toHaveText('Some values need fixing.');
    const email = region.getByLabel('Email', { exact: true });
    await expect(email).toBeFocused();
    await expect(email).toHaveAttribute('aria-invalid', 'true');
    // What a screen reader is given from the focus move alone: the label, that
    // the field is invalid, and the error itself as its description (PEX-74).
    await expect(email).toHaveAccessibleName('Email');
    const errorIds = ((await email.getAttribute('aria-describedby')) ?? '').split(/\s+/).filter(Boolean);
    const errors = await Promise.all(errorIds.map((id) => page.locator(`[id="${id}"]`).innerText()));
    const error = errors.find((text) => text.trim()) ?? '';
    expect(error.trim()).not.toBe('');
    await expect(email).toHaveAccessibleDescription(new RegExp(error.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    await expect(region.getByLabel('Your name')).toHaveValue('Grace Hopper');
    await expect(page).toHaveURL(/\/$/);
  });

  test('a search keeps its words and shows the matches, from the keyboard', async ({ page }) => {
    await page.goto('/menu');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const search = page.getByRole('form', { name: 'Search the menu' }).getByRole('textbox');
    await search.fill('cod');
    await search.press('Enter');
    const region = page.locator('#dish-search');
    await expect(region.locator('.px-result')).toContainText('Roast cod');
    await expect(region.locator('.px-result')).toBeFocused();
    await expect(region.getByRole('textbox')).toHaveValue('cod');
    await expect(page).toHaveURL(/\/menu$/);
  });
});

test.describe('irreversible actions ask first (PEX-84)', () => {
  test('canceling a booking needs a second, explicit step, and Enter cannot skip it', async ({ page }) => {
    const problems = watchForProblems(page);
    await page.goto('/');
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const booking = await fillBooking(page);
    await booking.getByRole('button', { name: 'Book a table' }).click();
    const region = page.locator('#booking');
    const reference = /reference is (AST-\d{4})/.exec(await region.locator('.px-result').innerText())![1]!;

    const cancel = region.getByRole('form', { name: 'Cancel a booking' });
    await cancel.getByLabel('Booking reference').fill(reference);
    await cancel.getByLabel('Email used for the booking').fill('grace@example.com');
    // Enter in a field: the form's default button is disabled, so nothing is sent.
    await cancel.getByLabel('Email used for the booking').press('Enter');
    await page.waitForTimeout(300);
    await expect(region.locator('li').filter({ hasText: reference })).toHaveCount(1);
    // The visible control only opens the confirmation.
    const confirm = cancel.getByRole('button', { name: 'Yes, cancel a booking' });
    await expect(confirm).toBeHidden();
    await cancel.locator('summary').click();
    await expect(confirm).toBeVisible();
    await expect(confirm).toHaveAccessibleDescription(/cannot be undone/);
    await confirm.click();
    await expect(region.locator('.px-result')).toHaveText(`Booking ${reference} is canceled.`);
    await expect(region.locator('li').filter({ hasText: reference })).toHaveCount(0);
    expect(problems).toEqual([]);
  });
});

test('a booking made after a cancel gets a reference of its own', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  const region = page.locator('#booking');
  const result = region.locator('.px-result');
  const shown = async (): Promise<string | undefined> => /reference is (AST-\d{4})/.exec((await result.allInnerTexts()).join(' '))?.[1];
  let last: string | undefined;
  // Waits for this booking's own message, not the one before it.
  const book = async (): Promise<string> => {
    await (await fillBooking(page)).getByRole('button', { name: 'Book a table' }).click();
    await expect.poll(shown).not.toBe(last);
    last = (await shown())!;
    return last;
  };
  const first = await book();
  await book();
  const cancel = region.getByRole('form', { name: 'Cancel a booking' });
  await cancel.getByLabel('Booking reference').fill(first);
  await cancel.getByLabel('Email used for the booking').fill('grace@example.com');
  await cancel.locator('summary').click();
  await cancel.getByRole('button', { name: 'Yes, cancel a booking' }).click();
  await expect(result).toHaveText(`Booking ${first} is canceled.`);
  last = undefined;
  await book();
  const references = (await region.locator('li').allInnerTexts()).map((text) => text.split(':')[0]);
  expect(new Set(references).size).toBe(references.length);
});

test.describe('forms that update in place, with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('the same form loads the full result page', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#booking form[px-target="booking"]')).toHaveCount(2);
    const form = await fillBooking(page);
    await form.getByRole('button', { name: 'Book a table' }).click();
    await expect(page).toHaveURL(/\/actions\/book_table$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Book a table' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('Booked a table for 2');
  });
});

test('a toggle flips in place and shows the new setting', async ({ page }) => {
  await page.goto('/menu');
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  const region = page.locator('#menu-email');
  await region.getByLabel('Email', { exact: true }).fill('grace@example.com');
  await region.getByLabel('Send me the menu every Monday').check();
  await region.getByRole('button', { name: 'Weekly menu email' }).click();
  await expect(region.locator('.px-result')).toHaveText('The weekly menu email is on.');
  await expect(region.getByLabel('Send me the menu every Monday')).toBeChecked();
  await region.getByLabel('Send me the menu every Monday').uncheck();
  await region.getByRole('button', { name: 'Weekly menu email' }).click();
  await expect(region.locator('.px-result')).toHaveText('The weekly menu email is off.');
  await expect(region.getByLabel('Send me the menu every Monday')).not.toBeChecked();
  await expect(page).toHaveURL(/\/menu$/);
});

// A list empty at load: the page has no rules for its rows' class until the
// first row arrives. The reply brings them, and the script adds them to the
// head with the page's nonce, so the CSP allows them.
test('the first row of a list that was empty arrives styled', async ({ page }) => {
  const problems = watchForProblems(page);
  const board = `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  await page.goto(`http://localhost:3932/first-row?board=${board}`);
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
  await page.getByLabel('Row title').fill('Maple Street');
  await page.getByRole('button', { name: 'Add a row' }).click();
  const row = page.locator('#rows li', { hasText: 'Maple Street' });
  await expect(row).toBeVisible();
  await expect(row).toHaveCSS('color', 'rgb(102, 51, 153)');
  await expect(row).toHaveCSS('border-left-width', '4px');
  // A second row brings no second copy of the rules.
  await page.getByLabel('Row title').fill('Oak Avenue');
  await page.getByRole('button', { name: 'Add a row' }).click();
  await expect(page.locator('#rows li', { hasText: 'Oak Avenue' })).toHaveCSS('color', 'rgb(102, 51, 153)');
  expect(await page.locator('head style[px-sheets]').count()).toBe(1);
  expect(await page.locator('#rows style').count()).toBe(0);
  expect(problems).toEqual([]);
});
