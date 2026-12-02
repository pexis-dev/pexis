// pexis translate: fills missing translations in messages/<lang>.json with the
// configured model, into messages/<lang>.review.json for a person to check and
// copy across. Never edits the catalogs the site uses.

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { addUsage, configFromEnv, createModel, noUsage, type Model, type Provider, type Usage } from '@pexis/ai';
import { flatten, nest, translateMissing, type Messages } from '@pexis/i18n/translate';

/** The provider packages Pexis knows, by provider name. Each exports `provider`. */
export const PROVIDER_PACKAGES: Readonly<Record<string, string>> = {
  anthropic: '@pexis/ai-anthropic',
  openai: '@pexis/ai-openai',
};

/** Loads the configured provider from the app's own node_modules. */
export async function loadModel(root: string, env: Record<string, string | undefined>): Promise<Model | null> {
  const config = configFromEnv(env);
  if (!config) return null;
  const pkg = PROVIDER_PACKAGES[config.provider];
  if (!pkg) throw new Error(`Unknown model provider "${config.provider}". Pexis has providers for: ${Object.keys(PROVIDER_PACKAGES).join(', ')}.`);
  let provider: Provider;
  try {
    const path = createRequire(join(root, 'package.json')).resolve(pkg);
    ({ provider } = (await import(pathToFileURL(path).href)) as { provider: Provider });
  } catch {
    throw new Error(`The "${config.provider}" provider is not installed. Run: npm install ${pkg}`);
  }
  return createModel(config, [provider]);
}

const REVIEW = '.review.json';

function read(file: string): Messages {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} must contain a JSON object of messages.`);
  return parsed as Messages;
}

export interface TranslateRun {
  lines: string[];
  usage: Usage;
}

export async function translateFolder(options: { dir: string; from: string; model: Model | null }): Promise<TranslateRun> {
  const { dir, from, model } = options;
  const sourceFile = join(dir, `${from}.json`);
  if (!existsSync(sourceFile)) throw new Error(`No source catalog at ${sourceFile}.`);
  const source = read(sourceFile);
  const targets = readdirSync(dir)
    .filter((f) => f.endsWith('.json') && !f.endsWith(REVIEW) && f !== `${from}.json`)
    .map((f) => f.slice(0, -'.json'.length))
    .sort();
  const lines: string[] = [];
  let usage = noUsage;
  if (targets.length === 0) lines.push(`Only ${from}.json found. Add an empty catalog such as fr.json for each language to translate into.`);

  for (const to of targets) {
    const reviewFile = join(dir, `${to}${REVIEW}`);
    const pending = existsSync(reviewFile) ? read(reviewFile) : {};
    // Keys already waiting for review are not translated again.
    const existing = nest([...flatten(read(join(dir, `${to}.json`))), ...flatten(pending)]);
    const result = await translateMissing({ model, from, to, source, existing });
    usage = addUsage(usage, result.usage);
    if (result.added > 0) {
      const merged = nest([...flatten(pending), ...flatten(result.messages)]);
      writeFileSync(reviewFile, `${JSON.stringify(merged, null, 2)}\n`);
    }
    const parts = [`${to}: ${result.added} added to ${to}${REVIEW}`];
    if (result.missing.length) parts.push(`${result.missing.length} still missing`);
    lines.push(parts.join(', '));
    // Keys and reasons only: message text is not echoed to logs.
    for (const r of result.rejected) lines.push(`  rejected ${r.key}: ${r.reason}`);
    if (!model) for (const key of result.missing) lines.push(`  missing ${key}`);
  }

  if (model) {
    lines.push(`Used ${usage.inputTokens} input and ${usage.outputTokens} output tokens on ${model.provider} ${model.model}.`);
    lines.push(`Review each ${REVIEW} file, then move the messages you accept into the language's catalog.`);
  } else {
    lines.push(`No model configured, so nothing was translated. Missing messages fall back to ${from} on the site.`);
    lines.push('To translate with a model, set PEXIS_AI_PROVIDER and PEXIS_AI_MODEL, and install the provider package.');
  }
  return { lines, usage };
}
