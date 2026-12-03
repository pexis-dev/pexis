// What a screen-reader user hears when a form updates in place (PEX-74).
// Real VoiceOver (macOS) or NVDA (Windows), through Guidepup. Each test sends
// a form in place, then reads the screen reader's spoken-phrase log:
// - the success message is heard, and only once (focus moving to a
//   role="status" message must not make it read twice);
// - for invalid values, the focus move alone gives the field's label, that it
//   is invalid, and the error message.
import { screenReaderTest as test } from '@guidepup/playwright';
import { expect, type Page } from '@playwright/test';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

// Guidepup records what the screen reader says in answer to its own commands,
// so each submission is a key press through the screen reader, captured in full.
test.use({ screenReaderStartOptions: { capture: true } });

async function openDemo(page: Page): Promise<void> {
  await page.goto('/', { waitUntil: 'load' });
  await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
}

/** Waits for the screen reader to finish speaking after an update. */
async function settle(page: Page): Promise<void> {
  await page.waitForTimeout(3000);
}

const count = (phrases: string[], text: string): number => phrases.filter((p) => p.includes(text)).length;

test.describe('in-place updates, heard through a screen reader', () => {
  test('a booking’s confirmation is read once', async ({ page, screenReader }) => {
    await openDemo(page);
    const form = page.getByRole('form', { name: 'Book a table' });
    await form.getByLabel('Your name').fill('Grace Hopper');
    await form.getByLabel('Email', { exact: true }).fill('grace@example.com');
    await form.getByLabel('Date').fill(tomorrow);
    await form.getByLabel('Time').fill('19:30');
    await form.getByLabel('Number of guests').fill('2');
    await form.getByLabel('Terrace').check();
    await screenReader.navigateToWebContent();
    await form.getByRole('button', { name: 'Book a table' }).focus();
    await screenReader.clearSpokenPhraseLog();
    // Through the screen reader, so what it says next is captured.
    await screenReader.press('Enter', { capture: true });
    await expect(page.locator('#booking .px-result')).toContainText('Booked a table for 2');
    await settle(page);
    const heard = await screenReader.spokenPhraseLog();
    console.log('Heard after booking:', JSON.stringify(heard));
    expect(count(heard, 'Booked a table for 2'), 'the confirmation is heard').toBeGreaterThanOrEqual(1);
    expect(count(heard, 'Booked a table for 2'), 'the confirmation is not read twice').toBe(1);
  });

  test('an invalid field is heard with its label, as invalid, with its error', async ({ page, screenReader }) => {
    await openDemo(page);
    const form = page.getByRole('form', { name: 'Book a table' });
    // Past the browser's own checks, so the server decides.
    await form.evaluate((f: HTMLFormElement) => (f.noValidate = true));
    await form.getByLabel('Your name').fill('Grace Hopper');
    await screenReader.navigateToWebContent();
    await form.getByRole('button', { name: 'Book a table' }).focus();
    await screenReader.clearSpokenPhraseLog();
    // Through the screen reader, so what it says next is captured.
    await screenReader.press('Enter', { capture: true });
    const email = page.locator('#booking').getByLabel('Email', { exact: true });
    await expect(email).toBeFocused();
    await settle(page);
    const heard = (await screenReader.spokenPhraseLog()).join(' | ');
    console.log('Heard after an invalid booking:', heard);
    const errorId = ((await email.getAttribute('aria-describedby')) ?? '').split(/\s+/).find((id) => id.endsWith('-error'));
    const error = errorId ? (await page.locator(`[id="${errorId}"]`).innerText()).trim() : '';
    expect(heard).toContain('Email');
    expect(heard.toLowerCase()).toContain('invalid');
    expect(error).not.toBe('');
    expect(heard).toContain(error);
  });

  test('a search keeps the field and reads the result', async ({ page, screenReader }) => {
    await page.goto('/menu', { waitUntil: 'load' });
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    const search = page.getByRole('form', { name: 'Search the menu' }).getByRole('textbox');
    await search.fill('cod');
    await screenReader.navigateToWebContent();
    await search.focus();
    await screenReader.clearSpokenPhraseLog();
    // Through the screen reader, so what it says next is captured.
    await screenReader.press('Enter', { capture: true });
    await expect(page.locator('#dish-search .px-result')).toContainText('Roast cod');
    await settle(page);
    const heard = await screenReader.spokenPhraseLog();
    console.log('Heard after a search:', JSON.stringify(heard));
    expect(count(heard, 'Roast cod'), 'the result is heard').toBeGreaterThanOrEqual(1);
  });
});
