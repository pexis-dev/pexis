// `pexis ci`: each platform's workflow runs the same checks, an app inside a
// larger repository is handled, and running it again replaces only Pexis's
// steps; a file someone else wrote is replaced only when the person agrees.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ACTIONS, BEGIN, CI_PLATFORMS, ciFiles, END, existingCi, merge, readCiProject, writeCi, type CiPlatform, type CiProject } from '../src/ci.js';

const project = (over: Partial<CiProject> = {}): CiProject => ({ manager: 'npm', lockfile: 'package-lock.json', dir: '.', branch: 'main', typescript: true, tests: true, ...over });
const platforms = Object.keys(CI_PLATFORMS) as CiPlatform[];

function folder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'pexis-ci-'));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

describe('the workflow for each platform', () => {
  it.each(platforms)('%s: installs from the lockfile, type-checks, tests, runs pexis check, builds and audits, between the markers', (platform) => {
    const [file] = ciFiles(platform, project());
    expect(file!.path).toBe(CI_PLATFORMS[platform].file);
    const text = file!.content;
    const order = ['npm ci', 'npx --no-install tsc --noEmit', 'npm test', 'npx --no-install pexis check', 'npx --no-install pexis build', 'npm audit --audit-level=high'].map((step) => text.indexOf(step));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text.indexOf(BEGIN)).toBeGreaterThan(0);
    expect(text.indexOf(BEGIN)).toBeLessThan(order[0]!);
    expect(text.lastIndexOf(END)).toBeGreaterThan(order.at(-1)!);
    expect(text).not.toMatch(/\t/);
  });

  it('on GitHub: read-only permissions, outdated runs canceled, a time limit, no stored credentials, and Dependabot', () => {
    const [workflow, dependabot] = ciFiles('github', project());
    expect(workflow!.content).toMatch(/permissions:\n {2}contents: read/);
    expect(workflow!.content).toContain('cancel-in-progress: true');
    expect(workflow!.content).toContain('timeout-minutes: 20');
    expect(workflow!.content).toContain('persist-credentials: false');
    expect(dependabot).toMatchObject({ path: '.github/dependabot.yml' });
    expect(dependabot!.content).toContain('package-ecosystem: npm');
    expect(dependabot!.content).toContain('package-ecosystem: github-actions');
  });

  it.each(['npm', 'pnpm', 'yarn', 'bun'] as const)('on GitHub with %s: every action is pinned by commit, with its version beside it', (manager) => {
    const workflow = ciFiles('github', project({ manager }))[0]!.content;
    const uses = [...workflow.matchAll(/uses: (\S+)(.*)/g)];
    expect(uses.length).toBeGreaterThanOrEqual(2);
    // A tag can be moved to other code; a commit cannot.
    for (const [, action, rest] of uses) {
      expect(action).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
      expect(rest).toMatch(/^ # v\d+\.\d+\.\d+$/);
    }
  });

  it.each(platforms)('%s: runs only installed commands, so a missing package is never fetched in its place', (platform) => {
    for (const manager of ['npm', 'pnpm', 'yarn', 'bun'] as const) {
      // The commands, not the comments (which say how to run pexis ci itself).
      const commands = ciFiles(platform, project({ manager }))[0]!.content.split('\n').filter((line) => !/^\s*(#|\/\/)/.test(line)).join('\n');
      // Plain npx or bunx would fetch an unrelated "pexis" or "tsc" package from the registry.
      expect(commands).not.toMatch(/\b(?:npx|bunx) (?:pexis|tsc)\b/);
    }
  });

  it('uses the package manager the lockfile names', () => {
    const pnpm = ciFiles('github', project({ manager: 'pnpm', lockfile: 'pnpm-lock.yaml' }))[0]!.content;
    expect(pnpm).toContain('pnpm/action-setup@');
    expect(pnpm).toContain('version: 10');
    expect(pnpm).toContain("'pnpm install --frozen-lockfile'");
    expect(pnpm).toContain("'pnpm exec pexis check'");
    expect(ciFiles('github', project({ manager: 'pnpm', lockfile: 'pnpm-lock.yaml', pnpmVersion: '9.15.0' }))[0]!.content).not.toContain('version: 10');
    const yarn = ciFiles('gitlab', project({ manager: 'yarn', lockfile: 'yarn.lock' }))[0]!.content;
    expect(yarn).toContain("'corepack enable'");
    expect(yarn).toContain("'yarn install --immutable'");
    expect(yarn).not.toContain('audit');
    const bun = ciFiles('travis', project({ manager: 'bun', lockfile: 'bun.lock' }))[0]!.content;
    expect(bun).toContain("'bun install --frozen-lockfile'");
    expect(bun).toContain("'bun run pexis build'");
  });

  it('runs in the app folder when the app is not the repository root, and skips steps the app has no use for', () => {
    const text = ciFiles('gitlab', project({ dir: 'apps/web', typescript: false, tests: false }))[0]!.content;
    expect(text).toContain("'cd apps/web && npm ci'");
    expect(text).toContain("'cd apps/web && npx --no-install pexis check'");
    expect(text).not.toContain('tsc');
    expect(text).not.toContain('npm test');
  });

  it('quotes for Groovy in a Jenkinsfile', () => {
    const text = ciFiles('jenkins', project({ dir: "it's" }))[0]!.content;
    expect(text).toContain("sh 'cd it\\'s && npm ci'");
  });
});

describe('reading the app', () => {
  it('finds the lockfile up to the repository root, and counts TypeScript only when it is installed', () => {
    const repo = folder({
      'pnpm-lock.yaml': '',
      'package.json': JSON.stringify({ devDependencies: { typescript: '7.0.0' } }),
      'apps/web/package.json': JSON.stringify({ scripts: { test: 'vitest run' }, packageManager: 'pnpm@9.15.0' }),
      'apps/web/tsconfig.json': '{}',
    });
    expect(readCiProject(join(repo, 'apps/web'), repo, 'trunk')).toEqual({ manager: 'pnpm', lockfile: 'pnpm-lock.yaml', dir: 'apps/web', branch: 'trunk', typescript: true, tests: true, pnpmVersion: '9.15.0' });
    // A tsconfig without TypeScript installed would make npx fetch the unrelated "tsc" package.
    const bare = folder({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), 'tsconfig.json': '{}' });
    expect(readCiProject(bare, bare)).toMatchObject({ manager: 'npm', dir: '.', typescript: false, tests: false });
  });

  it('notices CI that is already set up', () => {
    expect(existingCi(folder({ '.gitlab-ci.yml': 'x', 'Jenkinsfile': 'x' }))).toEqual(['gitlab', 'jenkins']);
    expect(existingCi(folder({ '.github/workflows/ci.yml': 'x' }))).toEqual(['github']);
  });
});

describe('running it again', () => {
  const generated = ciFiles('github', project())[0]!.content;

  it('replaces only the lines between the markers', () => {
    const edited = generated.replace('name: Pexis', 'name: Our checks').replace(`      # ${END}`, `      # ${END}\n      - run: ./deploy.sh`).replace("'npm test'", "'npm test -- --old'");
    const result = merge(edited, generated);
    expect(result.kind).toBe('update');
    const content = (result as { content: string }).content;
    expect(content).toContain('name: Our checks');
    expect(content).toContain('./deploy.sh');
    expect(content).toContain("'npm test'");
    expect(content).not.toContain('--old');
    expect(merge(generated, generated)).toEqual({ kind: 'same' });
    expect(merge(undefined, generated)).toEqual({ kind: 'new' });
    expect(merge('name: CI\n', generated)).toEqual({ kind: 'foreign' });
  });

  it('asks before replacing a file it did not write, keeps the old one, and writes nothing without an answer', async () => {
    const files = new Map<string, string>([['/repo/.gitlab-ci.yml', 'test:\n  script: make\n']]);
    const io = { read: (p: string) => files.get(p), write: (p: string, c: string) => void files.set(p, c) };
    const asked: string[] = [];
    const no = await writeCi({ repoRoot: '/repo', platform: 'gitlab', project: project(), ask: async (q) => (asked.push(q), 'n'), ...io });
    expect(no.ok).toBe(false);
    expect(asked[0]).toMatch(/not written by pexis ci\. Replace it\?/);
    expect(files.get('/repo/.gitlab-ci.yml')).toBe('test:\n  script: make\n');
    expect((await writeCi({ repoRoot: '/repo', platform: 'gitlab', project: project(), ask: null, ...io })).ok).toBe(false);
    const yes = await writeCi({ repoRoot: '/repo', platform: 'gitlab', project: project(), ask: async () => 'y', ...io });
    expect(yes.ok).toBe(true);
    expect(files.get('/repo/.gitlab-ci.yml.bak')).toBe('test:\n  script: make\n');
    expect(files.get('/repo/.gitlab-ci.yml')).toContain(BEGIN);
    const again = await writeCi({ repoRoot: '/repo', platform: 'gitlab', project: project(), ask: null, ...io });
    expect(again.lines).toEqual(['.gitlab-ci.yml is up to date.']);
  });
});

describe("this repository's own workflows", () => {
  const workflow = (name: string) => readFileSync(fileURLToPath(new URL(`../../../.github/workflows/${name}`, import.meta.url)), 'utf8');
  // The jobs of a workflow, by name: each runs from its own two-space-indented key to the next.
  const jobs = (text: string) => Object.fromEntries(text.split(/\n(?=  [\w-]+:\n)/).slice(1).map((job) => [job.slice(2, job.indexOf(':')), job]));

  // What both the dry run and the publish job run: the block under PUBLISH_TARBALLS.
  const script = () => {
    const lines = workflow('release.yml').split('\n');
    const start = lines.findIndex((l) => l === '  PUBLISH_TARBALLS: |') + 1;
    const end = lines.findIndex((l, i) => i > start && l !== '' && !l.startsWith('    '));
    return lines.slice(start, end).map((l) => l.slice(4)).join('\n');
  };

  it('pins the same checkout and setup-node commits that apps are given', () => {
    const own = workflow('ci.yml') + workflow('release.yml');
    expect(own).toContain(`uses: ${ACTIONS.checkout}`);
    expect(own).toContain(`uses: ${ACTIONS.setupNode}`);
  });

  it('runs no dependency code in the release job that can ask for the identity npm trusts', () => {
    const release = jobs(workflow('release.yml').slice(workflow('release.yml').indexOf('\njobs:\n') + 6));
    const trusted = Object.entries(release).filter(([, job]) => /id-token: write/.test(job));
    expect(trusted.map(([name]) => name)).toEqual(['publish']);
    const publish = trusted[0]![1];
    // No checkout, install, build or package scripts: only npm publishing the packed tarballs.
    // The script it runs is in the workflow file, so it is held to the same.
    for (const text of [publish, script()]) expect(text).not.toMatch(/actions\/checkout|npm ci|npm install|npm run|npx|node scripts/);
    expect([...publish.matchAll(/\n +(?:- )?run: (.*)/g)].map(([, command]) => command)).toEqual(['bash -c "$PUBLISH_TARBALLS" publish --provenance']);
    expect(script()).toMatch(/npm publish "\.\/tarballs\/\$file" --ignore-scripts --access public "\$@"/);
    expect(release.pack).toContain('npm ci');
    expect(release.pack).not.toContain('id-token');
    for (const [, action] of workflow('release.yml').matchAll(/uses: (\S+)/g)) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });

  // 0.1.12's first publish failed: npm read "tarballs/x.tgz" as a GitHub
  // repository, and the dry run had never run the publish command.
  it('publishes tarballs by a path npm cannot take for a repository, and tries it on dry runs', () => {
    const text = workflow('release.yml');
    const release = jobs(text.slice(text.indexOf('\njobs:\n') + 6));
    const commands = [...text.matchAll(/npm publish (\S+)/g)].map(([, target]) => target);
    expect(commands).toEqual(['"./tarballs/$file"']);
    expect(release.pack).not.toMatch(/\n    if:/);
    expect(release.pack).toContain('run: bash -c "$PUBLISH_TARBALLS" publish --dry-run\n');
  });

  // 0.1.21's publish stopped at package 25 of 27 when the provenance log
  // answered with an error, and starting again would have failed on the first.
  it.skipIf(process.platform === 'win32')('finishes a publish that failed part way, and never takes other contents for the same version', () => {
    const run = (options: { onNpm?: string[]; changed?: string; failures?: number }) => {
      const dir = folder({
        'bin/sleep': '#!/bin/bash\n',
        // Answers from a file per package, as the registry would.
        'bin/curl': '#!/bin/bash\nname="${@: -1}"; name="${name#*%2f}"; cat "$NPM/${name%%/*}" 2>/dev/null || echo \'"version not found"\'\n',
        'bin/npm': '#!/bin/bash\necho "$*" >> "$NPM/calls"\n[ "$(wc -l < "$NPM/calls")" -gt "$FAILURES" ]\n',
        'npm/calls': '',
        'tarballs/order.txt': 'a.tgz\nb.tgz\nc.tgz\n',
      });
      for (const command of ['sleep', 'curl', 'npm']) chmodSync(join(dir, 'bin', command), 0o755);
      for (const name of ['a', 'b', 'c']) {
        mkdirSync(join(dir, name, 'package'), { recursive: true });
        writeFileSync(join(dir, name, 'package/package.json'), JSON.stringify({ name: `@pexis/${name}`, version: '1.0.0' }));
        execFileSync('tar', ['-czf', join(dir, 'tarballs', `${name}.tgz`), '-C', join(dir, name), 'package']);
        const integrity = `sha512-${createHash('sha512').update(readFileSync(join(dir, 'tarballs', `${name}.tgz`))).digest('base64')}`;
        if (options.onNpm?.includes(name)) writeFileSync(join(dir, 'npm', name), JSON.stringify({ dist: { integrity: options.changed === name ? 'sha512-other' : integrity } }));
      }
      const result = spawnSync('bash', ['-c', script(), 'publish', '--provenance'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, NPM: join(dir, 'npm'), FAILURES: String(options.failures ?? 0) },
      });
      const calls = readFileSync(join(dir, 'npm/calls'), 'utf8').trim().split('\n').filter(Boolean);
      return { status: result.status, output: result.stdout, published: calls.map((c) => c.match(/tarballs\/(\w)/)![1]).join(''), calls };
    };
    const whole = run({});
    expect([whole.status, whole.published]).toEqual([0, 'abc']);
    expect(whole.calls[0]).toBe('publish ./tarballs/a.tgz --ignore-scripts --access public --provenance');
    // What npm has is left out, and a failure that passes is tried again.
    const rest = run({ onNpm: ['a', 'b'], failures: 1 });
    expect([rest.status, rest.published]).toEqual([0, 'cc']);
    const down = run({ failures: 9 });
    expect([down.status, down.published]).toEqual([1, 'aaa']);
    expect(down.output).toContain('@pexis/a@1.0.0 was not published');
    const other = run({ onNpm: ['a'], changed: 'a' });
    expect([other.status, other.published]).toEqual([1, '']);
    expect(other.output).toContain('on npm with other contents');
  });
});
