// File-based routing: turns the pages/, actions/ and controllers/ folders into
// the same explicit lists a developer would write by hand, as a generated file
// anyone can read. The folders are fixed, not configurable: every Pexis project
// keeps its pages and actions in the same places, and an action file becomes a
// public endpoint only by being in actions/, where it can be audited.
//
//   pages/index.tsx           ->  /
//   pages/menu.tsx            ->  /menu
//   pages/menu/index.tsx      ->  /menu
//   pages/menu/[dish].tsx     ->  /menu/:dish
//   pages/docs/[...rest].tsx  ->  /docs/*
//
// Files and folders starting with "_" or "." are ignored, as are tests.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import type { PexisConfig } from './config.js';

/**
 * A page file and the route it serves.
 *
 * @category plugins
 */
export interface PageFile {
  /** Path from the project root, with forward slashes. */
  file: string;
  /** The route, in Pexis path syntax. */
  path: string;
}

const EXTENSIONS = /\.(tsx|ts|jsx|js)$/;
const TEST = /\.(test|spec)\.[jt]sx?$/;
const PARAM = /^\[([a-zA-Z_][a-zA-Z0-9_]*)\]$/;
const REST = /^\[\.\.\.([a-zA-Z_][a-zA-Z0-9_]*)\]$/;
const STATIC = /^[A-Za-z0-9._~-]+$/;

function segmentFor(name: string, file: string, isLast: boolean): string | null {
  if (name === 'index' && isLast) return null;
  const param = PARAM.exec(name);
  if (param) return `:${param[1]}`;
  const rest = REST.exec(name);
  if (rest) {
    if (!isLast) throw new Error(`${file}: a [...${rest[1]}] segment must be the last part of the path.`);
    return '*';
  }
  if (!STATIC.test(name)) {
    throw new Error(`${file}: "${name}" is not a valid path segment. Use letters, digits, ".", "_", "~" and "-", or [param] and [...rest].`);
  }
  return name;
}

/**
 * The route for a page file: "menu/[dish].tsx" is "/menu/:dish", "index.tsx"
 * is "/", and "docs/[...rest].tsx" is "/docs/*". Throws when a part of the
 * name is not a valid path segment.
 *
 * @category plugins
 * @param relativeToPages The file's path inside the pages folder, with forward slashes.
 * @param displayName How the file is named in error messages. Default: relativeToPages.
 * @returns The route, in Pexis path syntax.
 */
export function pathForFile(relativeToPages: string, displayName = relativeToPages): string {
  const parts = relativeToPages.replace(EXTENSIONS, '').split('/');
  const segments = parts.map((part, i) => segmentFor(part, displayName, i === parts.length - 1)).filter((s): s is string => s !== null);
  return `/${segments.join('/')}`;
}

function walk(dir: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (EXTENSIONS.test(name) && !TEST.test(name) && !name.endsWith('.d.ts')) out.push(full);
  }
}

/**
 * A folder named in pexis.config.ts: relative, inside the app, and not one
 * the build owns. Returned with forward slashes and no trailing slash.
 */
export function checkedFolder(folder: string, what: string): string {
  const clean = folder.replaceAll('\\', '/').replace(/\/+$/, '');
  const parts = clean.split('/');
  if (clean === '' || clean.startsWith('/') || /^[A-Za-z]:/.test(clean) || parts.includes('..') || parts.includes('.')) {
    throw new Error(`${what} "${folder}" must be a folder inside the app, such as "pages" or "modules/billing".`);
  }
  if (['node_modules', '.pexis', 'dist'].includes(parts[0]!)) throw new Error(`${what} "${folder}" is a folder the build manages; choose another.`);
  return clean;
}

/**
 * Every page file in a pages folder and its route. Files and folders starting
 * with "_" or "." are left out, as are tests and .d.ts files. Throws when two
 * files map to the same route.
 *
 * @category plugins
 * @param root The project root; returned paths are relative to it.
 * @param pagesDir The pages folder, relative to root. A missing folder has no pages. Default: "pages".
 * @param base Path prefix for every route, such as "/marketing". Default: none.
 */
export function scanPages(root: string, pagesDir = 'pages', base = ''): PageFile[] {
  const dir = join(root, pagesDir);
  const files: string[] = [];
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  walk(dir, files);
  const seen = new Map<string, string>();
  const pages: PageFile[] = [];
  for (const full of files) {
    const file = relative(root, full).split(sep).join('/');
    const local = pathForFile(relative(dir, full).split(sep).join('/'), file);
    const path = base ? (local === '/' ? base : `${base}${local}`) : local;
    const key = path.replace(/:[^/]+/g, ':');
    const clash = seen.get(key);
    if (clash) throw new Error(`${file} and ${clash} both map to ${path}. Rename one of them.`);
    seen.set(key, file);
    pages.push({ file, path });
  }
  return pages;
}

function filesIn(root: string, folder: string): string[] {
  const dir = join(root, folder);
  try {
    if (!statSync(dir).isDirectory()) return [];
  } catch {
    return [];
  }
  const files: string[] = [];
  walk(dir, files);
  return files.map((full) => relative(root, full).split(sep).join('/'));
}

/**
 * An action file and the action it holds.
 *
 * @category plugins
 */
export interface ActionFile {
  /** Path from the project root, with forward slashes. */
  file: string;
  /** The action's name, which is the file's name. */
  name: string;
}

const ACTION_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Files in an actions folder, one action each, named after the action:
 * actions/book_table.ts holds book_table. Subfolders are for grouping only.
 * Throws when a file name is not a valid action name, or two files share one.
 *
 * @category plugins
 * @param root The project root; returned paths are relative to it.
 * @param actionsDir The actions folder, relative to root. A missing folder has no actions. Default: "actions".
 */
export function scanActions(root: string, actionsDir = 'actions'): ActionFile[] {
  const seen = new Map<string, string>();
  return filesIn(root, actionsDir).map((file) => {
    const name = file.split('/').pop()!.replace(EXTENSIONS, '');
    if (!ACTION_NAME.test(name)) {
      throw new Error(`${file}: an action file is named after its action, which uses lowercase letters, digits and underscores, such as book_table.ts.`);
    }
    const clash = seen.get(name);
    if (clash) throw new Error(`${file} and ${clash} are both named ${name}. Action names are unique across actions/.`);
    seen.set(name, file);
    return { file, name };
  });
}

const GLOB = /[*?[\]{}]/;

/**
 * A folder, or a pattern that starts with one: * matches within a name and
 * ** across folders. Patterns must start with a named folder, so a source can
 * never scan the whole project by accident.
 */
function compilePattern(pattern: string): { dir: string; matches: (path: string) => boolean } {
  const segments = pattern.replaceAll('\\', '/').split('/');
  const first = segments.findIndex((s) => GLOB.test(s));
  if (first === -1) return { dir: checkedFolder(pattern, 'controllers()'), matches: () => true };
  if (first === 0) throw new Error(`controllers("${pattern}"): start the pattern with a folder, such as "modules/billing/**/*.controller.ts".`);
  const dir = checkedFolder(segments.slice(0, first).join('/'), 'controllers()');
  const rest = segments.slice(first);
  if (rest.some((s) => /[?[\]{}]/.test(s) || (s.includes('**') && s !== '**'))) {
    throw new Error(`controllers("${pattern}"): only * (within a name) and ** (a whole folder level) are supported.`);
  }
  let body = '';
  rest.forEach((segment, i) => {
    const last = i === rest.length - 1;
    if (segment === '**') body += last ? '(?:[^/]+/)*[^/]+' : '(?:[^/]+/)*';
    else body += segment.replace(/[.+^$()|\\]/g, '\\$&').replaceAll('*', '[^/]*') + (last ? '' : '/');
  });
  const regex = new RegExp(`^${body}$`);
  return { dir, matches: (path) => regex.test(path) };
}

/**
 * Files that default-export one @Controller class (from @pexis/decorators),
 * from folders or patterns. Each pattern starts with a folder; `*` matches
 * within a name and `**` across folders.
 *
 * @category plugins
 * @param root The project root; returned paths are relative to it, with forward slashes, sorted.
 * @param patterns Folders or patterns, relative to root. Default: ["controllers"].
 */
export function scanControllers(root: string, patterns: readonly string[] = ['controllers']): string[] {
  const found = new Set<string>();
  for (const pattern of patterns) {
    const { dir, matches } = compilePattern(pattern);
    for (const file of filesIn(root, dir)) if (matches(file.slice(dir.length + 1))) found.add(file);
  }
  return [...found].sort();
}

export interface MigrationFile {
  file: string;
  /** "<module>.<file name without .sql>", unique across modules. */
  id: string;
  sql: string;
}

/**
 * Everything an app's sources hold, as discover() finds it.
 *
 * @category plugins
 */
export interface Discovered {
  /** Page files and their routes. */
  pages: PageFile[];
  /** Action files and their names. */
  actions: ActionFile[];
  /** Files that default-export a @Controller class, relative to the app. */
  controllers: string[];
  /** The app's migrations/ folder in name order, then modules' folders in module order. */
  migrations: MigrationFile[];
}

/** The *.sql files in a folder, in name order, as migrations with prefixed ids. */
function sqlMigrations(root: string, dir: string, prefix: string): MigrationFile[] {
  let sqlFiles: string[] = [];
  try {
    sqlFiles = readdirSync(join(root, dir)).filter((f) => f.endsWith('.sql') && !f.startsWith('.')).sort();
  } catch {
    // No migrations folder.
  }
  return sqlFiles.map((name) => {
    const id = `${prefix}${name.slice(0, -'.sql'.length)}`;
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)) throw new Error(`${dir}/${name}: use letters, digits, ".", "_" and "-" in migration file names.`);
    return { file: `${dir}/${name}`, id, sql: readFileSync(join(root, dir, name), 'utf8') };
  });
}

/**
 * Everything the configured sources hold. Pages from different sources may
 * not share a path, and actions may not share a name; a file claimed by two
 * sources is an error too, so every file has exactly one set of rules.
 *
 * @category plugins
 * @param root The app's folder; folders in the config are relative to it.
 * @param config The app's config, from loadConfig().
 */
export function discover(root: string, config: PexisConfig): Discovered {
  const found: Discovered = { pages: [], actions: [], controllers: [], migrations: [] };
  const owner = new Map<string, string>();
  const claim = (file: string, source: string) => {
    const other = owner.get(file);
    if (other && other !== source) throw new Error(`${file} is in two sources (${other} and ${source}). Each file belongs to one.`);
    owner.set(file, source);
  };
  const paths = new Map<string, string>();
  const names = new Map<string, string>();
  const modules = new Set<string>();
  // The app's own migrations come first, ids from their file names, so apps
  // that listed { id: '001-bookings', sql } by hand keep the same ids.
  const appMigrations = config.migrations === null ? null : checkedFolder(config.migrations ?? 'migrations', 'migrations');
  if (appMigrations !== null) found.migrations.push(...sqlMigrations(root, appMigrations, ''));
  for (let [i, source] of config.sources.entries()) {
    const label = `source ${i + 1}`;
    if (source.kind === 'module') {
      const dir = checkedFolder(source.dir, 'module()');
      if (modules.has(source.name)) throw new Error(`Two modules are named "${source.name}". Module folder names are unique.`);
      modules.add(source.name);
      found.migrations.push(...sqlMigrations(root, `${dir}/migrations`, `${source.name}.`));
      // A module's pages and actions follow the same rules as the app's.
      source = { kind: 'files', pages: `${dir}/pages`, actions: `${dir}/actions`, base: source.base };
    }
    if (source.kind === 'files') {
      if (source.pages !== null) {
        for (const page of scanPages(root, checkedFolder(source.pages, 'files({ pages })'), source.base)) {
          claim(page.file, label);
          const key = page.path.replace(/:[^/]+/g, ':');
          const clash = paths.get(key);
          if (clash) throw new Error(`${page.file} and ${clash} both map to ${page.path}. Rename one, or give one source a base.`);
          paths.set(key, page.file);
          found.pages.push(page);
        }
      }
      if (source.actions !== null) {
        for (const action of scanActions(root, checkedFolder(source.actions, 'files({ actions })'))) {
          claim(action.file, label);
          const clash = names.get(action.name);
          if (clash) throw new Error(`${action.file} and ${clash} are both named ${action.name}. Action names are unique across the app.`);
          names.set(action.name, action.file);
          found.actions.push(action);
        }
      }
    } else if (source.kind === 'controllers') {
      for (const file of scanControllers(root, source.patterns)) {
        claim(file, label);
        if (!found.controllers.includes(file)) found.controllers.push(file);
      }
    } else {
      throw new Error(`pexis.config: unknown source ${JSON.stringify(source)}. Use files(), controllers() or module() from @pexis/cli/config.`);
    }
  }
  return found;
}

/**
 * The text of pexis.gen.ts: the app's pages and actions as ordinary, explicit
 * lists, its migrations, and a typed to() for links to its pages.
 *
 * @category plugins
 * @param found What discover() found. Migrations are optional.
 */
export function generateModule(found: Omit<Discovered, 'migrations'> & { migrations?: MigrationFile[] }, ): string {
  const js = (file: string) => `'./${file.replace(EXTENSIONS, '.js')}'`;
  const lines = [
    '// Generated by `pexis` from pages/, actions/ and controllers/. Do not edit it and',
    '// do not commit it: every pexis command writes it again. Import it once in app.tsx:',
    "//   import { pages, actions } from './pexis.gen.js';",
    `import { actionFile, atPath, type Action, type Page, type PathParams } from '@pexis/core';`,
  ];
  if (found.controllers.length) lines.push("import { fromControllers } from '@pexis/decorators';");
  found.pages.forEach((p, i) => lines.push(`import page${i} from ${js(p.file)};`));
  found.actions.forEach((a, i) => lines.push(`import action${i} from ${js(a.file)};`));
  found.controllers.forEach((c, i) => lines.push(`import controller${i} from ${js(c)};`));
  lines.push('');
  if (found.controllers.length) lines.push(`const controllers = fromControllers(${found.controllers.map((_, i) => `controller${i}`).join(', ')});`, '');
  lines.push('export const pages: Page[] = [');
  found.pages.forEach((p, i) => lines.push(`  atPath(${JSON.stringify(p.path)}, page${i}),`));
  if (found.controllers.length) lines.push('  ...controllers.pages,');
  lines.push('];', '', 'export const actions: Action[] = [');
  found.actions.forEach((a, i) => lines.push(`  actionFile(${JSON.stringify(a.file)}, ${JSON.stringify(a.name)}, action${i}),`));
  if (found.controllers.length) lines.push('  ...controllers.actions,');
  lines.push('];', '');
  // The app's migrations/ folder, then modules' folders: pass them to data({ db, migrations }).
  lines.push('export const migrations: { id: string; sql: string }[] = [');
  for (const m of found.migrations ?? []) lines.push(`  { id: ${JSON.stringify(m.id)}, sql: ${JSON.stringify(m.sql)} },`);
  lines.push('];', '');
  // Typed links: a link to a page that was renamed or removed, or one missing
  // a parameter, fails to compile. Pages from @Page classes are not listed:
  // their paths are only known when the app runs.
  const paths = [...new Set(found.pages.map((p) => p.path))].sort();
  lines.push(
    '/** The path of every page in pages/, for to(). */',
    `export type PagePath = ${paths.length ? paths.map((p) => JSON.stringify(p)).join(' | ') : 'never'};`,
    '',
    '/**',
    " * A link to one of the app's pages, checked by TypeScript:",
    " *   <a href={to('/menu/:dish', { dish: 'leek-soup' })}>Leek soup</a>",
    ' * Parameter values are encoded; a * parameter keeps its slashes.',
    ' */',
    'export function to<P extends PagePath>(path: P, ...params: keyof PathParams<P> extends never ? [] : [PathParams<P>]): string {',
    '  const values = (params[0] ?? {}) as Record<string, string>;',
    "  return (path as string).replace(/:([a-zA-Z_][a-zA-Z0-9_]*)|\\*/g, (_, name?: string) =>",
    "    name ? encodeURIComponent(String(values[name])) : String(values['*']).split('/').map(encodeURIComponent).join('/'),",
    '  );',
    '}',
    '',
  );
  return lines.join('\n');
}
