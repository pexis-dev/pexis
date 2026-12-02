// Small DOM helpers shared by the rules. They use only standard DOM APIs, so
// the same rules run in a browser dev toolbar and in the Node runner.

export function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

const SKIP_TEXT = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);

/**
 * Visible text with element boundaries treated as word breaks. Minified HTML,
 * such as JSX output, has no whitespace between tags, so textContent alone
 * would join "<h1>Menu</h1><p>Every" into "MenuEvery".
 */
export function readableText(root: Node, skip: ReadonlySet<string> = SKIP_TEXT): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === 3) {
      parts.push(node.nodeValue ?? '');
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 9 && node.nodeType !== 11) return;
    if (node.nodeType === 1 && skip.has((node as Element).tagName)) return;
    for (const child of Array.from(node.childNodes)) {
      walk(child);
      parts.push(' ');
    }
  };
  walk(root);
  return clean(parts.join(''));
}

export function describeElement(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  for (const attr of ['name', 'px-action', 'action', 'src', 'href']) {
    const value = el.getAttribute(attr);
    if (value !== null) return `${tag}[${attr}="${value.slice(0, 60)}"]`;
  }
  const text = clean(el.textContent).slice(0, 40);
  return text ? `${tag} "${text}"` : tag;
}

function textOfIds(doc: Document, ids: string): string {
  return clean(
    ids
      .split(/\s+/)
      .map((id) => doc.getElementById(id)?.textContent ?? '')
      .join(' '),
  );
}

/**
 * A simplified accessible-name calculation covering the sources that matter
 * for form controls and buttons: aria-labelledby, aria-label, label elements,
 * text content, image alt text, value and title.
 */
export function accessibleName(el: Element): string {
  const doc = el.ownerDocument;
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = textOfIds(doc, labelledBy);
    if (text) return text;
  }
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;

  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    if (tag === 'INPUT' && ['submit', 'reset', 'button'].includes(type)) {
      const value = clean(el.getAttribute('value'));
      if (value) return value;
      if (type !== 'button') return type === 'submit' ? 'Submit' : 'Reset';
    }
    if (tag === 'INPUT' && type === 'image') return clean(el.getAttribute('alt'));
    if (el.id) {
      const label = Array.from(doc.querySelectorAll('label')).find((l) => l.getAttribute('for') === el.id);
      if (label && clean(label.textContent)) return clean(label.textContent);
    }
    const wrapping = el.closest('label');
    if (wrapping && clean(wrapping.textContent)) return clean(wrapping.textContent);
  } else {
    const text = clean(el.textContent);
    if (text) return text;
    const imgAlt = Array.from(el.querySelectorAll('img[alt]'))
      .map((img) => clean(img.getAttribute('alt')))
      .join(' ')
      .trim();
    if (imgAlt) return imgAlt;
  }
  return clean(el.getAttribute('title'));
}

export function isAbsoluteUrl(value: string): boolean {
  return /^https?:\/\//i.test(value) && URL.canParse(value);
}
