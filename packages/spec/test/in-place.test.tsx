// @vitest-environment happy-dom
// Conformance for "Updating part of the page": the server's page, the browser
// library and the server's fragment, wired together. A submission goes to the
// real action endpoint, the region is swapped, and the form that comes back
// still describes the same tool.
import { beforeAll, describe, expect, it } from 'vitest';
import { formToTool } from '../../client/src/index.js';
import { updateInPlace } from '../../client/src/in-place.js';
import { ActionForm, Region, createApp, css, defineAction, definePage, describeAction, field } from '../../core/src/index.js';

const origin = location.origin;
const note = defineAction({
  name: 'save_note',
  title: 'Save a note',
  description: 'Saves a note and returns its number.',
  risk: 'write',
  public: true,
  input: { title: field.text({ label: 'Title', min: 3, max: 40 }), pinned: field.boolean({ label: 'Pinned' }) },
  run: (input) => {
    saved.push(input.title);
    return { message: `Saved “${input.title}” as note ${saved.length}.` };
  },
});
const saved: string[] = [];
// Used only by rows, so the page has no rules for it until the first row arrives.
const row = css`color: rebeccapurple;`;
const title = css`font-weight: 700;`;
const page = definePage({
  path: '/',
  head: { title: 'Notes', description: 'Notes.' },
  render: () => (
    <Region id="note">
      <h2 class={title}>Notes</h2>
      <ul>{saved.map((t) => <li class={row}>{t}</li>)}</ul>
      <ActionForm action={note} target="note" />
    </Region>
  ),
});
// A list paged by links, each naming the region around it.
const deals = definePage({
  path: '/deals',
  head: { title: 'Deals', description: 'Deals.' },
  render: ({ ctx }) => {
    const n = Number(ctx.url.searchParams.get('page') ?? '1');
    return (
      <Region id="deals">
        <p>Deal {n}</p>
        <a href={`/deals?page=${n + 1}#deals`} px-target="deals">
          Next
        </a>
      </Region>
    );
  },
});
const app = createApp({ origin, pages: [page, deals], actions: [note] });
const sent: Request[] = [];

beforeAll(async () => {
  const html = await (await app.fetch(new Request(`${origin}/`))).text();
  document.head.innerHTML = /<head>([\s\S]*)<\/head>/.exec(html)![1]!;
  document.body.innerHTML = /<main>([\s\S]*)<\/main>/.exec(html)![1]!;
  // The page's fetch is the app itself, with the headers a same-origin fetch carries.
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } });
    sent.push(request.clone());
    return app.fetch(request);
  }) as typeof fetch;
  updateInPlace(document);
});

const submit = async (title: string) => {
  const form = document.querySelector<HTMLFormElement>('#note form')!;
  form.querySelector<HTMLInputElement>('[name="title"]')!.value = title;
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button') }));
  for (let i = 0; i < 20 && document.getElementById('note')!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 0));
};

describe('updating part of the page, end to end', () => {
  it('reads the same tool before and after a swap', async () => {
    const before = formToTool(document.querySelector('form')!);
    expect(before).toEqual(describeAction(note));
    await submit('Shopping');
    expect(sent.at(-1)!.headers.get('px-target')).toBe('note');
    expect(sent.at(-1)!.headers.get('px-page')).toBe(location.pathname + location.search);
    expect(document.querySelector('#note .px-result')!.textContent).toBe('Saved “Shopping” as note 1.');
    // Just above the form that was sent, after the list, marked as a success.
    expect(document.querySelector('#note form')!.previousElementSibling).toBe(document.querySelector('#note .px-result'));
    expect(document.querySelector('#note .px-result')!.getAttribute('data-kind')).toBe('ok');
    // The region came back as the page now renders it: the list shows the note.
    expect([...document.querySelectorAll('#note li')].map((li) => li.textContent)).toEqual(['Shopping']);
    expect(formToTool(document.querySelector('#note form')!)).toEqual(before);
    expect(document.activeElement).toBe(document.querySelector('#note .px-result'));
  });

  it('shows the server’s errors in place and focuses the field', async () => {
    // Too short for the server; happy-dom does not run the browser's own check here.
    await submit('ab');
    const field = document.getElementById('note-title')!;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('note-title-error')!.textContent).not.toBe('');
    expect(document.activeElement).toBe(field);
    expect(formToTool(document.querySelector('#note form')!)).toEqual(describeAction(note));
  });

  it('brings the rules for a class the page did not have, once, into the head with the page nonce', async () => {
    // Earlier tests added the first row; the page had no rules for it at load.
    const pageStyle = document.head.querySelector('style[px-sheets]')!;
    expect(pageStyle.getAttribute('px-sheets')).toBe(title.className);
    const added = document.head.querySelectorAll(`style[px-sheets="${row.className}"]`);
    expect(added).toHaveLength(1);
    expect(added[0]!.textContent).toBe(row.text);
    expect(added[0]!.getAttribute('nonce')).toBe(pageStyle.getAttribute('nonce'));
    expect(document.querySelector('#note style')).toBeNull();
    // The next request names both sheets, and its reply brings none.
    await submit('Groceries');
    expect(sent.at(-1)!.headers.get('px-sheets')).toBe(`${title.className} ${row.className}`);
    expect(document.head.querySelectorAll(`style[px-sheets="${row.className}"]`)).toHaveLength(1);
  });

  it('pages a region with a link: the next page’s region, its address in a new history entry, and Back', async () => {
    window.history.replaceState(null, '', '/deals');
    const html = await (await app.fetch(new Request(`${origin}/deals`))).text();
    document.body.innerHTML = /<main>([\s\S]*)<\/main>/.exec(html)![1]!;
    const settle = async () => {
      for (let i = 0; i < 20 && document.getElementById('deals')!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 0));
    };
    const link = document.querySelector('#deals a')!;
    expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))).toBe(false);
    await settle();
    expect(sent.at(-1)!.method).toBe('GET');
    expect(sent.at(-1)!.headers.get('px-target')).toBe('deals');
    expect(document.querySelector('#deals p')!.textContent).toBe('Deal 2');
    expect(location.pathname + location.search + location.hash).toBe('/deals?page=2#deals');
    expect(document.activeElement).toBe(document.getElementById('deals'));
    window.history.replaceState({ px: true }, '', '/deals');
    window.dispatchEvent(new PopStateEvent('popstate', { state: { px: true } }));
    await settle();
    expect(document.querySelector('#deals p')!.textContent).toBe('Deal 1');
  });
});
