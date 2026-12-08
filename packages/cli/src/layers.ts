// The project layout's import rules, read from esbuild's import graph.
//
//   pages/       entry points: may use components, layouts, actions and lib
//   actions/     what the site can do: may use lib only, since agents and MCP
//                call actions with no page at all
//   components/  how pages are drawn: may use components, actions (to show a
//                form) and lib
//   layouts/     page shells: may use components and lib
//   jobs/        background work (@pexis/jobs): may use lib and actions (to
//                call one with ctx.call), never markup; actions import them
//                to enqueue them
//   lib/         domain logic and data: may use lib only, nothing that renders
//
// Warnings, not errors, while the standard settles (RULES.md). Folders a
// pexis.config.ts names for pages and actions count as pages and actions.

import { join, relative, sep } from 'node:path';
import type { PexisConfig } from './config.js';

/**
 * A layer of an app's layout, named after its folder. Each may import only
 * some of the others: actions and lib/ never import markup, for example.
 *
 * @category plugins
 */
export type Layer = 'pages' | 'actions' | 'components' | 'layouts' | 'jobs' | 'lib';

/**
 * An import that breaks the layout's rules, reported by pexis check as a
 * warning.
 *
 * @category plugins
 */
export interface LayerFinding {
  /**
   * "structure/layers" for an import across layers the wrong way;
   * "structure/modules" for one module reaching into another's files instead
   * of its index.ts.
   */
  rule: 'structure/layers' | 'structure/modules';
  /** The importing file, relative to the app. */
  from: string;
  /** The imported file, relative to the app. */
  to: string;
  /** Why the import is a problem, and what to do instead. */
  message: string;
}

/** Which layers each layer may not import, and why. */
const FORBIDDEN: Record<Layer, Partial<Record<Layer, string>>> = {
  pages: { pages: 'A page is an entry point, not a library: move what both pages need into components/ or lib/.' },
  actions: {
    pages: 'Actions run with no page at all (agents, MCP, scripts), so they cannot depend on one: move the shared code into lib/.',
    components: 'Actions run with no page at all (agents, MCP, scripts), so they cannot depend on markup: move the shared code into lib/.',
    layouts: 'Actions run with no page at all (agents, MCP, scripts), so they cannot depend on a layout: move the shared code into lib/.',
  },
  components: { pages: 'Components are used by pages, not the other way round: move what both need into components/ or lib/.' },
  layouts: {
    pages: 'Layouts wrap pages; they do not use them: move what both need into components/ or lib/.',
    actions: 'Layouts draw the page shell and should not depend on an action: show the form from a page or component instead.',
  },
  jobs: {
    pages: 'Jobs run with no page at all, so they cannot depend on one: move the shared code into lib/.',
    components: 'Jobs run with no page at all, so they cannot depend on markup: move the shared code into lib/.',
    layouts: 'Jobs run with no page at all, so they cannot depend on a layout: move the shared code into lib/.',
  },
  lib: {
    pages: 'lib/ holds logic and data that work without a page: move the rendering out of lib/.',
    actions: 'lib/ is used by actions, not the other way round: move what both need into lib/.',
    jobs: 'lib/ is used by actions and jobs, not the other way round: enqueue jobs from an action.',
    components: 'lib/ holds logic and data that work without markup: move the rendering out of lib/.',
    layouts: 'lib/ holds logic and data that work without markup: move the rendering out of lib/.',
  },
};

/** The module folder a file is in, if any. */
export function moduleOf(file: string, config: PexisConfig): string | null {
  const path = file.split(sep).join('/');
  for (const source of config.sources) if (source.kind === 'module' && path.startsWith(`${source.dir}/`)) return source.dir;
  return null;
}

/**
 * The layer a file belongs to, from its path relative to the app folder.
 * Folders a config names for pages and actions count as pages and actions.
 * Inside a module, the same folders count.
 *
 * @category plugins
 * @param file The file's path, relative to the app folder.
 * @param config The app's config, from loadConfig().
 * @returns The layer, or null for a file outside every layer.
 */
export function layerOf(file: string, config: PexisConfig): Layer | null {
  let path = file.split(sep).join('/');
  const inModule = moduleOf(path, config);
  if (inModule) {
    path = path.slice(inModule.length + 1);
    const first = path.split('/')[0];
    return (['pages', 'actions', 'components', 'layouts', 'jobs', 'lib'] as const).find((layer) => layer === first) ?? null;
  }
  const under = (folder: string) => path === folder || path.startsWith(`${folder}/`);
  for (const source of config.sources) {
    if (source.kind !== 'files') continue;
    if (source.pages && under(source.pages)) return 'pages';
    if (source.actions && under(source.actions)) return 'actions';
  }
  for (const layer of ['components', 'layouts', 'jobs', 'lib'] as const) if (under(layer)) return layer;
  return null;
}

interface Metafile {
  inputs: Record<string, { imports: { path: string; external?: boolean }[] }>;
}

/**
 * Imports that cross the layers the wrong way. Paths in the metafile are
 * relative to `root` (esbuild's working folder); layers are relative to the app.
 * The generated pexis.gen.ts and files in node_modules are skipped.
 *
 * @category plugins
 * @param metafile esbuild's metafile from bundling the app.
 * @param root esbuild's working folder, which the metafile's paths are relative to.
 * @param appDir The folder holding the app file.
 * @param config The app's config, from loadConfig().
 * @returns The findings, sorted by importing file, then imported file.
 */
export function layerFindings(metafile: Metafile, root: string, appDir: string, config: PexisConfig): LayerFinding[] {
  const fromApp = (path: string) => relative(appDir, join(root, path)).split(sep).join('/');
  const findings: LayerFinding[] = [];
  for (const [input, { imports }] of Object.entries(metafile.inputs)) {
    if (input.includes('node_modules')) continue;
    const from = fromApp(input);
    // The generated list imports every page and action by design.
    if (from === 'pexis.gen.ts') continue;
    const fromLayer = layerOf(from, config);
    const fromModule = moduleOf(from, config);
    for (const imported of imports) {
      if (imported.external || imported.path.includes('node_modules')) continue;
      const to = fromApp(imported.path);
      // Another module is used through its index.ts, never its internals.
      const toModule = moduleOf(to, config);
      if (toModule && toModule !== fromModule && !/^index\.(?:ts|tsx|js|jsx|mjs)$/.test(to.slice(toModule.length + 1))) {
        findings.push({
          rule: 'structure/modules',
          from,
          to,
          message: `Use ${toModule} through its index.ts, or call its actions with ctx.call: reaching into another module's files ties the teams together.`,
        });
        continue;
      }
      if (!fromLayer) continue;
      const toLayer = layerOf(to, config);
      const why = toLayer ? FORBIDDEN[fromLayer][toLayer] : undefined;
      // A page importing itself through a re-export is not two pages.
      if (why && to !== from) findings.push({ rule: 'structure/layers', from, to, message: why });
    }
  }
  return findings.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}
