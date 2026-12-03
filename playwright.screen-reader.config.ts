// Screen-reader tests (PEX-74): real VoiceOver on macOS and real NVDA on
// Windows, driven by Guidepup, against the demo's in-place forms. They record
// what a person hears. Run in CI on GitHub's macOS and Windows runners after
// `npx @guidepup/setup setup --ci`; locally only on a machine set up for it,
// because the screen reader speaks aloud and takes over the keyboard.
//   npm run build && npm run test:screen-readers
import { devices } from '@playwright/test';
import { withGuidepup } from '@guidepup/playwright';

const port = 3933;
const origin = `http://localhost:${port}`;

export default withGuidepup({
  testDir: 'screen-reader-tests',
  testMatch: '**/*.sr.ts',
  // Screen readers are slow and occasionally miss a phrase on a shared runner;
  // one retry, and every failure is still reported.
  retries: process.env.CI ? 1 : 0,
  timeout: 3 * 60 * 1000,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: { baseURL: origin },
  // VoiceOver with Safari's engine on macOS; NVDA with Chromium on Windows.
  projects: process.platform === 'darwin' ? [{ name: 'voiceover-webkit', use: { ...devices['Desktop Safari'] } }] : [{ name: 'nvda-chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'node examples/basic/dist/server.js',
    url: origin,
    reuseExistingServer: false,
    env: { PORT: String(port), SITE_ORIGIN: origin, PEXIS_ADMIN_PASSWORD: 'screen-reader-tests-password', NODE_ENV: 'development' },
  },
});
