import { createApp, defineLayout, globalCss } from '@pexis/core';
import { markdown } from '@pexis/markdown';
import { siteFiles } from '@pexis/site-files';
import { live } from '@pexis/client/live';
import { cloudflare } from '@pexis/cloudflare';
import { data, type Database } from '@pexis/data';
import { mcp } from '@pexis/mcp';
import { clock } from './components/clock.js';
import { migrations } from './lib/notes.js';
import { actions, pages } from './pexis.gen.js';

const base = globalCss`
  body { font: 16px/1.5 system-ui, sans-serif; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem 1.25rem 3rem; }
`;

const layout = defineLayout(({ children }) => <main>{children}</main>);

/** The trial site, the same on every host. db is null where the host has none. */
export function trialSite(db: Database | null, origin: string) {
  return createApp({
    origin,
    layout,
    styles: [base],
    pages,
    actions,
    plugins: [
      // Reads Worker bindings on Cloudflare; does nothing elsewhere.
      cloudflare(),
      ...(db ? [data({ db, migrations })] : []),
      live([clock]),
      markdown(),
      siteFiles({ contentSignals: { search: false, aiInput: false, aiTrain: false } }),
      mcp({ name: 'Pexis deploy trial' }),
    ],
  });
}
