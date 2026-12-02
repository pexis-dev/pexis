// The annotation style: pages and actions declared on classes in controllers/.
// It compiles to exactly the same definitions as the function style.
import { createApp } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { openapi } from '@pexis/openapi';
import { siteFiles } from '@pexis/site-files';
// Every class in controllers/, found for you. Nothing to add here for a new one.
import { actions, pages } from './pexis.gen.js';

export default createApp({
  origin: process.env.SITE_ORIGIN ?? 'http://localhost:3000',
  pages,
  actions,
  plugins: [markdown(), openapi(), siteFiles({ contentSignals: { search: true, aiInput: true, aiTrain: false } })],
});
