import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeEnvFiles, readEnvFiles } from '../src/env.js';

describe('.env files in development', () => {
  it('read .env, then .env.local over it, and never override the real environment', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pexis-env-'));
    writeFileSync(join(dir, '.env'), 'DATABASE_URL=file:dev.db\nPEXIS_AI_PROVIDER=anthropic\nSHARED=from-env\n# a comment\nQUOTED="a b c"\n');
    writeFileSync(join(dir, '.env.local'), 'SHARED=from-local\n');
    const result = readEnvFiles(dir, { PEXIS_AI_PROVIDER: 'openai' });
    expect(result.files).toEqual(['.env', '.env.local']);
    expect(result.vars).toEqual({ DATABASE_URL: 'file:dev.db', SHARED: 'from-local', QUOTED: 'a b c' });
    // Names and counts only: values never reach the terminal.
    const line = describeEnvFiles(result)!;
    expect(line).toBe('Loaded .env and .env.local (3 variables; set in your shell, a variable wins over the file).');
    expect(line).not.toContain('dev.db');
  });

  it('do nothing without files', () => {
    const result = readEnvFiles(mkdtempSync(join(tmpdir(), 'pexis-env-')), {});
    expect(result).toEqual({ vars: {}, files: [] });
    expect(describeEnvFiles(result)).toBeNull();
  });
});
