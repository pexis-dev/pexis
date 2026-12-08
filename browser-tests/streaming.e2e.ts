// An assistant's answer shown as it is written, in real browsers: the text
// streams into the region as plain text under the page's CSP, then the result
// replaces it. With JavaScript off, the same form gets the whole answer.
import { expect, test } from './fixtures.js';

const board = () => `b${Date.now()}${Math.random().toString(36).slice(2, 6)}`;

test.describe('an answer shown as it is written', () => {
  test('streams the text in place, escaped, then shows the result styled and moves focus', async ({ page }) => {
    const problems: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') problems.push(m.text());
    });
    page.on('pageerror', (e) => problems.push(e.message));
    await page.goto(`http://localhost:3932/assistant?board=${board()}`);
    await page.waitForFunction(() => (document as Document & { pexisInPlace?: boolean }).pexisInPlace === true);
    // Everything the text element showed, as it changed, with the state around it.
    await page.evaluate(() => {
      const seen: { text: string; markup: boolean; trust: string | null; busy: string | null }[] = [];
      (window as Window & { seen?: typeof seen }).seen = seen;
      new MutationObserver(() => {
        const partial = document.querySelector('#chat .px-partial');
        if (partial && partial.textContent !== seen.at(-1)?.text) {
          seen.push({ text: partial.textContent ?? '', markup: partial.children.length > 0, trust: partial.getAttribute('px-trust'), busy: document.getElementById('chat')!.getAttribute('aria-busy') });
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.getByLabel('Your question').fill('Which has the best yield?');
    await page.getByRole('button', { name: 'Ask the assistant' }).click();
    // Then the result, as the page renders it.
    await expect(page.locator('#chat .px-result')).toHaveText('Answered.');
    await expect(page.locator('#chat .px-result')).toBeFocused();
    await expect(page.locator('#chat .px-partial')).toHaveCount(0);
    // The text so far showed while the action was still running: as text, never markup.
    const seen = await page.evaluate(() => (window as Window & { seen?: unknown[] }).seen);
    expect(seen).toEqual(
      expect.arrayContaining([
        { text: 'Maple Street ', markup: false, trust: 'untrusted', busy: 'true' },
        { text: 'Maple Street <b>has</b> the best ', markup: false, trust: 'untrusted', busy: 'true' },
      ]),
    );
    const answer = page.locator('#chat p', { hasText: 'Maple Street <b>has</b> the best yield.' });
    await expect(answer).toHaveCSS('color', 'rgb(0, 100, 0)');
    expect(problems).toEqual([]);
  });
});

test.describe('an answer with JavaScript off', () => {
  test.use({ javaScriptEnabled: false });
  test('the same form gets the whole answer on the result page', async ({ page }) => {
    const id = board();
    await page.goto(`http://localhost:3932/assistant?board=${id}`);
    await page.getByLabel('Your question').fill('Which has the best yield?');
    await page.getByRole('button', { name: 'Ask the assistant' }).click();
    await expect(page.getByText('Answered.')).toBeVisible();
    await page.goto(`http://localhost:3932/assistant?board=${id}`);
    await expect(page.getByText('Maple Street <b>has</b> the best yield.')).toBeVisible();
  });
});
