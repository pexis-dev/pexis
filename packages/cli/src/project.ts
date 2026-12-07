// Finding a project's app, generating its route list, and bundling it.

import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { DEFAULT_CONFIG, type PexisConfig } from './config.js';
import { discover, generateModule, type Discovered } from './routes.js';

export const APP_CANDIDATES = ['app.tsx', 'app.ts', 'app.jsx', 'app.js', 'src/app.tsx', 'src/app.ts', 'src/app.jsx', 'src/app.js'];

/**
 * The app file in a project: the one named, or the first of app.tsx, app.ts,
 * app.jsx and app.js, at the root or in src/. Throws when there is none.
 *
 * @category plugins
 * @param root The project's folder.
 * @param explicit A file named with --app, relative to root.
 * @returns The app file's full path.
 */
export function findApp(root: string, explicit?: string): string {
  if (explicit) {
    const full = join(root, explicit);
    if (!existsSync(full)) throw new Error(`No app file at ${explicit}.`);
    return full;
  }
  for (const candidate of APP_CANDIDATES) {
    const full = join(root, candidate);
    if (existsSync(full)) return full;
  }
  throw new Error(`No app file found. Create app.tsx that default-exports createApp({...}), or pass --app <file>.`);
}

/**
 * The name of the generated file of pages, actions and migrations, written
 * beside the app. Apps never commit it.
 *
 * @category plugins
 */
export const GENERATED = 'pexis.gen.ts';
export const CONFIG_FILES = ['pexis.config.ts', 'pexis.config.js', 'pexis.config.mjs'] as const;

/** The config file beside the app, if there is one. */
export function findConfig(appDir: string): string | null {
  for (const name of CONFIG_FILES) if (existsSync(join(appDir, name))) return join(appDir, name);
  return null;
}

/**
 * Puts the config file and line in front of an error about one of its values:
 * the value the message quotes is looked up in the file.
 */
export function locateInConfig(error: unknown, file: string): Error {
  const message = error instanceof Error ? error.message : String(error);
  const quoted = /"([^"]+)"/.exec(message)?.[1];
  const lines = readFileSync(file, 'utf8').split('\n');
  const index = quoted ? lines.findIndex((line) => line.includes(quoted)) : -1;
  return new Error(index === -1 ? `${basename(file)}: ${message}` : `${basename(file)}:${index + 1}: ${message}`);
}

/**
 * Reads pexis.config.ts, compiled with esbuild so it can be TypeScript, or the
 * default sources when there is none. Also reads pexis.config.js and
 * pexis.config.mjs. Throws, with the file and line when it can, when the file
 * does not compile or a value in it is refused.
 *
 * @category plugins
 * @param appDir The folder holding the app file.
 * @returns The config, and the config file's path, or null when there is none.
 */
export async function loadConfig(appDir: string): Promise<{ config: PexisConfig; file: string | null }> {
  const file = findConfig(appDir);
  if (!file) return { config: DEFAULT_CONFIG, file: null };
  const out = join(appDir, '.pexis', 'config.mjs');
  try {
    await esbuild.build({ entryPoints: [file], outfile: out, bundle: true, format: 'esm', platform: 'node', packages: 'external', logLevel: 'silent', absWorkingDir: appDir });
  } catch (error) {
    const errors = (error as { errors?: esbuild.Message[] }).errors;
    throw errors?.length ? new Error(formatErrors(errors)) : error;
  }
  // The query makes Node read the file again after it changes during pexis dev.
  let mod: { default?: unknown };
  try {
    mod = (await import(`${pathToFileURL(out).href}?v=${statSync(out).mtimeMs}`)) as { default?: unknown };
  } catch (error) {
    // A helper such as files() refused a value while the config ran.
    throw locateInConfig(error, file);
  }
  const config = mod.default as PexisConfig | undefined;
  if (!config || !Array.isArray(config.sources)) {
    throw new Error(`${basename(file)} must export default defineConfig({ sources: [...] }), using files() and controllers() from @pexis/cli/config.`);
  }
  return { config, file };
}

/** Folders to watch during pexis dev: the ones the sources read. */
export function watchedFolders(config: PexisConfig): string[] {
  const out = new Set<string>();
  if (config.migrations !== null) out.add(config.migrations ?? 'migrations');
  for (const s of config.sources) {
    if (s.kind === 'files') {
      if (s.pages) out.add(s.pages);
      if (s.actions) out.add(s.actions);
    } else if (s.kind === 'module') {
      out.add(s.dir);
    } else {
      for (const pattern of s.patterns) {
        const segments = pattern.split('/');
        const first = segments.findIndex((seg) => /[*?[\]{}]/.test(seg));
        out.add((first === -1 ? segments : segments.slice(0, first)).join('/'));
      }
    }
  }
  return [...out].filter(Boolean);
}

/**
 * Writes pexis.gen.ts beside the app and returns what was found. Without a
 * config file, only when one of the standard folders exists (null otherwise).
 * Only rewrites the file when its content changes, so watchers do not loop.
 *
 * @category plugins
 * @param root The project's folder.
 * @param appFile The app file's full path, from findApp().
 */
export async function writeGeneratedModule(root: string, appFile: string): Promise<Discovered | null> {
  const appDir = join(appFile, '..');
  const { config, file } = await loadConfig(appDir);
  if (!file && !['pages', 'actions', 'controllers'].some((folder) => existsSync(join(appDir, folder)))) return null;
  let found: Discovered;
  try {
    found = discover(appDir, config);
  } catch (error) {
    throw file ? locateInConfig(error, file) : error;
  }
  const target = join(appDir, GENERATED);
  const content = generateModule(found);
  const current = existsSync(target) ? readFileSync(target, 'utf8') : null;
  if (current !== content) writeFileSync(target, content);
  return found;
}

export type Target = 'node' | 'bun' | 'cloudflare';
export const TARGETS: readonly Target[] = ['node', 'bun', 'cloudflare'];

// PEXIS_TRUSTED_PROXIES: how many proxies in front of the server append to
// X-Forwarded-For, for the client address used by rate limiting.
// PEXIS_ORIGIN_HOSTS: host names a proxy sends in place of the public one
// (a Lambda function URL's behind CloudFront). PEXIS_ORIGIN_SECRET: the
// secret header the proxy adds, so nothing reaches the server around it.
// PEXIS_CLIENT_ADDRESS_FROM: "cloudfront" or "lambda", where X-Forwarded-For
// cannot be trusted at any count.
const ENTRY: Record<Target, string[]> = {
  node: [
    "import { serve } from '@pexis/node';",
    'const port = Number(process.env.PORT ?? 3000);',
    "const hostname = process.env.HOST ?? 'localhost';",
    'const trustedProxies = Number(process.env.PEXIS_TRUSTED_PROXIES ?? 0);',
    "const originHosts = (process.env.PEXIS_ORIGIN_HOSTS ?? '').split(',').filter(Boolean);",
    'const originSecret = process.env.PEXIS_ORIGIN_SECRET || undefined;',
    'const clientAddressFrom = process.env.PEXIS_CLIENT_ADDRESS_FROM || undefined;',
    'const server = serve(app, { port, hostname, trustedProxies, originHosts, ...(originSecret ? { originSecret } : {}), ...(clientAddressFrom ? { clientAddressFrom } : {}), publicDir: PUBLIC_DIR });',
    // Said once the port is really open, so a taken port never looks like success.
    'server.on(\'listening\', () => console.log(`Pexis app running at http://${hostname}:${port}`));',
    'server.on(\'error\', (error) => {',
    '  if (error.code !== \'EADDRINUSE\') throw error;',
    '  console.error(`Port ${port} is already in use. Stop the other server, or run with PORT set to another port.`);',
    '  process.exit(1);',
    '});',
  ],
  bun: [
    "import { serve } from '@pexis/bun';",
    'const port = Number(process.env.PORT ?? 3000);',
    "const hostname = process.env.HOST ?? 'localhost';",
    'const trustedProxies = Number(process.env.PEXIS_TRUSTED_PROXIES ?? 0);',
    // Bun opens the port inside serve() and throws there if it is taken.
    'try {',
    '  serve(app, { port, hostname, trustedProxies, publicDir: PUBLIC_DIR });',
    '} catch (error) {',
    '  if (error?.code !== \'EADDRINUSE\') throw error;',
    '  console.error(`Port ${port} is already in use. Stop the other server, or run with PORT set to another port.`);',
    '  process.exit(1);',
    '}',
    'console.log(`Pexis app running on Bun at http://${hostname}:${port}`);',
  ],
  cloudflare: ["import { worker } from '@pexis/cloudflare';", 'export default worker(app);'],
};

/**
 * Copies public/ into a build, leaving out what is never served: dotfiles and
 * HTML (a page belongs in pages/). The same set on every host, Cloudflare too.
 */
export function copyPublicFiles(appFile: string, outDir: string): boolean {
  const source = join(appFile, '..', 'public');
  if (!existsSync(source)) return false;
  const target = join(outDir, 'public');
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, {
    recursive: true,
    filter: (path) => {
      const name = basename(path);
      return !name.startsWith('.') && !/\.(x?html?)$/i.test(name);
    },
  });
  return true;
}

/**
 * Workers cannot read files, so when the worker uses agentTools() from
 * @pexis/client, the browser library goes into the static assets at the
 * address the plugin serves it from on other hosts.
 */
export function copyAgentTools(root: string, outDir: string): boolean {
  const worker = join(outDir, 'worker.js');
  if (!existsSync(worker) || !readFileSync(worker, 'utf8').includes('/pexis/agent-tools.js')) return false;
  let client: string;
  try {
    client = createRequire(join(root, 'package.json')).resolve('@pexis/client');
  } catch {
    return false;
  }
  mkdirSync(join(outDir, 'public', 'pexis'), { recursive: true });
  cpSync(client, join(outDir, 'public', 'pexis', 'client.js'));
  return true;
}

/**
 * The module a production server on Node or Bun imports first. Packages stay
 * in node_modules there, so the build's define never reaches them: they read
 * NODE_ENV when they load. Imports run before any of a module's own code, so
 * setting it in the server entry itself would come too late; a module of its
 * own, imported first, runs before every package.
 */
const PRODUCTION_ENV = 'production-env.js';
const PRODUCTION_ENV_SOURCE = [
  '// Written by `pexis build`. The server imports this before anything else, so a',
  '// production build started without NODE_ENV still runs as production: no',
  '// development outbox, dev toolbar or other development-only feature. Set',
  '// NODE_ENV yourself to choose otherwise.',
  "process.env.NODE_ENV ??= 'production';",
  '',
].join('\n');

/** Keeps the server's import of production-env.js as it is, next to server.js in the build. */
const productionEnvPlugin = (outDir: string): esbuild.Plugin => ({
  name: 'pexis-production-env',
  setup(build) {
    build.onStart(() => {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, PRODUCTION_ENV), PRODUCTION_ENV_SOURCE);
    });
    build.onResolve({ filter: /^\.\/production-env\.js$/ }, (args) => ({ path: args.path, external: true }));
  },
});

function serverEntry(outDir: string, appFile: string, target: Target, mode: 'development' | 'production'): string {
  // Written beside the output folder, not in it, so builds contain only built files.
  const entryDir = join(outDir, '..');
  mkdirSync(entryDir, { recursive: true });
  const entry = join(entryDir, `${basename(outDir)}-server-entry.ts`);
  const importPath = relative(entryDir, appFile).split(sep).join('/');
  writeFileSync(
    entry,
    [
      `// Generated by \`pexis\`: serves the app on ${target}.`,
      // First, so it runs before the app and every package it imports.
      ...(mode === 'production' && target !== 'cloudflare' ? [`import './${PRODUCTION_ENV}';`] : []),
      `import pexisApp from ${JSON.stringify(importPath.startsWith('.') ? importPath : `./${importPath}`)};`,
      // In development the dev toolbar wraps the app. The app never imports it,
      // so it stays a dev dependency; an app without it still runs.
      ...(mode === 'development' && target !== 'cloudflare'
        ? [
            'let app = pexisApp;',
            'try {',
            "  app = (await import('@pexis/devtools')).withDevtools(pexisApp);",
            '} catch (error) {',
            "  if (error?.code !== 'ERR_MODULE_NOT_FOUND' || !String(error.message).includes('@pexis/devtools')) throw error;",
            '}',
          ]
        : ['const app = pexisApp;']),
      // Built: the copy beside server.js. In development: the app's own public/, so edits show at once.
      ...(target === 'cloudflare'
        ? []
        : mode === 'production'
          ? ["import { fileURLToPath } from 'node:url';", "const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));"]
          : [`const PUBLIC_DIR = ${JSON.stringify(join(appFile, '..', 'public'))};`]),
      ...ENTRY[target],
      '',
    ].join('\n'),
  );
  return entry;
}

/**
 * What to bundle, and how, for bundleOptions().
 *
 * @category plugins
 */
export interface BundleOptions {
  /** The project's folder: esbuild's working folder. */
  root: string;
  /** The app file's full path, from findApp(). */
  appFile: string;
  /** The folder the build is written to. The server entry file is written beside it, not in it. */
  outDir: string;
  /**
   * "production" turns off development-only features: it replaces
   * process.env.NODE_ENV with "production" in the bundled code, and on Node
   * and Bun the server sets NODE_ENV to "production" at start when it is
   * unset, for the packages left in node_modules. "development" also wraps the
   * app in the dev toolbar when @pexis/devtools is installed (not on
   * Cloudflare).
   */
  mode: 'development' | 'production';
  /**
   * Minifies the output.
   *
   * @default false
   */
  minify?: boolean;
  /** Where the build will run. Default node. */
  target?: Target;
}

/**
 * `import text from './fill.js?raw'`: the file's contents as a string, bundled
 * into the app. Vite and Vitest read the same suffix, so tests import it too.
 * For files the server uses rather than serves (a script it injects, an SQL
 * query); files people download go in public/.
 */
export const rawTextPlugin: esbuild.Plugin = {
  name: 'pexis-raw',
  setup(build) {
    build.onResolve({ filter: /\?raw$/ }, (args) => {
      const file = args.path.slice(0, -'?raw'.length);
      if (!file.startsWith('.') && !isAbsolute(file)) return { errors: [{ text: `"${args.path}": ?raw takes a path relative to the importing file, such as ./fill.js?raw.` }] };
      return { path: isAbsolute(file) ? file : join(args.resolveDir, file), namespace: 'pexis-raw' };
    });
    build.onLoad({ filter: /.*/, namespace: 'pexis-raw' }, (args) => {
      if (!existsSync(args.path)) return { errors: [{ text: `No file at ${relative(process.cwd(), args.path)} to import with ?raw.` }] };
      // Watched, so pexis dev rebuilds when the file changes.
      return { contents: readFileSync(args.path, 'utf8'), loader: 'text', watchFiles: [args.path] };
    });
  },
};

/**
 * The esbuild options that bundle an app with a server entry for its host.
 * Writes that entry file beside the output folder.
 *
 * On Node and Bun, only the app's own code is bundled and dependencies stay in
 * node_modules; for Cloudflare Workers, everything goes into one worker file.
 *
 * @category plugins
 * @param options What to bundle, and how.
 * @returns Options to pass to esbuild's build() or context().
 */
export function bundleOptions(options: BundleOptions): esbuild.BuildOptions {
  const production = options.mode === 'production';
  const target = options.target ?? 'node';
  const common: esbuild.BuildOptions = {
    absWorkingDir: options.root,
    outdir: options.outDir,
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: '@pexis/core',
    sourcemap: true,
    minify: options.minify ?? false,
    logLevel: 'silent',
    plugins: [rawTextPlugin],
    // Production builds turn off development-only features such as the dev
    // toolbar. This reaches only bundled code: all of it on Cloudflare, only the
    // app's own on Node and Bun (see production-env.js below).
    define: production ? { 'process.env.NODE_ENV': '"production"' } : {},
  };
  if (target === 'cloudflare') {
    // Workers run one self-contained file: bundle every dependency.
    return {
      ...common,
      entryPoints: { worker: serverEntry(options.outDir, options.appFile, target, options.mode) },
      platform: 'neutral',
      conditions: ['workerd', 'worker', 'browser', 'import', 'default'],
      mainFields: ['module', 'main'],
      // Node built-ins come from the nodejs_compat flag at runtime, and
      // cloudflare:* modules (such as cloudflare:workers for env) from Workers itself.
      external: ['node:*', 'cloudflare:*'],
      target: 'es2023',
    };
  }
  return {
    ...common,
    // The define above reaches only bundled code; the packages left external
    // get NODE_ENV from production-env.js, which the server imports first.
    ...(production ? { plugins: [rawTextPlugin, productionEnvPlugin(options.outDir)] } : {}),
    entryPoints: { app: options.appFile, server: serverEntry(options.outDir, options.appFile, target, options.mode) },
    // Dependencies stay in node_modules; only the app's own code is bundled.
    packages: 'external',
    platform: 'node',
    target: 'node22',
  };
}

export function formatErrors(errors: esbuild.Message[]): string {
  return errors
    .map((e) => (e.location ? `${e.location.file}:${e.location.line}:${e.location.column}: ${e.text}` : e.text))
    .join('\n');
}
