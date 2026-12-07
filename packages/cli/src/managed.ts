// Files that `pexis ci` and `pexis infra` write and keep up to date. The part
// Pexis owns sits between two marker lines, so running the command again
// replaces only that part and keeps what the team added around it. A file
// without the markers was written by someone else, and is replaced only when
// the person agrees, with the original kept beside it.

import { join } from 'node:path';

const OPEN = '>>> pexis';

/** The marker line that opens the part a command owns (without the comment sign). */
export const begin = (command: string) => `${OPEN}: written by \`pexis ${command}\`; running it again replaces everything down to the <<< pexis line, so add your own outside`;
/** The marker line that closes it. */
export const END = '<<< pexis';

/** How a file already on disk relates to what a command would write. */
export type Merge =
  | { kind: 'new' }
  | { kind: 'same' }
  | { kind: 'update'; content: string }
  | { kind: 'foreign' };

/**
 * Compares a file on disk with the generated one. With the marker lines in
 * both, only the lines between them change; a file without them was written
 * by someone else.
 *
 * @param existing The file on disk, or undefined when there is none.
 * @param generated What the command would write.
 */
export function merge(existing: string | undefined, generated: string): Merge {
  if (existing === undefined) return { kind: 'new' };
  const region = (text: string) => {
    const lines = text.split('\n');
    const start = lines.findIndex((l) => l.includes(OPEN));
    const end = lines.findIndex((l, i) => i > start && l.trim().endsWith(END));
    return start >= 0 && end > start ? { lines, start, end } : null;
  };
  const old = region(existing);
  const next = region(generated);
  if (!old || !next) return existing === generated ? { kind: 'same' } : { kind: 'foreign' };
  const content = [...old.lines.slice(0, old.start), ...next.lines.slice(next.start, next.end + 1), ...old.lines.slice(old.end + 1)].join('\n');
  return content === existing ? { kind: 'same' } : { kind: 'update', content };
}

/**
 * How generated files run an installed package's command, never fetching one:
 * plain `npx pexis` or `bunx tsc` downloads an unrelated package of that name
 * when the real one is missing. pnpm exec and yarn run only what is
 * installed, and bun run looks in node_modules/.bin without installing.
 */
export function execLocal(manager: 'npm' | 'pnpm' | 'yarn' | 'bun'): string {
  return { npm: 'npx --no-install', pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bun run' }[manager];
}

/** The questions a command asks; replaced in tests. Null means no one can answer. */
export type Ask = ((question: string) => Promise<string>) | null;

/** A file to write, relative to `base`. */
export interface ManagedFile {
  path: string;
  content: string;
  /** Written only when missing, for formats with no comments to hold the pexis lines (JSON). */
  once?: boolean;
}

/**
 * Writes files: new ones as they are, the owned part of files written before,
 * and a file someone else wrote only after asking (keeping it as .bak).
 *
 * @returns Lines to print, and whether every file was written.
 */
export async function writeManaged(options: { command: string; base: string; files: ManagedFile[]; ask: Ask; write: (path: string, content: string) => void; read: (path: string) => string | undefined }): Promise<{ lines: string[]; ok: boolean }> {
  const { command, base, files, ask, write, read } = options;
  const lines: string[] = [];
  let ok = true;
  for (const file of files) {
    const full = join(base, file.path);
    const existing = read(full);
    if (file.once && existing !== undefined) {
      lines.push(`${file.path} is already there; left as it was.`);
      continue;
    }
    const result = merge(existing, file.content);
    if (result.kind === 'new') {
      write(full, file.content);
      lines.push(`Wrote ${file.path}.`);
    } else if (result.kind === 'same') {
      lines.push(`${file.path} is up to date.`);
    } else if (result.kind === 'update') {
      const yes = ask ? !/^n/i.test((await ask(`Update the part of ${file.path} that pexis ${command} wrote? Everything outside the pexis lines stays. [Y/n] `)).trim()) : true;
      if (yes) {
        write(full, result.content);
        lines.push(`Updated the pexis part of ${file.path}.`);
      } else lines.push(`Left ${file.path} as it was.`);
    } else {
      const yes = ask ? /^y/i.test((await ask(`${file.path} exists and was not written by pexis ${command}. Replace it? The current file is kept as ${file.path}.bak [y/N] `)).trim()) : false;
      if (yes) {
        write(`${full}.bak`, existing!);
        write(full, file.content);
        lines.push(`Replaced ${file.path}; the old one is ${file.path}.bak. Copy anything you still need from it outside the pexis lines.`);
      } else {
        ok = false;
        lines.push(`Left ${file.path} as it was. To add it by hand, this is what pexis ${command} would write:\n\n${file.content}`);
      }
    }
  }
  return { lines, ok };
}
