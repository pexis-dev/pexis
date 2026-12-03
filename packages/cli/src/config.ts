// pexis.config.ts: where an app's pages and actions come from.
//
// Optional. Without it, an app has the standard folders: pages/ and actions/
// (file names are the routes and action names) and controllers/ (classes
// with @pexis/decorators). A config lists sources instead, so different
// areas of an app, or different teams, can work in the style that suits them:
//
//   import { controllers, defineConfig, files, module } from '@pexis/cli/config';
//   export default defineConfig({
//     sources: [
//       files(),                                                // pages/ and actions/
//       files({ pages: 'modules/marketing/pages', base: '/marketing' }),
//       controllers('modules/billing/**/*.controller.ts'),
//       module('modules/bookings', { base: '/bookings' }), // a team's area
//     ],
//   });
//
// Flexible per area, never per file: each source follows its own rules
// completely. A files source takes routes and names from file names; a
// controllers source takes them from @Page and @Action. Every source is named
// here, inside the app's folder, so a file becomes an endpoint only through a
// listed source, and changing the list is one reviewable file.

export interface FilesSource {
  kind: 'files';
  /** Folder of page files, relative to the app. Default "pages"; null for none. */
  pages: string | null;
  /** Folder of action files, one action per file named like it. Default "actions"; null for none. */
  actions: string | null;
  /** Path prefix for this source's pages, such as "/marketing". Default none. */
  base: string;
}

export interface ControllersSource {
  kind: 'controllers';
  /** Folders or patterns of files that default-export a @Controller class. */
  patterns: string[];
}

export interface ModuleSource {
  kind: 'module';
  /** The module's folder, relative to the app, such as "modules/bookings". */
  dir: string;
  /** Its name, the folder's last part: prefixes its migration ids. */
  name: string;
  /** Path prefix for its pages, such as "/bookings". Default none. */
  base: string;
}

export type Source = FilesSource | ControllersSource | ModuleSource;

export interface PexisConfig {
  sources: Source[];
  /**
   * The app's own migrations folder: each *.sql file is a migration whose id
   * is its file name, run in name order before modules' migrations. Default
   * "migrations"; null for none.
   */
  migrations?: string | null;
}

/** Pages and actions named by their files. */
export function files(options: { pages?: string | null; actions?: string | null; base?: string } = {}): FilesSource {
  const base = options.base ?? '';
  if (base !== '' && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) throw new Error(`files({ base: "${base}" }): use a path such as /marketing, with no trailing slash.`);
  return { kind: 'files', pages: options.pages === undefined ? 'pages' : options.pages, actions: options.actions === undefined ? 'actions' : options.actions, base };
}

/**
 * Classes using @pexis/decorators, whose @Page and @Action set their routes
 * and names. Each argument is a folder ("modules/billing") or a pattern that
 * starts with one ("modules/billing/**\/*.controller.ts"); * matches within a
 * folder name and ** across folders.
 */
export function controllers(...patterns: string[]): ControllersSource {
  if (patterns.length === 0) throw new Error('controllers(): name at least one folder or pattern.');
  return { kind: 'controllers', patterns };
}

/**
 * The pexis.config.ts contents.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 */
/**
 * A team's area, laid out like an app: <dir>/pages, actions, components,
 * layouts, lib and migrations (*.sql, run in name order). Code outside the
 * module uses it only through <dir>/index.ts; pexis check warns otherwise.
 *
 *   module('modules/bookings', { base: '/bookings' })
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 */
export function module(dir: string, options: { base?: string } = {}): ModuleSource {
  const clean = dir.replace(/\/+$/, '');
  const name = clean.split('/').pop() ?? '';
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`module("${dir}"): the folder's name, "${name}", must be lowercase letters, digits and hyphens.`);
  const base = options.base ?? '';
  if (base !== '' && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) throw new Error(`module("${dir}", { base: "${base}" }): use a path such as /bookings, with no trailing slash.`);
  return { kind: 'module', dir: clean, name, base };
}

export function defineConfig(config: PexisConfig): PexisConfig {
  return config;
}

/** What an app gets without a config file. */
export const DEFAULT_CONFIG: PexisConfig = { sources: [files(), controllers('controllers')] };
