import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, markdownPath, pagePathForMarkdown, parseHtml } from '../src/markdown.js';

const url = 'https://example.com/menu';
const md = (body: string, head = '') => htmlToMarkdown(`<!doctype html><html><head>${head}</head><body>${body}</body></html>`, { url });
const bodyOf = (out: string) => out.split('---\n\n')[1]!.trim();

describe('htmlToMarkdown', () => {
  it('writes front matter from the head', () => {
    const out = md('<p>Hi</p>', '<title>Menu &amp; prices</title><meta name="description" content="What we serve."><link rel="canonical" href="/menu">');
    expect(out.startsWith('---\ntitle: "Menu & prices"\ndescription: "What we serve."\nurl: "https://example.com/menu"\n---\n\n')).toBe(true);
  });

  it('uses <main> when present and drops scripts, styles and navigation outside it', () => {
    const out = md('<nav><a href="/">Home</a></nav><main><h1>Menu</h1><p>Soup</p></main><script>evil()</script><style>p{}</style>');
    expect(bodyOf(out)).toBe('# Menu\n\nSoup');
  });

  it('converts headings, emphasis, code, links and images, resolving URLs', () => {
    const out = md('<h2>Starters <em>today</em></h2><p><strong>Soup</strong> with <code>a`b</code>, see <a href="/wine">wines</a>.</p><p><img src="/soup.jpg" alt="Bowl of soup"><img src="/x.png" alt=""></p>');
    expect(bodyOf(out)).toBe(
      '## Starters *today*\n\n**Soup** with ``a`b``, see [wines](https://example.com/wine).\n\n![Bowl of soup](https://example.com/soup.jpg)',
    );
  });

  it('drops unsafe link targets but keeps the text', () => {
    expect(bodyOf(md('<p><a href="javascript:alert(1)">Click</a></p>'))).toBe('Click');
  });

  it('escapes text that would otherwise be read as Markdown or HTML', () => {
    expect(bodyOf(md('<p>1. Not a list *really* &lt;script&gt;</p>'))).toBe('\\1. Not a list \\*really\\* \\<script\\>');
  });

  it('renders nested lists, quotes, code blocks and tables', () => {
    const out = md(
      '<ul><li>Soup<ul><li>Leek</li></ul></li><li>Bread</li></ul>' +
        '<ol start="3"><li>Third</li></ol>' +
        '<blockquote><p>Best in town</p></blockquote>' +
        '<pre><code class="language-js">let x = 1;\n</code></pre>' +
        '<table><tr><th>Dish</th><th>Price</th></tr><tr><td>Soup</td><td>£6</td></tr></table>',
    );
    expect(bodyOf(out)).toBe(
      [
        '- Soup\n  - Leek\n- Bread',
        '3. Third',
        '> Best in town',
        '```js\nlet x = 1;\n```',
        '| Dish | Price |\n| --- | --- |\n| Soup | £6 |',
      ].join('\n\n'),
    );
  });

  it('describes a Pexis action instead of listing its inputs', () => {
    const out = md(
      '<form method="post" action="/actions/book" aria-label="Book a table" px-action="book" px-description="Reserve a table." px-risk="write" px-confirm><label for="n">Name</label><input id="n" name="name"><button>Book</button></form>' +
        '<form action="/search"><input name="q"></form>',
    );
    expect(bodyOf(out)).toBe(
      '**Action: Book a table** (`book`, risk: write, needs the user’s approval)\n\nReserve a table.\n\nEndpoint: `POST https://example.com/actions/book`, with `Accept: application/json`. Input schema: `https://example.com/pexis/actions.json`.',
    );
  });

  it('survives malformed HTML', () => {
    expect(() => parseHtml('<p>open <b>bold <i>both</p> < stray <div')).not.toThrow();
    expect(bodyOf(md('<p>one<p>two'))).toBe('one\n\ntwo');
  });
});

describe('Markdown paths', () => {
  it('map pages to .md paths and back', () => {
    for (const [page, mdPath] of [
      ['/', '/index.md'],
      ['/menu', '/menu.md'],
      ['/docs/', '/docs/index.md'],
    ] as const) {
      expect(markdownPath(page)).toBe(mdPath);
      expect(pagePathForMarkdown(mdPath)).toBe(page);
    }
    expect(pagePathForMarkdown('/menu')).toBeNull();
  });
});
