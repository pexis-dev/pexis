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

import { readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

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

export function scanPages(root: string, pagesDir = 'pages'): PageFile[] {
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
    const path = pathForFile(relative(dir, full).split(sep).join('/'), file);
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

export interface ActionFile {
  file: string;
  /** The action's name, which is the file's name. */
  name: string;
}

const ACTION_NAME = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * Files in actions/, one action each, named after the action:
 * actions/book_table.ts holds book_table. Subfolders are for grouping only.
 */
export function scanActions(root: string): ActionFile[] {
  const seen = new Map<string, string>();
  return filesIn(root, 'actions').map((file) => {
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

/** Files in controllers/, each default-exporting one @Controller class (from @pexis/decorators). */
export function scanControllers(root: string): string[] {
  return filesIn(root, 'controllers');
}

export interface Discovered {
  pages: PageFile[];
  actions: ActionFile[];
  controllers: string[];
}

/** pexis.gen.ts: the app's pages and actions as ordinary, explicit lists. */
export function generateModule(found: Discovered, from: 'pexis' | '@pexis/core' = '@pexis/core'): string {
  const js = (file: string) => `'./${file.replace(EXTENSIONS, '.js')}'`;
  const lines = [
    '// Generated by `pexis` from pages/, actions/ and controllers/. Do not edit it and',
    '// do not commit it: every pexis command writes it again. Import it once in app.tsx:',
    "//   import { pages, actions } from './pexis.gen.js';",
    `import { actionFile, atPath, type Action, type Page } from '${from}';`,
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
  return lines.join('\n');
}
