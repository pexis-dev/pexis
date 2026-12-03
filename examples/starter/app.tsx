import { createApp, globalCss } from '@pexis/core';
import { devtools } from '@pexis/devtools';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
// Every file in pages/ and actions/, found for you. Nothing to add here for a new one.
import { actions, pages } from './pexis.gen.js';
import { site } from './layouts/site.js';

const base = globalCss`
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
`;

export default createApp({
  // Your public address. Used for canonical links, the sitemap and the checks.
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  layout: site,
  styles: [base],
  pages,
  actions,
  plugins: [
    markdown(),
    openapi(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
    // The dev toolbar: on in pexis dev, off in production builds.
    devtools(),
  ],
});
