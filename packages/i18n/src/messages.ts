// Message catalogs, shared by the runtime and the translation tool.

export type Messages = { [key: string]: string | Messages };

/** {count, plural, one {# dish} other {# dishes}} */
export const PLURAL = /\{(\w+),\s*plural,\s*((?:(?:=\d+|zero|one|two|few|many|other)\s*\{[^{}]*\}\s*)+)\}/g;
export const OPTION = /(=\d+|zero|one|two|few|many|other)\s*\{([^{}]*)\}/g;

/** Nested messages as dotted keys: { menu: { title } } becomes "menu.title". */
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

/** The reverse of flatten. */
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
