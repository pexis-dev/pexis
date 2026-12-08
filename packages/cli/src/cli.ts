#!/usr/bin/env node
// The pexis command.
//
//   pexis new <folder> [--agent claude|gemini|none]   create a starter app
//   pexis dev [--port 3000]     build, run, rebuild and restart on changes, and reload open pages
//   pexis build [--minify] [--target node|bun|cloudflare]   build for production
//   pexis check [--json] [--browser]   build, then run the checks against every page
//   pexis routes                list the pages and actions found, and write pexis.gen.ts
//   pexis translate --from en   fill missing translations with the configured model, for review
//
// Options: --app <file> picks the app file (default: app.tsx, app.ts, ...).

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { appHandler, checkSite, formatReport, pagesOf, type AppPages } from '@pexis/checks';
import { checkInBrowser, type BrowserPage } from '@pexis/checks/browser';
import { createServer, type Server } from 'node:http';
import { bundleOptions, copyAgentTools, copyPublicFiles, findApp, findConfig, formatErrors, GENERATED, loadConfig, rawTextPlugin, TARGETS, watchedFolders, writeGeneratedModule, type Target } from './project.js';
import { AGENT_TOOLS, packageManager, runScript, scaffold, type AgentTool } from './scaffold.js';
import { layerFindings } from './layers.js';
import { formatSourcePaths, sourcePathFindings } from './source-paths.js';
import { createInterface } from 'node:readline/promises';
import { configFromEnv, loadModel } from '@pexis/ai';
import { translateFolder } from './translate.js';
import { describeEnvFiles, ENV_FILES, readEnvFiles } from './env.js';
import { CI_PLATFORMS, existingCi, readCiProject, writeCi, type CiPlatform } from './ci.js';
import { defaultRegion, devDependencies, INFRA_TARGETS, INFRA_TOOLS, infraFiles, nextSteps, resourceName, type InfraTarget, type InfraTool } from './infra.js';
import { writeManaged } from './managed.js';

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string): boolean => rest.includes(`--${name}`);
const option = (name: string): string | undefined => {
  const i = rest.indexOf(`--${name}`);
  return i !== -1 ? rest[i + 1] : undefined;
};
const root = process.cwd();

function fail(message: string, code = 1): never {
  console.error(message);
  process.exit(code);
}

async function build(mode: 'development' | 'production', outDir: string, target: Target = 'node'): Promise<{ outDir: string; metafile: esbuild.Metafile; appFile: string }> {
  const appFile = findApp(root, option('app'));
  await writeGeneratedModule(root, appFile).catch((error: Error) => fail(error.message));
  const result = await esbuild.build({ ...bundleOptions({ root, appFile, outDir, mode, minify: flag('minify'), target }), metafile: true }).catch((error: { errors?: esbuild.Message[] }) => {
    fail(error.errors ? formatErrors(error.errors) : String(error));
  });
  if (result.errors.length > 0) fail(formatErrors(result.errors));
  copyPublicFiles(appFile, outDir);
  if (target === 'cloudflare') copyAgentTools(root, outDir);
  return { outDir, metafile: result.metafile!, appFile };
}

async function dev(): Promise<void> {
  const appFile = findApp(root, option('app'));
  const outDir = join(root, '.pexis', 'dev');
  const port = option('port') ?? process.env.PORT ?? '3000';
  let child: ChildProcess | undefined;
  let lastPaths = '';

  const restart = (): void => {
    const start = (): void => {
      // Read on every start, so an edited .env takes effect at the next restart.
      const envFiles = readEnvFiles(join(appFile, '..'));
      const note = describeEnvFiles(envFiles);
      if (note) console.log(note);
      child = spawn(process.execPath, ['--enable-source-maps', join(outDir, 'server.js')], {
        stdio: 'inherit',
        env: { ...envFiles.vars, ...process.env, PORT: port, NODE_ENV: process.env.NODE_ENV ?? 'development' },
      });
    };
    if (child && child.exitCode === null) {
      child.once('exit', start);
      child.kill('SIGTERM');
    } else start();
  };

  await writeGeneratedModule(root, appFile).catch((error: Error) => fail(error.message));
  const context = await esbuild.context({
    ...bundleOptions({ root, appFile, outDir, mode: 'development' }),
    metafile: true,
    plugins: [
      rawTextPlugin,
      {
        name: 'pexis-restart',
        setup(b) {
          b.onEnd((result) => {
            if (result.errors.length > 0) {
              console.error(`\nBuild failed:\n${formatErrors(result.errors)}\n`);
              return;
            }
            // Said again only when the lines change, not on every save.
            const paths = formatSourcePaths(sourcePathFindings(result.metafile!, root, join(appFile, '..')));
            if (paths !== lastPaths && paths) console.warn(`\n${paths}\n`);
            lastPaths = paths;
            console.log('Built. Restarting the server...');
            restart();
          });
        },
      },
    ],
  });
  await context.watch();

  // New or renamed files change the lists, which esbuild cannot see until
  // pexis.gen.ts is rewritten.
  const appDir = join(appFile, '..');
  const regenerate = (): void => void writeGeneratedModule(root, appFile).catch((error: Error) => console.error(error.message));
  const { config } = await loadConfig(appDir);
  for (const folder of watchedFolders(config)) {
    try {
      watch(join(appDir, folder), { recursive: true }, regenerate);
    } catch {
      // No such folder yet.
    }
  }
  for (const name of ENV_FILES) {
    try {
      watch(join(appDir, name), () => {
        console.log(`${name} changed. Restarting the server...`);
        restart();
      });
    } catch {
      // No such file.
    }
  }
  const configFile = findConfig(appDir);
  if (configFile) {
    watch(configFile, () => {
      regenerate();
      console.log('pexis.config changed. Restart pexis dev if you added a new folder, so it is watched.');
    });
  }

  const stop = async (): Promise<void> => {
    await context.dispose();
    child?.kill('SIGTERM');
    process.exit(0);
  };
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
}

/**
 * Every app gets AGENTS.md, which most coding assistants read. The ones that
 * need their own file get it too, chosen with --agent or asked for here.
 */
async function whichAgent(): Promise<AgentTool | null> {
  const names = Object.keys(AGENT_TOOLS) as AgentTool[];
  const given = option('agent');
  if (given !== undefined) {
    if (given === 'none') return null;
    if (!(names as string[]).includes(given)) fail(`Unknown --agent "${given}". Use ${[...names, 'none'].join(', ')}.`, 2);
    return given as AgentTool;
  }
  if (!process.stdin.isTTY) return null;
  const choices = [...names.map((n) => AGENT_TOOLS[n].name), 'Another, or none (Codex, Cursor, Copilot, Windsurf and most others read AGENTS.md as it is)'];
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Which AI coding assistant will you use?\n${choices.map((c, i) => `  ${i + 1}. ${c}`).join('\n')}\nNumber [${choices.length}]: `);
    const picked = Number(answer.trim() || choices.length);
    return picked >= 1 && picked <= names.length ? names[picked - 1]! : null;
  } finally {
    rl.close();
  }
}

/** `pexis ci`: asks which CI service (or takes --platform), then writes its workflow. */
async function ci(): Promise<void> {
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : '';
  };
  const repoRoot = git('rev-parse', '--show-toplevel') || root;
  const branch = git('symbolic-ref', '--short', 'refs/remotes/origin/HEAD').replace(/^origin\//, '') || git('branch', '--show-current') || 'main';
  const names = Object.keys(CI_PLATFORMS) as CiPlatform[];
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  try {
    let platform = option('platform') as CiPlatform | undefined;
    if (platform !== undefined && !names.includes(platform)) fail(`Unknown --platform "${platform}". Use ${names.join(', ')}.`, 2);
    if (!platform) {
      if (!rl) fail(`Usage: pexis ci --platform <${names.join('|')}> (or run it in a terminal to choose)`, 2);
      const found = existingCi(repoRoot);
      const fallback = found[0] ?? 'github';
      const list = names.map((n, i) => `  ${i + 1}. ${CI_PLATFORMS[n].name}${found.includes(n) ? ' (already set up here)' : ''}`).join('\n');
      const answer = (await rl.question(`Which CI service runs this app's checks?\n${list}\nNumber [${names.indexOf(fallback) + 1}]: `)).trim();
      const picked = Number(answer || names.indexOf(fallback) + 1);
      if (!(picked >= 1 && picked <= names.length)) fail(`Choose a number from 1 to ${names.length}.`, 2);
      platform = names[picked - 1]!;
    }
    const { lines, ok } = await writeCi({
      repoRoot,
      platform,
      project: readCiProject(root, repoRoot, branch),
      ask: rl ? (q) => rl.question(q) : null,
      read: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
      write: (path, content) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      },
    });
    console.log(lines.join('\n'));
    if (ok) console.log(`\nCommit the file${platform === 'github' ? 's' : ''} and push: ${CI_PLATFORMS[platform].name} runs the checks on every push to ${branch} and on every pull request.`);
    else process.exitCode = 1;
  } finally {
    rl?.close();
  }
}

/** `pexis infra`: asks where the app runs and with which IaC tool, then writes the files. */
async function infra(): Promise<void> {
  const git = (...args: string[]) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    return r.status === 0 ? r.stdout.trim() : '';
  };
  const repoRoot = git('rev-parse', '--show-toplevel') || root;
  const found = readCiProject(root, repoRoot);
  const lockDir = dirname(join(repoRoot, found.lockfile));
  const rl = process.stdin.isTTY ? createInterface({ input: process.stdin, output: process.stdout }) : null;
  const choose = async <T extends string>(question: string, options: readonly T[], label: (o: T) => string): Promise<T> => {
    if (options.length === 1) return options[0]!;
    const answer = (await rl!.question(`${question}\n${options.map((o, i) => `  ${i + 1}. ${label(o)}`).join('\n')}\nNumber [1]: `)).trim();
    const picked = Number(answer || 1);
    if (!(picked >= 1 && picked <= options.length)) fail(`Choose a number from 1 to ${options.length}.`, 2);
    return options[picked - 1]!;
  };
  try {
    const targets = Object.keys(INFRA_TARGETS) as InfraTarget[];
    let target = option('target') as InfraTarget | undefined;
    if (target !== undefined && !targets.includes(target)) fail(`Unknown --target "${target}". Use ${targets.join(', ')}.`, 2);
    if (!target && !rl) fail(`Usage: pexis infra --target <${targets.join('|')}> [--tool <name>] (or run it in a terminal to choose)`, 2);
    target ??= await choose('Where will the app run?', targets, (t) => INFRA_TARGETS[t].name);
    const tools = INFRA_TARGETS[target].tools as readonly InfraTool[];
    let tool = option('tool') as InfraTool | undefined;
    if (tool !== undefined && !tools.includes(tool)) fail(`--tool "${tool}" is not offered for ${target}. Use ${tools.join(', ')}.`, 2);
    if (!tool && !rl && tools.length > 1) fail(`Usage: pexis infra --target ${target} --tool <${tools.join('|')}>`, 2);
    tool ??= await choose('Which tool describes the infrastructure?', tools, (t) => INFRA_TOOLS[t].name);
    let pkgName: string | undefined;
    let jobs = false;
    try {
      const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; dependencies?: Record<string, string> };
      pkgName = pkg.name;
      // Lambda and Workers have no timers between requests, so an app with
      // jobs gets a schedule that wakes it.
      jobs = Object.hasOwn(pkg.dependencies ?? {}, '@pexis/jobs');
    } catch {
      // No package.json: the name falls back to a generic one.
    }
    let name = resourceName(pkgName);
    let region = defaultRegion(target);
    let ses = false;
    if (rl) {
      name = resourceName((await rl.question(`Name for its cloud resources [${name}]: `)).trim() || name);
      if (target !== 'docker' && target !== 'cloudflare') region = (await rl.question(`Region [${region}]: `)).trim() || region;
      if (target.startsWith('aws')) ses = /^y/i.test((await rl.question('Will it send email through Amazon SES, so its role may? [y/N] ')).trim());
    }
    const project = { name, region, ses, jobs, manager: found.manager, context: posixPath(relative(root, lockDir)) || '.', app: posixPath(relative(lockDir, root)) || '.' };
    const { lines, ok } = await writeManaged({
      command: 'infra',
      base: root,
      files: infraFiles(target, tool, project),
      ask: rl ? (q) => rl.question(q) : null,
      read: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : undefined),
      write: (path, content) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content);
      },
    });
    console.log(lines.join('\n'));
    const packages = devDependencies(target, tool);
    if (packages.length) {
      const add = { npm: ['install', '--save-dev'], pnpm: ['add', '--save-dev'], yarn: ['add', '--dev'], bun: ['add', '--dev'] }[found.manager];
      const command = `${found.manager} ${[...add, ...packages].join(' ')}`;
      const install = rl ? !/^n/i.test((await rl.question(`\n${INFRA_TOOLS[tool].name} needs ${packages.join(', ')} as dev dependencies. Install them now with ${found.manager}? [Y/n] `)).trim()) : false;
      if (install) {
        const run = spawnSync(found.manager, [...add, ...packages], { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
        if (run.status !== 0) fail(`Installing failed. Run it yourself: ${command}`);
      } else console.log(`\nInstall the dev dependencies it needs: ${command}`);
    }
    if (tool !== 'cdk' && tool !== 'wrangler') console.log(`\nNeeds ${INFRA_TOOLS[tool].install}.`);
    console.log(`\nNext:\n${nextSteps(target, tool, project).map((l) => `  ${l}`).join('\n')}`);
    if (!ok) process.exitCode = 1;
  } finally {
    rl?.close();
  }
}

const posixPath = (path: string) => path.split('\\').join('/');

interface AppLike extends AppPages {
  fetch(request: Request, connection?: { clientAddress?: string }): Promise<Response>;
  config: { origin: string; checks?: { overrides?: Record<string, 'error' | 'warning' | 'off'> } };
  checkRules?: readonly unknown[];
}

// The browser checks (Core Web Vitals, contrast, reflow) need the app on a real
// address and a browser. The app is served on a free local port for the run;
// the browser is Playwright's Chromium, which the app installs itself only if
// it wants these checks, so Pexis carries no browser.
async function browserFindings(app: AppLike, paths: string[], overrides: Record<string, 'error' | 'warning' | 'off'> | undefined) {
  type Playwright = { chromium: { launch(): Promise<{ newPage(options?: { viewport: { width: number; height: number } }): Promise<BrowserPage>; close(): Promise<void> }> } };
  let playwright: Playwright | undefined;
  for (const name of ['playwright', '@playwright/test']) {
    try {
      playwright = (await import(name)) as Playwright;
      break;
    } catch {
      // Try the next name.
    }
  }
  if (!playwright) fail('--browser needs Playwright: npm install --save-dev playwright && npx playwright install chromium');
  const server: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      // Only GET: the browser checks load pages and their files, nothing else.
      // The browser runs on this machine, so the app sees a local visitor, as in the other checks.
      const response = await app.fetch(new Request(new URL(url.pathname + url.search, app.config.origin), { headers: Object.entries(req.headers).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as [string, string]] : [])) }), { clientAddress: '127.0.0.1' });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  let browser: Awaited<ReturnType<Playwright['chromium']['launch']>> | undefined;
  try {
    browser = await playwright.chromium.launch().catch(() => fail('Could not start Chromium. Run: npx playwright install chromium'));
    // A phone's screen, for pages wider than it: 375 CSS pixels, as on most phones in use.
    const phone = await browser.newPage({ viewport: { width: 375, height: 812 } });
    return await checkInBrowser({ page: await browser.newPage(), phone, baseUrl: `http://127.0.0.1:${port}`, paths, ...(overrides ? { overrides } : {}) });
  } finally {
    await browser?.close();
    server.close();
  }
}

async function check(): Promise<void> {
  const { outDir, metafile, appFile } = await build('production', join(root, '.pexis', 'check'));
  const appDir = join(appFile, '..');
  // The layout's import rules: warnings while the standard settles.
  const structure = layerFindings(metafile, root, appDir, (await loadConfig(appDir)).config);
  const sourcePaths = sourcePathFindings(metafile, root, appDir);
  // The app is checked as it runs in development, with its .env files.
  const envFiles = readEnvFiles(appDir);
  for (const [key, value] of Object.entries(envFiles.vars)) process.env[key] = value;
  const loaded = (await import(pathToFileURL(join(outDir, 'app.js')).href).catch((error: Error) => {
    // A file read beside the source is the usual reason an app fails to load here.
    fail(sourcePaths.length ? `${error.message}\n\nThis may be why:\n${formatSourcePaths(sourcePaths)}` : error.message);
  })) as { default: AppLike };
  const app = loaded.default;
  if (!app || typeof app.fetch !== 'function') fail('The app file must default-export createApp({...}).');
  const overrides = app.config.checks?.overrides;
  const pages = await pagesOf(app);
  const report = await checkSite({
    handler: appHandler(app),
    origin: app.config.origin,
    ...pages,
    ...(overrides ? { overrides } : {}),
    ...(app.checkRules?.length ? { rules: app.checkRules as never } : {}),
  });
  if (flag('browser')) {
    // Every page read, those kept out of search and those found through a link included.
    const found = await browserFindings(app, [...report.pages, ...report.privatePages].map((u) => { const url = new URL(u); return url.pathname + url.search; }), overrides);
    report.findings.push(...found);
    report.errors = report.findings.filter((f) => f.severity === 'error').length;
    report.warnings = report.findings.filter((f) => f.severity === 'warning').length;
  }
  if (flag('json')) {
    console.log(JSON.stringify({ ...report, structure: [...structure, ...sourcePaths] }, null, 2));
  } else {
    console.log(formatReport(report));
    if (structure.length) {
      console.log(`\nProject structure (${structure.length} ${structure.length === 1 ? 'warning' : 'warnings'})`);
      for (const f of structure) console.log(`  warning  ${f.rule}  ${f.from} imports ${f.to}. ${f.message}`);
    }
    if (sourcePaths.length) console.log(`\nFiles found from the source folder (${sourcePaths.length} ${sourcePaths.length === 1 ? 'warning' : 'warnings'})\n${formatSourcePaths(sourcePaths)}`);
  }
  process.exit(report.errors > 0 ? 1 : 0);
}

// Each command's usage and what it does: the general help lists them all,
// and `pexis <command> --help` prints one, without running anything.
// flags are options alone; values are options followed by a value. Anything
// else that starts with "-" is refused before the command runs.
const COMMANDS: Record<string, { usage: string; text: string[]; flags?: string[]; values?: string[] }> = {
  new: {
    usage: 'new <folder> [--agent claude|gemini|none] [--no-install]',
    flags: ['no-install'],
    values: ['agent'],
    text: ['Create a starter app, with AGENTS.md for coding agents,', 'install it with the package manager you ran this from,', 'and offer to start it'],
  },
  dev: {
    usage: 'dev [--port 3000]',
    values: ['port'],
    text: ['Build, run, rebuild and restart on every change, and', 'reload open pages (with the dev toolbar plugin)'],
  },
  build: {
    usage: 'build [--minify] [--target node|bun|cloudflare]',
    flags: ['minify'],
    values: ['target'],
    text: ['Build for production (default target: node)'],
  },
  check: {
    usage: 'check [--json] [--browser]',
    flags: ['json', 'browser'],
    text: ['Build, then check every page; exits 1 on errors. With', '--browser, also loads each page in Chromium (Playwright,', 'installed by the app) for Core Web Vitals, contrast, and', 'pages wider than a phone\'s screen'],
  },
  infra: {
    usage: 'infra [--target <host>] [--tool <iac>]',
    values: ['target', 'tool'],
    text: [
      'Write the files to run the app on a host: a Dockerfile,',
      'and its infrastructure in Terraform/OpenTofu, AWS CDK,',
      'Pulumi, CloudFormation, SAM or Bicep (or wrangler.toml for',
      'Cloudflare). Targets: docker, cloudflare, aws-ec2,',
      'aws-lambda, cloud-run, azure-container-apps',
    ],
  },
  ci: {
    usage: 'ci [--platform <name>]',
    values: ['platform'],
    text: [
      'Write a CI workflow that installs, type-checks, tests,',
      'runs pexis check, builds and audits on every push: github,',
      'gitlab, bitbucket, azure, circleci, jenkins or travis. Asks',
      'before replacing a file it did not write',
    ],
  },
  routes: {
    usage: 'routes',
    text: ['List the pages and actions in pages/, actions/ and', 'controllers/, and write pexis.gen.ts'],
  },
  translate: {
    usage: 'translate --from <lang> [--dir messages]',
    values: ['from', 'dir'],
    text: [
      'Fill missing messages in <dir>/<lang>.json files with the',
      'model named by PEXIS_AI_PROVIDER and PEXIS_AI_MODEL, into',
      '<lang>.review.json files to check. Without a model, lists',
      'what is missing.',
    ],
  },
};
const APP_OPTION = '  --app <file>        The app file (default: app.tsx, app.ts, app.jsx or app.js)';
// Commands that build the app, and so read --app.
const READS_APP = new Set(['dev', 'build', 'check', 'routes']);

const help = `Usage: pexis <command>

${Object.values(COMMANDS)
  .map(({ usage, text }) => `  ${usage}\n${text.map((line) => `                      ${line}`).join('\n')}`)
  .join('\n')}

  pexis <command> --help prints one command's help.

${APP_OPTION}`;

/**
 * Why the command's arguments cannot be run as given, or null: an option it
 * does not take (a typo would otherwise be ignored, and the command run
 * without it), or one that needs a value and has none.
 */
function badOption(name: string, args: string[]): string | null {
  const { flags = [], values = [] } = COMMANDS[name]!;
  const takes = [...flags, ...values, ...(READS_APP.has(name) ? ['app'] : [])];
  const see = `See pexis ${name} --help.`;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!arg.startsWith('-')) continue;
    const option = arg.replace(/^--?/, '');
    if (arg.startsWith('--') && values.concat(READS_APP.has(name) ? ['app'] : []).includes(option)) {
      const value = args[i + 1];
      if (value === undefined || value.startsWith('-')) return `pexis ${name}: --${option} needs a value. ${see}`;
      i++;
      continue;
    }
    if (arg.startsWith('--') && flags.includes(option)) continue;
    const [before, after] = option.split(/=(.*)/s);
    const hint = arg.startsWith('--') && after !== undefined && takes.includes(before!) ? ` Write --${before} ${after}, with a space.` : '';
    const list = takes.length ? ` It takes ${takes.map((t) => `--${t}`).join(', ')}.` : ' It takes no options.';
    return `pexis ${name}: unknown option ${arg}.${hint}${list} ${see}`;
  }
  return null;
}

/** One command's help. */
function commandHelp(name: string): string {
  const { usage, text } = COMMANDS[name]!;
  return `Usage: pexis ${usage}${READS_APP.has(name) ? ' [--app <file>]' : ''}\n\n${text.map((line) => `  ${line}`).join('\n')}${READS_APP.has(name) ? `\n\n${APP_OPTION}` : ''}`;
}

try {
  // Asking for help never runs the command: `pexis dev --help` must not start a server.
  const helpFor = command && Object.hasOwn(COMMANDS, command) && (rest.includes('--help') || rest.includes('-h')) ? command : command === 'help' && rest[0] && Object.hasOwn(COMMANDS, rest[0]) ? rest[0] : null;
  if (helpFor) {
    console.log(commandHelp(helpFor));
    process.exit(0);
  }
  const refused = command && Object.hasOwn(COMMANDS, command) ? badOption(command, rest) : null;
  if (refused) fail(refused, 2);
  switch (command) {
    case 'new': {
      const target = rest.find((a) => !a.startsWith('--'));
      if (!target) fail('Usage: pexis new <folder>', 2);
      const dir = resolve(root, target);
      const written = scaffold(dir, { agent: await whichAgent() });
      console.log(`Created ${written.length} files in ${target}:\n${written.map((f) => `  ${f}`).join('\n')}`);
      // One step from nothing to a running site: install with the package
      // manager that ran this, then offer to start it. --no-install skips both.
      const manager = packageManager(process.env.npm_config_user_agent);
      if (flag('no-install')) {
        console.log(`\nNext:\n  cd ${target}\n  ${manager} install\n  ${runScript(manager, 'dev')}`);
        break;
      }
      console.log(`\nInstalling with ${manager}...`);
      const install = spawnSync(manager, ['install'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
      if (install.status !== 0) fail(`${manager} install failed. Fix the problem above, then:\n  cd ${target}\n  ${manager} install\n  ${runScript(manager, 'dev')}`);
      let start = false;
      if (process.stdin.isTTY) {
        const rl = createInterface({ input: process.stdin, output: process.stdout });
        try {
          start = !/^n/i.test((await rl.question('\nStart the site now? [Y/n] ')).trim());
        } finally {
          rl.close();
        }
      }
      if (!start) {
        console.log(`\nReady. Start it with:\n  cd ${target}\n  ${runScript(manager, 'dev')}`);
        break;
      }
      const dev = spawn(manager, manager === 'npm' ? ['run', 'dev'] : ['dev'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
      await new Promise<void>((done) => dev.on('exit', () => done()));
      break;
    }
    case 'dev':
      await dev();
      break;
    case 'build': {
      const target = (option('target') ?? 'node') as Target;
      if (!TARGETS.includes(target)) fail(`Unknown target "${target}". Use ${TARGETS.join(', ')}.`, 2);
      const { outDir: out, metafile, appFile } = await build('production', join(root, '.pexis', target === 'node' ? 'build' : target), target);
      const paths = formatSourcePaths(sourcePathFindings(metafile, root, join(appFile, '..')));
      if (paths) console.warn(`${paths}\n`);
      if (target === 'node') console.log(`Built into ${out}.\nRun it with: NODE_ENV=production node ${join(out, 'server.js')}`);
      if (target === 'bun') console.log(`Built into ${out}.\nRun it with: NODE_ENV=production bun ${join(out, 'server.js')}`);
      if (target === 'cloudflare') {
        console.log(
          [
            `Built ${join(out, 'worker.js')}.`,
            'Deploy it with Wrangler. In wrangler.toml:',
            '',
            `  main = ".pexis/cloudflare/worker.js"`,
            `  compatibility_date = "${new Date().toISOString().slice(0, 10)}"`,
            '  compatibility_flags = ["nodejs_compat"]',
            '  assets = { directory = ".pexis/cloudflare/public" }   # if the app has a public/ folder',
            '',
            'nodejs_compat gives Workers the AsyncLocalStorage that getContext() uses. Add cloudflare() from @pexis/cloudflare to your plugins to read bindings as ctx.cloudflare.',
          ].join('\n'),
        );
      }
      break;
    }
    case 'check':
      await check();
      break;
    case 'routes': {
      const appFile = findApp(root, option('app'));
      const found = await writeGeneratedModule(root, appFile);
      if (!found) {
        console.log('No pages/, actions/ or controllers/ folder, and no pexis.config.ts.');
        break;
      }
      const lines = [
        ...found.pages.map((p) => `${p.path.padEnd(30)} ${p.file}`),
        ...found.actions.map((a) => `${`action ${a.name}`.padEnd(30)} ${a.file}`),
        ...found.controllers.map((c) => `${'(its @Page and @Action)'.padEnd(30)} ${c}`),
      ];
      console.log(lines.length ? lines.join('\n') : 'The folders are empty.');
      console.log(`\nWrote ${GENERATED}.`);
      break;
    }
    case 'translate': {
      const from = option('from');
      if (!from) fail('Usage: pexis translate --from <lang> [--dir messages]', 2);
      const model = await loadModel(configFromEnv(process.env));
      const run = await translateFolder({ dir: resolve(root, option('dir') ?? 'messages'), from, model });
      console.log(run.lines.join('\n'));
      break;
    }
    case 'ci':
      await ci();
      break;
    case 'infra':
      await infra();
      break;
    case undefined:
    case 'help':
    case '--help':
    case '-h':
      console.log(help);
      break;
    default:
      fail(`Unknown command "${command}".\n\n${help}`, 2);
  }
} catch (error) {
  fail((error as Error).message);
}
