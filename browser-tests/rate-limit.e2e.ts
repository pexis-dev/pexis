import { expect, test } from './fixtures.js';

const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

test.describe('a form post refused by the rate limit, with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });

  test('comes back as the form, filled in as the person left it', async ({ page, baseURL }) => {
    await page.goto('/');
    // Use up this visitor's allowance of changes (60 a minute) from a script,
    // which the server counts like any other client at this address.
    for (let i = 0; i < 60; i++) {
      await page.request.post('/actions/book_table', { headers: { origin: baseURL!, accept: 'application/json' }, form: { name: '' } });
    }
    const form = page.getByRole('form', { name: 'Book a table' });
    await form.getByLabel('Your name').fill('Grace Hopper');
    await form.getByLabel('Email').fill('grace@example.com');
    await form.getByLabel('Date').fill(tomorrow);
    await form.getByLabel('Time').fill('19:30');
    await form.getByLabel('Number of guests').fill('2');
    await form.getByLabel('Terrace').check();
    await form.getByLabel('Notes').fill('A quiet table, please.');
    const [response] = await Promise.all([page.waitForResponse('**/actions/book_table'), form.getByRole('button', { name: 'Book a table' }).click()]);
    expect(response.status()).toBe(429);
    expect(Number(response.headers()['retry-after'])).toBeGreaterThan(0);
    await expect(page.getByRole('alert')).toContainText(/Too many requests\. Please wait \d+ seconds? and try again\./);
    // The browser sent Fetch Metadata, so the server read the form back: nothing to type again.
    const again = page.getByRole('form', { name: 'Book a table' });
    await expect(again.getByLabel('Your name')).toHaveValue('Grace Hopper');
    await expect(again.getByLabel('Email')).toHaveValue('grace@example.com');
    await expect(again.getByLabel('Number of guests')).toHaveValue('2');
    await expect(again.getByLabel('Terrace')).toBeChecked();
    await expect(again.getByLabel('Notes')).toHaveValue('A quiet table, please.');
    await expect(page.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/');
  });
});
