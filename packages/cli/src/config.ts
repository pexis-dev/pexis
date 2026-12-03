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

/**
 * A source of pages and actions named by their files, as files() returns it.
 * The file name is the route and the action name.
 *
 * @experimental
 */
export interface FilesSource {
  /** Marks this as a files source. */
  kind: 'files';
  /** Folder of page files, relative to the app. Default "pages"; null for none. */
  pages: string | null;
  /** Folder of action files, one action per file named like it. Default "actions"; null for none. */
  actions: string | null;
  /** Path prefix for this source's pages, such as "/marketing". Default none. */
  base: string;
}

/**
 * A source of classes written with @pexis/decorators, as controllers()
 * returns it. Their @Page and @Action decorators set the routes and names.
 *
 * @experimental
 */
export interface ControllersSource {
  /** Marks this as a controllers source. */
  kind: 'controllers';
  /** Folders or patterns of files that default-export a @Controller class. */
  patterns: string[];
}

/**
 * A team's area of the app, as module() returns it.
 *
 * @experimental
 */
export interface ModuleSource {
  /** Marks this as a module source. */
  kind: 'module';
  /** The module's folder, relative to the app, such as "modules/bookings". */
  dir: string;
  /** Its name, the folder's last part: prefixes its migration ids. */
  name: string;
  /** Path prefix for its pages, such as "/bookings". Default none. */
  base: string;
}

/**
 * One place pages and actions come from: what files(), controllers() and
 * module() return.
 *
 * @experimental
 */
export type Source = FilesSource | ControllersSource | ModuleSource;

/**
 * The contents of pexis.config.ts: where an app's pages, actions and
 * migrations come from.
 *
 * @experimental
 */
export interface PexisConfig {
  /**
   * Every place pages and actions come from. A file, URL or action name may
   * belong to only one source; two claiming the same one is an error.
   */
  sources: Source[];
  /**
   * The app's own migrations folder, relative to the app: each `.sql` file is
   * a migration whose id is its file name without `.sql`, run in name order
   * before modules' migrations. Null for none.
   *
   * @default "migrations"
   */
  migrations?: string | null;
}

/**
 * A source of pages and actions named by their files: pages/menu.tsx is
 * /menu, and actions/book_table.ts holds the book_table action.
 *
 * Folders must be inside the app.
 *
 * @example A marketing area under /marketing
 * ```ts
 * import { defineConfig, files } from '@pexis/cli/config';
 *
 * export default defineConfig({
 *   sources: [
 *     files(),
 *     files({ pages: 'modules/marketing/pages', actions: 'modules/marketing/actions', base: '/marketing' }),
 *   ],
 * });
 * ```
 *
 * @experimental
 * @param options Which folders to read and where their pages go. Default: pages/ and actions/, with no path prefix.
 * @returns The source, for `sources` in defineConfig().
 */
export function files(
  options: {
    /**
     * Folder of page files, relative to the app; null for none.
     *
     * @default "pages"
     */
    pages?: string | null;
    /**
     * Folder of action files, one action per file named like it, relative to
     * the app; null for none.
     *
     * @default "actions"
     */
    actions?: string | null;
    /**
     * Path prefix for this source's pages, such as "/marketing": a path that
     * starts with "/" and has no trailing slash. Default none.
     */
    base?: string;
  } = {},
): FilesSource {
  const base = options.base ?? '';
  if (base !== '' && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) throw new Error(`files({ base: "${base}" }): use a path such as /marketing, with no trailing slash.`);
  return { kind: 'files', pages: options.pages === undefined ? 'pages' : options.pages, actions: options.actions === undefined ? 'actions' : options.actions, base };
}

/**
 * A source of classes using @pexis/decorators, whose @Page and @Action set
 * their routes and names. Each argument is a folder ("modules/billing") or a
 * pattern that starts with one ("modules/billing/**\/*.controller.ts"); *
 * matches within a folder name and ** across folders.
 *
 * @example A team that writes classes
 * ```ts
 * import { controllers, defineConfig, files } from '@pexis/cli/config';
 *
 * export default defineConfig({
 *   sources: [files(), controllers('modules/billing')],
 * });
 * ```
 *
 * @experimental
 * @param patterns Folders or patterns, relative to the app. At least one.
 * @returns The source, for `sources` in defineConfig().
 */
export function controllers(...patterns: string[]): ControllersSource {
  if (patterns.length === 0) throw new Error('controllers(): name at least one folder or pattern.');
  return { kind: 'controllers', patterns };
}

/**
 * A source for a team's area, laid out like an app: `<dir>/pages`, `actions`,
 * `components`, `layouts`, `lib` and `migrations` (`.sql` files, run in name
 * order). Code outside the module uses it only through `<dir>/index.ts`;
 * pexis check warns otherwise.
 *
 * Each migration's id is the module's name, a dot, and the file name without
 * `.sql`, such as `bookings.001-tables`.
 *
 * @example
 * ```ts
 * import { defineConfig, files, module } from '@pexis/cli/config';
 *
 * export default defineConfig({
 *   sources: [files(), module('modules/bookings', { base: '/bookings' })],
 * });
 * ```
 *
 * @experimental
 * @param dir The module's folder, relative to the app, such as "modules/bookings". Its last part is the module's name: lowercase letters, digits and hyphens.
 * @param options Where its pages go. Default: no path prefix.
 * @returns The source, for `sources` in defineConfig().
 */
export function module(
  dir: string,
  options: {
    /**
     * Path prefix for the module's pages, such as "/bookings": a path that
     * starts with "/" and has no trailing slash. Default none.
     */
    base?: string;
  } = {},
): ModuleSource {
  const clean = dir.replace(/\/+$/, '');
  const name = clean.split('/').pop() ?? '';
  if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error(`module("${dir}"): the folder's name, "${name}", must be lowercase letters, digits and hyphens.`);
  const base = options.base ?? '';
  if (base !== '' && !/^(\/[A-Za-z0-9._~-]+)+$/.test(base)) throw new Error(`module("${dir}", { base: "${base}" }): use a path such as /bookings, with no trailing slash.`);
  return { kind: 'module', dir: clean, name, base };
}

/**
 * Declares the contents of pexis.config.ts, the optional file beside app.tsx
 * that lists where pages and actions come from. It returns the config as
 * given; its use is type-checking.
 *
 * Without the file, an app uses `files()` and `controllers('controllers')`.
 *
 * @example
 * ```ts
 * // pexis.config.ts
 * import { controllers, defineConfig, files, module } from '@pexis/cli/config';
 *
 * export default defineConfig({
 *   sources: [
 *     files(),
 *     controllers('modules/billing'),
 *     module('modules/bookings', { base: '/bookings' }),
 *   ],
 * });
 * ```
 *
 * @experimental
 * @param config The sources, and optionally the migrations folder.
 */
export function defineConfig(config: PexisConfig): PexisConfig {
  return config;
}

/**
 * What an app gets without a config file: `files()` and
 * `controllers('controllers')`.
 *
 * @experimental
 */
export const DEFAULT_CONFIG: PexisConfig = { sources: [files(), controllers('controllers')] };
