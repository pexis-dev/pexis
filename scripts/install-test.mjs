// The install test: packs every package, creates an app outside this
// repository with the packed `pexis new`, installs it from the tarballs only,
// and checks that it type-checks, passes `pexis check`, builds, and serves.
// Inside the monorepo, workspace links hide packaging mistakes (a file left
// out of "files", a dependency not declared); this is how a stranger gets it.
//
// Run from the repository root after `npm run build`: npm run install-test

import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const work = mkdtempSync(join(tmpdir(), 'pexis-install-'));
const packs = join(work, 'packs');
const tools = join(work, 'tools');
const site = join(work, 'site');
mkdirSync(packs);
mkdirSync(tools);

function run(command, args, cwd, label = `${command} ${args.join(' ')}`) {
  console.log(`\n> ${label}`);
  // Its own npm cache, empty at the start, as a stranger's would be: a broken
  // entry in this machine's cache cannot fail the test, and the test cannot
  // add packed tarballs to that cache.
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', env: { ...process.env, NODE_ENV: '', npm_config_cache: join(work, 'npm-cache') } });
  if (result.status !== 0) {
    console.error(`\nInstall test failed at: ${label}`);
    process.exit(1);
  }
}

try {
  run('npm', ['pack', '--workspace', 'packages', '--pack-destination', packs, '--silent'], root, 'npm pack every package');
  const tarballs = readdirSync(packs).map((f) => join(packs, f));
  const quiet = ['--no-audit', '--no-fund', '--silent'];

  run('npm', ['init', '-y', '--silent'], tools);
  run('npm', ['install', ...quiet, ...tarballs], tools, 'install the packed packages');
  run('npx', ['pexis', 'new', site, '--agent', 'none', '--no-install'], tools, 'pexis new');
  // The new app's own dependencies point at the registry; the tarballs stand in until publishing.
  run('npm', ['install', ...quiet, ...tarballs], site, 'install the new app from the tarballs');
  run('npx', ['pexis', 'routes'], site);
  run('npx', ['tsc', '--noEmit', '-p', '.'], site, 'type-check the new app');
  run('npx', ['pexis', 'check'], site);
  run('npx', ['pexis', 'build'], site);

  const port = String(3900 + Math.floor(Math.random() * 90));
  const server = spawn(process.execPath, [join(site, '.pexis', 'build', 'server.js')], { env: { ...process.env, PORT: port, NODE_ENV: 'production' }, stdio: 'inherit' });
  try {
    const base = `http://localhost:${port}`;
    let home;
    for (let i = 0; i < 50 && !home; i++) {
      await new Promise((r) => setTimeout(r, 200));
      home = await fetch(`${base}/`).catch(() => undefined);
    }
    const checks = [
      ['the home page', home?.status === 200 && (await home.text()).includes('<h1>Welcome</h1>')],
      ['the example action as JSON', (await (await fetch(`${base}/actions/say_hello?name=World`, { headers: { accept: 'application/json' } })).json()).message === 'Hello, World!'],
      ['the agent tool list', (await fetch(`${base}/pexis/actions.json`)).status === 200],
      ['the sitemap', (await fetch(`${base}/sitemap.xml`)).status === 200],
    ];
    for (const [what, ok] of checks) console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
  } finally {
    server.kill();
  }
  if (!process.exitCode) console.log('\nInstall test passed.');
} finally {
  rmSync(work, { recursive: true, force: true });
}
