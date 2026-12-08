// @vitest-environment happy-dom
// Conformance for controls outside their region ("Updating part of the page"):
// a search box in the layout and a link elsewhere on the page update a region
// they are not inside, through the real server, while an action's form must
// stay inside its own.
import { expect, it } from 'vitest';
import { updateInPlace } from '../../client/src/in-place.js';
import { ActionForm, Region, createApp, defineAction, defineLayout, definePage, field } from '../../core/src/index.js';

const origin = location.origin;
const dishes = ['Leek soup', 'Plum tart', 'Roast cod', 'Tea cake'];
const note = defineAction({
  name: 'save_note',
  title: 'Save a note',
  description: 'Saves a note.',
  risk: 'write',
  public: true,
  input: { title: field.text({ label: 'Title' }) },
  run: () => ({ message: 'Saved.' }),
});
// The search is in the site's header, far from the results it updates.
const layout = defineLayout(({ children }) => (
  <>
    <header>
      <form method="get" action="/#results" role="search" px-target="results">
        <label for="q">Search dishes</label>
        <input id="q" name="q" />
        <button>Search</button>
      </form>
    </header>
    <main>{children}</main>
  </>
));
const home = definePage({
  path: '/',
  head: { title: 'Dishes', description: 'Dishes.' },
  render: ({ ctx }) => {
    const q = (ctx.url.searchParams.get('q') ?? '').toLowerCase();
    const shown = dishes.filter((d) => d.toLowerCase().includes(q));
    return (
      <>
        <a id="all" href="/#results" px-target="results">
          All dishes
        </a>
        <Region id="results">
          <ul>{shown.map((d) => <li>{d}</li>)}</ul>
        </Region>
        <Region id="other" />
        <ActionForm action={note} target="other" idPrefix="outside" />
      </>
    );
  },
});
const app = createApp({ origin, layout, pages: [home], actions: [note] });
const sent: Request[] = [];

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin' } });
  sent.push(request.clone());
  return app.fetch(request);
}) as typeof fetch;
updateInPlace(document);

const settle = async () => {
  for (let i = 0; i < 20 && document.getElementById('results')!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 0));
};

it('updates a region from a search in the layout and a link outside it, and leaves an action’s form outside its region to the browser', async () => {
  window.history.replaceState(null, '', '/');
  const html = await (await app.fetch(new Request(`${origin}/`))).text();
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');
  const search = document.querySelector<HTMLFormElement>('header form')!;
  search.querySelector('input')!.value = 'tea';
  expect(search.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: search.querySelector('button') }))).toBe(false);
  await settle();
  // fetch drops the fragment on the wire.
  expect(new URL(sent.at(-1)!.url).search).toBe('?q=tea');
  expect(sent.at(-1)!.headers.get('px-form')).toBeNull();
  expect([...document.querySelectorAll('#results li')].map((li) => li.textContent)).toEqual(['Tea cake']);
  // The form's own fragment stays, as a page load would show it.
  expect(location.pathname + location.search + location.hash).toBe('/?q=tea#results');
  expect(document.querySelector<HTMLInputElement>('#q')!.value).toBe('tea');
  expect(document.activeElement).toBe(document.getElementById('results'));

  expect(document.getElementById('all')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))).toBe(false);
  await settle();
  expect(document.querySelectorAll('#results li')).toHaveLength(4);
  expect(location.pathname + location.search + location.hash).toBe('/#results');

  const count = sent.length;
  const action = document.querySelector<HTMLFormElement>('form[px-action="save_note"]')!;
  expect(action.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: action.querySelector('button') }))).toBe(true);
  expect(sent).toHaveLength(count);
});
