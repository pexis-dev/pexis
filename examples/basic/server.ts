// Serves the demo. Run `npm run demo` from the repository root, then open
// http://localhost:3000. The dev toolbar is on unless NODE_ENV=production.

import { serve } from '@pexis/node';
import app, { adminPassword, adminPasswordFromEnv } from './app.js';

const port = Number(process.env.PORT ?? 3000);
// Behind a proxy, how many hops to trust for the client address (rate limits).
const trustedProxies = Number(process.env.PEXIS_TRUSTED_PROXIES ?? 0);
// The dev toolbar wraps the app outside production only, and is loaded only
// then, so a production install can leave @pexis/devtools out.
const served = process.env.NODE_ENV === 'production' ? app : (await import('@pexis/devtools')).withDevtools(app);
const server = serve(served, { port, trustedProxies });
// Said once the port is really open, so a taken port never looks like success.
server.on('listening', () => {
  console.log(`Pexis demo running at http://localhost:${port}`);
  console.log(`Admin: http://localhost:${port}/pexis/admin (any user name)`);
  if (!adminPasswordFromEnv) {
    console.log(`Admin password for this run: ${adminPassword}  (set PEXIS_ADMIN_PASSWORD to choose one)`);
  }
});
server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EADDRINUSE') throw error;
  console.error(`Port ${port} is already in use. Stop the other server, or run with PORT set to another port.`);
  process.exit(1);
});
