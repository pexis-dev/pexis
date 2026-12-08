import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { html } from '../src/html.js';
import { definePage } from '../src/page.js';
import { css, globalCss, minifyCss } from '../src/styles.js';

const origin = 'https://example.com';
const styleOf = async (app: ReturnType<typeof createApp>, path: string) => {
  const body = await (await app.fetch(new Request(`${origin}${path}`))).text();
  return body.match(/<style[^>]*>([\s\S]*?)<\/style>/)?.[1] ?? '';
};

const card = css`
  padding: 1rem;
  /* comments go */
  h2 { margin: 0 }
`;
const badge = css`color: red;`;
const unused = css`color: blue;`;

describe('component styles', () => {
  it('scopes rules under a stable generated class with native nesting', () => {
    expect(card.className).toMatch(/^px-[a-z0-9]+$/);
    expect(card.text).toBe(`.${card.className}{padding: 1rem; h2 { margin: 0 }}`);
    expect(css`
      padding: 1rem;
      h2 { margin: 0 }
    `).toBe(card);
  });

  // What the guide says: a rule nested in a sheet is a descendant selector, so it
  // reaches into components rendered inside; & > keeps it to direct children.
  it('leaves nested rules as descendant selectors, as the guide says', () => {
    const page = css`.note { color: gray } & > .note { font-weight: 600 }`;
    expect(page.text).toBe(`.${page.className}{.note { color: gray } & > .note { font-weight: 600 }}`);
  });

  it('ships only the CSS of components a page rendered, after global styles', async () => {
    const pages = [
      definePage({ path: '/', head: { title: 'A', description: 'A.' }, render: () => <section class={card}><span class={[badge, false, 'plain']}>x</span></section> }),
      definePage({ path: '/b', head: { title: 'B', description: 'B.' }, render: () => <p class={badge}>b</p> }),
      definePage({ path: '/c', head: { title: 'C', description: 'C.' }, render: () => <p>c</p> }),
    ];
    const app = createApp({ origin, pages, styles: [globalCss`body { margin: 0 }`] });
    const home = await styleOf(app, '/');
    expect(home.startsWith('body { margin: 0 }')).toBe(true);
    expect(home).toContain(card.text);
    expect(home).toContain(badge.text);
    expect(home).not.toContain(unused.text);
    const b = await styleOf(app, '/b');
    expect(b).toContain(badge.text);
    expect(b).not.toContain(card.text);
    expect(await styleOf(app, '/c')).toBe('body { margin: 0 }');
  });

  it('renders class lists and works in the html template', async () => {
    expect((<p class={[card, 'x', null]}>y</p>).toString()).toContain(`class="${card.className} x"`);
    expect(html`<p class="${badge}">y</p>`.value).toBe(`<p class="${badge.className}">y</p>`);
  });

  it('refuses interpolated values that could change the CSS structure', () => {
    const color = 'red';
    expect(css`color: ${color};`.text).toContain('color: red;');
    // Typed as string, as a value read at run time is: the type cannot see it.
    const evil: string = 'red; } body { display: none';
    expect(() => css`color: ${evil};`).toThrow(/change the CSS structure/);
    const closing: string = '</style><script>';
    expect(() => css`content: "${closing}";`).toThrow();
    const quoted: string = "[name='email']";
    expect(() => css`${quoted} { color: red }`).toThrow(/a quote, a backslash or url\(/);
    const address: string = 'URL(https://evil.example)';
    expect(() => globalCss`body { background: ${address} }`).toThrow(/a quote, a backslash or url\(/);
  });

  it('refuses at type-check time a value the code spells out', () => {
    const quoted = "[name='email']";
    // @ts-expect-error: a quote in an interpolated value
    expect(() => css`${quoted} { color: red }`).toThrow();
    // @ts-expect-error: url( in an interpolated value
    expect(() => globalCss`body { background: ${'url(/a.png)'} }`).toThrow();
    // @ts-expect-error: a backslash in an interpolated value
    expect(() => css`content: ${'\\'};`).toThrow();
    // @ts-expect-error: a semicolon in an interpolated value
    expect(() => css`color: ${'red; x: y'};`).toThrow();
    // Not a string, a number or a sheet.
    // @ts-expect-error: a boolean is not a css value
    expect(() => css`color: ${true};`).toThrow(/not boolean/);
    // The unquoted attribute selector, and quotes written in the template itself.
    const name = 'email';
    expect(css`${`[name=${name}]`} { color: red } [name='${name}'] { color: blue }`.text).toContain(`[name=email] { color: red } [name='email'] { color: blue }`);
  });

  it('cannot close its own <style> element', () => {
    const sneaky = css`content: "</style>";`;
    expect(sneaky.text).not.toMatch(/<\/style/i);
  });

  it('minifies without touching text inside a line', () => {
    expect(minifyCss('/* x */\n  a { content: "a;  b" }\n\n  b { }')).toBe('a { content: "a;  b" } b { }');
    // An unclosed comment runs to the end, and costs one pass however long it is.
    expect(minifyCss('a { }\n/* never closed')).toBe('a { }');
    const started = performance.now();
    minifyCss('/*' + 'a/*'.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(100);
  });
});
