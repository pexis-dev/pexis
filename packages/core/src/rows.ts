// Adds and removes a list field's rows in the page, instead of a round trip
// to the server, on pages that show a list. Served as its own file by the
// core (ROWS_PATH), from this function's source, so it works on every host
// and needs no change to the Content Security Policy. It must stay
// self-contained: no imports, nothing from outside the function.
//
// It follows "Repeated groups" in packages/spec/actions.md: rows are numbered
// from 0 in the order they appear, a new row is a copy of the list's
// <template> with "#" replaced by its number, and after any change the rows
// are numbered again so the names the form sends stay in order.

/** Listens for Add and Remove clicks on every list in the document, including lists swapped in later. */
export function updateRows(doc: Document): void {
  const LIST = '[px-list], [data-px-list]';
  const ROW = '[px-item], [data-px-item]';
  const FOCUSABLE = 'input:not([type="hidden"]), select, textarea, button:not([hidden])';
  const px = (el: Element, name: string): string | null => el.getAttribute(`px-${name}`) ?? el.getAttribute(`data-px-${name}`);
  const own = (list: Element, selector: string): Element[] => Array.from(list.querySelectorAll(selector)).filter((el) => el.closest(LIST) === list || el === list);

  /** Renames one row's controls from number `from` to `to`, in names, ids and the attributes that point at ids. */
  const renumber = (root: ParentNode, name: string, listId: string, from: string, to: string): void => {
    const idFrom = `${listId}-${from}-`;
    const nameFrom = `${name}.${from}`;
    for (const el of Array.from(root.querySelectorAll('*'))) {
      for (const attr of ['id', 'for', 'aria-describedby', 'aria-labelledby']) {
        const value = el.getAttribute(attr);
        if (value === null) continue;
        el.setAttribute(attr, value.split(' ').map((token) => (token.startsWith(idFrom) ? `${listId}-${to}-${token.slice(idFrom.length)}` : token)).join(' '));
      }
      for (const attr of ['name', 'value']) {
        if (attr === 'value' && el.getAttribute('name') !== 'px-remove') continue;
        const value = el.getAttribute(attr);
        if (value === nameFrom || value?.startsWith(`${nameFrom}.`)) el.setAttribute(attr, `${name}.${to}${value.slice(nameFrom.length)}`);
      }
    }
  };

  /** Numbers the rows 0, 1, 2 in order, and shows Add and Remove only where the limits allow. */
  const settle = (list: Element, name: string): Element[] => {
    const rows = own(list, ROW);
    const min = Number(px(list, 'min-items') ?? 0) || 0;
    const max = Number(px(list, 'max-items') ?? Infinity);
    rows.forEach((row, i) => {
      const marker = Array.from(row.querySelectorAll('input[type="hidden"]')).find((input) => /^\d+$/.test((input.getAttribute('name') ?? '').slice(name.length + 1)) && (input.getAttribute('name') ?? '').startsWith(`${name}.`));
      const current = marker?.getAttribute('name')?.slice(name.length + 1);
      if (current !== undefined && current !== String(i)) renumber(row, name, list.id, current, String(i));
      const number = row.querySelector('.px-n');
      if (number) number.textContent = String(i + 1);
      const remove = row.querySelector('button[name="px-remove"]') as HTMLButtonElement | null;
      if (remove) remove.hidden = rows.length <= min;
    });
    const add = own(list, 'button[name="px-add"]')[0] as HTMLButtonElement | undefined;
    if (add) add.hidden = rows.length >= max;
    return rows;
  };

  const focusIn = (el: Element | undefined): boolean => {
    const target = el?.querySelector(FOCUSABLE) as HTMLElement | null | undefined;
    target?.focus();
    return Boolean(target);
  };

  doc.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const button = (event.target as Element | null)?.closest?.('button[name="px-add"], button[name="px-remove"]') as HTMLButtonElement | null;
    const list = button?.closest(LIST);
    const name = list ? px(list, 'list') : null;
    const template = list ? (Array.from(list.children).find((child) => child.tagName === 'TEMPLATE') as HTMLTemplateElement | undefined) : undefined;
    if (!button || !list || !name || !template || !button.form || !list.id) return;
    const rows = own(list, ROW);
    // From here on the page does the work: the button must not also submit.
    event.preventDefault();
    if (button.name === 'px-add') {
      if (rows.length >= Number(px(list, 'max-items') ?? Infinity)) return;
      const copy = template.content.cloneNode(true) as DocumentFragment;
      renumber(copy, name, list.id, '#', String(rows.length));
      template.before(copy);
      const after = settle(list, name);
      focusIn(after[after.length - 1]);
      return;
    }
    const row = button.closest(ROW);
    const at = row ? rows.indexOf(row) : -1;
    if (!row || at === -1 || rows.length <= (Number(px(list, 'min-items') ?? 0) || 0)) return;
    row.remove();
    const after = settle(list, name);
    // Focus moves to the row that took its place, or the one before, so the
    // person hears where they are; with no rows left, to Add.
    if (!focusIn(after[at] ?? after[at - 1])) (own(list, 'button[name="px-add"]')[0] as HTMLElement | undefined)?.focus();
  });
}
