// Message catalogs, shared by the runtime and the translation tool.

/**
 * A message catalog for one language: keys to message templates, nested in
 * groups if you like. `{ menu: { title: 'Menu' } }` is the key "menu.title".
 */
export type Messages = {
  /** A message template, or a group of messages whose keys are joined with a dot. */
  [key: string]: string | Messages;
};

/** {count, plural, one {# dish} other {# dishes}} */
export const PLURAL = /\{(\w+),\s*plural,\s*((?:(?:=\d+|zero|one|two|few|many|other)\s*\{[^{}]*\}\s*)+)\}/g;
export const OPTION = /(=\d+|zero|one|two|few|many|other)\s*\{([^{}]*)\}/g;

/**
 * Nested messages as dotted keys: { menu: { title } } becomes "menu.title".
 *
 * @param messages The catalog to flatten.
 * @param prefix A key prefix for every entry, without the trailing dot. Default: ''.
 * @param out The map to add entries to. Default: a new map.
 * @returns The map of dotted keys to message templates.
 * @category plugins
 */
export function flatten(messages: Messages, prefix = '', out = new Map<string, string>()): Map<string, string> {
  for (const [key, value] of Object.entries(messages)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out.set(full, value);
    else flatten(value, full, out);
  }
  return out;
}

// Keys that would reach JavaScript's built-in objects instead of a message.
const RESERVED = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * The reverse of flatten: dotted keys back into a nested catalog.
 * Throws when a key uses a reserved name (`__proto__`, `constructor`,
 * `prototype`) or sits under a key that is already a message.
 *
 * @param entries Pairs of a dotted key and its message template.
 * @category plugins
 */
export function nest(entries: Iterable<[string, string]>): Messages {
  const out: Messages = {};
  for (const [key, value] of entries) {
    const parts = key.split('.');
    // Catalogs can hold model output (pexis translate), so a key must never
    // be able to change Object.prototype.
    if (parts.some((part) => RESERVED.has(part))) throw new Error(`"${key}" uses a reserved name; rename that part of the key.`);
    let node = out;
    for (const part of parts.slice(0, -1)) {
      const next = Object.hasOwn(node, part) ? node[part] : undefined;
      if (typeof next === 'string') throw new Error(`"${key}" is under "${part}", which is already a message.`);
      node = (next ?? (node[part] = {})) as Messages;
    }
    node[parts.at(-1)!] = value;
  }
  return out;
}
