// Serves the demo. Run `npm run demo` from the repository root, then open
// http://localhost:3000. The dev toolbar is on unless NODE_ENV=production.

import { serve } from '@pexis/node';
import app, { adminPassword, adminPasswordFromEnv } from './app.js';

const port = Number(process.env.PORT ?? 3000);
serve(app, { port });
console.log(`Pexis demo running at http://localhost:${port}`);
console.log(`Admin: http://localhost:${port}/pexis/admin (any user name)`);
if (!adminPasswordFromEnv) {
  console.log(`Admin password for this run: ${adminPassword}  (set PEXIS_ADMIN_PASSWORD to choose one)`);
}
