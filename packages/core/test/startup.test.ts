// What an app loads before its first answer. On a serverless host every new
// copy of the app pays for it, so a large dependency only some pages need is
// imported where it is used, not at the top of a module.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const packages = new URL('../../', import.meta.url);

it('importing the packages an app uses loads no third-party code', { timeout: 60_000 }, () => {
  const names = readdirSync(packages)
    .map((dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, packages), 'utf8')) as { name: string; exports?: Record<string, unknown> })
    // The command-line tool needs its bundler, and is not part of an app.
    .filter((p) => p.name !== '@pexis/cli' && p.exports?.['.'])
    .map((p) => p.name);
  expect(names).toContain('@pexis/admin');
  const script = `
    import { registerHooks } from 'node:module';
    const loaded = [];
    registerHooks({ load(url, context, next) { loaded.push(url); return next(url, context); } });
    for (const name of ${JSON.stringify(names)}) await import(name);
    console.log(JSON.stringify(loaded.filter((url) => url.startsWith('file:') && url.includes('/node_modules/') && !url.includes('/node_modules/@pexis/'))));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  expect(JSON.parse(out)).toEqual([]);
});
