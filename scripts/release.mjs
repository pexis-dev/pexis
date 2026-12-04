// Release tooling: every package shares one version and ships together.
//
//   node scripts/release.mjs version 0.1.0   set the version everywhere, date the changelog
//   node scripts/release.mjs check           what would break a publish (after npm run build)
//   node scripts/release.mjs check --publish the same, and refuse private packages
//   node scripts/release.mjs order           publish order: dependencies first
//   node scripts/release.mjs public          remove "private": true from every package, once, at launch
//
// It never publishes. Publishing is the release workflow's job
// (.github/workflows/release.yml), from CI, with provenance. See RELEASING.md.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const root = process.cwd();
const packagesDir = join(root, 'packages');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const OURS = (name) => name.startsWith('@pexis/');
const DEP_FIELDS = ['dependencies', 'peerDependencies', 'devDependencies'];

const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, json) => writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);

function packages() {
  return readdirSync(packagesDir)
    .filter((dir) => existsSync(join(packagesDir, dir, 'package.json')))
    .map((dir) => ({ dir, file: join(packagesDir, dir, 'package.json'), json: read(join(packagesDir, dir, 'package.json')) }));
}

/** Dependencies first, so each package is on npm before anything that needs it. */
export function publishOrder(list) {
  const byName = new Map(list.map((p) => [p.json.name, p]));
  const done = new Set();
  const visiting = new Set();
  const order = [];
  const visit = (p) => {
    if (done.has(p.json.name)) return;
    if (visiting.has(p.json.name)) throw new Error(`Packages depend on each other in a circle through ${p.json.name}.`);
    visiting.add(p.json.name);
    for (const field of ['dependencies', 'peerDependencies']) {
      for (const name of Object.keys(p.json[field] ?? {})) if (byName.has(name)) visit(byName.get(name));
    }
    visiting.delete(p.json.name);
    done.add(p.json.name);
    order.push(p);
  };
  for (const p of [...list].sort((a, b) => a.json.name.localeCompare(b.json.name))) visit(p);
  return order;
}

function setVersion(version) {
  if (!SEMVER.test(version)) throw new Error(`"${version}" is not a version like 0.1.0.`);
  const files = [...packages().map((p) => p.file), ...readdirSync(join(root, 'examples')).map((d) => join(root, 'examples', d, 'package.json')).filter(existsSync)];
  for (const file of files) {
    const json = read(file);
    if (json.version !== undefined) json.version = version;
    for (const field of DEP_FIELDS) {
      for (const name of Object.keys(json[field] ?? {})) if (OURS(name)) json[field][name] = version;
    }
    write(file, json);
    // The API reference names the version too, so its currency test still passes after the bump.
    const reference = join(dirname(file), 'api.json');
    if (existsSync(reference)) write(reference, { ...read(reference), version });
  }
  // The changelog: what is under "Unreleased" becomes this release.
  const changelog = join(root, 'CHANGELOG.md');
  const text = readFileSync(changelog, 'utf8');
  const date = new Date().toISOString().slice(0, 10);
  if (text.includes('\n## Unreleased\n')) {
    writeFileSync(changelog, text.replace('\n## Unreleased\n', `\n## Unreleased\n\n## ${version} (${date})\n`));
  }
  console.log(`Set ${files.length} package.json files to ${version} and dated the changelog. Run npm install to update package-lock.json.`);
}

function check({ publish }) {
  const list = packages();
  const problems = [];
  const versions = new Set(list.map((p) => p.json.version));
  if (versions.size !== 1) problems.push(`Packages have different versions: ${[...versions].join(', ')}. Run: node scripts/release.mjs version <x.y.z>`);
  const version = list[0]?.json.version;
  // 0.0.0 marks unreleased work; npm never reuses a version, and 0.0.0 was used to reserve names.
  if (publish && version === '0.0.0') problems.push('0.0.0 is not a release. Set the version with: node scripts/release.mjs version <x.y.z>');
  for (const { dir, json } of list) {
    const where = `packages/${dir}`;
    for (const field of ['name', 'version', 'description', 'license', 'repository', 'files', 'engines', 'publishConfig']) {
      if (json[field] === undefined) problems.push(`${where}: package.json has no "${field}".`);
    }
    // Keywords are how people find a package in npm search; "pexis" ties the family together.
    if (!Array.isArray(json.keywords) || !json.keywords.includes('pexis') || json.keywords.length < 3) {
      problems.push(`${where}: package.json needs "keywords": "pexis" and at least two words saying what the package is for.`);
    }
    // npm's sidebar links the homepage; each package's is its page in the docs.
    const homepage = `https://pexis.dev/docs/packages/${dir}`;
    if (json.homepage !== homepage) problems.push(`${where}: package.json needs "homepage": "${homepage}".`);
    if (publish && json.private) problems.push(`${where}: still "private": true, so npm would refuse it. Remove it when the package is ready to publish.`);
    if (!existsSync(join(packagesDir, dir, 'README.md'))) problems.push(`${where}: no README.md.`);
    // npm packs only what is in the package folder, so each one carries its own license text.
    if (!existsSync(join(packagesDir, dir, 'LICENSE'))) problems.push(`${where}: no LICENSE file.`);
    else if (json.license === 'MIT' && readFileSync(join(packagesDir, dir, 'LICENSE'), 'utf8') !== readFileSync(join(root, 'LICENSE'), 'utf8')) problems.push(`${where}: LICENSE differs from the root LICENSE.`);
    for (const field of DEP_FIELDS) {
      for (const [name, range] of Object.entries(json[field] ?? {})) {
        if (OURS(name) && range !== version) problems.push(`${where}: ${field} names ${name}@${range}, not ${version}; every Pexis package ships at one version.`);
      }
    }
    // Every file the exports and bin point at must exist after the build.
    const targets = [];
    const collect = (value) => (typeof value === 'string' ? targets.push(value) : value && typeof value === 'object' ? Object.values(value).forEach(collect) : undefined);
    collect(json.exports);
    collect(json.bin);
    for (const target of targets) if (!existsSync(join(packagesDir, dir, target))) problems.push(`${where}: ${target} does not exist. Run npm run build first.`);
    // What npm would put in the tarball.
    const packed = spawnSync('npm', ['pack', '--dry-run', '--json'], { cwd: join(packagesDir, dir), encoding: 'utf8' });
    if (packed.status !== 0) {
      problems.push(`${where}: npm pack failed: ${packed.stderr.trim().split('\n').pop()}`);
    } else {
      const files = JSON.parse(packed.stdout)[0].files.map((f) => f.path);
      if (!files.includes('README.md')) problems.push(`${where}: README.md would not be in the package.`);
      if (!files.includes('LICENSE')) problems.push(`${where}: LICENSE would not be in the package.`);
      for (const bad of files.filter((f) => /(^|\/)(\.env|.*\.test\.[jt]sx?|tsconfig\.tsbuildinfo)$/.test(f))) problems.push(`${where}: ${bad} would be published.`);
    }
  }
  const order = publishOrder(list);
  if (problems.length) {
    console.error(problems.map((p) => `- ${p}`).join('\n'));
    console.error(`\n${problems.length} problem${problems.length === 1 ? '' : 's'}.`);
    process.exit(1);
  }
  console.log(`${list.length} packages at ${version} are ready${publish ? ' to publish' : ' (a dry run: private packages allowed)'}.\nPublish order: ${order.map((p) => p.json.name).join(', ')}`);
}

const [command, arg] = process.argv.slice(2);
try {
  if (command === 'version' && arg) setVersion(arg);
  else if (command === 'check') check({ publish: process.argv.includes('--publish') });
  else if (command === 'public') {
    for (const p of packages()) {
      if (!p.json.private) continue;
      delete p.json.private;
      write(p.file, p.json);
    }
    console.log('Every package can now be published. Commit this as the change that makes Pexis public.');
  } else if (command === 'order') console.log(publishOrder(packages()).map((p) => `${p.json.name}\tpackages/${p.dir}`).join('\n'));
  else {
    console.error('Usage: node scripts/release.mjs version <x.y.z> | check [--publish] | order | public');
    process.exit(2);
  }
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
