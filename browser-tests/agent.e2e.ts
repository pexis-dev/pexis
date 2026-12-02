import { expect, test } from './fixtures.js';

test.describe('an agent using the page', () => {
  test('asks the person in an in-page dialog, and books only when allowed', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Let an agent book a table' }).click();
    const dialog = page.getByRole('dialog', { name: /An assistant wants to: Book a table/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Ada Lovelace');
    await dialog.getByRole('button', { name: 'Allow' }).click();
    await expect(page.locator('#agent-result')).toContainText('Booked a table for 2');
  });

  test('stops when the person cancels', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Let an agent book a table' }).click();
    const dialog = page.getByRole('dialog', { name: /An assistant wants to/ });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(page.locator('#agent-result')).not.toContainText('Booked');
  });

  test('approves a request from an agent outside the browser on the site', async ({ page }) => {
    const request = page.request;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const staged = await request.post('/pexis/approvals', {
      data: { action: 'book_table', input: { name: 'Ada Lovelace', email: 'ada@example.com', date: tomorrow, time: '19:30', party_size: 2, seating: 'inside' } },
    });
    expect(staged.status()).toBe(202);
    const { approval } = (await staged.json()) as { approval: { url: string } };
    await page.goto(approval.url);
    await expect(page.getByRole('heading', { name: 'Approve: Book a table' })).toBeVisible();
    await page.getByRole('button', { name: 'Approve' }).click();
    // The decision is checked with the browser's Fetch Metadata headers, so this proves each engine sends them.
    await expect(page.getByRole('status')).toHaveText('Approved and done.');
  });
});
