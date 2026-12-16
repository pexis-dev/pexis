// <Later>: a section of a streamed page that may come late (PEX-157). A
// browser's navigation gets the fallback in place and the content at the end;
// every other reader gets the content in place.
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { Later } from '../src/later.js';
import { defineLayout, definePage } from '../src/page.js';
import { css } from '../src/styles.js';

const origin = 'https://example.com';
const navigate = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
const statusStyle = css`color: seagreen;`;

const layout = defineLayout(({ children }) => (
  <>
    <main>{children}</main>
    <footer>Open daily</footer>
  </>
));

function statusPage(stream = true) {
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  async function Status() {
    await gate;
    return <p class={statusStyle}>All services are up.</p>;
  }
  const page = definePage({
    path: '/',
    stream,
    head: { title: 'Home', description: 'The home page.' },
    render: () => (
      <>
        <h1>Home</h1>
        <Later as="section" aria-label="Status" fallback={<p>Checking the status… <a href="/status">See the status page</a></p>}>
          <Status />
        </Later>
        <p>Your products</p>
      </>
    ),
  });
  return { app: createApp({ origin, layout, pages: [page] }), open: () => open() };
}

async function readUntil(reader: ReadableStreamDefaultReader<Uint8Array>, text: string, until: (text: string) => boolean): Promise<string> {
  const decoder = new TextDecoder();
  while (!until(text)) {
    const { done, value } = await reader.read();
    if (done) return text;
    text += decoder.decode(value);
  }
  return text;
}

describe('<Later>', () => {
  it('sends the fallback and the rest of the page before the section is ready', async () => {
    const { app, open } = statusPage();
    const res = await app.fetch(new Request(`${origin}/`, { headers: navigate }));
    const reader = res.body!.getReader();
    const first = await readUntil(reader, '', (t) => t.includes('</footer>'));
    expect(first).toContain('<section aria-label="Status" id="px-later-1" aria-busy="true"><p>Checking the status… <a href="/status">See the status page</a></p></section><p>Your products</p></main><footer>Open daily</footer>');
    expect(first).not.toContain('All services are up.');
    expect(first).not.toContain('</body>');
    open();
    const whole = await readUntil(reader, first, () => false);
    const nonce = /nonce="([^"]+)"/.exec(whole)![1];
    // The section's own styles come just before it, and the script that moves it carries the nonce.
    expect(whole).toMatch(/<\/footer>[\s\S]*<style nonce="[^"]+" px-sheets="px-[0-9a-z]+">[^<]*seagreen[^<]*<\/style><div px-late-for="px-later-1"><p class="[^"]+">All services are up\.<\/p><\/div><script nonce="[^"]+">/);
    expect(whole).toContain(`<script nonce="${nonce}">(function(s)`);
    expect(whole.trimEnd().endsWith('</html>')).toBe(true);
  });

  it('puts the content in place for every other reader', async () => {
    const { app, open } = statusPage();
    open();
    // No Fetch Metadata: a search engine, the Markdown copy, the checks.
    const html = await (await app.fetch(new Request(`${origin}/`))).text();
    expect(html).toMatch(/<h1>Home<\/h1><section aria-label="Status"><p class="[^"]+">All services are up\.<\/p><\/section><p>Your products<\/p>/);
    expect(html).not.toContain('px-late-for');
    expect(html).not.toContain('Checking the status');
  });

  it('does nothing on a page without stream', async () => {
    const { app, open } = statusPage(false);
    open();
    const html = await (await app.fetch(new Request(`${origin}/`, { headers: navigate }))).text();
    expect(html).toMatch(/<section aria-label="Status"><p class="[^"]+">All services are up\.<\/p><\/section>/);
    expect(html).not.toContain('px-late-for');
  });

  it('sends each section as soon as it is ready, in any order, including nested ones', async () => {
    let openSlow!: () => void;
    const slowGate = new Promise<void>((r) => (openSlow = r));
    async function Slow() {
      await slowGate;
      return <p>Slow one</p>;
    }
    async function Quick() {
      await Promise.resolve();
      return (
        <div>
          <p>Quick one</p>
          <Later fallback={<p>Inner…</p>}><Inner /></Later>
        </div>
      );
    }
    async function Inner() {
      await Promise.resolve();
      return <p>Inner one</p>;
    }
    const page = definePage({ path: '/', stream: true, head: { title: 'Home', description: 'The home page.' }, render: () => <><Later fallback={<p>Slow…</p>}><Slow /></Later><Later fallback={<p>Quick…</p>}><Quick /></Later></> });
    const res = await createApp({ origin, layout, pages: [page] }).fetch(new Request(`${origin}/`, { headers: navigate }));
    const reader = res.body!.getReader();
    const text = await readUntil(reader, '', (t) => t.includes('Inner one'));
    expect(text).toContain('Quick one');
    expect(text).not.toContain('Slow one');
    expect(text.indexOf('px-late-for="px-later-2"')).toBeLessThan(text.indexOf('px-late-for="px-later-3"'));
    openSlow();
    const whole = await readUntil(reader, text, () => false);
    expect(whole).toContain('<div px-late-for="px-later-1"><p>Slow one</p></div>');
  });

  it('shows a message in place of a section that fails, and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    async function Broken(): Promise<never> {
      await Promise.resolve();
      throw new Error('upstream down');
    }
    const page = definePage({ path: '/', stream: true, head: { title: 'Home', description: 'The home page.' }, render: () => <Later fallback={<p>Loading…</p>}><Broken /></Later> });
    const html = await (await createApp({ origin, layout, pages: [page] }).fetch(new Request(`${origin}/`, { headers: navigate }))).text();
    expect(html).toContain('<div px-late-for="px-later-1"><p role="alert">This part of the page could not be shown. Please try again in a moment.</p></div>');
    expect(error).toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('still sends the sections when the layout cannot be split', async () => {
    const bare = defineLayout(() => <p>Maintenance</p>);
    async function Status() {
      await Promise.resolve();
      return <p>Up</p>;
    }
    const page = definePage({ path: '/', stream: true, head: { title: 'Home', description: 'The home page.' }, render: () => <Later fallback={<p>Loading…</p>}><Status /></Later> });
    const html = await (await createApp({ origin, layout: bare, pages: [page] }).fetch(new Request(`${origin}/`, { headers: navigate }))).text();
    expect(html).toContain('<div px-late-for="px-later-1"><p>Up</p></div>');
  });
});
