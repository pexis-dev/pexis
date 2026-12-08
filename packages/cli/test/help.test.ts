import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'pexis-help-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] });

const COMMANDS = ['new', 'dev', 'build', 'check', 'infra', 'ci', 'routes', 'translate'];

describe('pexis <command> --help', () => {
  for (const command of COMMANDS) {
    it(`${command} prints its own help and does nothing else`, () => {
      for (const asked of [[command, '--help'], [command, '-h'], ['help', command]]) {
        const result = run(...asked);
        expect(result.status, asked.join(' ')).toBe(0);
        expect(result.stdout).toMatch(new RegExp(`^Usage: pexis ${command}\\b`));
        expect(result.stdout).not.toContain('Usage: pexis <command>');
        // Nothing was built, written or started.
        expect(readdirSync(dir)).toEqual([]);
      }
    });
  }

  it('lists every command in the general help', () => {
    const result = run('--help');
    expect(result.status).toBe(0);
    for (const command of COMMANDS) expect(result.stdout).toMatch(new RegExp(`^  ${command}\\b`, 'm'));
  });
});
