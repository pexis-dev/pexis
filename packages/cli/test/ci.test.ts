// `pexis ci`: each platform's workflow runs the same checks, an app inside a
// larger repository is handled, and running it again replaces only Pexis's
// steps; a file someone else wrote is replaced only when the person agrees.
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BEGIN, CI_PLATFORMS, ciFiles, END, existingCi, merge, readCiProject, writeCi, type CiPlatform, type CiProject } from '../src/ci.js';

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
    const order = ['npm ci', 'npx tsc --noEmit', 'npm test', 'npx pexis check', 'npx pexis build', 'npm audit --audit-level=high'].map((step) => text.indexOf(step));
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

  it('uses the package manager the lockfile names', () => {
    const pnpm = ciFiles('github', project({ manager: 'pnpm', lockfile: 'pnpm-lock.yaml' }))[0]!.content;
    expect(pnpm).toContain('pnpm/action-setup@v4');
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
    expect(bun).toContain("'bunx pexis build'");
  });

  it('runs in the app folder when the app is not the repository root, and skips steps the app has no use for', () => {
    const text = ciFiles('gitlab', project({ dir: 'apps/web', typescript: false, tests: false }))[0]!.content;
    expect(text).toContain("'cd apps/web && npm ci'");
    expect(text).toContain("'cd apps/web && npx pexis check'");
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
