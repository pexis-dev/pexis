import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeGeneratedModule } from '../src/project.js';
import { generateModule, pathForFile, scanActions, scanControllers, scanPages } from '../src/routes.js';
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

  it('generates a plain, readable module and only rewrites it when it changes', () => {
    const module = generateModule({ pages: [{ file: 'pages/menu/[dish].tsx', path: '/menu/:dish' }], actions: [{ file: 'actions/book_table.ts', name: 'book_table' }], controllers: [] });
    expect(module).toContain("import page0 from './pages/menu/[dish].js';");
    expect(module).toContain('actionFile("actions/book_table.ts", "book_table", action0),');
    expect(module).not.toContain('@pexis/decorators');
    const root = temp();
    touch(root, 'app.tsx');
    touch(root, 'pages/index.tsx');
    expect(writeGeneratedModule(root, join(root, 'app.tsx'))?.pages).toHaveLength(1);
    const first = readFileSync(join(root, 'pexis.gen.ts'), 'utf8');
    expect(first).toContain('atPath("/", page0)');
    expect(first).toContain("from '@pexis/core'");
    writeGeneratedModule(root, join(root, 'app.tsx'));
    expect(readFileSync(join(root, 'pexis.gen.ts'), 'utf8')).toBe(first);
    // An app that installs the pexis bundle imports from it.
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { pexis: '0.0.0' } }));
    writeGeneratedModule(root, join(root, 'app.tsx'));
    expect(readFileSync(join(root, 'pexis.gen.ts'), 'utf8')).toContain("from 'pexis'");
    expect(writeGeneratedModule(temp(), join(temp(), 'app.tsx'))).toBeNull();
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

describe('pexis new', () => {
  it('creates a starter and refuses a folder that is not empty', () => {
    const dir = join(temp(), 'my site');
    expect(scaffold(dir).sort()).toEqual(['.gitignore', 'AGENTS.md', 'actions/say_hello.ts', 'app.tsx', 'package.json', 'pages/index.tsx', 'tsconfig.json']);
    expect(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).name).toBe('my-site');
    const odd = join(temp(), '--My  Café--site--');
    scaffold(odd);
    expect(JSON.parse(readFileSync(join(odd, 'package.json'), 'utf8')).name).toBe('my-caf-site');
    expect(() => scaffold(dir)).toThrow(/not empty/);
    const agents = readFileSync(join(dir, 'AGENTS.md'), 'utf8');
    expect(agents).toContain('node_modules/pexis/AGENTS.md');
    expect(existsSync(join(dir, 'CLAUDE.md'))).toBe(false);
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

  it('uses the pexis bundle for JSX and the server when the app installs it', async () => {
    const { bundleOptions, usesBundle } = await import('../src/project.js');
    const root = temp();
    touch(root, 'app.tsx');
    writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: { pexis: '0.0.0' } }));
    expect(usesBundle(root)).toBe(true);
    const o = bundleOptions({ root, appFile: join(root, 'app.tsx'), outDir: join(root, '.pexis', 'build'), mode: 'production' });
    expect(o.jsxImportSource).toBe('pexis');
    expect(readFileSync((o.entryPoints as Record<string, string>).server!, 'utf8')).toContain("from 'pexis/node'");
  });
});
