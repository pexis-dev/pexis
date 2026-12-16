// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateInPlace } from '../src/in-place.js';

const page = `
<div id="note">
  <form method="post" action="/actions/save_note" px-action="save_note" px-description="Saves." px-target="note">
    <label for="note-title">Title</label><input id="note-title" name="title" value="Shopping">
    <button type="submit" name="intent" value="save">Save</button>
  </form>
</div>
<div id="search">
  <form method="get" action="/actions/find" data-px-action="find" data-px-description="Finds." data-px-target="search">
    <label for="search-words">Words</label><input id="search-words" name="words" value="soup">
    <button type="submit">Find</button>
  </form>
</div>
<div id="elsewhere"></div>
<form id="outside" method="post" action="/actions/save_note" px-target="elsewhere"><button>Go</button></form>
<div px-trust="untrusted"><div id="planted"><form method="post" action="/actions/save_note" px-target="planted"><button>Go</button></form></div></div>
<div id="away"><form method="post" action="https://other.example/x" px-target="away"><button>Go</button></form></div>`;

function reply(body: string, init: { status?: number; target?: string | null; type?: string; redirected?: boolean; url?: string } = {}): Response {
  const headers = new Headers({ 'content-type': init.type ?? 'text/html; charset=utf-8' });
  if (init.target !== null) headers.set('px-target', init.target ?? 'note');
  const res = new Response(body, { status: init.status ?? 200, headers });
  if (init.redirected) Object.defineProperties(res, { redirected: { value: true }, url: { value: init.url } });
  return res;
}

const fragmentForm = (value: string, invalid = false) =>
  `<form method="post" action="/actions/save_note" px-action="save_note" px-description="Saves." px-target="note"><label for="note-title">Title</label><input id="note-title" name="title" value="${value}"${invalid ? ' aria-invalid="true" aria-describedby="note-title-error"' : ''}>${invalid ? '<p class="px-error" id="note-title-error">Too short.</p>' : ''}<button type="submit">Save</button></form>`;

let fetchMock: ReturnType<typeof vi.fn>;
let assign: ReturnType<typeof vi.fn>;

beforeAll(() => {
  updateInPlace(document);
  // A second call adds no second listener.
  updateInPlace(document);
});

beforeEach(() => {
  document.body.innerHTML = page;
  fetchMock = vi.fn();
  window.fetch = fetchMock as unknown as typeof fetch;
  assign = vi.fn();
  Object.defineProperty(window.location, 'assign', { value: assign, configurable: true, writable: true });
});

afterEach(() => vi.restoreAllMocks());

const submit = (selector: string): boolean => {
  const form = document.querySelector<HTMLFormElement>(selector)!;
  const button = form.querySelector<HTMLButtonElement>('button') ?? null;
  const event = new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: button });
  return form.dispatchEvent(event);
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('updateInPlace', () => {
  it('replaces the whole region when the reply says so, even with no form in it', async () => {
    const res = reply('<p class="px-result" data-kind="ok" tabindex="-1">Removed.</p><p>No notes left.</p>');
    res.headers.set('px-swap', 'region');
    fetchMock.mockResolvedValue(res);
    submit('#note form');
    await settle();
    await settle();
    const region = document.getElementById('note')!;
    expect(region.querySelector('form')).toBeNull();
    expect(region.textContent).toContain('No notes left.');
  });

  it('puts the address a page reply names in the address bar, and only one on this site', async () => {
    const replace = vi.spyOn(window.history, 'replaceState');
    const withUrl = (url: string) => {
      const res = reply(fragmentForm('soup').replace('note', 'search'), { target: 'search' });
      res.headers.set('px-url', url);
      return res;
    };
    fetchMock.mockResolvedValue(withUrl('/menu?words=soup'));
    submit('#search form');
    await settle();
    await settle();
    expect(replace).toHaveBeenCalledTimes(1);
    expect(String(replace.mock.calls[0]![2])).toBe(`${location.origin}/menu?words=soup`);
    replace.mockClear();
    document.body.innerHTML = page;
    fetchMock.mockResolvedValue(withUrl('//evil.example/x'));
    submit('#search form');
    await settle();
    await settle();
    expect(replace).not.toHaveBeenCalled();
  });

  it('sends the form to its action with Px-Target and swaps the fragment in', async () => {
    fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Saved.</p>${fragmentForm('Shopping')}`));
    expect(submit('#note form')).toBe(false);
    const region = document.getElementById('note')!;
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(region.querySelector('button')!.getAttribute('aria-disabled')).toBe('true');
    await settle();
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.href).toBe(`${location.origin}/actions/save_note`);
    expect(init.method).toBe('POST');
    // Px-Page: the page the form is on, so the server can render the region again.
    expect(init.headers).toEqual({ accept: 'text/html', 'px-target': 'note', 'px-page': location.pathname + location.search, 'px-form': '0', 'px-stream': '1' });
    expect(init.credentials).toBe('same-origin');
    expect(init.cache).toBe('no-store');
    expect(String(init.body)).toBe('title=Shopping&intent=save');
    expect(region.hasAttribute('aria-busy')).toBe(false);
    expect(region.querySelector('.px-result')!.textContent).toBe('Saved.');
    expect(region.querySelectorAll('form')).toHaveLength(1);
    expect(document.activeElement).toBe(region.querySelector('.px-result'));
  });

  // PEX-154: the region comes back with its panel closed, the answer out of sight.
  it('opens a closed <details> around the field with an error, or around the message', async () => {
    fetchMock.mockResolvedValue(reply(`<details><summary>Edit</summary><p class="px-result" data-kind="error" tabindex="-1">Some values need fixing.</p>${fragmentForm('', true)}</details>`, { status: 422 }));
    submit('#note form');
    await settle();
    expect(document.activeElement).toBe(document.getElementById('note-title'));
    expect(document.querySelector('#note details')!.hasAttribute('open')).toBe(true);

    document.body.innerHTML = page;
    fetchMock.mockResolvedValue(reply(`<details><summary>Edit</summary><p class="px-result" data-kind="ok" tabindex="-1">Saved.</p>${fragmentForm('Kept')}</details>`));
    submit('#note form');
    await settle();
    expect(document.activeElement!.textContent).toBe('Saved.');
    expect(document.querySelector('#note details')!.hasAttribute('open')).toBe(true);
  });

  it('moves focus to the first field with an error', async () => {
    fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="error" tabindex="-1">Some values need fixing.</p>${fragmentForm('', true)}`, { status: 422 }));
    submit('#note form');
    await settle();
    expect(document.activeElement).toBe(document.getElementById('note-title'));
    expect(document.getElementById('note-title')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('sends a GET form’s data in the query, data-px-target too', async () => {
    fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Found.</p><form method="get" action="/actions/find" data-px-target="search"><input name="words" value="soup"></form>`, { target: 'search' }));
    submit('#search form');
    await settle();
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.search).toBe('?words=soup');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(document.querySelector('#search .px-result')!.textContent).toBe('Found.');
  });

  it('keeps the form when the reply is a message alone', async () => {
    fetchMock.mockResolvedValue(reply('<p class="px-result" data-kind="error" tabindex="-1">Too many requests.</p>', { status: 429 }));
    const form = document.querySelector('#note form');
    submit('#note form');
    await settle();
    const region = document.getElementById('note')!;
    expect(region.querySelector('form')).toBe(form);
    expect(region.firstElementChild!.textContent).toBe('Too many requests.');
    expect(document.activeElement).toBe(region.firstElementChild);
    // A later message replaces it rather than piling up.
    fetchMock.mockResolvedValue(reply('<p class="px-result" data-kind="error" tabindex="-1">Still too many.</p>', { status: 429 }));
    submit('#note form');
    await settle();
    expect(region.querySelectorAll('.px-result')).toHaveLength(1);
  });

  it('puts a message alone just above the form that was sent, and focuses it without scrolling it to the top', async () => {
    const region = document.getElementById('note')!;
    region.insertAdjacentHTML('beforeend', '<article id="card-2"><form method="post" action="/actions/save_note" px-action="save_note" px-description="Saves." px-target="note"><button type="submit">Save 2</button></form></article>');
    const second = region.querySelector<HTMLFormElement>('#card-2 form')!;
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    fetchMock.mockResolvedValue(reply('<p class="px-result" data-kind="error" tabindex="-1">Too many requests.</p>', { status: 429 }));
    submit('#card-2 form');
    await settle();
    expect(second.previousElementSibling!.textContent).toBe('Too many requests.');
    expect(region.firstElementChild!.tagName).toBe('FORM');
    expect(document.activeElement).toBe(second.previousElementSibling);
    expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    // The next message, from another form, replaces it wherever it was.
    fetchMock.mockResolvedValue(reply('<p class="px-result" data-kind="error" tabindex="-1">Still too many.</p>', { status: 429 }));
    submit('#note > form');
    await settle();
    expect(region.querySelectorAll('.px-result')).toHaveLength(1);
    expect(region.firstElementChild!.textContent).toBe('Still too many.');
  });

  it('never resubmits a POST that may have happened', async () => {
    fetchMock.mockRejectedValue(new TypeError('offline'));
    submit('#note form');
    await settle();
    const region = document.getElementById('note')!;
    expect(region.firstElementChild!.textContent).toBe('We could not confirm this was done. Reload the page to check before trying again.');
    // Marked as the server marks a refusal, for styling.
    expect(region.firstElementChild!.getAttribute('data-kind')).toBe('error');
    expect(region.querySelector('input')!.value).toBe('Shopping');
    expect(assign).not.toHaveBeenCalled();
    // A reply that is not a fragment for this region is no better.
    fetchMock.mockResolvedValue(reply('<!doctype html><title>Proxy error</title>', { target: null, status: 502 }));
    submit('#note form');
    await settle();
    expect(region.querySelectorAll('.px-result')).toHaveLength(1);
    expect(assign).not.toHaveBeenCalled();
  });

  it('loads a GET as a normal page when the reply is not a fragment', async () => {
    fetchMock.mockResolvedValue(reply('<!doctype html>', { target: null }));
    submit('#search form');
    await settle();
    expect(assign).toHaveBeenCalledWith(`${location.origin}/actions/find?words=soup`);
  });

  it('follows a same-site redirect, such as to sign in, as a page', async () => {
    fetchMock.mockResolvedValue(reply('<!doctype html>', { redirected: true, url: `${location.origin}/sign-in` }));
    submit('#note form');
    await settle();
    expect(assign).toHaveBeenCalledWith(`${location.origin}/sign-in`);
  });

  it('sends one request per region at a time', async () => {
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    submit('#note form');
    expect(submit('#note form')).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    resolve(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Saved.</p>${fragmentForm('x')}`));
    await settle();
  });

  it('leaves alone forms it must not take over', () => {
    // The target does not contain the form, it sits in untrusted content, or it posts to another site.
    for (const selector of ['#outside', '#planted form', '#away form']) expect(submit(selector)).toBe(true);
    const plain = document.querySelector<HTMLFormElement>('#note form')!;
    plain.setAttribute('target', '_blank');
    expect(submit('#note form')).toBe(true);
    plain.removeAttribute('target');
    plain.setAttribute('enctype', 'multipart/form-data');
    expect(submit('#note form')).toBe(true);
    plain.removeAttribute('enctype');
    plain.setAttribute('px-target', 'not an id');
    expect(submit('#note form')).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves alone a submission another script already handled', () => {
    const form = document.querySelector('#note form')!;
    form.addEventListener('submit', (e) => e.preventDefault(), { once: true, capture: true });
    submit('#note form');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('swaps inside a view transition where the browser has them, then moves focus', async () => {
    const doc = document as unknown as { startViewTransition?: unknown };
    const order: string[] = [];
    doc.startViewTransition = vi.fn((update: () => void) => {
      order.push('transition');
      update();
      return { updateCallbackDone: Promise.resolve() };
    });
    try {
      fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Saved.</p>${fragmentForm('x')}`));
      submit('#note form');
      await settle();
      expect(order).toEqual(['transition']);
      expect(document.activeElement).toBe(document.querySelector('#note .px-result'));
      // Not when the person asked for less motion.
      vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
      fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Saved again.</p>${fragmentForm('x')}`));
      submit('#note form');
      await settle();
      expect(order).toEqual(['transition']);
      expect(document.querySelector('#note .px-result')!.textContent).toBe('Saved again.');
    } finally {
      delete doc.startViewTransition;
    }
  });

  it('leaves no unhandled rejection when a later transition skips this one', async () => {
    const doc = document as unknown as { startViewTransition?: unknown };
    const skipped = () => Promise.reject(new DOMException('Transition was skipped', 'AbortError'));
    doc.startViewTransition = vi.fn((update: () => void) => {
      update();
      return { updateCallbackDone: Promise.resolve(), ready: skipped(), finished: skipped() };
    });
    const unhandled: unknown[] = [];
    const record = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', record);
    try {
      fetchMock.mockResolvedValue(reply(`<p class="px-result" data-kind="ok" tabindex="-1">Saved.</p>${fragmentForm('x')}`));
      submit('#note form');
      await settle();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(document.querySelector('#note .px-result')!.textContent).toBe('Saved.');
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', record);
      delete doc.startViewTransition;
    }
  });

  it('adds the rules a fragment brings for new classes to the head, with the page nonce, once', async () => {
    document.head.innerHTML = '<style nonce="n0nce" px-sheets="px-have">.px-have{color:red}</style>';
    const styles = '<style px-sheets="px-new">.px-new{color:blue}</style><style px-sheets="px-have">.px-have{color:green}</style>';
    const swap = reply(`${styles}<ul><li class="px-new">One</li></ul>${fragmentForm('x')}`);
    swap.headers.set('px-swap', 'region');
    fetchMock.mockResolvedValue(swap);
    submit('#note form');
    await settle();
    await settle();
    // The page says which sheets it has, so the server can leave them out.
    expect((fetchMock.mock.calls[0]![1] as RequestInit).headers).toMatchObject({ 'px-sheets': 'px-have' });
    const added = document.head.querySelectorAll('style[px-sheets="px-new"]');
    expect(added).toHaveLength(1);
    expect((added[0] as HTMLStyleElement).nonce || added[0]!.getAttribute('nonce')).toBe('n0nce');
    expect(added[0]!.textContent).toBe('.px-new{color:blue}');
    // Never a second copy of a sheet the page has, and no style in the region.
    expect(document.head.querySelectorAll('style[px-sheets="px-have"]')).toHaveLength(1);
    expect(document.getElementById('note')!.querySelector('style')).toBeNull();
    expect(document.querySelector('#note li')!.textContent).toBe('One');
    // A second swap with the same rules adds nothing.
    const again = reply(`${styles}<ul><li class="px-new">Two</li></ul>${fragmentForm('x')}`);
    again.headers.set('px-swap', 'region');
    fetchMock.mockResolvedValue(again);
    submit('#note form');
    await settle();
    await settle();
    expect((fetchMock.mock.calls[1]![1] as RequestInit).headers).toMatchObject({ 'px-sheets': 'px-have px-new' });
    expect(document.head.querySelectorAll('style[px-sheets="px-new"]')).toHaveLength(1);
    document.head.innerHTML = '';
  });

  it('takes styles only from the start of a fragment, never from inside its content', async () => {
    const swap = reply(`<div><style px-sheets="px-planted">body{display:none}</style></div>${fragmentForm('x')}`);
    swap.headers.set('px-swap', 'region');
    fetchMock.mockResolvedValue(swap);
    submit('#note form');
    await settle();
    await settle();
    expect(document.head.querySelector('style[px-sheets="px-planted"]')).toBeNull();
  });

  // A reply streamed as server-sent events: text while the action runs, then the fragment.
  function streamed(target = 'note') {
    let push!: (text: string) => void;
    let end!: () => void;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(encoder.encode(text));
        end = () => controller.close();
      },
    });
    const res = new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8', 'px-target': target } });
    const event = (name: string, data: unknown) => push(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    return { res, event, push, end };
  }

  it('shows streamed text as escaped, untrusted text before the form, then swaps in the result', async () => {
    const s = streamed();
    fetchMock.mockResolvedValue(s.res);
    submit('#note form');
    await settle();
    s.event('append', 'Maple ');
    s.event('append', 'Street <img src=x onerror=alert(1)>');
    await settle();
    await settle();
    const region = document.getElementById('note')!;
    const partial = region.querySelector<HTMLElement>('.px-partial')!;
    expect(partial.textContent).toBe('Maple Street <img src=x onerror=alert(1)>');
    expect(partial.querySelector('img')).toBeNull();
    expect(partial.getAttribute('px-trust')).toBe('untrusted');
    // Not read out piece by piece: no live region, and the region is busy.
    expect(partial.getAttribute('aria-live')).toBeNull();
    expect(partial.getAttribute('role')).toBeNull();
    expect(region.getAttribute('aria-busy')).toBe('true');
    expect(partial.nextElementSibling).toBe(region.querySelector('form'));
    s.event('replace', 'Oak');
    // A comment line keeps the connection; it shows nothing.
    s.push(': keep-alive\n\n');
    await settle();
    await settle();
    expect(partial.textContent).toBe('Oak');
    s.event('done', { status: 200, swap: 'region', url: null, html: `<style px-sheets="px-new2">.px-new2{color:red}</style><p class="px-result" data-kind="ok" tabindex="-1">Answered.</p>${fragmentForm('x')}` });
    s.end();
    await settle();
    await settle();
    expect(region.querySelector('.px-partial')).toBeNull();
    expect(region.getAttribute('aria-busy')).toBeNull();
    expect(document.activeElement).toBe(region.querySelector('.px-result'));
    expect(document.head.querySelector('style[px-sheets="px-new2"]')).not.toBeNull();
    document.head.innerHTML = '';
  });

  it('updates the other regions a streamed result names', async () => {
    const badge = document.createElement('p');
    badge.id = 'badge';
    badge.textContent = '0';
    document.body.append(badge);
    const s = streamed();
    fetchMock.mockResolvedValue(s.res);
    submit('#note form');
    await settle();
    s.event('append', 'Working');
    s.event('done', { status: 200, swap: 'region', url: null, also: 'badge', html: `<p class="px-result" data-kind="ok" tabindex="-1">Answered.</p>${fragmentForm('x')}<template px-region="badge">1</template>` });
    s.end();
    await settle();
    await settle();
    expect(badge.textContent).toBe('1');
    expect(document.querySelector('#note template')).toBeNull();
    badge.remove();
  });

  it('says the result is unconfirmed when the stream ends without its result, and never resends', async () => {
    const s = streamed();
    fetchMock.mockResolvedValue(s.res);
    submit('#note form');
    await settle();
    s.event('append', 'Half an answer');
    s.end();
    await settle();
    await settle();
    await settle();
    const region = document.getElementById('note')!;
    expect(region.querySelector('.px-partial')).toBeNull();
    expect(region.querySelector('.px-result')!.textContent).toContain('We could not confirm this was done.');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('takes the status of an invalid result from the end of the stream, and focuses the field', async () => {
    const s = streamed();
    fetchMock.mockResolvedValue(s.res);
    submit('#note form');
    await settle();
    s.event('append', 'Checking');
    s.event('done', { status: 422, swap: 'region', url: null, html: `<p class="px-result" data-kind="error" tabindex="-1">Fix it.</p>${fragmentForm('', true)}` });
    s.end();
    await settle();
    await settle();
    expect(document.activeElement).toBe(document.getElementById('note-title'));
  });
});

describe('updateInPlace: links', () => {
  const deals = (n: number) =>
    `<ul><li>Deal ${n}</li></ul><nav aria-label="Pages"><a href="/deals?page=${n - 1}#deals" px-target="deals">Previous</a> <a href="/deals?page=${n + 1}#deals" px-target="deals">Next</a></nav>`;
  const regionReply = (n: number) => {
    const res = reply(deals(n), { target: 'deals' });
    res.headers.set('px-swap', 'region');
    res.headers.set('px-url', `/deals?page=${n}`);
    return res;
  };
  const click = (el: Element, init: MouseEventInit = {}): boolean => el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init }));
  const next = () => document.querySelector('#deals a:last-of-type')!;

  beforeEach(() => {
    window.history.replaceState(null, '', '/deals?page=1');
    document.body.innerHTML = `<main><div id="deals">${deals(1)}</div><div px-trust="untrusted"><div id="planted"><a href="/deals?page=9" px-target="planted">Go</a></div></div><a id="outer" href="/deals?page=2" px-target="deals">Outside</a></main>`;
  });

  it('loads the page a link goes to into its region, and adds a history entry with the link’s address', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    fetchMock.mockResolvedValue(regionReply(2));
    expect(click(next())).toBe(false);
    await settle();
    await settle();
    const [url, init] = fetchMock.mock.calls[0]! as [URL, RequestInit];
    expect(String(url)).toBe(`${location.origin}/deals?page=2#deals`);
    expect(init.method).toBe('GET');
    const headers = init.headers as Record<string, string>;
    expect(headers['px-target']).toBe('deals');
    // Px-Form counts forms: a link sends none.
    expect(headers['px-form']).toBeUndefined();
    expect(document.querySelector('#deals li')!.textContent).toBe('Deal 2');
    expect(push).toHaveBeenCalledTimes(1);
    expect(String(push.mock.calls[0]![2])).toBe(`${location.origin}/deals?page=2#deals`);
    expect(location.pathname + location.search).toBe('/deals?page=2');
    expect(document.activeElement).toBe(document.getElementById('deals'));
    expect(assign).not.toHaveBeenCalled();
  });

  it('updates the region from a link outside it, and moves focus to what changed', async () => {
    const push = vi.spyOn(window.history, 'pushState');
    fetchMock.mockResolvedValue(regionReply(2));
    const outer = document.getElementById('outer')!;
    outer.focus();
    expect(click(outer)).toBe(false);
    await settle();
    await settle();
    expect((fetchMock.mock.calls[0]![1] as RequestInit & { headers: Record<string, string> }).headers['px-target']).toBe('deals');
    expect(document.querySelector('#deals li')!.textContent).toBe('Deal 2');
    expect(push).toHaveBeenCalledTimes(1);
    // The link stays where it was; the person lands on the list it changed.
    expect(outer.isConnected).toBe(true);
    expect(document.activeElement).toBe(document.getElementById('deals'));
  });

  it('updates the region from a search form outside it, but leaves an action’s form outside its region to the browser', async () => {
    document.body.insertAdjacentHTML(
      'afterbegin',
      `<form id="find" method="get" action="/deals" role="search" px-target="deals"><label for="q">Search deals</label><input id="q" name="q" value="tea"><button>Search</button></form>
<form id="act" method="get" action="/actions/find" px-action="find" px-description="Finds." px-target="deals"><button>Find</button></form>`,
    );
    const submitForm = (form: HTMLFormElement) => form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button') }));
    expect(submitForm(document.querySelector<HTMLFormElement>('#act')!)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(regionReply(3));
    expect(submitForm(document.querySelector<HTMLFormElement>('#find')!)).toBe(false);
    await settle();
    await settle();
    const [url, init] = fetchMock.mock.calls[0]! as [URL, RequestInit & { headers: Record<string, string> }];
    expect(String(url)).toBe(`${location.origin}/deals?q=tea`);
    expect(init.headers['px-target']).toBe('deals');
    // A form that goes to a page has no copies to tell apart.
    expect(init.headers['px-form']).toBeUndefined();
    expect(document.querySelector('#deals li')!.textContent).toBe('Deal 3');
    // The search keeps what the person typed.
    expect(document.querySelector<HTMLInputElement>('#q')!.value).toBe('tea');
    expect(document.activeElement).toBe(document.getElementById('deals'));
  });

  it('renders the region again for the address Back or Forward goes to', async () => {
    fetchMock.mockResolvedValue(regionReply(2));
    click(next());
    await settle();
    await settle();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(regionReply(1));
    // What Back does: the address changes, then popstate.
    window.history.replaceState({ px: true }, '', '/deals?page=1');
    window.dispatchEvent(new PopStateEvent('popstate', { state: { px: true } }));
    await settle();
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(`${location.origin}/deals?page=1`);
    expect(document.querySelector('#deals li')!.textContent).toBe('Deal 1');
    // A jump within the same address asks for nothing.
    window.dispatchEvent(new PopStateEvent('popstate', { state: null }));
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('loads the page as usual when the reply is not a fragment for the region', async () => {
    fetchMock.mockResolvedValue(reply('<!doctype html>', { target: null }));
    click(next());
    await settle();
    expect(assign).toHaveBeenCalledWith(`${location.origin}/deals?page=2#deals`);
  });

  it('leaves alone clicks meant for a new tab, another frame, a download, another site or this page, and planted links', () => {
    for (const init of [{ metaKey: true }, { ctrlKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }]) expect(click(next(), init)).toBe(true);
    expect(click(document.querySelector('#planted a')!)).toBe(true);
    const link = next() as HTMLAnchorElement;
    for (const [name, value] of [['target', '_blank'], ['download', '']] as const) {
      link.setAttribute(name, value);
      expect(click(link)).toBe(true);
      link.removeAttribute(name);
    }
    for (const href of ['https://other.example/deals?page=2', '#deals', 'mailto:a@example.com']) {
      link.setAttribute('href', href);
      expect(click(link)).toBe(true);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

