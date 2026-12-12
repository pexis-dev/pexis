// Browser tests on Chromium, Firefox and WebKit (Safari's engine), against the
// demo as a visitor and an agent would use it. Run with: npm run test:browsers
// (after npm run build). Unit tests stay in Vitest; these check what only a
// real browser can: native form validation, dialogs, invoker commands, Fetch
// Metadata, the Content Security Policy.
import { defineConfig, devices } from '@playwright/test';

const port = 3931;
const origin = `http://localhost:${port}`;

export default defineConfig({
  testDir: 'browser-tests',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  // No retries: a test that passes only sometimes is a bug to fix, not to hide.
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: origin },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    {
      name: 'firefox',
      use: {
        ...devices['Desktop Firefox'],
        // Firefox remembers what earlier tests typed into a field and opens a
        // list of it under the field, outside the page. A click meant for the
        // control under the list only closed it, now and then.
        launchOptions: { firefoxUserPrefs: { 'browser.formfill.enable': false } },
      },
    },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],
  webServer: [
    {
      command: 'node examples/basic/dist/server.js',
      url: origin,
      reuseExistingServer: false,
      env: { PORT: String(port), SITE_ORIGIN: origin, PEXIS_ADMIN_PASSWORD: 'browser-tests-password', NODE_ENV: 'development', PEXIS_TRUSTED_PROXIES: '1' },
    },
    {
      // A site with oauthServer(), for the MCP sign-in consent page.
      command: 'node browser-tests/oauth-app.mjs',
      url: 'http://localhost:3932/.well-known/oauth-authorization-server',
      reuseExistingServer: false,
      env: { PORT: '3932', NODE_ENV: 'development', PEXIS_TRUSTED_PROXIES: '1' },
    },
  ],
});
