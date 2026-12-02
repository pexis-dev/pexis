// Runs the demo for development, from the repository root: npm run dev.
//
// TypeScript rebuilds every package and the demo on each save, Node restarts
// the server when the built files change, and the dev toolbar reloads every
// open page once the new server is up. Apps made with `pexis new` get the same
// from `npx pexis dev`; this is the demo's version, because the demo is built
// with tsc alongside the packages.

import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const tsc = 'node_modules/.bin/tsc';
// One admin password for the whole session, so a restart does not sign you out.
const password = process.env.PEXIS_ADMIN_PASSWORD ?? randomUUID();

if (spawnSync(tsc, ['-b'], { stdio: 'inherit' }).status !== 0) process.exit(1);

const children = [
  spawn(tsc, ['-b', '-w', '--preserveWatchOutput'], { stdio: 'inherit' }),
  spawn(process.execPath, ['--watch', '--watch-preserve-output', 'examples/basic/dist/server.js'], {
    stdio: 'inherit',
    env: { ...process.env, PEXIS_ADMIN_PASSWORD: password, NODE_ENV: process.env.NODE_ENV ?? 'development' },
  }),
];
if (!process.env.PEXIS_ADMIN_PASSWORD) console.log(`Admin password for this session: ${password}`);

const stop = () => {
  for (const child of children) child.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', (code) => code && stop());
