// Serves the demo app. Run `npm run demo` from the repository root, then open
// http://localhost:3000.

import { serve } from '@pexis/server/node';
import { handler } from './app.ts';

const port = Number(process.env.PORT ?? 3000);
serve(handler, { port });
console.log(`Pexis demo running at http://localhost:${port}`);
