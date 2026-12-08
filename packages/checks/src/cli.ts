#!/usr/bin/env node
// Usage: pexis-check <app-module> [--json]
//
// The module's default export is a Pexis app (from createApp): its pages,
// origin and check overrides are read from the app itself. A module can
// instead export `handler`, `paths` and `origin`, and optionally `checks`.
// Exits with status 1 if any check errors.

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { formatReport } from './report.js';
import { appHandler, checkSite, pagesOf, type AppPages, type FetchHandler } from './runner.js';
import type { Overrides } from './types.js';

interface AppLike extends AppPages {
  fetch(request: Request, connection?: { clientAddress?: string }): Promise<Response>;
  config: { origin: string; checks?: { overrides?: Overrides } };
  checkRules?: readonly unknown[];
}

interface AppModule {
  default?: unknown;
  handler?: FetchHandler;
  paths?: string[];
  origin?: string;
  checks?: Overrides;
}

function isApp(value: unknown): value is AppLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as AppLike).fetch === 'function' &&
    typeof (value as AppLike).entries === 'function' &&
    typeof (value as AppLike).config?.origin === 'string'
  );
}

const args = process.argv.slice(2);
const json = args.includes('--json');
const target = args.find((a) => !a.startsWith('--'));

if (!target) {
  console.error('Usage: pexis-check <app-module> [--json]');
  process.exit(2);
}

const mod = (await import(pathToFileURL(resolve(target)).href)) as AppModule;
let options: Parameters<typeof checkSite>[0];

if (isApp(mod.default)) {
  const app = mod.default;
  const overrides = app.config.checks?.overrides;
  options = {
    handler: appHandler(app),
    origin: app.config.origin,
    ...(await pagesOf(app)),
    ...(overrides ? { overrides } : {}),
    ...(app.checkRules?.length ? { rules: app.checkRules as never } : {}),
  };
} else if (typeof mod.handler === 'function' && Array.isArray(mod.paths) && typeof mod.origin === 'string') {
  options = { handler: mod.handler, origin: mod.origin, paths: mod.paths, ...(mod.checks ? { overrides: mod.checks } : {}) };
} else {
  console.error(`${target} must default-export an app from createApp(), or export handler, paths and origin.`);
  process.exit(2);
}

const report = await checkSite(options);
console.log(json ? JSON.stringify(report, null, 2) : formatReport(report));
process.exit(report.errors > 0 ? 1 : 0);
