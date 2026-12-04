// `pexis ci` writes a CI workflow that runs the same free checks on every
// push that a careful person runs by hand: install from the lockfile, type-check,
// test, `pexis check`, build and audit. Pexis's steps sit between two marker
// lines, so running it again replaces only those steps and leaves everything
// the team added around them alone.

import { existsSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** The CI services `pexis ci` writes for. */
export const CI_PLATFORMS = {
  github: { name: 'GitHub Actions', file: '.github/workflows/pexis.yml' },
  gitlab: { name: 'GitLab CI', file: '.gitlab-ci.yml' },
  bitbucket: { name: 'Bitbucket Pipelines', file: 'bitbucket-pipelines.yml' },
  azure: { name: 'Azure Pipelines', file: 'azure-pipelines.yml' },
  circleci: { name: 'CircleCI', file: '.circleci/config.yml' },
  jenkins: { name: 'Jenkins', file: 'Jenkinsfile' },
  travis: { name: 'Travis CI', file: '.travis.yml' },
} as const;

export type CiPlatform = keyof typeof CI_PLATFORMS;
type Manager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/** What the workflow needs to know about the app. */
export interface CiProject {
  /** The package manager, from the lockfile. */
  manager: Manager;
  /** Its lockfile, relative to the repository root. */
  lockfile: string;
  /** The app's folder relative to the repository root, '.' when it is the root. */
  dir: string;
  /** The branch pushes are checked on. */
  branch: string;
  /** Whether the app has a tsconfig.json and TypeScript installed, so type-checking means something. */
  typescript: boolean;
  /** Whether package.json has a test script. */
  tests: boolean;
  /** The pnpm version from package.json's packageManager, for GitHub's pnpm setup. */
  pnpmVersion?: string;
}

const LOCKFILES: [string, Manager][] = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
  ['package-lock.json', 'npm'],
];

/**
 * Reads the app's folder: the package manager from its lockfile (looking up
 * to the repository root, for workspaces), whether it has TypeScript and tests.
 *
 * @param appDir The app's folder.
 * @param repoRoot The repository root, where CI files live.
 * @param branch The default branch.
 */
export function readCiProject(appDir: string, repoRoot: string, branch = 'main'): CiProject {
  let manager: Manager = 'npm';
  let lockfile = 'package-lock.json';
  for (let dir = appDir; ; dir = join(dir, '..')) {
    const found = LOCKFILES.find(([file]) => existsSync(join(dir, file)));
    if (found) {
      manager = found[1];
      lockfile = posix(relative(repoRoot, join(dir, found[0])));
      break;
    }
    if (dir === repoRoot || relative(repoRoot, dir).startsWith('..')) break;
  }
  type Pkg = { scripts?: Record<string, string>; packageManager?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  const readPkg = (dir: string): Pkg => {
    try {
      return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg;
    } catch {
      // An app without package.json still gets a workflow; its install step will say what is wrong.
      return {};
    }
  };
  const pkg = readPkg(appDir);
  // npx with a name that is not installed fetches whatever package has that
  // name, and the npm package called tsc is not TypeScript: type-check only
  // when TypeScript is installed, by the app or the workspace root.
  const hasTypeScript = [pkg, readPkg(repoRoot)].some((p) => Boolean(p.devDependencies?.typescript ?? p.dependencies?.typescript));
  const pnpmVersion = /^pnpm@(\d[\w.-]*)/.exec(pkg.packageManager ?? '')?.[1];
  return {
    manager,
    lockfile,
    dir: posix(relative(repoRoot, appDir)) || '.',
    branch,
    typescript: existsSync(join(appDir, 'tsconfig.json')) && hasTypeScript,
    // npm's placeholder test script fails on purpose, so it does not count.
    tests: Boolean(pkg.scripts?.test) && !/no test specified/.test(pkg.scripts?.test ?? ''),
    ...(pnpmVersion ? { pnpmVersion } : {}),
  };
}

const posix = (path: string) => path.split(sep).join('/');

/** The CI files already in the repository, by platform. */
export function existingCi(repoRoot: string): CiPlatform[] {
  const found = (Object.keys(CI_PLATFORMS) as CiPlatform[]).filter((p) => p !== 'github' && existsSync(join(repoRoot, CI_PLATFORMS[p].file)));
  // GitHub keeps one file per workflow, so any workflow there means GitHub Actions.
  return existsSync(join(repoRoot, '.github/workflows')) ? ['github', ...found] : found;
}

/** One step of the workflow: a name and the shell command. */
interface Step {
  name: string;
  run: string;
}

const NODE = '24';

/** The checks, in order, as shell commands run in the app's folder. */
function steps(p: CiProject): Step[] {
  const exec = { npm: 'npx', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx' }[p.manager];
  const install = { npm: 'npm ci', pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --immutable', bun: 'bun install --frozen-lockfile' }[p.manager];
  const test = { npm: 'npm test', pnpm: 'pnpm test', yarn: 'yarn test', bun: 'bun run test' }[p.manager];
  // npm and pnpm report advisories with a severity threshold; yarn's audit
  // works differently by version and bun's is new, so those leave it to Dependabot or the platform.
  const audit = { npm: 'npm audit --audit-level=high', pnpm: 'pnpm audit --audit-level high', yarn: null, bun: null }[p.manager];
  const all: (Step | false | null)[] = [
    { name: 'Install exactly what the lockfile says', run: install },
    p.typescript && { name: 'Type-check', run: `${exec} tsc --noEmit` },
    p.tests && { name: 'Test', run: test },
    { name: 'Pexis checks (search, answer engines, agents, accessibility)', run: `${exec} pexis check` },
    { name: 'Production build', run: `${exec} pexis build` },
    audit ? { name: 'Known vulnerabilities in dependencies', run: audit } : null,
  ];
  return all.filter((s): s is Step => Boolean(s)).map((s) => (p.dir === '.' ? s : { ...s, run: `cd ${p.dir} && ${s.run}` }));
}

// How each Docker-based platform gets the package manager into a node image.
// Corepack ships with Node 24; Node 25 dropped it, so moving NODE past 24
// means installing pnpm and yarn another way.
function managerSetup(p: CiProject): string[] {
  if (p.manager === 'pnpm' || p.manager === 'yarn') return ['corepack enable'];
  if (p.manager === 'bun') return ['npm install --global bun'];
  return [];
}

// What each platform caches between runs: the package manager's download store.
function cacheDir(p: CiProject): string {
  return { npm: '.npm', pnpm: '.pnpm-store', yarn: '.yarn-cache', bun: '.bun-cache' }[p.manager];
}

// GitLab caches only folders inside the project, so each manager's store moves there.
function gitlabCache(p: CiProject): { variables: Record<string, string>; setup: string[] } {
  return {
    npm: { variables: { npm_config_cache: '$CI_PROJECT_DIR/.npm' }, setup: [] },
    pnpm: { variables: {}, setup: ['pnpm config set store-dir "$CI_PROJECT_DIR/.pnpm-store"'] },
    // Yarn 4 keeps one cache for the whole machine unless told otherwise.
    yarn: { variables: { YARN_ENABLE_GLOBAL_CACHE: 'false', YARN_CACHE_FOLDER: '$CI_PROJECT_DIR/.yarn-cache' }, setup: [] },
    bun: { variables: { BUN_INSTALL_CACHE_DIR: '$CI_PROJECT_DIR/.bun-cache' }, setup: [] },
  }[p.manager];
}

/** The first line inside a file Pexis manages: what follows up to END is replaced on the next run. */
export const BEGIN = '>>> pexis: steps written by `pexis ci`; run it again to update them, and add your own outside these lines';
export const END = '<<< pexis';

const HEADER = 'Written by `npx pexis ci`. The steps between the pexis lines are replaced when it runs again; everything else is yours.';

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * The workflow file for a platform: its path from the repository root and its
 * contents, plus extra files that go with it (Dependabot on GitHub).
 */
export function ciFiles(platform: CiPlatform, p: CiProject): { path: string; content: string }[] {
  const list = steps(p);
  const setup = managerSetup(p);
  switch (platform) {
    case 'github': {
      const pnpm = p.manager === 'pnpm' ? [`      - uses: pnpm/action-setup@v4`, ...(p.pnpmVersion ? [] : ['        with:', '          version: 10'])] : [];
      const bun = p.manager === 'bun' ? ['      - uses: oven-sh/setup-bun@v2'] : [];
      const yarn = p.manager === 'yarn' ? ['      - run: corepack enable'] : [];
      const cache = p.manager === 'bun' ? [] : [`          cache: ${p.manager}`, `          cache-dependency-path: ${p.lockfile}`];
      const workflow = [
        `# ${HEADER}`,
        'name: Pexis',
        'on:',
        '  push:',
        `    branches: [${p.branch}]`,
        '  pull_request:',
        '# Read-only by default: a workflow that only checks code needs nothing more.',
        'permissions:',
        '  contents: read',
        '# A new push cancels the run for the one before it.',
        'concurrency:',
        '  group: pexis-${{ github.ref }}',
        '  cancel-in-progress: true',
        'jobs:',
        '  check:',
        '    runs-on: ubuntu-latest',
        '    timeout-minutes: 20',
        '    steps:',
        `      # ${BEGIN}`,
        '      - uses: actions/checkout@v4',
        '        with:',
        '          persist-credentials: false',
        ...pnpm,
        ...yarn,
        '      - uses: actions/setup-node@v4',
        '        with:',
        `          node-version: ${NODE}`,
        ...cache,
        ...bun,
        ...list.flatMap((s) => [`      - name: ${quote(s.name)}`, `        run: ${quote(s.run)}`]),
        `      # ${END}`,
        '',
      ].join('\n');
      const ecosystem = p.manager === 'bun' ? 'bun' : 'npm';
      const dependabot = [
        `# ${HEADER}`,
        '# Free on GitHub: weekly pull requests for outdated or vulnerable dependencies and actions.',
        'version: 2',
        'updates:',
        `  # ${BEGIN}`,
        `  - package-ecosystem: ${ecosystem}`,
        `    directory: ${quote(p.dir === '.' ? '/' : `/${p.dir}`)}`,
        '    schedule:',
        '      interval: weekly',
        '  - package-ecosystem: github-actions',
        "    directory: '/'",
        '    schedule:',
        '      interval: weekly',
        `  # ${END}`,
        '',
      ].join('\n');
      return [
        { path: CI_PLATFORMS.github.file, content: workflow },
        { path: '.github/dependabot.yml', content: dependabot },
      ];
    }
    case 'gitlab': {
      const cache = gitlabCache(p);
      const variables = Object.entries(cache.variables);
      return [{
        path: CI_PLATFORMS.gitlab.file,
        content: [
          `# ${HEADER}`,
          `# ${BEGIN}`,
          'pexis:',
          `  image: node:${NODE}`,
          '  timeout: 20 minutes',
          '  rules:',
          `    - if: $CI_COMMIT_BRANCH == ${quote(p.branch)}`,
          '    - if: $CI_PIPELINE_SOURCE == "merge_request_event"',
          ...(variables.length ? ['  variables:', ...variables.map(([k, v]) => `    ${k}: ${quote(v)}`)] : []),
          '  cache:',
          '    key:',
          '      files:',
          `        - ${p.lockfile}`,
          '    paths:',
          `      - ${cacheDir(p)}/`,
          '  script:',
          ...[...setup, ...cache.setup, ...list.map((s) => s.run)].map((run) => `    - ${quote(run)}`),
          `# ${END}`,
          '',
        ].join('\n'),
      }];
    }
    case 'bitbucket': {
      const cache = p.manager === 'npm' ? ['        caches:', '          - node'] : [];
      return [{
        path: CI_PLATFORMS.bitbucket.file,
        content: [
          `# ${HEADER}`,
          `image: node:${NODE}`,
          'definitions:',
          '  steps:',
          `    # ${BEGIN}`,
          '    - step: &pexis',
          '        name: Pexis checks',
          '        max-time: 20',
          ...cache,
          '        script:',
          ...[...setup, ...list.map((s) => s.run)].map((run) => `          - ${quote(run)}`),
          `    # ${END}`,
          'pipelines:',
          '  pull-requests:',
          "    '**':",
          '      - step: *pexis',
          '  branches:',
          `    ${quote(p.branch)}:`,
          '      - step: *pexis',
          '',
        ].join('\n'),
      }];
    }
    case 'azure': {
      return [{
        path: CI_PLATFORMS.azure.file,
        content: [
          `# ${HEADER}`,
          'trigger:',
          `  - ${p.branch}`,
          'pr:',
          `  - ${p.branch}`,
          'pool:',
          '  vmImage: ubuntu-latest',
          'jobs:',
          '  - job: pexis',
          '    timeoutInMinutes: 20',
          '    steps:',
          `      # ${BEGIN}`,
          '      - task: UseNode@1',
          '        inputs:',
          `          version: ${quote(`${NODE}.x`)}`,
          ...setup.map((run) => `      - script: ${quote(run)}`),
          ...list.flatMap((s) => [`      - script: ${quote(s.run)}`, `        displayName: ${quote(s.name)}`]),
          `      # ${END}`,
          '',
        ].join('\n'),
      }];
    }
    case 'circleci': {
      return [{
        path: CI_PLATFORMS.circleci.file,
        content: [
          `# ${HEADER}`,
          'version: 2.1',
          'jobs:',
          '  pexis:',
          '    docker:',
          `      - image: node:${NODE}`,
          '    steps:',
          `      # ${BEGIN}`,
          '      - checkout',
          '      - restore_cache:',
          '          keys:',
          `            - deps-{{ checksum ${JSON.stringify(p.lockfile)} }}`,
          ...[...setup.map((run) => ({ name: 'Package manager', run })), ...list].flatMap((s) => [
            '      - run:',
            `          name: ${quote(s.name)}`,
            `          command: ${quote(s.run)}`,
            ...(s.run === list[0]?.run ? ['      - save_cache:', `          key: deps-{{ checksum ${JSON.stringify(p.lockfile)} }}`, '          paths:', `            - ~/${p.manager === 'npm' ? '.npm' : p.manager === 'pnpm' ? '.local/share/pnpm/store' : p.manager === 'yarn' ? '.yarn/berry/cache' : '.bun/install/cache'}`] : []),
          ]),
          `      # ${END}`,
          'workflows:',
          '  check:',
          '    jobs:',
          '      - pexis',
          '',
        ].join('\n'),
      }];
    }
    case 'jenkins': {
      // Groovy strings escape with a backslash, not by doubling as YAML does.
      const groovy = (text: string) => `'${text.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
      const sh = (run: string) => `sh ${groovy(run)}`;
      return [{
        path: CI_PLATFORMS.jenkins.file,
        content: [
          `// ${HEADER}`,
          'pipeline {',
          `  agent { docker { image 'node:${NODE}' } }`,
          '  options {',
          "    timeout(time: 20, unit: 'MINUTES')",
          '    disableConcurrentBuilds(abortPrevious: true)',
          '  }',
          '  stages {',
          `    // ${BEGIN}`,
          ...[...setup.map((run) => ({ name: 'Package manager', run })), ...list].flatMap((s) => [
            `    stage(${groovy(s.name)}) {`,
            `      steps { ${sh(s.run)} }`,
            '    }',
          ]),
          `    // ${END}`,
          '  }',
          '}',
          '',
        ].join('\n'),
      }];
    }
    case 'travis': {
      return [{
        path: CI_PLATFORMS.travis.file,
        content: [
          `# ${HEADER}`,
          'language: node_js',
          `node_js: ${quote(NODE)}`,
          'branches:',
          '  only:',
          `    - ${p.branch}`,
          ...(p.manager === 'npm' ? ['cache: npm'] : []),
          // Travis runs its own install unless told otherwise; the steps below install from the lockfile.
          'install: skip',
          'script:',
          `  # ${BEGIN}`,
          ...[...setup, ...list.map((s) => s.run)].map((run) => `  - ${quote(run)}`),
          `  # ${END}`,
          '',
        ].join('\n'),
      }];
    }
  }
}

/** How a file already on disk relates to what `pexis ci` would write. */
export type Merge =
  | { kind: 'new' }
  | { kind: 'same' }
  | { kind: 'update'; content: string }
  | { kind: 'foreign' };

/**
 * Compares a file on disk with the generated one. With the marker lines in
 * both, only the lines between them change; a file without them was written
 * by someone else and is replaced only when the person agrees.
 *
 * @param existing The file on disk, or undefined when there is none.
 * @param generated What `pexis ci` would write.
 */
export function merge(existing: string | undefined, generated: string): Merge {
  if (existing === undefined) return { kind: 'new' };
  const region = (text: string) => {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => l.includes(BEGIN));
    const end = lines.findIndex((l, i) => i > start && l.trim().endsWith(END));
    return start >= 0 && end > start ? { lines, start, end } : null;
  };
  const old = region(existing);
  const next = region(generated);
  if (!old || !next) return existing === generated ? { kind: 'same' } : { kind: 'foreign' };
  const content = [...old.lines.slice(0, old.start), ...next.lines.slice(next.start, next.end + 1), ...old.lines.slice(old.end + 1)].join('\n');
  return content === existing ? { kind: 'same' } : { kind: 'update', content };
}

/** The questions `pexis ci` asks; replaced in tests. Null means no one can answer. */
export type Ask = ((question: string) => Promise<string>) | null;

/**
 * Writes the workflow for a platform into the repository: new files as they
 * are, Pexis's steps in files it wrote before, and a file someone else wrote
 * only after asking (keeping the original as .bak).
 *
 * @returns Lines to print, and whether every file was written.
 */
export async function writeCi(options: { repoRoot: string; platform: CiPlatform; project: CiProject; ask: Ask; write: (path: string, content: string) => void; read: (path: string) => string | undefined }): Promise<{ lines: string[]; ok: boolean }> {
  const { repoRoot, platform, project, ask, write, read } = options;
  const lines: string[] = [];
  let ok = true;
  for (const file of ciFiles(platform, project)) {
    const full = join(repoRoot, file.path);
    const existing = read(full);
    const result = merge(existing, file.content);
    if (result.kind === 'new') {
      write(full, file.content);
      lines.push(`Wrote ${file.path}.`);
    } else if (result.kind === 'same') {
      lines.push(`${file.path} is up to date.`);
    } else if (result.kind === 'update') {
      const yes = ask ? !/^n/i.test((await ask(`Update Pexis's steps in ${file.path}? Everything outside the pexis lines stays. [Y/n] `)).trim()) : true;
      if (yes) {
        write(full, result.content);
        lines.push(`Updated Pexis's steps in ${file.path}.`);
      } else lines.push(`Left ${file.path} as it was.`);
    } else {
      const yes = ask ? /^y/i.test((await ask(`${file.path} exists and was not written by pexis ci. Replace it? The current file is kept as ${file.path}.bak [y/N] `)).trim()) : false;
      if (yes) {
        write(`${full}.bak`, existing!);
        write(full, file.content);
        lines.push(`Replaced ${file.path}; the old one is ${file.path}.bak. Copy anything you still need from it outside the pexis lines.`);
      } else {
        ok = false;
        lines.push(`Left ${file.path} as it was. To add Pexis's steps by hand, these are the ones it would write:\n\n${file.content}`);
      }
    }
  }
  return { lines, ok };
}
