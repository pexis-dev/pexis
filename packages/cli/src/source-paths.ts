// pexis dev, check and build run the app from a bundle in .pexis/, so in the
// app's own files import.meta.url names that bundle, not the source file. A
// file read beside the source (a stylesheet, a JSON file) is then missing,
// and the source map makes the error name the source line, which hides why.

import { readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** A line in the app's own code that finds files relative to itself. */
export interface SourcePathFinding {
  rule: 'structure/source-paths';
  /** The file, relative to the app's folder, and the line. */
  file: string;
  line: number;
  message: string;
}

const USE = /\bimport\.meta\.(?:url|dirname|filename)\b/;

export const SOURCE_PATH_MESSAGE =
  'Once built, import.meta points into .pexis/, not at this file, so a file read beside it is not found. Put files the app serves in public/ (a stylesheet linked from there works with the Content Security Policy), styles in a globalCss template in a .ts module, and a file the server reads as text in the bundle with import text from \'./file.js?raw\'.';

/**
 * Lines in the app's own files that use import.meta.url, dirname or
 * filename. Files in node_modules, the generated pexis.gen.ts and the server
 * entry Pexis writes in .pexis/ are skipped.
 *
 * @param metafile esbuild's metafile from bundling the app.
 * @param root esbuild's working folder, which the metafile's paths are relative to.
 * @param appDir The folder holding the app file.
 * @param read Reads a file; replaced in tests.
 */
export function sourcePathFindings(
  metafile: { inputs: Record<string, unknown> },
  root: string,
  appDir: string,
  read: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): SourcePathFinding[] {
  const findings: SourcePathFinding[] = [];
  for (const input of Object.keys(metafile.inputs).sort()) {
    const full = join(root, input);
    const file = relative(appDir, full).split(sep).join('/');
    if (input.includes('node_modules') || file.startsWith('..') || file.startsWith('.pexis/') || file === 'pexis.gen.ts') continue;
    let text: string;
    try {
      text = read(full);
    } catch {
      continue;
    }
    text.split('\n').forEach((line, i) => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('*')) return;
      if (USE.test(line)) findings.push({ rule: 'structure/source-paths', file, line: i + 1, message: SOURCE_PATH_MESSAGE });
    });
  }
  return findings;
}

/** One line per finding, for the terminal. */
export function formatSourcePaths(findings: SourcePathFinding[]): string {
  return findings.map((f) => `  warning  ${f.rule}  ${f.file}:${f.line}  ${f.message}`).join('\n');
}
