import { describe, expect, it } from 'vitest';
import { html, raw, renderToString, type Markup } from '../src/html.js';
import { createApp } from '../src/app.js';
import { definePage } from '../src/page.js';

const text = async (markup: Markup) => renderToString(markup);

describe('JSX runtime', () => {
  it('renders elements, attributes and fragments to HTML', async () => {
    expect(
      await text(
        <>
          <p class="lead" id="intro">
            Hello <strong>world</strong>
          </p>
          <img src="/a.png" alt="A" />
          <input type="checkbox" name="ok" checked required={false} />
        </>,
      ),
    ).toBe('<p class="lead" id="intro">Hello <strong>world</strong></p><img src="/a.png" alt="A"><input type="checkbox" name="ok" checked>');
  });

  it('escapes text and attribute values', async () => {
    const evil = '"><script>alert(1)</script>';
    expect(await text(<a href={evil} title={evil}>{evil}</a>)).toBe(
      '<a href="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;" title="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;</a>',
    );
  });

  it('renders arrays, numbers and skips null, undefined and booleans', async () => {
    const items = ['a', 'b'];
    expect(await text(<ul>{items.map((i) => <li>{i}</li>)}{0}{null}{undefined}{false}{true}</ul>)).toBe('<ul><li>a</li><li>b</li>0</ul>');
  });

  it('calls components with props and children', async () => {
    const Card = ({ title, children }: { title: string; children?: Markup }) => (
      <section>
        <h2>{title}</h2>
        {children}
      </section>
    );
    expect(await text(<Card title="Hi"><p>Body</p></Card>)).toBe('<section><h2>Hi</h2><p>Body</p></section>');
  });

  it('waits for async components', async () => {
    const Slow = async ({ name }: { name: string }) => {
      await new Promise((r) => setTimeout(r, 5));
      return <em>{name}</em>;
    };
    const tree = (
      <div>
        before <Slow name="one" /> middle <Slow name="two" />
      </div>
    );
    expect(tree).toBeInstanceOf(Promise);
    expect(await text(tree)).toBe('<div>before <em>one</em> middle <em>two</em></div>');
  });

  it('mixes with the html template both ways', async () => {
    const fromTemplate = html`<b>${'<x>'}</b>`;
    expect(await text(<p>{fromTemplate}</p>)).toBe('<p><b>&lt;x&gt;</b></p>');
    expect(html`<div>${<span>ok</span>}</div>`.value).toBe('<div><span>ok</span></div>');
  });

  it('never treats parsed JSON as trusted HTML, even with the brand property', async () => {
    const spoof = JSON.parse('{" pexisSafeHtml": true, "value": "<script>alert(1)</script>"}');
    expect(() => <p>{spoof}</p>).toThrow(/cannot be rendered/);
    expect(() => html`<p>${spoof}</p>`).not.toThrow();
    expect(html`<p>${spoof}</p>`.value).not.toContain('<script>');
  });

  it('requires raw() for script and style content', async () => {
    expect(await text(<script type="module">{raw('if (a < b) go();')}</script>)).toBe('<script type="module">if (a < b) go();</script>');
    // @ts-expect-error: a plain string is not allowed in <script>
    expect(() => <script>{'alert(1)'}</script>).toThrow(/raw/);
  });

  it('rejects React habits with a helpful message', () => {
    const props = { onClick: () => {} } as Record<string, unknown>;
    expect(() => <button type="button" {...props}>x</button>).toThrow(/no event handler props/);
    const cls = { className: 'x' } as Record<string, unknown>;
    expect(() => <div {...cls} />).toThrow(/write "class"/);
  });

  it('rejects children on void elements and invalid attribute names', () => {
    const kids = { children: 'x' } as Record<string, unknown>;
    expect(() => <br {...kids} />).toThrow(/cannot have children/);
    const bad = { 'a b': '1' } as Record<string, unknown>;
    expect(() => <div {...bad} />).toThrow(/not a valid attribute name/);
  });

  it('types: img needs alt, px-risk is checked, unknown attributes are errors', () => {
    // @ts-expect-error: alt is required
    void (() => <img src="/a.png" />);
    // @ts-expect-error: not a valid risk
    void (() => <form px-action="x" px-risk="dangerous" />);
    // @ts-expect-error: typo in an attribute name
    void (() => <a hreff="/x">x</a>);
    // Custom elements accept anything.
    void (() => <my-widget size="3" />);
  });
});

describe('Untrusted', () => {
  it('marks user content with px-trust and keeps escaping it', async () => {
    const { Untrusted } = await import('../src/components.js');
    expect(await renderToString(<Untrusted as="li" class="r">{'<b>hi</b>'}</Untrusted>)).toBe('<li class="r" px-trust="untrusted">&lt;b&gt;hi&lt;/b&gt;</li>');
    expect(await renderToString(<Untrusted>x</Untrusted>)).toBe('<div px-trust="untrusted">x</div>');
  });
});

describe('render failures', () => {
  it('fail the page without leaving a promise to crash the process', async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', listener);
    const errors = console.error;
    console.error = () => {};
    try {
      const AsyncFail = (): Markup => new Promise((_, reject) => setTimeout(() => reject(new Error('async failure')), 5));
      const SyncFail = (): Markup => {
        throw new Error('sync failure');
      };
      const page = definePage({
        path: '/',
        head: { title: 'T', description: 'D.' },
        render: () => (
          <div>
            <AsyncFail />
            <SyncFail />
          </div>
        ),
      });
      const app = createApp({ origin: 'https://example.com', pages: [page] });
      expect((await app.fetch(new Request('https://example.com/'))).status).toBe(500);
      // Give the async component time to reject.
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      console.error = errors;
      process.off('unhandledRejection', listener);
    }
  });
});

describe('boolean attributes', () => {
  it('render ARIA and enumerated values as words, and true HTML booleans as presence', async () => {
    expect(await text(<div aria-hidden={true} aria-expanded={false} />)).toBe('<div aria-hidden="true" aria-expanded="false"></div>');
    expect(await text(<p draggable={false} spellcheck={true} translate={false} />)).toBe('<p draggable="false" spellcheck="true" translate="no"></p>');
    expect(await text(<input type="checkbox" checked={true} disabled={false} />)).toBe('<input type="checkbox" checked>');
  });
});

describe('iframe srcdoc', () => {
  it('takes only markup marked trusted, since the browser parses it as HTML', async () => {
    expect(await text(<iframe title="Preview" srcdoc={raw('<p class="x">Hi & bye</p>')} />)).toBe('<iframe title="Preview" srcdoc="&lt;p class=&quot;x&quot;&gt;Hi &amp; bye&lt;/p&gt;"></iframe>');
    expect(() => <iframe title="Preview" srcdoc={'<img src=x onerror=alert(1)>' as never} />).toThrow(/srcdoc is parsed as HTML, so pass raw/);
  });
});

// An app adds an element the runtime does not list, as the guide shows.
declare module '@pexis/core/jsx-runtime' {
  namespace JSX {
    interface IntrinsicElements {
      marker: { id: string; viewBox?: string; children?: unknown };
    }
  }
}

describe('inline SVG', () => {
  it('types and renders a chart drawn on the server', async () => {
    const points = [3, 7, 4];
    const chart = (
      <svg role="img" viewBox="0 0 100 40" width="100%" aria-labelledby="t">
        <title id="t">Rent by month</title>
        <desc>Rent rose in February.</desc>
        <g fill="none" stroke="currentColor" stroke-width={2}>
          <line x1={0} y1={39} x2={100} y2={39} />
          <rect x={0} y={0} width={10} height={10} rx={2} />
          <circle cx={5} cy={5} r={3} />
          <path d="M0 0L10 10" stroke-linecap="round" />
          <polyline points={points.map((p, i) => `${i * 10},${p}`).join(' ')} />
        </g>
        <text x={50} y={20} text-anchor="middle">
          Feb <tspan font-weight="bold">$1,900</tspan>
        </text>
      </svg>
    );
    expect(await text(chart)).toBe(
      '<svg role="img" viewBox="0 0 100 40" width="100%" aria-labelledby="t"><title id="t">Rent by month</title><desc>Rent rose in February.</desc><g fill="none" stroke="currentColor" stroke-width="2"><line x1="0" y1="39" x2="100" y2="39"></line><rect x="0" y="0" width="10" height="10" rx="2"></rect><circle cx="5" cy="5" r="3"></circle><path d="M0 0L10 10" stroke-linecap="round"></path><polyline points="0,3 10,7 20,4"></polyline></g><text x="50" y="20" text-anchor="middle">Feb <tspan font-weight="bold">$1,900</tspan></text></svg>',
    );
    // @ts-expect-error SVG attributes are checked like HTML ones: a typo is an error.
    void (<circle cxx={1} />);
    expect(await text(<marker id="m" viewBox="0 0 4 4" />)).toBe('<marker id="m" viewBox="0 0 4 4"></marker>');
  });

  it('still blocks javascript: URLs in SVG links', async () => {
    expect(await text(<use href="javascript:alert(1)" />)).toBe('<use href="about:blank#blocked"></use>');
  });
});

describe('renderToString', () => {
  // An async render that has nothing to show, such as a live region with no news.
  it('renders an async nothing as nothing', async () => {
    expect(await renderToString((async () => null)() as never)).toBe('');
    expect(await renderToString((async () => undefined)() as never)).toBe('');
    await expect(renderToString((async () => ({}))() as never)).rejects.toThrow('A render returned object, not markup');
  });
});
