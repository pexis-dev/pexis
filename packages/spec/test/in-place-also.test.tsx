// @vitest-environment happy-dom
// Conformance for other regions (px-also, "Updating part of the page"): one
// reply updates the form's region and other regions the form or link names,
// including one in the layout, from the same rendering of the page.
import { beforeEach, describe, expect, it } from 'vitest';
import { updateInPlace } from '../../client/src/in-place.js';
import { ActionForm, Region, createApp, defineAction, defineLayout, definePage, field } from '../../core/src/index.js';

const origin = location.origin;
const cart: string[] = [];
const add = defineAction({
  name: 'add_to_cart',
  title: 'Add to cart',
  description: 'Adds a dish to the cart.',
  risk: 'write',
  public: true,
  input: { dish: field.text({ label: 'Dish', min: 2, max: 40 }) },
  run: (input) => {
    cart.push(input.dish);
    return { message: `Added ${input.dish}.` };
  },
});
// The count lives in the layout, around every page, as a cart badge would.
const layout = defineLayout(({ children }) => (
  <>
    <header>
      <Region id="count">
        {cart.length} in your cart
      </Region>
    </header>
    <main>{children}</main>
  </>
));
const menu = definePage({
  path: '/',
  head: { title: 'Menu', description: 'Menu.' },
  render: () => (
    <Region id="order">
      <ul>{cart.map((d) => <li>{d}</li>)}</ul>
      <ActionForm action={add} target="order" also={['count', 'missing']} />
    </Region>
  ),
});
// A paged list whose total sits outside its region.
const deals = definePage({
  path: '/deals',
  head: { title: 'Deals', description: 'Deals.' },
  render: ({ ctx }) => {
    const n = Number(ctx.url.searchParams.get('page') ?? '1');
    return (
      <>
        <Region id="shown">
          Page {n} of 3
        </Region>
        <Region id="deals">
          <p>Deal {n}</p>
          <span id="inner">inside</span>
          <a href={`/deals?page=${n + 1}#deals`} px-target="deals" px-also="shown inner deals shown">
            Next
          </a>
        </Region>
      </>
    );
  },
});
const app = createApp({ origin, layout, pages: [menu, deals], actions: [add] });
const sent: Request[] = [];
let tamper: ((response: Response) => Promise<Response>) | null = null;

async function load(path: string): Promise<void> {
  window.history.replaceState(null, '', path);
  const html = await (await app.fetch(new Request(`${origin}${path}`))).text();
  document.body.innerHTML = /<body>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/g, '');
}

async function settle(id: string): Promise<void> {
  for (let i = 0; i < 20 && document.getElementById(id)!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 0));
}

async function submit(dish: string): Promise<void> {
  const form = document.querySelector<HTMLFormElement>('#order form')!;
  form.querySelector<HTMLInputElement>('[name="dish"]')!.value = dish;
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button') }));
  await settle('order');
}

window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } });
  sent.push(request.clone());
  const response = await app.fetch(request);
  return tamper ? tamper(response) : response;
}) as typeof fetch;
updateInPlace(document);

beforeEach(() => {
  cart.length = 0;
  tamper = null;
});

describe('other regions, end to end', () => {
  it('updates a region in the layout with the form’s own region, from one request', async () => {
    await load('/');
    expect(document.querySelector('#order form')!.getAttribute('px-also')).toBe('count missing');
    expect(document.getElementById('count')!.textContent).toBe('0 in your cart');
    await submit('Soup');
    // Only regions the page has are asked for.
    expect(sent.at(-1)!.headers.get('px-also')).toBe('count');
    expect(document.getElementById('count')!.textContent).toBe('1 in your cart');
    expect([...document.querySelectorAll('#order li')].map((li) => li.textContent)).toEqual(['Soup']);
    expect(document.querySelector('template')).toBeNull();
    // Focus goes to the message, never into the other region.
    expect(document.activeElement).toBe(document.querySelector('#order .px-result'));
  });

  it('sends only other regions outside the link’s region, and brings them back on Back', async () => {
    await load('/deals');
    const link = document.querySelector('#deals a')!;
    expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))).toBe(false);
    await settle('deals');
    // "inner" is inside the region, "deals" is the region, and "shown" comes once.
    expect(sent.at(-1)!.headers.get('px-also')).toBe('shown');
    expect(document.querySelector('#deals p')!.textContent).toBe('Deal 2');
    expect(document.getElementById('shown')!.textContent).toBe('Page 2 of 3');
    window.history.replaceState({ px: true }, '', '/deals');
    window.dispatchEvent(new PopStateEvent('popstate', { state: { px: true } }));
    await settle('deals');
    await settle('shown');
    expect(document.querySelector('#deals p')!.textContent).toBe('Deal 1');
    expect(document.getElementById('shown')!.textContent).toBe('Page 1 of 3');
  });

  it('never puts another region’s content into an element in untrusted content', async () => {
    await load('/');
    // A review that kept an id the page uses, found in place of the real one.
    document.getElementById('count')!.remove();
    document.body.insertAdjacentHTML('afterbegin', '<div px-trust="untrusted"><p id="count">planted</p></div>');
    await submit('Rice');
    expect(sent.at(-1)!.headers.get('px-also')).toBeNull();
    expect(document.querySelector('[px-trust] #count')!.textContent).toBe('planted');
    expect([...document.querySelectorAll('#order li')].map((li) => li.textContent)).toEqual(['Rice']);
  });

  it('applies none of the other regions when the reply’s ends do not match its Px-Also', async () => {
    await load('/');
    tamper = async (response) => {
      const headers = new Headers(response.headers);
      headers.set('px-also', 'other');
      return new Response(await response.text(), { status: response.status, headers });
    };
    await submit('Bread');
    expect(document.getElementById('count')!.textContent).toBe('0 in your cart');
    expect([...document.querySelectorAll('#order li')].map((li) => li.textContent)).toEqual(['Bread']);
    // The templates stay out of the region all the same: never shown as content.
    expect(document.querySelector('#order template')).toBeNull();
  });
});

describe('other regions, the server’s reply', () => {
  const post = (headers: Record<string, string>) =>
    app.fetch(
      new Request(`${origin}/actions/add_to_cart`, {
        method: 'POST',
        body: 'dish=Tea',
        headers: { accept: 'text/html', origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded', 'px-target': 'order', 'px-page': '/', ...headers },
      }),
    );

  it('adds a template per region the page has, in the order asked, and names them in Px-Also', async () => {
    const response = await post({ 'px-also': 'nope order count bad! count' });
    expect(response.headers.get('px-swap')).toBe('region');
    expect(response.headers.get('px-also')).toBe('count');
    const body = await response.text();
    expect(body.endsWith('<template px-region="count">1 in your cart</template>')).toBe(true);
    expect(body.match(/<template/g)).toHaveLength(1);
  });

  it('adds nothing to a message alone, or without Px-Also', async () => {
    const alone = await post({ 'px-page': 'https://elsewhere.example/', 'px-also': 'count' });
    expect(alone.headers.get('px-swap')).toBeNull();
    expect(alone.headers.get('px-also')).toBeNull();
    expect(await alone.text()).not.toContain('<template');
    const plain = await post({});
    expect(plain.headers.get('px-also')).toBeNull();
    expect(await plain.text()).not.toContain('<template');
  });

  it('answers a GET to a page with the other regions too', async () => {
    const response = await app.fetch(new Request(`${origin}/deals?page=3`, { headers: { accept: 'text/html', 'px-target': 'deals', 'px-also': 'shown' } }));
    expect(response.headers.get('px-url')).toBe('/deals?page=3');
    expect(response.headers.get('px-also')).toBe('shown');
    expect(await response.text()).toContain('<template px-region="shown">Page 3 of 3</template>');
  });
});

describe('other regions on <ActionForm>', () => {
  it('needs a target, and names other regions only', () => {
    expect(() => ActionForm({ action: add, also: ['count'] })).toThrow(/without a target/);
    expect(() => ActionForm({ action: add, target: 'r', also: ['r'] })).toThrow(/its own target/);
    expect(() => ActionForm({ action: add, target: 'r', also: ['no spaces'] })).toThrow(/must start with a letter/);
    expect(() => ActionForm({ action: add, target: 'r', also: Array.from({ length: 9 }, (_, i) => `r${i + 1}`) })).toThrow(/8 at most/);
  });
});
