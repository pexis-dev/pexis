// The project layout's import rules, read from esbuild's import graph.
//
//   pages/       entry points: may use components, layouts, actions and lib
//   actions/     what the site can do: may use lib only, since agents and MCP
//                call actions with no page at all
//   components/  how pages are drawn: may use components, actions (to show a
//                form) and lib
//   layouts/     page shells: may use components and lib
//   lib/         domain logic and data: may use lib only, nothing that renders
//
// Warnings, not errors, while the standard settles (RULES.md). Folders a
// pexis.config.ts names for pages and actions count as pages and actions.

import { join, relative, sep } from 'node:path';
import type { PexisConfig } from './config.js';

export type Layer = 'pages' | 'actions' | 'components' | 'layouts' | 'lib';

export interface LayerFinding {
  rule: 'structure/layers';
  from: string;
  to: string;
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
  lib: {
    pages: 'lib/ holds logic and data that work without a page: move the rendering out of lib/.',
    actions: 'lib/ is used by actions, not the other way round: move what both need into lib/.',
    components: 'lib/ holds logic and data that work without markup: move the rendering out of lib/.',
    layouts: 'lib/ holds logic and data that work without markup: move the rendering out of lib/.',
  },
};

/** The layer a file belongs to, from its path relative to the app folder. */
export function layerOf(file: string, config: PexisConfig): Layer | null {
  const path = file.split(sep).join('/');
  const under = (folder: string) => path === folder || path.startsWith(`${folder}/`);
  for (const source of config.sources) {
    if (source.kind !== 'files') continue;
    if (source.pages && under(source.pages)) return 'pages';
    if (source.actions && under(source.actions)) return 'actions';
  }
  for (const layer of ['components', 'layouts', 'lib'] as const) if (under(layer)) return layer;
  return null;
}

interface Metafile {
  inputs: Record<string, { imports: { path: string; external?: boolean }[] }>;
}

/**
 * Imports that cross the layers the wrong way. Paths in the metafile are
 * relative to `root` (esbuild's working folder); layers are relative to the app.
 */
export function layerFindings(metafile: Metafile, root: string, appDir: string, config: PexisConfig): LayerFinding[] {
  const fromApp = (path: string) => relative(appDir, join(root, path)).split(sep).join('/');
  const findings: LayerFinding[] = [];
  for (const [input, { imports }] of Object.entries(metafile.inputs)) {
    if (input.includes('node_modules')) continue;
    const from = fromApp(input);
    const fromLayer = layerOf(from, config);
    if (!fromLayer) continue;
    for (const imported of imports) {
      if (imported.external || imported.path.includes('node_modules')) continue;
      const to = fromApp(imported.path);
      const toLayer = layerOf(to, config);
      const why = toLayer ? FORBIDDEN[fromLayer][toLayer] : undefined;
      // A page importing itself through a re-export is not two pages.
      if (why && to !== from) findings.push({ rule: 'structure/layers', from, to, message: why });
    }
  }
  return findings.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}
