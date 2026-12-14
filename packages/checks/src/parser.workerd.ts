// What Cloudflare Workers get in place of parser.ts: its parser needs Node.js
// modules Workers do not have.

import type { PageParser } from './parser.js';

export async function openParser(_origin: string): Promise<PageParser> {
  const error = new Error('The checks do not run on Cloudflare Workers. Run npx pexis check where the app is built, such as in CI.');
  error.name = 'ChecksUnavailable';
  throw error;
}
