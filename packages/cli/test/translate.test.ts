import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { configFromEnv, loadModel, scriptedModel } from '@pexis/ai';
import { translateFolder } from '../src/translate.js';

let dir: string;
const setup = (files: Record<string, unknown>) => {
  dir = mkdtempSync(join(tmpdir(), 'pexis-translate-'));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(content));
  return dir;
};
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const en = { menu: { title: 'Menu', book: 'Book a table' } };

describe('pexis translate', () => {
  it('writes new translations to a review file, leaving the live catalog alone', async () => {
    setup({ 'en.json': en, 'fr.json': { menu: { title: 'Carte' } } });
    const model = scriptedModel([JSON.stringify({ 'menu.book': 'Réserver une table' })]);
    const run = await translateFolder({ dir, from: 'en', model });
    expect(JSON.parse(readFileSync(join(dir, 'fr.review.json'), 'utf8'))).toEqual({ menu: { book: 'Réserver une table' } });
    expect(JSON.parse(readFileSync(join(dir, 'fr.json'), 'utf8'))).toEqual({ menu: { title: 'Carte' } });
    expect(run.lines[0]).toBe('fr: 1 added to fr.review.json');
    expect(run.lines.join('\n')).toMatch(/Used \d+ input and \d+ output tokens on scripted scripted/);
    // Message text is never echoed.
    expect(run.lines.join('\n')).not.toContain('Réserver');

    // A second run does not pay to translate what is already waiting for review.
    const again = await translateFolder({ dir, from: 'en', model: scriptedModel([]) });
    expect(again.lines[0]).toBe('fr: 0 added to fr.review.json');
    expect(again.usage).toEqual({ inputTokens: 0, outputTokens: 0 });
  });

  it('without a model, lists what is missing and calls nothing', async () => {
    setup({ 'en.json': en, 'de.json': {} });
    const run = await translateFolder({ dir, from: 'en', model: null });
    expect(run.lines).toContain('  missing menu.book');
    expect(run.lines.join('\n')).toMatch(/No model configured/);
    expect(existsSync(join(dir, 'de.review.json'))).toBe(false);
  });

  it('turns AI on only through configuration', async () => {
    expect(await loadModel(configFromEnv({}))).toBeNull();
    await expect(loadModel(configFromEnv({ PEXIS_AI_PROVIDER: 'gemini', PEXIS_AI_MODEL: 'x' }))).rejects.toThrow(/Unknown model provider "gemini". Available: anthropic, openai/);
  });

  it('runs from the command line', () => {
    setup({ 'en.json': en, 'fr.json': {} });
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    const env = { ...process.env, PEXIS_AI_PROVIDER: '' };
    const out = execFileSync(process.execPath, [cli, 'translate', '--from', 'en', '--dir', dir], { encoding: 'utf8', env });
    expect(out).toContain('fr: 0 added to fr.review.json, 2 still missing');
  });
});
