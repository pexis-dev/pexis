// API.md names every export of the core, and nothing else, so the reference
// cannot fall behind the code or describe something that is gone.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
const doc = readFileSync(new URL('../API.md', import.meta.url), 'utf8');

const exported = new Set(
  [...index.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)]
    .flatMap((m) => m[1]!.split(','))
    .map((name) => name.trim().replace(/^type\s+/, ''))
    .filter(Boolean),
);

// The first column of every table row: `name(args)`, `Other`, ...
const documented = new Set(
  doc
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .flatMap((line) => [...line.split('|')[1]!.matchAll(/`([A-Za-z_$][\w$]*)/g)].map((m) => m[1]!)),
);

describe('API.md', () => {
  it('names every export of the core', () => {
    expect([...exported].filter((name) => !documented.has(name))).toEqual([]);
  });

  it('names nothing the core does not export', () => {
    expect([...documented].filter((name) => !exported.has(name))).toEqual([]);
  });
});
