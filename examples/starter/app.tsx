import { createApp, defineLayout, globalCss } from 'pexis';
import { devtools, markdown, openapi, siteFiles } from 'pexis/plugins';
// Every file in pages/ and actions/, found for you. Nothing to add here for a new one.
import { actions, pages } from './pexis.gen.js';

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
  actions,
  plugins: [
    markdown(),
    openapi(),
    siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } }),
    // The dev toolbar: on in pexis dev, off in production builds.
    devtools(),
  ],
});
