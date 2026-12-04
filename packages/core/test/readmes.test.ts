// Every package has a README, and every name its examples import from a
// Pexis package really is exported, so the docs on npm cannot drift from the code.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const packagesDir = new URL('../../', import.meta.url).pathname;
const packages = readdirSync(packagesDir).filter((d) => existsSync(join(packagesDir, d, 'package.json')));

describe('package READMEs', () => {
  it('exist for every package, with an example and a link to the guide', () => {
    for (const dir of packages) {
      const file = join(packagesDir, dir, 'README.md');
      expect(existsSync(file), `${dir} has no README.md`).toBe(true);
      const text = readFileSync(file, 'utf8');
      const name = (JSON.parse(readFileSync(join(packagesDir, dir, 'package.json'), 'utf8')) as { name: string }).name;
      // The logo may come first; the first heading is still the package name.
      expect(text.split('\n').find((line) => line.startsWith('#')), `${dir} README's first heading is its package name`).toBe(`# ${name}`);
      expect(text, `${dir} README shows the logo`).toContain('src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis"');
      expect(text, dir).toContain('```');
      expect(text, dir).toContain('packages/core/AGENTS.md');
    }
  });

  it('import only names the packages export, and so does the root README', async () => {
    const problems: string[] = [];
    const files = [...packages.map((dir) => ({ dir, path: join(packagesDir, dir, 'README.md') })), { dir: '(root)', path: join(packagesDir, '..', 'README.md') }];
    for (const { dir, path } of files) {
      const text = readFileSync(path, 'utf8');
      const blocks = [...text.matchAll(/```(?:ts|tsx)\n([\s\S]*?)```/g)].map((m) => m[1]!);
      for (const block of blocks) {
        for (const [, names, from] of block.matchAll(/import\s*\{([^}]*)\}\s*from\s*'((?:@pexis\/[a-z-]+|pexis)(?:\/[a-z-]+)?)'/g)) {
          const mod = (await import(from!)) as Record<string, unknown>;
          for (const raw of names!.split(',')) {
            const name = raw.trim().replace(/^type\s+/, '');
            if (!name || raw.trim().startsWith('type ')) continue;
            if (!(name in mod)) problems.push(`${dir}/README.md imports ${name} from ${from}, which does not export it`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
  });
});
