// Writes api.json at the root of each documented package: every export of
// every entry point, with its doc comment, signatures, members, examples and
// the other Pexis exports its types mention. The public site renders one page
// per export from it. Format: scripts/api-json.md.
//
// It reads the emitted declaration files (dist/*.d.ts), which are exactly the
// public surface, with every return type written out. They are parsed with
// TypeScript's own parser through TypeScript 7's API, which is marked
// unstable: if a TypeScript upgrade changes it, this script fails loudly and
// is fixed then.
//
// Run from the repository root after `tsc -b` (npm run build does both):
//   node scripts/api-json.mjs           writes the files
//   node scripts/api-json.mjs --check   exits 1 if a file is out of date
//   node scripts/api-json.mjs --report  lists exports and members with no comment, for every package

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { API } from 'typescript/unstable/sync';
import { SyntaxKind } from 'typescript/unstable/ast';

/** Packages whose every public export and member has a comment. Only these ship api.json. @pexis/spec has no code exports. */
export const DOCUMENTED = ['admin', 'ai', 'approvals', 'auth', 'bun', 'checks', 'cli', 'client', 'cloudflare', 'components', 'core', 'data', 'decorators', 'devtools', 'i18n', 'jobs', 'mail', 'markdown', 'mcp', 'models', 'node', 'openapi', 'sessions', 'site-files', 'telemetry', 'webhooks'];

const root = resolve(import.meta.dirname, '..');

function packageInfo(name) {
  const dir = join(root, 'packages', name);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const entries = [];
  const seen = new Set();
  for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
    const types = typeof target === 'object' ? target.types : null;
    if (!types || !types.endsWith('.d.ts')) continue;
    const file = join(dir, types);
    // One entry per declaration file: "./jsx-dev-runtime" is the same file as "./jsx-runtime".
    if (seen.has(file)) continue;
    seen.add(file);
    entries.push({ import: subpath === '.' ? pkg.name : `${pkg.name}/${subpath.slice(2)}`, file });
  }
  return { name, dir, pkg, entries };
}

// --- Comments ----------------------------------------------------------------

/** The text from the node's full start to its first token: whitespace and comments. */
function leadingTrivia(text, node) {
  let i = node.pos;
  while (i < node.end) {
    if (/\s/.test(text[i])) i++;
    else if (text.startsWith('//', i)) i = text.indexOf('\n', i) === -1 ? node.end : text.indexOf('\n', i);
    else if (text.startsWith('/*', i)) i = text.indexOf('*/', i) + 2;
    else break;
  }
  return text.slice(node.pos, i);
}

/** The node's own doc comment, split into text and tags. */
function docOf(text, node) {
  // A constant's comment sits before `export const`, on the statement around it.
  if (node.kind === SyntaxKind.VariableDeclaration && node.parent?.parent) node = node.parent.parent;
  const trivia = leadingTrivia(text, node);
  const blocks = [...trivia.matchAll(/\/\*\*([\s\S]*?)\*\//g)];
  if (blocks.length === 0) return { text: '', tags: [] };
  const lines = blocks.at(-1)[1].split('\n').map((line) => line.replace(/^\s*\* ?/, '').replace(/\s+$/, ''));
  const body = [];
  const tags = [];
  let inFence = false;
  for (const line of lines) {
    // Inside a code block, a line such as "@Controller('/x')" is code, not a tag.
    if (line.trim().startsWith('```')) inFence = !inFence;
    const tag = inFence ? null : /^@(\w+)\s?(.*)$/.exec(line.trim());
    if (tag) tags.push({ name: tag[1], text: tag[2] });
    else if (tags.length > 0) tags.at(-1).text += `\n${line}`;
    else body.push(line);
  }
  for (const tag of tags) tag.text = tag.text.replace(/^\n+|\s+$/g, '');
  return { text: body.join('\n').trim(), tags };
}

function tagText(doc, name) {
  return doc.tags.find((t) => t.name === name)?.text ?? null;
}

function stabilityOf(doc) {
  if (doc.tags.some((t) => t.name === 'experimental')) return 'experimental';
  if (doc.tags.some((t) => t.name === 'category' && t.text === 'plugins')) return 'plugins';
  return 'stable';
}

function deprecatedOf(doc) {
  const tag = doc.tags.find((t) => t.name === 'deprecated');
  return tag ? tag.text || 'Deprecated.' : null;
}

/** The first sentence as plain text, and the rest as Markdown, line breaks kept. */
function splitSummary(text) {
  const match = /^[\s\S]+?[.!?](?=\s|$)/.exec(text);
  const first = match ? match[0] : text;
  return { summary: first.replace(/\s+/g, ' ').trim(), description: text.slice(first.length).trim() };
}

function examplesOf(doc) {
  return doc.tags
    .filter((t) => t.name === 'example')
    .map((t) => {
      const fence = /```\w*\n([\s\S]*?)```/.exec(t.text);
      if (!fence) return { code: t.text };
      const title = t.text.slice(0, fence.index).trim();
      return title ? { title, code: fence[1].replace(/\n$/, '') } : { code: fence[1].replace(/\n$/, '') };
    });
}

// --- Declarations ------------------------------------------------------------

// A node's own text: its full span without the comments and whitespace before it.
const slice = (text, node) => text.slice(node.pos + leadingTrivia(text, node).length, node.end).trim();
// A type as text, without the comments inside it: each member's comment is listed with the member.
const typeText = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\n\s*\n/g, '\n').replace(/[ \t]+\n/g, '\n').trim();
const hasModifier = (node, kind) => [...(node.modifiers ?? [])].some((m) => m.kind === kind);

function memberOf(text, node, paramDocs) {
  const doc = docOf(text, node);
  // A destructured parameter ({ children }) is named for what it is: the props.
  const name = node.name?.kind === SyntaxKind.ObjectBindingPattern ? 'props' : node.name ? slice(text, node.name).replace(/^(['"])(.*)\1$/, '$2') : node.kind === SyntaxKind.CallSignature ? '(call)' : node.kind === SyntaxKind.IndexSignature ? `[${[...node.parameters].map((p) => slice(text, p)).join(', ')}]` : '(constructor)';
  let type;
  if (node.kind === SyntaxKind.MethodSignature || node.kind === SyntaxKind.MethodDeclaration || node.kind === SyntaxKind.CallSignature || node.kind === SyntaxKind.Constructor) {
    // The method's signature, from its type parameters or parameter list.
    const start = node.typeParameters ? node.typeParameters.pos - 1 : text.indexOf('(', node.name ? node.name.end : node.pos);
    type = typeText(text.slice(start, node.end)).replace(/;$/, '');
  } else {
    type = node.type ? typeText(slice(text, node.type)) : 'unknown';
  }
  const paramDoc = paramDocs?.get(name);
  // A parameter's default, written at the end of its @param text: "Default: 303."
  const paramDefault = paramDoc ? /Default: `?([^`]+?)`?\.?$/.exec(paramDoc)?.[1] ?? null : null;
  const member = {
    name,
    type,
    // Members mark optional with postfixToken, parameters with questionToken.
    required: node.postfixToken?.kind !== SyntaxKind.QuestionToken && !node.questionToken && !node.initializer && !node.dotDotDotToken,
    default: tagText(doc, 'default') ?? paramDefault,
    description: (doc.text || paramDoc || '').trim(),
    stability: stabilityOf(doc),
    deprecated: deprecatedOf(doc),
  };
  if (node.type?.kind === SyntaxKind.TypeLiteral) member.members = [...node.type.members].map((m) => memberOf(text, m));
  return member;
}

function membersOfType(text, typeNode) {
  if (!typeNode) return undefined;
  if (typeNode.kind === SyntaxKind.TypeLiteral) return [...typeNode.members].map((m) => memberOf(text, m));
  return undefined;
}

function paramDocsOf(doc) {
  const map = new Map();
  for (const tag of doc.tags.filter((t) => t.name === 'param')) {
    const m = /^(?:\{[^}]*\}\s*)?\[?([\w$.]+)[^\s]*\s*(?:-\s*)?([\s\S]*)$/.exec(tag.text);
    if (m) map.set(m[1], m[2].trim());
  }
  return map;
}

function signatureOf(text, node, exportName) {
  const doc = docOf(text, node);
  const paramDocs = paramDocsOf(doc);
  const head = node.typeParameters ? text.slice(node.typeParameters.pos - 1, node.end) : text.slice(text.indexOf('(', node.name.end), node.end);
  return {
    text: `${exportName}${typeText(head).replace(/;$/, '')}`,
    parameters: [...node.parameters].map((p) => memberOf(text, p, paramDocs)),
    returns: { type: node.type ? typeText(slice(text, node.type)) : 'void', description: tagText(doc, 'returns') ?? tagText(doc, 'return') },
  };
}

/** Builds the Export object for one declaration (or a function's overloads). */
function exportOf(name, allDecls, text) {
  // A name can be both a value and a type (a function and an interface): the value is the export.
  const values = allDecls.filter((d) => d.kind === SyntaxKind.FunctionDeclaration || d.kind === SyntaxKind.VariableDeclaration || d.kind === SyntaxKind.ClassDeclaration);
  const decls = values.length > 0 ? values.filter((d) => d.kind === values[0].kind) : allDecls;
  const first = decls[0];
  // For overloads, the first commented declaration carries the export's comment.
  const doc = decls.map((d) => docOf(text, d)).find((d) => d.text || d.tags.length) ?? docOf(text, first);
  const { summary, description } = splitSummary(doc.text);
  const out = { name, kind: '', stability: stabilityOf(doc), deprecated: deprecatedOf(doc), summary, description };
  switch (first.kind) {
    case SyntaxKind.FunctionDeclaration:
      out.kind = /^[A-Z]/.test(name) ? 'component' : 'function';
      out.signatures = decls.map((d) => signatureOf(text, d, name));
      break;
    case SyntaxKind.InterfaceDeclaration:
      out.kind = 'interface';
      out.members = decls.flatMap((d) => [...d.members].map((m) => memberOf(text, m)));
      // What it extends, as written: its members are listed on that type's own page.
      out.extends = decls.flatMap((d) => [...(d.heritageClauses ?? [])].flatMap((h) => [...h.types].map((t) => typeText(slice(text, t)))));
      if (out.extends.length === 0) delete out.extends;
      break;
    case SyntaxKind.TypeAliasDeclaration:
      out.kind = 'type';
      out.type = typeText(slice(text, first.type));
      out.members = membersOfType(text, first.type);
      break;
    case SyntaxKind.ClassDeclaration:
      out.kind = 'class';
      out.members = [...first.members].filter((m) => !hasModifier(m, SyntaxKind.PrivateKeyword) && !(m.name && slice(text, m.name).startsWith('#'))).map((m) => memberOf(text, m));
      break;
    case SyntaxKind.VariableDeclaration:
      out.kind = 'constant';
      out.type = first.type ? typeText(slice(text, first.type)) : 'unknown';
      out.members = membersOfType(text, first.type);
      break;
    case SyntaxKind.ModuleDeclaration:
      // A namespace of types for the compiler, such as JSX: its declarations are its members.
      out.kind = 'type';
      out.type = 'namespace';
      out.members = [...(first.body?.statements ?? [])].filter((s) => s.name).map((s) => {
        const inner = docOf(text, s);
        return { name: s.name.text, type: SyntaxKind[s.kind] === 'InterfaceDeclaration' ? 'interface' : s.type ? slice(text, s.type) : 'type', required: true, default: null, description: inner.text, stability: stabilityOf(inner), deprecated: deprecatedOf(inner) };
      });
      break;
    default:
      throw new Error(`api-json: ${name} is a ${SyntaxKind[first.kind]}, which the generator does not handle yet.`);
  }
  if (out.members === undefined) delete out.members;
  out.examples = examplesOf(doc);
  out.see = doc.tags.filter((t) => t.name === 'see').map((t) => t.text);
  return out;
}

/** A namespace re-export: a constant whose members are the module's exports. */
function namespaceOf(name, { namespace, decls, text }) {
  const doc = docOf(text, decls[0]);
  const { summary, description } = splitSummary(doc.text);
  const members = [...namespace].map(([inner, found]) => {
    const exp = exportOf(inner, found.decls, found.text);
    return { name: inner, type: exp.signatures ? exp.signatures[0].text.slice(inner.length) : exp.type ?? exp.kind, required: true, default: null, description: exp.summary, stability: exp.stability, deprecated: exp.deprecated };
  });
  return { name, kind: 'constant', stability: stabilityOf(doc), deprecated: deprecatedOf(doc), summary, description, type: `typeof import('./${name}')`, members, examples: examplesOf(doc), see: [] };
}

/** Every declaration in a file by name (functions keep all overloads), exported or not. */
function declarationsIn(sf) {
  const all = new Map();
  const exported = new Set();
  const add = (name, node) => all.set(name, [...(all.get(name) ?? []), node]);
  for (const s of sf.statements) {
    const names = s.kind === SyntaxKind.VariableStatement ? [...s.declarationList.declarations].map((d) => [d.name.text, d]) : s.name && s.kind !== SyntaxKind.ImportDeclaration ? [[s.name.text, s]] : [];
    for (const [name, node] of names) {
      add(name, node);
      if (hasModifier(s, SyntaxKind.ExportKeyword)) exported.add(name);
    }
  }
  return { all, exported };
}

function createResolver(program, pexisEntries) {
  const files = new Map(program.getSourceFileNames().map((f) => [f, program.getSourceFile(f)]));
  const memo = new Map();
  const target = (from, specifier) => {
    if (specifier.startsWith('.')) return resolve(dirname(from), specifier.replace(/\.js$/, '.d.ts'));
    // Another Pexis package, re-exported: its own declaration file for that entry point.
    const entry = pexisEntries.get(specifier);
    if (!entry) throw new Error(`api-json: ${from} re-exports from ${specifier}, which is not a Pexis entry point.`);
    return entry;
  };

  /** Name to { decls, text } for everything a declaration file exports. */
  function exportsOf(fileName) {
    if (memo.has(fileName)) return memo.get(fileName);
    const sf = files.get(fileName);
    if (!sf) throw new Error(`api-json: ${fileName} is not in the program.`);
    const out = new Map();
    memo.set(fileName, out);
    const { all: local, exported } = declarationsIn(sf);
    const localDecl = (name) => (local.has(name) ? { decls: local.get(name), text: sf.text } : undefined);
    for (const name of exported) out.set(name, { decls: local.get(name), text: sf.text });
    // Names imported here, for `export { name }` of something imported.
    const imported = new Map();
    for (const s of sf.statements) {
      if (s.kind !== SyntaxKind.ImportDeclaration || !s.importClause?.namedBindings?.elements) continue;
      for (const el of s.importClause.namedBindings.elements) imported.set(el.name.text, { specifier: s.moduleSpecifier.text, name: (el.propertyName ?? el.name).text });
    }
    for (const s of sf.statements) {
      if (s.kind !== SyntaxKind.ExportDeclaration) continue;
      const from = s.moduleSpecifier ? target(fileName, s.moduleSpecifier.text) : null;
      if (!s.exportClause) {
        for (const [name, found] of exportsOf(from)) if (!out.has(name)) out.set(name, found);
        continue;
      }
      if (s.exportClause.kind === SyntaxKind.NamespaceExport) {
        // export * as inputs from './inputs.js': one export whose members are that module's exports.
        out.set(s.exportClause.name.text, { namespace: exportsOf(from), decls: [s], text: files.get(fileName).text });
        continue;
      }
      for (const el of s.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text;
        const via = !from && !out.has(local) ? imported.get(local) : undefined;
        const found = from ? exportsOf(from).get(local) : via ? exportsOf(target(fileName, via.specifier)).get(via.name) : out.get(local) ?? (localDecl(local));
        if (!found) throw new Error(`api-json: ${fileName} exports ${local}, which was not found.`);
        out.set(el.name.text, found);
      }
    }
    return out;
  }
  return exportsOf;
}

function referencesOf(exp, names) {
  const texts = [];
  const visit = (member) => {
    texts.push(member.type);
    for (const m of member.members ?? []) visit(m);
  };
  for (const s of exp.signatures ?? []) {
    texts.push(s.text, s.returns.type);
    for (const p of s.parameters) visit(p);
  }
  if (exp.type) texts.push(exp.type);
  if (exp.extends) texts.push(...exp.extends);
  for (const m of exp.members ?? []) visit(m);
  const found = new Set();
  for (const text of texts) {
    // Only names used as types or values: not property or parameter names ("text:", "rules?:"), nor members after a dot.
    const used = text
      // String literal types ('text') and destructured parameter names ({ provider, children }:).
      .replace(/'[^']*'|"[^"]*"|`[^`]*`/g, ' ')
      .replace(/\{[^{}:]*\}\s*:/g, ' :')
      .replace(/[A-Za-z_$][\w$]*\??\s*:/g, ' ')
      .replace(/\.\s*[A-Za-z_$][\w$]*/g, ' ')
      // Method names in an object type: "{ text<O>(options: O): ...; choice(...) }".
      .replace(/([{;])\s*[A-Za-z_$][\w$]*\??\s*(?=[<(])/g, '$1 ');
    for (const word of used.match(/[A-Za-z_$][\w$]*/g) ?? []) if (names.has(word) && word !== exp.name) found.add(word);
  }
  return [...found].sort();
}

// --- Generating --------------------------------------------------------------

/** Reads every package's entries; returns name -> api.json object. */
export function generate(packageNames) {
  const all = packageNames.map(packageInfo);
  // Every package's entry points are in the program, so a re-export from another package resolves.
  const everyPackage = readdirSync(join(root, 'packages')).filter((n) => existsSync(join(root, 'packages', n, 'package.json'))).map(packageInfo);
  const pexisEntries = new Map(everyPackage.flatMap((p) => p.entries.map((e) => [e.import, e.file])));
  const dir = mkdtempSync(join(tmpdir(), 'pexis-api-json-'));
  const config = join(dir, 'tsconfig.json');
  writeFileSync(config, JSON.stringify({ compilerOptions: { noEmit: true, skipLibCheck: true, module: 'nodenext', target: 'esnext', types: [] }, files: [...new Set(pexisEntries.values())] }));
  const api = new API({ cwd: root });
  try {
    const program = api.updateSnapshot({ openProject: config }).getProjects()[0].program;
    const exportsOf = createResolver(program, pexisEntries);
    const built = all.map((p) => ({
      p,
      entries: p.entries.map((e) => ({
        import: e.import,
        exports: [...exportsOf(e.file)].map(([name, found]) => (found.namespace ? namespaceOf(name, found) : exportOf(name, found.decls, found.text))).sort((a, b) => a.name.localeCompare(b.name)),
      })),
    }));
    // Every exported name of every Pexis package, documented or not, for "references",
    // so one package's file does not change when another package is documented.
    const names = new Set([...pexisEntries.values()].flatMap((file) => [...exportsOf(file).keys()]));
    const result = new Map();
    for (const { p, entries } of built) {
      for (const entry of entries) for (const exp of entry.exports) exp.references = referencesOf(exp, names);
      result.set(p.name, { format: 1, package: p.pkg.name, version: p.pkg.version, entries });
    }
    return result;
  } finally {
    api.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What has no comment: exports and members, as "Export" or "Export.member" paths. */
export function missingComments(apiJson) {
  const missing = [];
  const member = (path, m) => {
    // A call signature is described by its owner; constructors, index signatures and symbol keys need their own comment.
    if (!m.description && m.name !== '(call)') missing.push(`${path}.${m.name}`);
    for (const inner of m.members ?? []) member(`${path}.${m.name}`, inner);
  };
  for (const entry of apiJson.entries) {
    for (const exp of entry.exports) {
      const path = `${entry.import} ${exp.name}`;
      if (!exp.summary) missing.push(path);
      for (const m of exp.members ?? []) member(path, m);
      for (const s of exp.signatures ?? []) for (const p of s.parameters) member(path, p);
    }
  }
  return missing;
}

export function serialize(apiJson) {
  return `${JSON.stringify(apiJson, null, 2)}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const mode = process.argv[2];
  if (mode === '--report') {
    const names = readdirSync(join(root, 'packages')).filter((n) => existsSync(join(root, 'packages', n, 'package.json')));
    for (const [name, json] of generate(names)) {
      const missing = missingComments(json);
      const total = json.entries.reduce((n, e) => n + e.exports.length, 0);
      console.log(`${name}: ${total} exports, ${missing.length} without a comment`);
      if (process.argv.includes('--list')) for (const m of missing) console.log(`  ${m}`);
    }
  } else {
    let stale = false;
    for (const [name, json] of generate(DOCUMENTED)) {
      const file = join(root, 'packages', name, 'api.json');
      const text = serialize(json);
      let current = null;
      try {
        current = readFileSync(file, 'utf8');
      } catch {}
      if (mode === '--check') {
        if (current !== text) {
          console.error(`packages/${name}/api.json is out of date. Run: npm run build`);
          stale = true;
        }
      } else if (current !== text) {
        writeFileSync(file, text);
      }
    }
    if (stale) process.exit(1);
  }
}
