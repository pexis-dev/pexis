// MCP sign-in consent in real browsers. The consent page's CSP allows its form
// to go only to this site and to the one app that asked, and browsers apply
// form-action to the redirect after the post, so this checks that Allow and
// Deny really reach the app in Chromium, Firefox and WebKit.
import { expect, test } from './fixtures.js';

const SITE = 'http://localhost:3932';
const CALLBACK = 'http://127.0.0.1:4556/callback';
const CLIENT = 'https://client.example.com/oauth/meta.json';

async function authorizeUrl(): Promise<string> {
  const verifier = 'v'.repeat(50);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: CALLBACK,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state: 'from-the-app',
    scope: 'actions:read',
    resource: `${SITE}/pexis/mcp`,
  });
  return `${SITE}/oauth/authorize?${q}`;
}

test.describe('MCP sign-in consent', () => {
  test('Allow sends the code back to the app, past the page’s own CSP', async ({ page }) => {
    await page.goto(await authorizeUrl());
    await expect(page.getByRole('heading', { level: 1, name: 'Allow an app to act for you?' })).toBeVisible();
    await expect(page.getByText('client.example.com', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Allow' }).click();
    await expect(page.getByRole('heading', { name: 'Back in the app' })).toBeVisible();
    const back = new URL(page.url());
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get('code')).toMatch(/^[\w-]{43}$/);
    expect(back.searchParams.get('state')).toBe('from-the-app');
    expect(back.searchParams.get('iss')).toBe(SITE);
  });

  test('Deny tells the app, and gives it no code', async ({ page }) => {
    await page.goto(await authorizeUrl());
    await page.getByRole('button', { name: 'Deny' }).click();
    await expect(page.getByRole('heading', { name: 'Back in the app' })).toBeVisible();
    const back = new URL(page.url());
    expect(back.searchParams.get('error')).toBe('access_denied');
    expect(back.searchParams.get('code')).toBeNull();
  });

  test('the consent page works from the keyboard', async ({ page, browserName }) => {
    await page.goto(await authorizeUrl());
    const allow = page.getByRole('button', { name: 'Allow' });
    // Tab until Allow has focus, then press Enter. Safari moves to buttons
    // with Option-Tab, as people using the keyboard there have it set up.
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    for (let i = 0; i < 20 && !(await allow.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press(tab);
    await expect(allow).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Back in the app' })).toBeVisible();
  });

  test('another site cannot frame the consent page', async ({ page }) => {
    const url = await authorizeUrl();
    // Sign in and reach the consent page once, so a frame would show it.
    await page.goto(url);
    await expect(page.getByRole('button', { name: 'Allow' })).toBeVisible();
    const consent = page.waitForResponse((r) => r.url().includes('/oauth/authorize?request='));
    await page.goto(`http://127.0.0.1:4556/frame?src=${encodeURIComponent(url)}`);
    // The page was sent, with frame-ancestors 'none'...
    expect((await consent).headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    await page.waitForTimeout(500);
    // ...and the browser refused to show it: no frame of the consent page has an Allow button.
    const frame = page.frames().find((f) => f !== page.mainFrame());
    const shown = frame ? await Promise.race([frame.locator('button[value="allow"]').count().catch(() => 0), new Promise<number>((r) => setTimeout(() => r(0), 3000))]) : 0;
    expect(shown).toBe(0);
  });
});
