#!/usr/bin/env node
// Usage: pexis-check <app-module> [--json]
//
// The app module exports `handler` (a Fetch-style request handler), `paths`
// (the public pages to check) and `origin` (the public origin). Optionally
// `checks` with severity overrides. Exits with status 1 if any check errors.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatReport } from './report.js';
import { checkSite, type FetchHandler } from './runner.js';
import type { Overrides } from './types.js';

interface AppModule {
  handler?: FetchHandler;
  paths?: string[];
  origin?: string;
  checks?: Overrides;
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const target = args.find((a) => !a.startsWith('--'));

if (!target) {
  console.error('Usage: pexis-check <app-module> [--json]');
  process.exit(2);
}

const app = (await import(pathToFileURL(resolve(target)).href)) as AppModule;
if (typeof app.handler !== 'function' || !Array.isArray(app.paths) || typeof app.origin !== 'string') {
  console.error(`${target} must export handler, paths and origin.`);
  process.exit(2);
}

const report = await checkSite({
  handler: app.handler,
  origin: app.origin,
  paths: app.paths,
  ...(app.checks ? { overrides: app.checks } : {}),
});

console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
process.exit(report.errors > 0 ? 1 : 0);
