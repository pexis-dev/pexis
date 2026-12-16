// Streaming pages: the head and the layout's start go out before slow async
// components finish; the result is the same document a whole page would be.
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { defineLayout, definePage } from '../src/page.js';
import { css } from '../src/styles.js';

const origin = 'https://example.com';
const late = css`color: rebeccapurple;`;
const header = css`font-weight: bold;`;

function gated() {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  async function Reviews() {
    await gate;
    return <p class={late}>Guests liked it.</p>;
  }
  return { gate, open: () => open(), Reviews };
}

const layout = defineLayout(({ children }) => (
  <>
    <header class={header}>Aster</header>
    <main>{children}</main>
    <footer>Open daily</footer>
  </>
));

async function readAll(reader: ReadableStreamDefaultReader<Uint8Array>, first: string): Promise<string> {
  let text = first;
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
}

describe('streaming pages', () => {
  it('sends the head and the layout start before slow components finish', async () => {
    const { open, Reviews } = gated();
    const page = definePage({ path: '/', stream: true, head: { title: 'Aster', description: 'A restaurant.' }, render: () => <><h1>Menu</h1><Reviews /></> });
    const app = createApp({ origin, layout, pages: [page] });
    const res = await app.fetch(new Request(`${origin}/`));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain('nonce-');
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('<title>Aster</title>');
    expect(first).toContain('<header class=');
    expect(first).not.toContain('Guests liked it.');
    open();
    const whole = await readAll(reader, first);
    // The content's own styles arrive before it, so nothing shows unstyled.
    expect(whole.indexOf('rebeccapurple')).toBeLessThan(whole.indexOf('Guests liked it.'));
    expect(whole).toMatch(/<main><h1>Menu<\/h1><style nonce="[^"]+" px-sheets="px-[0-9a-z]+">[^<]*rebeccapurple[^<]*<\/style><p class="[^"]+">Guests liked it\.<\/p><\/main><footer>Open daily<\/footer>/);
    expect(whole.trimEnd().endsWith('</html>')).toBe(true);
  });

  // PEX-157: the content went out in one piece, so the cards waited for the status.
  it('sends the content in document order, each part once it and what comes before are ready', async () => {
    let openStatus!: () => void;
    const statusGate = new Promise<void>((r) => (openStatus = r));
    async function Cards() {
      await Promise.resolve();
      return <ul><li>Bookings</li><li>Billing</li></ul>;
    }
    async function Status() {
      await statusGate;
      return <p>All services are up.</p>;
    }
    const page = definePage({ path: '/', stream: true, head: { title: 'Aster', description: 'A restaurant.' }, render: () => <><h1>Home</h1><section><Cards /></section><section><Status /></section><p>Footer note</p></> });
    const res = await createApp({ origin, layout, pages: [page] }).fetch(new Request(`${origin}/`));
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    // Read until the cards are in, with the status still held up.
    while (!text.includes('Billing')) text += decoder.decode((await reader.read()).value);
    expect(text).toContain('<h1>Home</h1><section><ul><li>Bookings</li><li>Billing</li></ul></section><section>');
    expect(text).not.toContain('All services are up.');
    expect(text).not.toContain('Footer note');
    openStatus();
    const whole = await readAll(reader, text);
    expect(whole).toContain('<section><p>All services are up.</p></section><p>Footer note</p></main>');
  });

  it('gives the same content as the whole page', async () => {
    const make = (stream: boolean) => definePage({ path: '/', stream, head: { title: 'Aster', description: 'A restaurant.' }, render: () => <h1>Menu</h1> });
    const strip = (html: string) => html.replace(/nonce="[^"]+"/g, '').replace(/\s+/g, '');
    const a = await (await createApp({ origin, layout, pages: [make(false)] }).fetch(new Request(`${origin}/`))).text();
    const b = await (await createApp({ origin, layout, pages: [make(true)] }).fetch(new Request(`${origin}/`))).text();
    expect(strip(b)).toBe(strip(a));
  });

  it('sends the page whole when the layout does not show its content', async () => {
    const bare = defineLayout(() => <p>Maintenance</p>);
    const page = definePage({ path: '/', stream: true, head: { title: 'Aster', description: 'A restaurant.' }, render: () => <h1>Menu</h1> });
    const html = await (await createApp({ origin, layout: bare, pages: [page] }).fetch(new Request(`${origin}/`))).text();
    expect(html).toContain('<p>Maintenance</p>');
  });

  it('shows a message in the page when content fails after streaming started', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    async function Broken(): Promise<never> {
      await Promise.resolve();
      throw new Error('upstream down');
    }
    const page = definePage({ path: '/', stream: true, head: { title: 'Aster', description: 'A restaurant.' }, render: () => <Broken /> });
    const res = await createApp({ origin, layout, pages: [page] }).fetch(new Request(`${origin}/`));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Part of this page could not be shown');
    expect(html).toContain('<footer>Open daily</footer>');
    vi.restoreAllMocks();
  });
});
