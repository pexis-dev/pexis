import { devtools } from '@pexis/admin/dev';
import { createApp, defineLayout, globalCss } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
import pages from './pages.gen.js';

const base = globalCss`
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
`;

const layout = defineLayout(({ children }) => <main>{children}</main>);

export default createApp({
  // Your public address. Used for canonical links, the sitemap and the checks.
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  layout,
  styles: [base],
  pages,
  plugins: [
    markdown(),
    openapi(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
    // The dev toolbar: on in pexis dev, off in production builds.
    devtools(),
  ],
});
