// Environment files for development: .env, then .env.local, as most
// frameworks read them. Values already set in the real environment win, so a
// shell or CI variable always overrides a file. Production reads only the real
// environment; the host provides it.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

export const ENV_FILES = ['.env', '.env.local'] as const;

/**
 * The variables the app's env files define, for the variables not already set
 * in env, with the files that were read. Values are never logged anywhere.
 */
export function readEnvFiles(appDir: string, env: Record<string, string | undefined> = process.env): { vars: Record<string, string>; files: string[] } {
  const fromFiles: Record<string, string> = {};
  const files: string[] = [];
  for (const name of ENV_FILES) {
    const file = join(appDir, name);
    if (!existsSync(file)) continue;
    Object.assign(fromFiles, parseEnv(readFileSync(file, 'utf8')));
    files.push(name);
  }
  const vars: Record<string, string> = {};
  for (const [key, value] of Object.entries(fromFiles)) if (env[key] === undefined) vars[key] = value;
  return { vars, files };
}

/** One line for the terminal: which files, how many variables, never their values. */
export function describeEnvFiles(result: { vars: Record<string, string>; files: string[] }): string | null {
  if (result.files.length === 0) return null;
  const count = Object.keys(result.vars).length;
  return `Loaded ${result.files.join(' and ')} (${count} ${count === 1 ? 'variable' : 'variables'}; set in your shell, a variable wins over the file).`;
}
