// In-place updates: a form or link with px-target="<id>" updates the region
// with that id instead of loading a new page ("Updating part of the page" in
// packages/spec/actions.md).
//
// The form goes to the same action endpoint with the same data, by fetch, with
// a Px-Target header; the server answers with an HTML fragment for the region.
// With JavaScript off, or before this loads, the form posts as always and the
// full result page comes back. A link, such as the next page of a list, goes
// to its page with a Px-Target header the same way, and adds a history entry,
// so Back shows the region as it was. No client state: the server renders
// every version of the region.
//
// The inPlace() plugin serves this function's own source as a file, so it
// must not use anything outside its body: no imports, no module constants.

/** Handles every px-target form and link in the document, including ones swapped in later. Experimental. */
export function updateInPlace(doc: Document = document): void {
  const marked = doc as Document & { pexisInPlace?: true };
  if (marked.pexisInPlace) return;
  marked.pexisInPlace = true;

  const win = doc.defaultView;
  if (!win) return;
  const ID = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
  // A write may have happened, so the person is never told simply to try again.
  const UNCONFIRMED = 'We could not confirm this was done. Reload the page to check before trying again.';
  const busy = new WeakSet<Element>();
  const attr = (el: Element, name: string): string | null => el.getAttribute(`px-${name}`) ?? el.getAttribute(`data-px-${name}`);

  type Submitter = HTMLButtonElement | HTMLInputElement;

  // css`` sheets the page holds, by class name: each <style> the server or
  // this script wrote names its own in px-sheets.
  const SHEET = /^px-[0-9a-z]{1,8}$/;
  function sheetsHeld(): Set<string> {
    const held = new Set<string>();
    for (const el of Array.from(doc.querySelectorAll('style[px-sheets]'))) {
      for (const name of (el.getAttribute('px-sheets') ?? '').split(' ')) if (SHEET.test(name)) held.add(name);
    }
    return held;
  }

  // The rules a fragment brings for classes new to the page sit at its start,
  // one <style> per sheet. Each moves to the head with the page's own nonce,
  // which the Content Security Policy asks of every <style>, unless the page
  // has it already: a second copy later in the head would reorder the cascade.
  // Only the start counts, so a <style> further in is never given the nonce.
  function adoptStyles(content: DocumentFragment): void {
    const source = doc.querySelector<HTMLElement>('script[nonce], style[nonce]');
    const nonce = source ? source.nonce || source.getAttribute('nonce') || '' : '';
    const held = sheetsHeld();
    for (let first = content.firstElementChild; first?.tagName === 'STYLE' && first.hasAttribute('px-sheets'); first = content.firstElementChild) {
      first.remove();
      const name = first.getAttribute('px-sheets') ?? '';
      if (!SHEET.test(name) || held.has(name)) continue;
      held.add(name);
      const style = doc.createElement('style');
      if (nonce) style.setAttribute('nonce', nonce);
      style.setAttribute('px-sheets', name);
      style.textContent = first.textContent;
      doc.head.append(style);
    }
  }

  function dataOf(form: HTMLFormElement, submitter: Submitter | null): URLSearchParams | null {
    let data: FormData;
    try {
      data = new FormData(form, submitter);
    } catch {
      data = new FormData(form);
    }
    // Browsers that ignore the second argument leave out the button's own value.
    if (submitter?.name && !data.getAll(submitter.name).includes(submitter.value)) data.append(submitter.name, submitter.value);
    const params = new URLSearchParams();
    for (const [key, value] of data) {
      // A file cannot go URL-encoded: leave such a form to the browser.
      if (typeof value !== 'string') return null;
      params.append(key, value);
    }
    return params;
  }

  // Focus is what a screen reader reads, so it still moves. The page scrolls
  // only as far as needed to show the element, never to put it at the center
  // or the top: the person stays where they were on a long page.
  function focusOn(el: HTMLElement): void {
    if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  // The message goes just above the form that was sent, which stays as the
  // person left it: in a long grid, inside the card they used.
  function showMessage(region: HTMLElement, content: DocumentFragment | HTMLElement, form: HTMLElement): void {
    for (const old of Array.from(region.querySelectorAll('.px-result'))) {
      if (!old.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) old.remove();
    }
    if (form.isConnected && region.contains(form)) form.before(content);
    else region.prepend(content);
  }

  // The end of a streamed reply: the fragment and what its headers would have said.
  interface Done {
    status: number;
    swap: string | null;
    url: string | null;
    also: string | null;
    html: string;
  }

  // Whether an element can take another region's content: not one that holds
  // the region or sits inside it, since replacing one would undo or repeat the
  // other, and not one in content from users, where an id could be planted.
  const apart = (el: Element, region: HTMLElement): boolean => !el.contains(region) && !region.contains(el) && !el.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]');

  // The region a form or link updates: around it, or, for a link or a GET
  // form that goes to a page (no px-action, so no message or errors come back
  // with it), anywhere on the page, such as a search box in the header for
  // the results below. Never one in content from users, where an id could be planted.
  function regionFor(el: Element, id: string, anywhere: boolean): HTMLElement | null {
    const region = doc.getElementById(id);
    if (!region || region.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) return null;
    return region.contains(el) || anywhere ? region : null;
  }

  // Other regions a form or link updates with its own (px-also), each once, at most 8.
  function othersOf(el: Element, region: HTMLElement, id: string): string[] {
    const ids: string[] = [];
    for (const other of (attr(el, 'also') ?? '').split(/\s+/)) {
      if (!ID.test(other) || other === id || ids.includes(other)) continue;
      const found = doc.getElementById(other);
      if (found && apart(found, region)) ids.push(other);
    }
    return ids.slice(0, 8);
  }

  // The other regions' content, from the end of the fragment: one
  // <template px-region> per id the reply named, in the same order. They are
  // taken out, so the region gets only its own content; a reply whose ends do
  // not match gets none of them applied.
  function takeOthers(content: DocumentFragment, named: string | null): [HTMLElement, DocumentFragment][] {
    const ids = (named ?? '').split(' ').filter(Boolean);
    const found: HTMLTemplateElement[] = [];
    let last = content.lastElementChild;
    for (let i = ids.length - 1; i >= 0; i--) {
      if (last?.tagName !== 'TEMPLATE' || last.getAttribute('px-region') !== ids[i]) {
        for (const t of Array.from(content.children)) if (t.tagName === 'TEMPLATE' && t.hasAttribute('px-region')) t.remove();
        return [];
      }
      found.unshift(last as HTMLTemplateElement);
      last = last.previousElementSibling;
    }
    for (const t of found) t.remove();
    return found.map((t) => [doc.getElementById(t.getAttribute('px-region')!), t.content] as const).filter((pair): pair is [HTMLElement, DocumentFragment] => pair[0] !== null);
  }

  // Text an action shows while it runs (ctx.partial), as server-sent events:
  // "append" and "replace" carry text, "done" the fragment. The text goes in
  // as textContent, so it is never markup, into one element marked untrusted
  // (it is usually a model's raw reply), just before the form that was sent.
  // It is not a live region, and the region stays aria-busy, so a screen
  // reader does not read it piece by piece: focus moves to the result at the
  // end, as without streaming. It is painted at most once a frame.
  async function readStream(stream: ReadableStream<Uint8Array>, region: HTMLElement, form: HTMLElement, shown: { el: HTMLElement | null; over: boolean }, alive: () => void): Promise<Done | null> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    let frame = false;
    const paint = (): void => {
      frame = false;
      // A frame that comes after the result has nothing left to show.
      if (shown.over) return;
      if (!shown.el) {
        const el = doc.createElement('div');
        el.className = 'px-partial';
        el.setAttribute('px-trust', 'untrusted');
        el.style.whiteSpace = 'pre-wrap';
        if (form.isConnected && region.contains(form)) form.before(el);
        else region.prepend(el);
        shown.el = el;
      }
      shown.el.textContent = text;
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return null;
      alive();
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        let name = '';
        let data = '';
        for (const line of block.split('\n')) {
          if (line.startsWith('event: ')) name = line.slice(7);
          else if (line.startsWith('data: ')) data += line.slice(6);
        }
        if (!name) continue;
        const parsed: unknown = JSON.parse(data);
        if (name === 'done') {
          const d = parsed as Partial<Done>;
          return typeof d.status === 'number' && typeof d.html === 'string' ? { status: d.status, swap: typeof d.swap === 'string' ? d.swap : null, url: typeof d.url === 'string' ? d.url : null, also: typeof d.also === 'string' ? d.also : null, html: d.html } : null;
        }
        if (typeof parsed !== 'string') continue;
        if (name === 'append') text += parsed;
        else if (name === 'replace') text = parsed;
        else continue;
        if (!frame) {
          frame = true;
          // A window without animation frames (a test's) paints at once.
          const raf = win!.requestAnimationFrame as ((callback: () => void) => number) | undefined;
          if (raf) raf.call(win, paint);
          else paint();
        }
      }
    }
  }

  // What the address bar does after a reply: a form replaces the address, a
  // link adds an entry as a link would, and Back or Forward leaves it alone.
  type AddressMode = 'replace' | 'push' | 'none';

  // The regions links have changed, and the address they last showed, so
  // Back and Forward can bring them in line with the address they go to.
  const paged = new Set<string>();
  let shownAt = win.location.pathname + win.location.search;

  // `form` is what was used: a form, or the link for a link (index null).
  // `also` names the other regions to update with this one.
  async function send(region: HTMLElement, form: HTMLElement, id: string, method: 'get' | 'post', url: URL, params: URLSearchParams | null, submitter: Submitter | null, index: number | null, mode: AddressMode = 'replace', also: string[] = []): Promise<void> {
    busy.add(region);
    region.setAttribute('aria-busy', 'true');
    // aria-disabled, not disabled: a disabled button loses focus.
    submitter?.setAttribute('aria-disabled', 'true');
    const controller = new AbortController();
    // Gives up after a minute without a word from the server; a streamed
    // reply that is still sending text, or keep-alive comments, is alive.
    let timer = setTimeout(() => controller.abort(), 60_000);
    const alive = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), 60_000);
    };
    let response: Response | null = null;
    let body: string | null = null;
    let done: Done | null = null;
    const shown: { el: HTMLElement | null; over: boolean } = { el: null, over: false };
    try {
      // Px-Page names the page the form is on, so the server can render the
      // region again as that page now shows it. no-store: a page and its
      // region share an address, so a cached copy of either must never answer.
      const page = win!.location.pathname + win!.location.search;
      // Px-Stream: this script can show text the action sends while it runs.
      const headers: Record<string, string> = { accept: 'text/html', 'px-target': id, 'px-page': page, 'px-stream': '1' };
      if (index !== null) headers['px-form'] = String(index);
      if (also.length) headers['px-also'] = also.join(' ');
      // The sheets the page has, so the reply brings only rules it lacks;
      // left out when too long for a header, and the reply brings them all.
      const held = [...sheetsHeld()].join(' ');
      if (held && held.length <= 4000) headers['px-sheets'] = held;
      const init: RequestInit = { method: method.toUpperCase(), headers, credentials: 'same-origin', cache: 'no-store', signal: controller.signal };
      if (method === 'post' && params) init.body = params;
      response = await win!.fetch(url, init);
      // Only a reply meant for this region counts: a proxy's error page or a
      // sign-in page reached by a redirect is not one.
      const type = response.headers.get('content-type') ?? '';
      if (response.headers.get('px-target') === id && !response.redirected) {
        if (type.startsWith('text/html')) body = await response.text();
        else if (type.startsWith('text/event-stream') && response.body) {
          done = await readStream(response.body, region, form, shown, alive);
          body = done ? done.html : null;
        }
      }
    } catch {
      body = null;
    } finally {
      shown.over = true;
      clearTimeout(timer);
      region.removeAttribute('aria-busy');
      submitter?.removeAttribute('aria-disabled');
      busy.delete(region);
    }

    if (body === null) {
      shown.el?.remove();
      if (response?.redirected && new URL(response.url).origin === win!.location.origin) {
        win!.location.assign(response.url);
        return;
      }
      // A read can safely be repeated as a normal page load.
      if (method === 'get') {
        if (mode === 'none') win!.location.reload();
        else win!.location.assign(url.href);
        return;
      }
      const message = doc.createElement('p');
      message.className = 'px-result';
      message.dataset.kind = 'error';
      message.textContent = UNCONFIRMED;
      showMessage(region, message, form);
      focusOn(message);
      return;
    }

    const template = doc.createElement('template');
    // Parsed in a template, so scripts in it never run.
    template.innerHTML = body;
    const content = template.content;
    adoptStyles(content);
    const status = done ? done.status : response!.status;
    // Checked again here: the page may have changed while the reply was out.
    const others = takeOthers(content, done ? done.also : response!.headers.get('px-also')).filter(([el]) => apart(el, region));
    // A page sent in place (a search that goes to a page) names its address,
    // so the address bar, a reload and a shared link show the same results.
    const address = done ? done.url : response!.headers.get('px-url');
    if (address && address.startsWith('/') && !address.startsWith('//') && mode !== 'none') {
      const next = new URL(address, win!.location.href);
      // The link's or form's own #fragment, which the request could not
      // carry, as the address a page load would show.
      next.hash = url.hash;
      if (next.origin === win!.location.origin) {
        if (mode === 'push') {
          // The entry being left is marked too, so Back to it is handled here.
          const state: unknown = win!.history.state;
          const mark = (value: unknown): Record<string, unknown> => ({ ...(value && typeof value === 'object' ? (value as Record<string, unknown>) : {}), px: true });
          win!.history.replaceState(mark(state), '', win!.location.href);
          win!.history.pushState(mark(null), '', next.href);
          paged.add(id);
          for (const [el] of others) paged.add(el.id);
        } else win!.history.replaceState(win!.history.state, '', next.href);
        shownAt = win!.location.pathname + win!.location.search;
      }
    }
    const whole = (done ? done.swap : response!.headers.get('px-swap')) === 'region';
    // Which field had focus, so a search that goes to a page keeps it in the
    // new copy of that field instead of losing it.
    const focusedId = (doc.activeElement as HTMLElement | null)?.id;
    const hadFocus = region.contains(doc.activeElement);
    const update = (): void => {
      // The region as the page renders it, or a fragment with a form, replaces
      // the region; a message alone keeps the form.
      // The text shown while the action ran goes as its result arrives.
      shown.el?.remove();
      if (whole || content.querySelector('form')) region.replaceChildren(content);
      else showMessage(region, content, form);
      for (const [el, part] of others) el.replaceChildren(part);
    };
    const motion = !win!.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const transition = (doc as Document & { startViewTransition?: (update: () => void) => { updateCallbackDone: Promise<void>; ready?: Promise<void>; finished?: Promise<void> } }).startViewTransition;
    if (transition && motion) {
      const running = transition.call(doc, update);
      // A later transition, such as Back then Forward in quick succession,
      // skips this one: its animation promises reject, and the update still runs.
      running.ready?.catch(() => {});
      running.finished?.catch(() => {});
      await running.updateCallbackDone.catch(() => {});
    } else {
      update();
    }
    // The button that had focus is gone: move it to the message, which the
    // server put just before the form that was sent, or to the first field
    // with an error, whose description already names the error.
    // Back or Forward moves focus only when it was in what was replaced.
    if (mode === 'none' && !hadFocus) return;
    const message = region.querySelector<HTMLElement>('.px-result');
    const invalid = status === 422 ? region.querySelector<HTMLElement>('[aria-invalid="true"]') : null;
    const same = !message && focusedId ? doc.getElementById(focusedId) : null;
    focusOn(invalid ?? message ?? (same && region.contains(same) ? same : region));
  }

  // A link with px-target, inside its region: the region updates in place
  // and the address bar gets the link's address, as a link would. A click
  // meant for a new tab or window, a download, another frame or another
  // site, or a jump within this page, stays the browser's.
  doc.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link) return;
    const id = attr(link, 'target');
    if (!id || !ID.test(id)) return;
    const region = regionFor(link, id, true);
    if (!region) return;
    // A link inside content from users could have been planted: never enhanced.
    if (link.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) return;
    if (link.getAttribute('target') || link.hasAttribute('download')) return;
    const url = new URL(link.getAttribute('href') ?? '', doc.baseURI);
    if (url.origin !== win.location.origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) return;
    if (url.pathname === win.location.pathname && url.search === win.location.search && url.hash) return;
    event.preventDefault();
    if (busy.has(region)) return;
    void send(region, link, id, 'get', url, null, null, null, 'push', othersOf(link, region, id));
  });

  // Back or Forward to an address a link showed, or to the one before it:
  // each region a link changed is rendered again for that address.
  win.addEventListener('popstate', () => {
    const here = win.location.pathname + win.location.search;
    if (paged.size === 0 || here === shownAt) return;
    shownAt = here;
    for (const id of paged) {
      const region = doc.getElementById(id);
      if (!region) {
        win.location.reload();
        return;
      }
      if (!busy.has(region)) void send(region, region, id, 'get', new URL(win.location.href), null, null, null, 'none');
    }
  });

  doc.addEventListener('submit', (event) => {
    const form = event.target as HTMLFormElement | null;
    if (event.defaultPrevented || form?.tagName !== 'FORM') return;
    const id = attr(form, 'target');
    if (!id || !ID.test(id)) return;
    // A form inside content from users could have been planted: never enhanced.
    if (form.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) return;
    const submitter = ((event as SubmitEvent).submitter ?? null) as Submitter | null;
    // A form or button aimed at another window or frame keeps going there.
    if (form.getAttribute('target') || submitter?.getAttribute('formtarget')) return;
    // A list's Add or Remove reached here only because the core's rows script
    // did not run: the server answers them with a whole page, so let it.
    if (submitter?.name === 'px-add' || submitter?.name === 'px-remove') return;
    const method = (submitter?.getAttribute('formmethod') ?? form.getAttribute('method') ?? 'get').toLowerCase();
    if (method !== 'get' && method !== 'post') return;
    const region = regionFor(form, id, method === 'get' && !attr(form, 'action'));
    if (!region) return;
    const enctype = (submitter?.getAttribute('formenctype') ?? form.getAttribute('enctype') ?? 'application/x-www-form-urlencoded').toLowerCase();
    if (method === 'post' && enctype !== 'application/x-www-form-urlencoded') return;
    const url = new URL(submitter?.getAttribute('formaction') ?? form.getAttribute('action') ?? '', doc.baseURI);
    if (url.origin !== win.location.origin) return;
    const params = dataOf(form, submitter);
    if (!params) return;
    event.preventDefault();
    // One request per region: a second press while one is out does nothing.
    if (busy.has(region)) return;
    if (method === 'get') url.search = params.toString();
    // Which copy of this action's form in the region was sent (Px-Form), in
    // page order, so the server shows the person's values on that copy only.
    // The server counts the same way: forms for this action that name this region.
    // A form that goes to a page has no copies to tell apart.
    const name = attr(form, 'action');
    const index = name ? Math.max(Array.from(region.querySelectorAll('form')).filter((f) => attr(f, 'action') === name && attr(f, 'target') === id).indexOf(form), 0) : null;
    void send(region, form, id, method, url, params, submitter, index, 'replace', othersOf(form, region, id));
  });
}
