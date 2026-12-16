// Sends async markup in document order (PEX-157). The JSX runtime records,
// on each async piece of markup it returns, its parts in order: HTML text and
// the promises between it (under a Symbol.for key, so this module needs no
// import from the runtime). Markup without them, such as what an async
// component resolves to, is sent whole once it is ready.

import { escapeHtml, isSafeHtml } from './html.js';

const PARTS = Symbol.for('pexis.markup-parts');
type Part = string | Promise<unknown>;

/** HTML for a resolved value, as a JSX child renders it. */
function toHtml(value: unknown): string {
  if (value === null || value === undefined || value === false || value === true) return '';
  if (isSafeHtml(value)) return value.value;
  if (Array.isArray(value)) return value.map(toHtml).join('');
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') return escapeHtml(String(value));
  throw new Error(`A render returned ${typeof value}, not markup. Return JSX, html\`...\`, text or null.`);
}

/**
 * Writes markup in document order: each piece of HTML as soon as it and
 * everything before it is ready. `wait` is called before waiting on a part,
 * so what was written so far can be sent. The pieces joined are what
 * renderToString() returns.
 */
export async function streamMarkup(markup: unknown, write: (html: string) => void, wait: () => Promise<void> | void): Promise<void> {
  if (!(markup instanceof Promise)) {
    write(toHtml(markup));
    return;
  }
  const parts = (markup as Promise<unknown> & { [PARTS]?: readonly Part[] })[PARTS];
  if (!parts) {
    await wait();
    write(toHtml(await markup));
    return;
  }
  for (const part of parts) {
    // A part that is text is already HTML.
    if (typeof part === 'string') write(part);
    else await streamMarkup(part, write, wait);
  }
}
