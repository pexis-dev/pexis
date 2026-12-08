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

describe('pexis <command> with an option it does not take', () => {
  for (const command of COMMANDS) {
    it(`${command} names the option, points to its help, exits 2 and does nothing else`, () => {
      const result = run(command, '--nope');
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(`pexis ${command}: unknown option --nope.`);
      expect(result.stderr).toContain(`pexis ${command} --help`);
      expect(result.stdout).toBe('');
      expect(readdirSync(dir)).toEqual([]);
    });
  }

  it('catches a misspelled option, a single-dash one, and one written with =', () => {
    expect(run('build', '--minfy').stderr).toContain('unknown option --minfy.');
    expect(run('check', '-j').stderr).toContain('unknown option -j.');
    const equals = run('dev', '--port=4000');
    expect(equals.status).toBe(2);
    expect(equals.stderr).toContain('Write --port 4000');
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses an option that needs a value and has none', () => {
    const result = run('dev', '--port');
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('pexis dev: --port needs a value');
    expect(run('translate', '--from', '--dir', 'x').stderr).toContain('--from needs a value');
  });

  it('lets the options a command takes through', () => {
    // No app here, so the command stops on that, not on its options.
    const result = run('routes', '--app', 'missing.tsx');
    expect(result.stderr).not.toContain('unknown option');
    expect(result.stderr).not.toContain('needs a value');
  });
});
