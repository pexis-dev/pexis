// Serves the demo app. Run `npm run demo` from the repository root, then open
// http://localhost:3000. The dev toolbar is on unless NODE_ENV=production.

import { withDevToolbar } from '@pexis/admin/dev';
import { serve } from '@pexis/server/node';
import { adminPassword, adminPasswordFromEnv, handler } from './app.ts';

const port = Number(process.env.PORT ?? 3000);
serve(withDevToolbar(handler), { port });
console.log(`Pexis demo running at http://localhost:${port}`);
console.log(`Admin: http://localhost:${port}/pexis/admin (any user name)`);
if (!adminPasswordFromEnv) {
  console.log(`Admin password for this run: ${adminPassword}  (set PEXIS_ADMIN_PASSWORD to choose one)`);
}
