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
// every version of the region. A layout's region marked px-navigate takes
// every other link to a page of the site the same way: the page's content
// changes, and the rest of the page stays as it is.
//
// The inPlace() plugin serves this function's own source as a file, so it
// must not use anything outside its body: no imports, no module constants.

/** Handles every px-target form and link in the document, including ones swapped in later, and links to pages when the layout has a px-navigate region. Experimental. */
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
    reveal(el);
    if (!el.hasAttribute('tabindex') && el.tabIndex < 0) el.setAttribute('tabindex', '-1');
    el.focus({ preventScroll: true });
    el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  // The region comes back as the server renders it, so a <details> or a
  // dialog the form was in is closed again, with the message and the errors
  // inside, out of sight and out of focus's reach (PEX-154): open each one
  // around the element focus is going to.
  function reveal(el: HTMLElement): void {
    for (let at: HTMLElement | null = el.parentElement; at; at = at.parentElement) {
      // By tag name, since the page's own element classes may differ from this script's realm.
      if (at.tagName === 'DETAILS' && !at.hasAttribute('open')) at.setAttribute('open', '');
      else if (at.tagName === 'DIALOG' && !at.hasAttribute('open')) {
        const dialog = at as HTMLDialogElement;
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute('open', '');
        }
      }
    }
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

  // The region the layout loads pages into (px-navigate), if the page has one.
  function pageRegion(): HTMLElement | null {
    for (const el of Array.from(doc.querySelectorAll<HTMLElement>('[px-navigate], [data-px-navigate]'))) {
      if (ID.test(el.id) && !el.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) return el;
    }
    return null;
  }

  // Whether a link with no px-target may go to a page: not a file, such as
  // /feed.xml or a page's Markdown copy, and not one of Pexis's own addresses.
  const pageAddress = (url: URL): boolean => !url.pathname.slice(url.pathname.lastIndexOf('/') + 1).includes('.') && !/^\/(?:pexis|actions)(?:\/|$)/.test(url.pathname);

  // Scroll positions of the entries pages were loaded into, by key, so Back
  // and Forward show each page where the person left it, as a page load would.
  const positions = new Map<string, number>();
  const newKey = (): string => Math.random().toString(36).slice(2);
  let entryKey = '';
  const keyOf = (state: unknown): string | null => {
    const key = state && typeof state === 'object' ? (state as Record<string, unknown>).pxKey : null;
    return typeof key === 'string' ? key : null;
  };
  // The browser's own restoring happens before the page is back, so it
  // would land in the wrong place: the script restores instead. It also
  // leaves the position alone on Back, so it can be read as the page is left.
  function restoreScrollHere(): void {
    if ('scrollRestoration' in win!.history) win!.history.scrollRestoration = 'manual';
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

  // The request out for each region, so a link to another page can call off
  // the one before it, as a browser does when a second link is followed.
  const running = new Map<HTMLElement, AbortController>();
  const replaced = new WeakSet<AbortController>();

  // `form` is what was used: a form, or the link for a link (index null).
  // `also` names the other regions to update with this one. `navigate` says
  // the region is the one pages load into, and the reply is a whole page's content.
  // Resolves true when the reply was applied.
  async function send(region: HTMLElement, form: HTMLElement, id: string, method: 'get' | 'post', url: URL, params: URLSearchParams | null, submitter: Submitter | null, index: number | null, mode: AddressMode = 'replace', also: string[] = [], navigate = false): Promise<boolean> {
    const before = running.get(region);
    if (before) {
      replaced.add(before);
      before.abort();
    }
    const controller = new AbortController();
    running.set(region, controller);
    busy.add(region);
    region.setAttribute('aria-busy', 'true');
    // aria-disabled, not disabled: a disabled button loses focus.
    submitter?.setAttribute('aria-disabled', 'true');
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
      if (navigate) headers['px-navigate'] = '1';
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
      submitter?.removeAttribute('aria-disabled');
      if (running.get(region) === controller) {
        running.delete(region);
        region.removeAttribute('aria-busy');
        busy.delete(region);
      }
    }
    // A later link was followed instead, or the region went with the page
    // it was on: this reply has nowhere to go.
    if (replaced.has(controller) || !region.isConnected) {
      shown.el?.remove();
      return false;
    }
    // A read can safely be repeated as a normal page load.
    const loadPage = (): false => {
      if (mode === 'none') win!.location.reload();
      else win!.location.assign(url.href);
      return false;
    };

    if (body === null) {
      shown.el?.remove();
      if (response?.redirected && new URL(response.url).origin === win!.location.origin) {
        win!.location.assign(response.url);
        return false;
      }
      if (method === 'get') return loadPage();
      const message = doc.createElement('p');
      message.className = 'px-result';
      message.dataset.kind = 'error';
      message.textContent = UNCONFIRMED;
      showMessage(region, message, form);
      focusOn(message);
      return false;
    }

    const template = doc.createElement('template');
    // Parsed in a template, so scripts in it never run.
    template.innerHTML = body;
    const content = template.content;
    adoptStyles(content);
    const status = done ? done.status : response!.status;
    // A page sent in place (a search that goes to a page) names its address,
    // so the address bar, a reload and a shared link show the same results.
    const address = done ? done.url : response!.headers.get('px-url');
    // Such a reply starts with what the page's head says, and for a page
    // loaded into the layout, the scripts it ends with. It is read as data.
    const first = content.firstElementChild;
    const head = address && first?.tagName === 'TEMPLATE' && first.hasAttribute('px-head') ? (first as HTMLTemplateElement) : null;
    head?.remove();
    const scripts: string[] = [];
    if (head && navigate) {
      const loaded = Array.from(doc.querySelectorAll('script[src]'), (el) => el.getAttribute('src') ?? '');
      for (const el of Array.from(head.content.querySelectorAll('script[src]'))) {
        const src = el.getAttribute('src') ?? '';
        if (!src.startsWith('/') || src.startsWith('//') || loaded.includes(src)) continue;
        // The site has a newer version of a script this page runs: a page
        // load brings it, where a second copy beside the old one would not.
        if (loaded.some((had) => had.split('?')[0] === src.split('?')[0])) return loadPage();
        scripts.push(src);
      }
    }
    // Checked again here: the page may have changed while the reply was out.
    const others = takeOthers(content, done ? done.also : response!.headers.get('px-also')).filter(([el]) => apart(el, region));
    if (address && address.startsWith('/') && !address.startsWith('//') && mode !== 'none') {
      const next = new URL(address, win!.location.href);
      // The link's or form's own #fragment, which the request could not
      // carry, as the address a page load would show.
      next.hash = url.hash;
      if (next.origin === win!.location.origin) {
        if (mode === 'push') {
          // The entry being left is marked too, so Back to it is handled here,
          // and each gets a key its scroll position is kept under.
          const state: unknown = win!.history.state;
          const mark = (value: unknown, key: string): Record<string, unknown> => ({ ...(value && typeof value === 'object' ? (value as Record<string, unknown>) : {}), px: true, pxKey: key });
          const left = keyOf(state) ?? newKey();
          positions.set(left, win!.scrollY);
          win!.history.replaceState(mark(state, left), '', win!.location.href);
          entryKey = newKey();
          win!.history.pushState(mark(null, entryKey), '', next.href);
          if (navigate) restoreScrollHere();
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
      if (head) applyHead(head);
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
    // Module scripts the new page needs that this one has not run, with the
    // page's own nonce, as a page load would have them.
    if (scripts.length) {
      const source = doc.querySelector<HTMLElement>('script[nonce], style[nonce]');
      const nonce = source ? source.nonce || source.getAttribute('nonce') || '' : '';
      for (const src of scripts) {
        const script = doc.createElement('script');
        script.type = 'module';
        script.src = src;
        if (nonce) script.setAttribute('nonce', nonce);
        doc.body.append(script);
      }
    }
    // A new page: focus goes to its main heading, or to the element its
    // address names, as a screen reader starts a page from the top, and the
    // page shows from its top. Back and Forward scroll where the person was (popstate).
    if (navigate) {
      let named: HTMLElement | null = null;
      try {
        named = url.hash.length > 1 ? doc.getElementById(decodeURIComponent(url.hash.slice(1))) : null;
      } catch {
        named = null;
      }
      const heading = region.querySelector<HTMLElement>('h1');
      const to = named ?? heading ?? region;
      if (!to.hasAttribute('tabindex') && to.tabIndex < 0) to.setAttribute('tabindex', '-1');
      to.focus({ preventScroll: true });
      if (mode !== 'none') {
        if (named) named.scrollIntoView?.({ block: 'start' });
        else win!.scrollTo?.(0, 0);
      }
      return true;
    }
    // The button that had focus is gone: move it to the message, which the
    // server put just before the form that was sent, or to the first field
    // with an error, whose description already names the error.
    // Back or Forward moves focus only when it was in what was replaced.
    if (mode === 'none' && !hadFocus) return true;
    const message = region.querySelector<HTMLElement>('.px-result');
    const invalid = status === 422 ? region.querySelector<HTMLElement>('[aria-invalid="true"]') : null;
    const same = !message && focusedId ? doc.getElementById(focusedId) : null;
    focusOn(invalid ?? message ?? (same && region.contains(same) ? same : region));
    return true;
  }

  // What the new page's head says: its title, which is also what a screen
  // reader and the tab show, and the description, canonical address and
  // language, which tools that read the page take from here. Only text and
  // addresses are taken, never markup.
  function applyHead(head: HTMLTemplateElement): void {
    const parts = head.content;
    const title = parts.querySelector('title');
    if (title) doc.title = title.textContent ?? '';
    const description = parts.querySelector('meta[name="description"]')?.getAttribute('content');
    const ownDescription = doc.head.querySelector('meta[name="description"]');
    if (description != null && ownDescription) ownDescription.setAttribute('content', description);
    const canonical = parts.querySelector('link[rel="canonical"]')?.getAttribute('href');
    const ownCanonical = doc.head.querySelector('link[rel="canonical"]');
    if (canonical && ownCanonical && /^https?:\/\//.test(canonical)) ownCanonical.setAttribute('href', canonical);
    const lang = head.getAttribute('lang');
    if (lang && doc.documentElement.lang !== lang) doc.documentElement.lang = lang;
  }

  // A link with px-target: the region updates in place and the address bar
  // gets the link's address, as a link would. Any other link to a page of
  // the site, when the layout has a region pages load into (px-navigate),
  // loads the page's content into it. A click meant for a new tab or window,
  // a download, another frame or another site, or a jump within this page,
  // stays the browser's.
  doc.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!link) return;
    let id = attr(link, 'target');
    let region: HTMLElement | null;
    if (id !== null) {
      if (!ID.test(id)) return;
      region = regionFor(link, id, true);
    } else {
      region = pageRegion();
      id = region?.id ?? null;
    }
    if (!region || !id) return;
    const navigate = region.hasAttribute('px-navigate') || region.hasAttribute('data-px-navigate');
    // A link inside content from users could have been planted: never enhanced.
    if (link.closest('[px-trust="untrusted"], [data-px-trust="untrusted"]')) return;
    if (link.getAttribute('target') || link.hasAttribute('download')) return;
    const url = new URL(link.getAttribute('href') ?? '', doc.baseURI);
    if (url.origin !== win.location.origin || (url.protocol !== 'http:' && url.protocol !== 'https:')) return;
    const same = url.pathname === win.location.pathname && url.search === win.location.search;
    if (same && url.hash) return;
    if (attr(link, 'target') === null && !pageAddress(url)) return;
    event.preventDefault();
    // A link to another page calls off one still loading, as a browser does.
    if (busy.has(region) && !navigate) return;
    void send(region, link, id, 'get', url, null, null, null, navigate && same ? 'replace' : 'push', othersOf(link, region, id), navigate);
  });

  // Back or Forward to an address a link showed, or to the one before it:
  // each region a link changed is rendered again for that address.
  win.addEventListener('popstate', (event) => {
    const here = win.location.pathname + win.location.search;
    if (paged.size === 0 || here === shownAt) return;
    shownAt = here;
    // Where the person was on the page they are leaving, for Forward.
    positions.set(entryKey, win.scrollY);
    entryKey = keyOf(event.state) ?? newKey();
    const key = entryKey;
    // When a page was loaded into the layout, that region brings the whole
    // page back: the regions inside it, and the layout's own with it.
    const nav = pageRegion();
    if (nav && paged.has(nav.id)) {
      void send(nav, nav, nav.id, 'get', new URL(win.location.href), null, null, null, 'none', [], true).then((applied) => {
        if (applied && key === entryKey) win.scrollTo?.(0, positions.get(key) ?? 0);
      });
      return;
    }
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
