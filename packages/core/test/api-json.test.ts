// The reference data each documented package ships (api.json), which the
// public site renders one page per export: complete, and current.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error: a plain JavaScript build script, without types.
import { DOCUMENTED, generate, missingComments, serialize } from '../../../scripts/api-json.mjs';

type Member = { name: string; type: string; required: boolean; default: string | null; description: string; members?: Member[] };
type Export = { name: string; kind: string; stability: string; summary: string; signatures?: { text: string; parameters: Member[]; returns: { type: string } }[]; members?: Member[]; examples: { title?: string; code: string }[]; references: string[] };
type ApiJson = { format: number; package: string; version: string; entries: { import: string; exports: Export[] }[] };

const generated = generate(DOCUMENTED) as Map<string, ApiJson>;

describe('api.json', () => {
  for (const name of DOCUMENTED as string[]) {
    it(`${name}: every public export and member has a comment`, () => {
      expect(missingComments(generated.get(name))).toEqual([]);
    });

    it(`${name}: the committed file is current (npm run build writes it)`, () => {
      const committed = readFileSync(new URL(`../../${name}/api.json`, import.meta.url), 'utf8');
      expect(committed).toBe(serialize(generated.get(name)));
    });
  }

  it('describes an export the way the site reads it', () => {
    const core = generated.get('core')!;
    expect(core).toMatchObject({ format: 1, package: '@pexis/core' });
    const defineAction = core.entries.find((e) => e.import === '@pexis/core')!.exports.find((e) => e.name === 'defineAction')!;
    expect(defineAction).toMatchObject({ kind: 'function', stability: 'stable' });
    expect(defineAction.summary).toMatch(/^Declares an action once/);
    expect(defineAction.signatures![0]!.text).toBe('defineAction<F extends Fields>(def: ActionDefinition<F>): Action<F>');
    expect(defineAction.examples[0]).toMatchObject({ title: 'A booking form' });
    expect(defineAction.references).toEqual(['Action', 'ActionDefinition', 'Fields']);

    const redirect = core.entries[0]!.exports.find((e) => e.name === 'redirect')!;
    const [location, status, options] = redirect.signatures![0]!.parameters;
    expect(location).toMatchObject({ name: 'location', required: true });
    expect(status).toMatchObject({ name: 'status', required: false, default: '303' });
    expect(options!.members![0]).toMatchObject({ name: 'external', required: false });

    const definition = core.entries[0]!.exports.find((e) => e.name === 'ActionDefinition')!;
    expect(definition.members!.find((m) => m.name === 'confirm')).toMatchObject({ required: false });
    expect(core.entries[0]!.exports.find((e) => e.name === 'Region')).toMatchObject({ kind: 'component', stability: 'experimental' });
    expect(core.entries[0]!.exports.find((e) => e.name === 'describeAction')).toMatchObject({ stability: 'plugins' });
  });

  it('lists as references only names used as types or values, from any Pexis package', () => {
    const find = (pkg: string, name: string) => generated.get(pkg)!.entries.flatMap((e) => e.exports).find((e) => e.name === name)!;
    // Property names ("text:"), method names and string literals ('text') are not references,
    // even though other packages export functions named text and rules.
    expect(find('core', 'field').references).toEqual(['BooleanField', 'ChoiceField', 'ChoiceOption', 'ChoicesField', 'DateField', 'Fields', 'FileField', 'IntegerField', 'ListField', 'LoadOptions', 'NumberField', 'TextField']);
    expect(find('auth', 'SignInLink').references).toEqual(['Child', 'Markup']);
    // A name from another package counts: @pexis/sessions' SessionStore.
    expect(find('data', 'sessionStore').references).toEqual(['Database', 'SessionStore']);
  });
});
