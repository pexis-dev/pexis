// The Pexis dev toolbar, a browser module. It fetches the HTML the server sent
// for the current page, parses it with scripts off (as a crawler sees it), runs
// the same page checks as the build, and shows the results in a small panel.
// Everything it shows is built with DOM APIs and textContent, never innerHTML.

import type { FetchedText, Finding } from '@pexis/checks';
import { checkPage } from '@pexis/checks/engine';
import { readTools, type ToolDescriptor } from '@pexis/client';

export interface ToolbarData {
  findings: Finding[];
  tools: ToolDescriptor[];
  markdownHref: string | null;
  adminHref: string | null;
  /** What @pexis/models reported for this page's request, from its Server-Timing entry. */
  ai: string | null;
  error?: string;
}

/** The pexis-ai Server-Timing entry of the page as loaded, so the toolbar never makes model calls itself. */
function aiUse(): string | null {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  return nav?.serverTiming?.find((entry) => entry.name === 'pexis-ai')?.description ?? null;
}

async function fetchText(url: URL, accept: string): Promise<FetchedText> {
  const res = await fetch(url, { headers: { accept, 'x-pexis-devtools': 'off' }, credentials: 'same-origin' });
  return { status: res.status, type: res.headers.get('content-type') ?? '', text: await res.text() };
}

export async function collect(location: URL, adminHref: string | null): Promise<ToolbarData> {
  try {
    const page = await fetchText(location, 'text/html');
    // Chrome checks <style> elements in a DOMParser document against the live
    // page's Content Security Policy. This copy carries a different nonce, so
    // each would be reported as a violation. The page checks do not read
    // style content, so drop the blocks before parsing.
    const doc = new DOMParser().parseFromString(page.text.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ''), 'text/html');
    const alternate = Array.from(doc.querySelectorAll('link[rel~="alternate" i]')).find((l) =>
      (l.getAttribute('type') ?? '').toLowerCase().startsWith('text/markdown'),
    );
    const href = alternate?.getAttribute('href') ?? null;
    let markdown: FetchedText | null = null;
    let markdownHref: string | null = null;
    if (href && URL.canParse(href, location)) {
      const mdUrl = new URL(href, location);
      markdownHref = mdUrl.href;
      if (mdUrl.origin === location.origin) markdown = await fetchText(mdUrl, 'text/markdown');
    }
    const warn = console.warn;
    console.warn = () => {}; // readTools warns about invalid forms; the checks already report them.
    let tools: ToolDescriptor[];
    try {
      tools = readTools(doc);
    } finally {
      console.warn = warn;
    }
    return { findings: checkPage({ url: location, document: doc, markdown }), tools, markdownHref, adminHref, ai: aiUse() };
  } catch (error) {
    return { findings: [], tools: [], markdownHref: null, adminHref, ai: aiUse(), error: (error as Error).message };
  }
}

const CSS = `
  :host { all: initial; position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; font: 14px/1.45 system-ui, sans-serif; color: #1b3a5c; }
  button.toggle { font: inherit; font-weight: 600; border: 0; border-radius: 999px; padding: 8px 14px; background: #12283f; color: #f6f3ec; cursor: pointer; box-shadow: 0 2px 10px rgba(0,0,0,.25); }
  button.toggle .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; margin-right: 6px; vertical-align: 1px; }
  * { box-sizing: border-box; }
  .panel { position: absolute; right: 0; bottom: 48px; width: min(440px, calc(100vw - 48px)); max-height: min(70vh, 640px); overflow: auto; background: #fff; border: 1px solid #e4ded1; border-radius: 12px; padding: 14px 16px; box-shadow: 0 8px 30px rgba(0,0,0,.2); }
  .panel[hidden] { display: none; }
  h2 { font-size: 15px; margin: 12px 0 6px; }
  h2:first-child { margin-top: 0; }
  ul { margin: 0; padding: 0; list-style: none; }
  li { padding: 6px 0; border-top: 1px solid #f0ebe0; }
  .sev { font-weight: 700; margin-right: 6px; }
  .error { color: #a3261b; }
  .warning { color: #7a4d00; }
  .ok { color: #1d6b3a; font-weight: 700; }
  code { font-size: 12px; background: #f1ede4; padding: 0 4px; border-radius: 4px; }
  .el { display: block; margin-top: 2px; }
  .note { color: #5b6472; font-size: 12px; }
  a { color: #1b3a5c; }
  .links { display: flex; gap: 14px; margin-top: 12px; }
  :focus-visible { outline: 3px solid #c4572e; outline-offset: 2px; }
`;

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  props: { className?: string; text?: string } = {},
  ...children: (Node | null)[]
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (props.className) node.className = props.className;
  if (props.text !== undefined) node.textContent = props.text;
  for (const child of children) if (child) node.append(child);
  return node;
}

function count(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/** Renders the toolbar into a shadow root on `host`, so page styles cannot affect it. */
export function render(host: HTMLElement, data: ToolbarData): ShadowRoot {
  const doc = host.ownerDocument;
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  root.replaceChildren();

  const errors = data.findings.filter((f) => f.severity === 'error').length;
  const warnings = data.findings.length - errors;

  const style = el(doc, 'style', { text: CSS });
  // Under the Content Security Policy, an inserted <style> needs the page's nonce.
  const nonce = doc.querySelector<HTMLElement>('script[nonce], style[nonce]');
  const value = nonce?.nonce || nonce?.getAttribute('nonce');
  if (value) style.nonce = value;
  const toggle = el(doc, 'button', { className: 'toggle' });
  toggle.type = 'button';
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', 'pexis-panel');
  const dot = el(doc, 'span', { className: 'dot' });
  dot.setAttribute('aria-hidden', 'true');
  dot.style.background = data.error ? '#7a7a7a' : errors > 0 ? '#e0533f' : warnings > 0 ? '#e0a53f' : '#3fae6a';
  toggle.append(dot, doc.createTextNode(data.error ? 'Pexis: checks failed to run' : `Pexis: ${count(errors, 'error')}, ${count(warnings, 'warning')}`));

  const panel = el(doc, 'section', { className: 'panel' });
  panel.id = 'pexis-panel';
  panel.setAttribute('aria-label', 'Pexis dev toolbar');
  panel.hidden = true;

  panel.append(el(doc, 'h2', { text: 'Checks for this page' }));
  if (data.error) {
    panel.append(el(doc, 'p', { className: 'error', text: `The checks could not run: ${data.error}` }));
  } else if (data.findings.length === 0) {
    panel.append(el(doc, 'p', { className: 'ok', text: 'No problems found.' }));
  } else {
    const list = el(doc, 'ul');
    const sorted = [...data.findings].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    for (const f of sorted) {
      list.append(
        el(
          doc,
          'li',
          {},
          el(doc, 'span', { className: `sev ${f.severity}`, text: f.severity === 'error' ? 'Error' : 'Warning' }),
          el(doc, 'code', { text: f.rule }),
          doc.createTextNode(` ${f.message}`),
          f.element ? el(doc, 'code', { className: 'el', text: f.element }) : null,
        ),
      );
    }
    panel.append(list);
  }
  panel.append(
    el(doc, 'p', {
      className: 'note',
      text: 'Checked against the HTML your server sends, with scripts off, the way most crawlers see it. Site-wide checks (robots.txt, sitemap) run in npm run check and in the admin.',
    }),
  );

  panel.append(el(doc, 'h2', { text: 'Agent actions on this page' }));
  if (data.tools.length === 0) {
    panel.append(el(doc, 'p', { text: 'None declared.' }));
  } else {
    const list = el(doc, 'ul');
    for (const t of data.tools) {
      list.append(
        el(
          doc,
          'li',
          {},
          el(doc, 'code', { text: t.name }),
          doc.createTextNode(` ${t.title}: risk ${t.risk}${t.confirm ? ', needs approval' : ''}, ${count(Object.keys(t.inputSchema.properties).length, 'input')}`),
        ),
      );
    }
    panel.append(list);
  }

  if (data.ai) {
    panel.append(el(doc, 'h2', { text: 'AI on this page' }), el(doc, 'p', { text: `${data.ai}.` }));
  }

  const links = el(doc, 'p', { className: 'links' });
  if (data.markdownHref) {
    const a = el(doc, 'a', { text: 'Markdown version' });
    a.href = data.markdownHref;
    links.append(a);
  }
  if (data.adminHref) {
    const a = el(doc, 'a', { text: 'Open the admin' });
    a.href = data.adminHref;
    links.append(a);
  }
  if (links.childElementCount > 0) panel.append(links);

  const setOpen = (open: boolean): void => {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  };
  toggle.addEventListener('click', () => setOpen(panel.hidden !== false));
  root.addEventListener('keydown', (event) => {
    if ((event as KeyboardEvent).key === 'Escape' && !panel.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });

  root.append(style, panel, toggle);
  return root;
}

export async function start(script: HTMLScriptElement | null): Promise<void> {
  if (document.querySelector('pexis-devtools')) return;
  const host = document.createElement('pexis-devtools');
  document.body.append(host);
  const adminHref = script?.dataset.admin ?? null;
  render(host, await collect(new URL(location.href), adminHref));
}
