import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { copyAgentTools, copyPublicFiles, writeGeneratedModule } from '../src/project.js';
import { controllers, defineConfig, files, module } from '../src/config.js';
import { discover, generateModule, pathForFile, scanActions, scanControllers, scanPages } from '../src/routes.js';
import { scaffold } from '../src/scaffold.js';

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), 'pexis-cli-'));
  dirs.push(dir);
  return dir;
};
const touch = (root: string, file: string) => {
  mkdirSync(join(root, file, '..'), { recursive: true });
  writeFileSync(join(root, file), 'export default null;');
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('file-based routing', () => {
  it('maps file names to paths', () => {
    expect(pathForFile('index.tsx')).toBe('/');
    expect(pathForFile('menu.tsx')).toBe('/menu');
    expect(pathForFile('menu/index.tsx')).toBe('/menu');
    expect(pathForFile('menu/[dish].tsx')).toBe('/menu/:dish');
    expect(pathForFile('docs/[...rest].jsx')).toBe('/docs/*');
    expect(pathForFile('a/[x]/b/[y].ts')).toBe('/a/:x/b/:y');
  });

  it('rejects invalid segments and rest segments that are not last', () => {
    expect(() => pathForFile('docs/[...rest]/more.tsx')).toThrow(/must be the last/);
    expect(() => pathForFile('my page.tsx')).toThrow(/not a valid path segment/);
    expect(() => pathForFile('[1bad].tsx')).toThrow(/not a valid path segment/);
  });

  it('scans pages/, skipping private files, tests and type declarations', () => {
    const root = temp();
    for (const f of ['pages/index.tsx', 'pages/menu/[dish].tsx', 'pages/_layout.tsx', 'pages/_parts/card.tsx', 'pages/.hidden.tsx', 'pages/menu.test.tsx', 'pages/types.d.ts', 'pages/notes.md']) touch(root, f);
    expect(scanPages(root)).toEqual([
      { file: 'pages/index.tsx', path: '/' },
      { file: 'pages/menu/[dish].tsx', path: '/menu/:dish' },
    ]);
    expect(scanPages(temp())).toEqual([]);
  });

  it('refuses two files that claim the same route', () => {
    const root = temp();
    touch(root, 'pages/menu.tsx');
    touch(root, 'pages/menu/index.tsx');
    expect(() => scanPages(root)).toThrow(/both map to \/menu/);
    const other = temp();
    touch(other, 'pages/[a].tsx');
    touch(other, 'pages/[b].tsx');
    expect(() => scanPages(other)).toThrow(/both map to/);
  });

  it('generates a plain, readable module and only rewrites it when it changes', async () => {
    const module = generateModule({ pages: [{ file: 'pages/menu/[dish].tsx', path: '/menu/:dish' }], actions: [{ file: 'actions/book_table.ts', name: 'book_table' }], controllers: [] });
    expect(module).toContain("import page0 from './pages/menu/[dish].js';");
    expect(module).toContain('actionFile("actions/book_table.ts", "book_table", action0),');
    expect(module).not.toContain('@pexis/decorators');
    const root = temp();
    touch(root, 'app.tsx');
    touch(root, 'pages/index.tsx');
    expect((await writeGeneratedModule(root, join(root, 'app.tsx')))?.pages).toHaveLength(1);
    const first = readFileSync(join(root, 'pexis.gen.ts'), 'utf8');
    expect(first).toContain('atPath("/", page0)');
    expect(first).toContain("from '@pexis/core'");
    await writeGeneratedModule(root, join(root, 'app.tsx'));
    expect(readFileSync(join(root, 'pexis.gen.ts'), 'utf8')).toBe(first);
    expect(await writeGeneratedModule(temp(), join(temp(), 'app.tsx'))).toBeNull();
  });
});

describe('actions/ and controllers/', () => {
  it('finds one action per file, named after it, in any subfolder', () => {
    const root = temp();
    for (const f of ['actions/book_table.ts', 'actions/bookings/cancel_booking.ts', 'actions/_helpers.ts', 'actions/book_table.test.ts']) touch(root, f);
    expect(scanActions(root)).toEqual([
      { file: 'actions/book_table.ts', name: 'book_table' },
      { file: 'actions/bookings/cancel_booking.ts', name: 'cancel_booking' },
    ]);
    expect(scanActions(temp())).toEqual([]);
  });

  it('refuses file names that cannot be action names, and the same name twice', () => {
    const bad = temp();
    touch(bad, 'actions/BookTable.ts');
    expect(() => scanActions(bad)).toThrow(/named after its action/);
    const twice = temp();
    touch(twice, 'actions/a/go.ts');
    touch(twice, 'actions/b/go.ts');
    expect(() => scanActions(twice)).toThrow(/both named go/);
  });

  it('adds controller classes through @pexis/decorators', () => {
    const root = temp();
    touch(root, 'controllers/bookings.tsx');
    expect(scanControllers(root)).toEqual(['controllers/bookings.tsx']);
    const module = generateModule({ pages: [], actions: [], controllers: ['controllers/bookings.tsx'] });
    expect(module).toContain("import { fromControllers } from '@pexis/decorators';");
    expect(module).toContain('const controllers = fromControllers(controller0);');
    expect(module).toContain('  ...controllers.pages,');
    expect(module).toContain('  ...controllers.actions,');
  });
});

describe('pexis.config.ts sources', () => {
  it('reads pages and actions from configured folders, with a base path per area', () => {
    const root = temp();
    for (const f of ['pages/index.tsx', 'modules/marketing/pages/index.tsx', 'modules/marketing/pages/offers.tsx', 'modules/marketing/actions/join_list.ts', 'actions/book_table.ts']) touch(root, f);
    const found = discover(root, defineConfig({ sources: [files(), files({ pages: 'modules/marketing/pages', actions: 'modules/marketing/actions', base: '/marketing' })] }));
    expect(found.pages.map((p) => p.path)).toEqual(['/', '/marketing', '/marketing/offers']);
    expect(found.actions.map((a) => a.name)).toEqual(['book_table', 'join_list']);
  });

  it('finds controller classes by folder or by a pattern that starts with a folder', () => {
    const root = temp();
    for (const f of ['modules/billing/invoices.controller.ts', 'modules/billing/deep/refunds.controller.ts', 'modules/billing/helpers.ts', 'modules/other/x.controller.ts']) touch(root, f);
    expect(scanControllers(root, ['modules/billing/**/*.controller.ts'])).toEqual(['modules/billing/deep/refunds.controller.ts', 'modules/billing/invoices.controller.ts']);
    expect(scanControllers(root, ['modules/billing/*.controller.ts'])).toEqual(['modules/billing/invoices.controller.ts']);
    expect(scanControllers(root, ['modules/billing'])).toHaveLength(3);
  });

  it('refuses sources that reach outside the app, scan everything, or overlap', () => {
    const root = temp();
    for (const f of ['pages/index.tsx', 'site/index.tsx', 'actions/go.ts', 'more/go.ts']) touch(root, f);
    expect(() => scanControllers(root, ['**/*.controller.ts'])).toThrow(/start the pattern with a folder/);
    expect(() => scanControllers(root, ['../elsewhere'])).toThrow(/inside the app/);
    expect(() => scanControllers(root, ['/etc'])).toThrow(/inside the app/);
    expect(() => scanControllers(root, ['node_modules/x'])).toThrow(/build manages/);
    expect(() => scanControllers(root, ['src/{a,b}/*.ts'])).toThrow(/only \* \(within a name\)/);
    expect(() => files({ base: 'marketing/' })).toThrow(/such as \/marketing/);
    expect(() => controllers()).toThrow(/at least one/);
    expect(() => discover(root, { sources: [files(), files({ pages: 'site', actions: null })] })).toThrow(/both map to \//);
    expect(() => discover(root, { sources: [files(), files({ pages: null, actions: 'more' })] })).toThrow(/both named go/);
    expect(() => discover(root, { sources: [files(), files({ pages: 'pages', actions: null, base: '/again' })] })).toThrow(/in two sources/);
    expect(() => discover(root, { sources: [{ kind: 'routes' } as never] })).toThrow(/unknown source/);
  });

  it('loads pexis.config.ts, TypeScript included, and explains a bad one', async () => {
    // Inside the repository, so the config can import @pexis/cli/config.
    const cache = join(process.cwd(), 'node_modules', '.cache');
    mkdirSync(cache, { recursive: true });
    const root = mkdtempSync(join(cache, 'pexis-config-'));
    dirs.push(root);
    touch(root, 'app.tsx');
    touch(root, 'site/home.tsx');
    writeFileSync(join(root, 'pexis.config.ts'), "import { defineConfig, files } from '@pexis/cli/config';\nconst base: string = '/shop';\nexport default defineConfig({ sources: [files({ pages: 'site', actions: null, base })] });\n");
    const found = await writeGeneratedModule(root, join(root, 'app.tsx'));
    expect(found?.pages).toEqual([{ file: 'site/home.tsx', path: '/shop/home' }]);
    expect(readFileSync(join(root, 'pexis.gen.ts'), 'utf8')).toContain('atPath("/shop/home", page0)');
    writeFileSync(join(root, 'pexis.config.ts'), 'export default { pages: "site" };\n');
    await expect(writeGeneratedModule(root, join(root, 'app.tsx'))).rejects.toThrow(/must export default defineConfig/);
    // Mistakes name the file and line.
    writeFileSync(join(root, 'pexis.config.ts'), "import { defineConfig, files } from '@pexis/cli/config';\n\nexport default defineConfig({\n  sources: [files({ pages: '../outside' })],\n});\n");
    await expect(writeGeneratedModule(root, join(root, 'app.tsx'))).rejects.toThrow(/^pexis\.config\.ts:4: files\(\{ pages \}\) "\.\.\/outside" must be a folder inside the app/);
    writeFileSync(join(root, 'pexis.config.ts'), "import { defineConfig, files } from '@pexis/cli/config';\nexport default defineConfig({\n  sources: [files({ base: 'shop/' })],\n});\n");
    await expect(writeGeneratedModule(root, join(root, 'app.tsx'))).rejects.toThrow(/^pexis\.config\.ts:3: files\(\{ base: "shop\/" \}\)/);
    writeFileSync(join(root, 'pexis.config.ts'), "export default {\n  sources: [,,\n");
    await expect(writeGeneratedModule(root, join(root, 'app.tsx'))).rejects.toThrow(/pexis\.config\.ts:\d+:\d+: /);
  });
});

describe('pexis new', () => {
  it('creates a starter and refuses a folder that is not empty', () => {
    const dir = join(temp(), 'my site');
    expect(scaffold(dir).sort()).toEqual(['.gitignore', 'AGENTS.md', 'actions/say_hello.ts', 'app.tsx', 'components/callout.tsx', 'layouts/site.tsx', 'lib/greeting.ts', 'package.json', 'pages/index.tsx', 'tsconfig.json']);
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name).toBe('my-site');
    const odd = join(temp(), '--My  Café--site--');
    scaffold(odd);
    expect(JSON.parse(readFileSync(join(odd, 'package.json'), 'utf8')).name).toBe('my-caf-site');
    expect(() => scaffold(dir)).toThrow(/not empty/);
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('node_modules/@pexis/core/AGENTS.md');
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
  });

  it('asks for the Pexis packages at the version of the command that created it', () => {
    // A fixed number here once pinned new apps to 0.0.0, the placeholder that reserved the name on npm.
    const own = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    const dir = join(temp(), 'versions');
    scaffold(dir);
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const ours = Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).filter(([name]) => name.startsWith('@pexis/'));
    expect(ours.map(([name]) => name).sort()).toEqual(['@pexis/cli', '@pexis/core', '@pexis/devtools', '@pexis/markdown', '@pexis/node', '@pexis/openapi', '@pexis/site-files']);
    for (const [, range] of ours) expect(range).toBe(`^${own}`);
    // pexis dev adds the toolbar, so a production install leaves it out.
    expect(Object.keys(pkg.devDependencies)).toContain('@pexis/devtools');
    // npm 11 runs esbuild's install script, which @pexis/cli brings, without a warning; nothing else.
    expect(pkg.allowScripts).toEqual({ esbuild: true });
  });

  it('adds a bridge file only for assistants that do not read AGENTS.md themselves', () => {
    const claude = join(temp(), 'a');
    expect(scaffold(claude, { agent: 'claude' })).toContain('CLAUDE.md');
    expect(readFileSync(join(claude, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n');
    const gemini = join(temp(), 'b');
    scaffold(gemini, { agent: 'gemini' });
    expect(JSON.parse(readFileSync(join(gemini, '.gemini/settings.json'), 'utf8'))).toEqual({ context: { fileName: ['AGENTS.md', 'GEMINI.md'] } });
  });
});

describe('build targets', () => {
  it('bundle everything for Cloudflare and keep dependencies external for Node and Bun', async () => {
    const { bundleOptions } = await import('../src/project.js');
    const root = temp();
    touch(root, 'app.tsx');
    const cf = bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'cloudflare'), mode: 'production', target: 'cloudflare' });
    expect(cf.packages).toBeUndefined();
    expect(cf.platform).toBe('neutral');
    expect(cf.conditions).toContain('workerd');
    expect(cf.external).toEqual(['node:*', 'cloudflare:*']);
    expect(Object.keys(cf.entryPoints as Record<string, string>)).toEqual(['worker']);
    expect(readFileSync((cf.entryPoints as Record<string, string>).worker!, 'utf8')).toContain('export default worker(app);');
    for (const target of ['node', 'bun'] as const) {
      const o = bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', target), mode: 'production', target });
      expect(o.packages).toBe('external');
      expect(readFileSync((o.entryPoints as Record<string, string>).server!, 'utf8')).toContain(`from '@pexis/${target}'`);
      expect(o.define).toEqual({ 'process.env.NODE_ENV': '"production"' });
      expect(readFileSync((o.entryPoints as Record<string, string>).server!, 'utf8')).toContain('process.env.PEXIS_TRUSTED_PROXIES');
    }
    expect(bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'build'), mode: 'production' }).jsxImportSource).toBe('@pexis/core');
  });

  it('a production server sets NODE_ENV before any package in node_modules reads it, when it is not set', async () => {
    // Packages stay external on Node, so the define never reaches them: a
    // server started without NODE_ENV once served the development outbox.
    const esbuild = await import('esbuild');
    const { bundleOptions } = await import('../src/project.js');
    const root = temp();
    const write = (file: string, text: string) => {
      mkdirSync(join(root, file, '..'), { recursive: true });
      writeFileSync(join(root, file), text);
    };
    write('package.json', '{"type":"module"}');
    write('node_modules/probe/package.json', '{"name":"probe","type":"module","exports":"./index.js"}');
    write('node_modules/probe/index.js', 'export const seen = process.env.NODE_ENV;\n');
    // Stands in for @pexis/node: reports what the app and the package saw, then stops.
    write('node_modules/@pexis/node/package.json', '{"name":"@pexis/node","type":"module","exports":"./index.js"}');
    write('node_modules/@pexis/node/index.js', 'export function serve(app) { console.log(JSON.stringify(app)); process.exit(0); }\n');
    write('app.ts', "import { seen } from 'probe';\nexport default { seen, own: process.env.NODE_ENV };\n");
    const outDir = join(root, '.pexis', 'build');
    const options = bundleOptions({ root, appFile: join(root, 'app.ts'), outDir, mode: 'production' });
    expect(options.plugins!.map((p) => p.name)).toEqual(['pexis-raw', 'pexis-production-env']);
    await esbuild.build(options);
    // Its own import, first: imports run before the module's own code.
    expect(readFileSync(join(outDir, 'server.js'), 'utf8')).toMatch(/^(?:\/\/[^\n]*\n)*import "\.\/production-env\.js";/);
    const run = (env: Record<string, string>) => {
      const clean = { ...process.env };
      delete clean.NODE_ENV;
      const result = spawnSync(process.execPath, [join(outDir, 'server.js')], { cwd: root, env: { ...clean, ...env }, encoding: 'utf8' });
      expect(result.stderr).toBe('');
      return JSON.parse(result.stdout) as { seen: string; own: string };
    };
    expect(run({})).toEqual({ seen: 'production', own: 'production' });
    // A NODE_ENV set on purpose is left alone.
    expect(run({ NODE_ENV: 'staging' }).seen).toBe('staging');
    // Development builds and Workers (which bundle every package) do without it.
    expect(readFileSync((bundleOptions({ root, appFile: join(root, 'app.ts'), outDir: join(root, '.pexis', 'dev'), mode: 'development' }).entryPoints as Record<string, string>).server!, 'utf8')).not.toContain('production-env');
    expect(readFileSync((bundleOptions({ root, appFile: join(root, 'app.ts'), outDir: join(root, '.pexis', 'cloudflare'), mode: 'production', target: 'cloudflare' }).entryPoints as Record<string, string>).worker!, 'utf8')).not.toContain('production-env');
  });

  it('builds JSX with the core and serves with @pexis/node', async () => {
    const { bundleOptions } = await import('../src/project.js');
    const root = temp();
    touch(root, 'app.tsx');
    const o = bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'build'), mode: 'production' });
    expect(o.jsxImportSource).toBe('@pexis/core');
    expect(readFileSync((o.entryPoints as Record<string, string>).server!, 'utf8')).toContain("from '@pexis/node'");
  });
});

describe('text files with ?raw (PEX-128)', () => {
  it('bundles the file as a string, and refuses a package path', async () => {
    const esbuild = await import('esbuild');
    const { rawTextPlugin } = await import('../src/project.js');
    const root = temp();
    mkdirSync(join(root, 'lib'), { recursive: true });
    writeFileSync(join(root, 'lib', 'fill.js'), 'document.title = `filled`;\n');
    writeFileSync(join(root, 'app.ts'), "import fill from './lib/fill.js?raw';\nexport default fill;\n");
    const built = await esbuild.build({ entryPoints: [join(root, 'app.ts')], bundle: true, format: 'esm', write: false, logLevel: 'silent', plugins: [rawTextPlugin] });
    const module = await import(`data:text/javascript,${encodeURIComponent(built.outputFiles[0]!.text)}`);
    expect(module.default).toBe('document.title = `filled`;\n');

    writeFileSync(join(root, 'bad.ts'), "import x from 'some-package/file.txt?raw';\nexport default x;\n");
    await expect(esbuild.build({ entryPoints: [join(root, 'bad.ts')], bundle: true, write: false, logLevel: 'silent', plugins: [rawTextPlugin] })).rejects.toThrow(/relative to the importing file/);
  });

  it('is part of every build, and new apps get its types', async () => {
    const { bundleOptions } = await import('../src/project.js');
    const root = temp();
    touch(root, 'app.tsx');
    expect(bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'build'), mode: 'production' }).plugins!.map((p) => p.name)).toContain('pexis-raw');
    expect(bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'dev'), mode: 'development' }).plugins!.map((p) => p.name)).toEqual(['pexis-raw']);
    const app = join(temp(), 'app');
    scaffold(app);
    expect(JSON.parse(readFileSync(join(app, 'tsconfig.json'), 'utf8')).compilerOptions.types).toEqual(['node', '@pexis/cli/raw']);
  });
});

describe('public/ in builds', () => {
  it('copies what is served and leaves out dotfiles and HTML', () => {
    const root = temp();
    for (const f of ['app.tsx', 'public/logo.svg', 'public/fonts/a.woff2', 'public/.env', 'public/.well-known/x', 'public/old.html']) touch(root, f);
    const out = join(root, '.pexis', 'build');
    expect(copyPublicFiles(join(root, 'app.tsx'), out)).toBe(true);
    expect(existsSync(join(out, 'public', 'logo.svg'))).toBe(true);
    expect(existsSync(join(out, 'public', 'fonts', 'a.woff2'))).toBe(true);
    for (const f of ['.env', '.well-known', 'old.html']) expect(existsSync(join(out, 'public', f)), f).toBe(false);
    expect(copyPublicFiles(join(temp(), 'app.tsx'), out)).toBe(false);
  });
});

describe('agentTools() on Cloudflare', () => {
  it('copies the browser library into the static assets only when the worker uses it', () => {
    const out = join(temp(), 'cloudflare');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'worker.js'), 'export default {};');
    expect(copyAgentTools(process.cwd(), out)).toBe(false);
    writeFileSync(join(out, 'worker.js'), 'route("/pexis/agent-tools.js")');
    expect(copyAgentTools(process.cwd(), out)).toBe(true);
    expect(readFileSync(join(out, 'public', 'pexis', 'client.js'), 'utf8')).toContain('export function exposeTools');
  });
});

describe('layer rules', () => {
  const config = { sources: [files()] };
  const meta = (graph: Record<string, string[]>) => ({ inputs: Object.fromEntries(Object.entries(graph).map(([file, imports]) => [file, { imports: imports.map((path) => ({ path })) }])) });

  it('warn when imports cross the layers the wrong way, and only then', async () => {
    const { layerFindings, layerOf } = await import('../src/layers.js');
    expect(layerOf('components/price.tsx', config)).toBe('components');
    expect(layerOf('app.tsx', config)).toBeNull();
    const found = layerFindings(
      meta({
        'pages/index.tsx': ['components/card.tsx', 'layouts/site.tsx', 'actions/book_table.ts', 'lib/menu.ts', 'pages/about.tsx'],
        'actions/book_table.ts': ['lib/menu.ts', 'components/card.tsx'],
        'components/card.tsx': ['components/price.tsx', 'actions/book_table.ts', 'lib/menu.ts'],
        'layouts/site.tsx': ['components/card.tsx', 'actions/book_table.ts'],
        'lib/menu.ts': ['lib/db.ts', 'components/card.tsx'],
        'pexis.gen.ts': ['pages/index.tsx', 'actions/book_table.ts'],
        'node_modules/x/index.js': ['pages/index.tsx'],
      }),
      '/app',
      '/app',
      config,
    );
    expect(found.map((f) => `${f.from} -> ${f.to}`)).toEqual([
      'actions/book_table.ts -> components/card.tsx',
      'layouts/site.tsx -> actions/book_table.ts',
      'lib/menu.ts -> components/card.tsx',
      'pages/index.tsx -> pages/about.tsx',
    ]);
    expect(found[0]!.message).toMatch(/Actions run with no page at all/);
  });

  it('let actions import the jobs they enqueue, and keep jobs free of markup', async () => {
    const { layerFindings, layerOf } = await import('../src/layers.js');
    expect(layerOf('jobs/send-receipt.ts', config)).toBe('jobs');
    const found = layerFindings(
      meta({
        'actions/book_table.ts': ['jobs/send-receipt.ts', 'lib/menu.ts'],
        'jobs/send-receipt.ts': ['lib/menu.ts', 'actions/book_table.ts', 'components/card.tsx'],
        'lib/menu.ts': ['jobs/send-receipt.ts'],
      }),
      '/app',
      '/app',
      config,
    );
    expect(found.map((f) => `${f.from} -> ${f.to}: ${f.message.split(':')[0]}`)).toEqual([
      'jobs/send-receipt.ts -> components/card.tsx: Jobs run with no page at all, so they cannot depend on markup',
      'lib/menu.ts -> jobs/send-receipt.ts: lib/ is used by actions and jobs, not the other way round',
    ]);
  });

  it('use the folders pexis.config.ts names, relative to an app in a subfolder', async () => {
    const { layerFindings } = await import('../src/layers.js');
    const custom = { sources: [files({ pages: 'modules/shop/pages', actions: 'modules/shop/actions' })] };
    const found = layerFindings(meta({ 'src/modules/shop/actions/pay.ts': ['src/modules/shop/pages/index.tsx'] }), '/repo', '/repo/src', custom);
    expect(found).toEqual([{ rule: 'structure/layers', from: 'modules/shop/actions/pay.ts', to: 'modules/shop/pages/index.tsx', message: expect.stringMatching(/cannot depend on one/) }]);
  });
});

describe('pexis new and examples/starter', () => {
  it('create the same files, so the starter in the repository shows what new apps get', () => {
    const dir = join(temp(), 'same');
    scaffold(dir);
    const starter = join(process.cwd(), 'examples', 'starter');
    for (const file of ['app.tsx', 'actions/say_hello.ts', 'lib/greeting.ts', 'components/callout.tsx', 'pages/index.tsx']) {
      expect(readFileSync(join(dir, file), 'utf8'), file).toBe(readFileSync(join(starter, file), 'utf8'));
    }
  });
});

describe('modules', () => {
  it('find a team\'s pages under its base, its actions, and its migrations with prefixed ids', () => {
    const root = temp();
    for (const f of ['pages/index.tsx', 'modules/bookings/pages/index.tsx', 'modules/bookings/pages/[id].tsx', 'modules/bookings/actions/book_table.ts', 'modules/bookings/lib/slots.ts']) touch(root, f);
    mkdirSync(join(root, 'modules/bookings/migrations'), { recursive: true });
    writeFileSync(join(root, 'modules/bookings/migrations/002-add-notes.sql'), 'ALTER TABLE bookings ADD notes TEXT;');
    writeFileSync(join(root, 'modules/bookings/migrations/001-create.sql'), 'CREATE TABLE bookings (id INTEGER PRIMARY KEY);');
    const found = discover(root, defineConfig({ sources: [files(), module('modules/bookings', { base: '/bookings' })] }));
    expect(found.pages.map((p) => p.path).sort()).toEqual(['/', '/bookings', '/bookings/:id']);
    expect(found.actions).toEqual([{ file: 'modules/bookings/actions/book_table.ts', name: 'book_table' }]);
    expect(found.migrations.map((m) => m.id)).toEqual(['bookings.001-create', 'bookings.002-add-notes']);
    const generated = generateModule(found);
    expect(generated).toContain('export const migrations: { id: string; sql: string }[] = [');
    expect(generated).toContain('{ id: "bookings.001-create", sql: "CREATE TABLE bookings (id INTEGER PRIMARY KEY);" },');
  });

  it('put the app’s own migrations/ folder first, ids from file names, and allow another folder or none (PEX-98)', () => {
    const root = temp();
    touch(root, 'pages/index.tsx');
    for (const [dir, files_] of [['migrations', ['002-notes.sql', '001-bookings.sql', 'readme.md', '.hidden.sql']], ['modules/menu/migrations', ['001-dishes.sql']], ['db', ['001-other.sql']]] as const) {
      mkdirSync(join(root, dir), { recursive: true });
      for (const f of files_) writeFileSync(join(root, dir, f), `-- ${f}`);
    }
    const found = discover(root, defineConfig({ sources: [module('modules/menu'), files()] }));
    // The app's first, whatever the order of sources; only .sql files, in name order.
    expect(found.migrations.map((m) => m.id)).toEqual(['001-bookings', '002-notes', 'menu.001-dishes']);
    expect(found.migrations[0]).toEqual({ file: 'migrations/001-bookings.sql', id: '001-bookings', sql: '-- 001-bookings.sql' });
    expect(discover(root, defineConfig({ sources: [files()], migrations: 'db' })).migrations.map((m) => m.id)).toEqual(['001-other']);
    expect(discover(root, defineConfig({ sources: [files()], migrations: null })).migrations).toEqual([]);
    // Without a folder, none.
    expect(discover(temp(), defineConfig({ sources: [] })).migrations).toEqual([]);
  });

  it('refuse bad names and duplicates', () => {
    expect(() => module('modules/Bookings')).toThrow(/lowercase letters/);
    expect(() => module('modules/bookings', { base: 'bookings' })).toThrow(/such as \/bookings/);
    const root = temp();
    touch(root, 'a/shop/pages/index.tsx');
    touch(root, 'b/shop/pages/index.tsx');
    expect(() => discover(root, { sources: [module('a/shop', { base: '/a' }), module('b/shop', { base: '/b' })] })).toThrow(/Two modules are named "shop"/);
  });

  it('are used through their index.ts, and keep the layer rules inside', async () => {
    const { layerFindings } = await import('../src/layers.js');
    const config = { sources: [files(), module('modules/bookings'), module('modules/menu')] };
    const meta = { inputs: {
      'modules/bookings/actions/book_table.ts': { imports: [{ path: 'modules/menu/index.ts' }, { path: 'modules/menu/lib/dishes.ts' }, { path: 'modules/bookings/components/form.tsx' }] },
      'pages/index.tsx': { imports: [{ path: 'modules/bookings/lib/slots.ts' }, { path: 'modules/menu/index.ts' }] },
      'modules/bookings/pages/index.tsx': { imports: [{ path: 'modules/bookings/lib/slots.ts' }] },
      'pexis.gen.ts': { imports: [{ path: 'modules/bookings/pages/index.tsx' }, { path: 'modules/menu/lib/dishes.ts' }] },
    } };
    const found = layerFindings(meta, '/app', '/app', config);
    expect(found.map((f) => `${f.rule} ${f.from} -> ${f.to}`)).toEqual([
      'structure/layers modules/bookings/actions/book_table.ts -> modules/bookings/components/form.tsx',
      'structure/modules modules/bookings/actions/book_table.ts -> modules/menu/lib/dishes.ts',
      'structure/modules pages/index.tsx -> modules/bookings/lib/slots.ts',
    ]);
  });
});

describe('typed links in pexis.gen.ts', () => {
  const fixture = new URL('./fixtures/typed-links/', import.meta.url).pathname;

  it('match the committed fixture, which npm run typecheck checks for compile errors', () => {
    const found = discover(fixture, defineConfig({ sources: [files({ actions: null })], migrations: null }));
    expect(generateModule(found)).toBe(readFileSync(join(fixture, 'generated.ts'), 'utf8'));
    expect(generateModule(found)).toContain('export type PagePath = "/" | "/docs/*" | "/menu/:dish";');
  });

  it('build paths with encoded parameters, keeping slashes in a * parameter', async () => {
    const { to } = await import('./fixtures/typed-links/generated.ts');
    expect(to('/')).toBe('/');
    expect(to('/menu/:dish', { dish: 'leek soup/2' })).toBe('/menu/leek%20soup%2F2');
    expect(to('/docs/*', { '*': 'guide/install me' })).toBe('/docs/guide/install%20me');
  });
});

describe('pexis new installs with the package manager that ran it', () => {
  it('reads npm_config_user_agent, and npm when it cannot tell', async () => {
    const { packageManager, runScript } = await import('../src/scaffold.js');
    expect(packageManager('pnpm/9.12.0 npm/? node/v24.1.0 darwin arm64')).toBe('pnpm');
    expect(packageManager('yarn/4.5.0 npm/? node/v24.1.0')).toBe('yarn');
    expect(packageManager('bun/1.2.0 npm/? node/v24.0.0')).toBe('bun');
    expect(packageManager('npm/11.6.0 node/v24.1.0')).toBe('npm');
    expect(packageManager(undefined)).toBe('npm');
    expect(packageManager('something-else/1.0')).toBe('npm');
    expect(runScript('npm', 'dev')).toBe('npm run dev');
    expect(runScript('pnpm', 'dev')).toBe('pnpm dev');
  });
});

describe('files found from the source folder', () => {
  it('warn where the app uses import.meta.url, dirname or filename, in its own files only', async () => {
    const { sourcePathFindings } = await import('../src/source-paths.js');
    const files: Record<string, string> = {
      '/repo/app.tsx': "import { globalCss } from '@pexis/core';\n// import.meta.url in a comment is fine\nconst css = readFileSync(new URL('./styles/desk.css', import.meta.url), 'utf8');\n",
      '/repo/lib/data.ts': 'export const here = import.meta.dirname;\n',
      '/repo/lib/plain.ts': 'export const meta = { url: 1 };\n',
      '/repo/.pexis/server-entry.js': "new URL('./public/', import.meta.url);\n",
      '/repo/node_modules/x/index.js': 'import.meta.url;\n',
      '/repo/pexis.gen.ts': 'import.meta.url;\n',
    };
    const inputs = Object.fromEntries(Object.keys(files).map((f) => [f.slice('/repo/'.length), {}]));
    const found = sourcePathFindings({ inputs }, '/repo', '/repo', (path) => files[path]!);
    expect(found.map((f) => `${f.file}:${f.line}`)).toEqual(['app.tsx:3', 'lib/data.ts:1']);
    expect(found[0]!.message).toMatch(/points into \.pexis\/.*public\//);
  });

  it('skip a server entry beside an app in a subfolder', async () => {
    const { sourcePathFindings } = await import('../src/source-paths.js');
    const found = sourcePathFindings({ inputs: { '.pexis/server-entry.js': {}, 'src/app.tsx': {} } }, '/repo', '/repo/src', () => 'import.meta.url');
    expect(found.map((f) => f.file)).toEqual(['app.tsx']);
  });
});
