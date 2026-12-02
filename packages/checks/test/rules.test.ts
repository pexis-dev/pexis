// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { clean } from '../src/dom.js';
import { checkPage, checkSiteFiles } from '../src/engine.js';
import { rules } from '../src/rules.js';

function run(html: string, overrides = {}) {
  const document = new DOMParser().parseFromString(html, 'text/html');
  return checkPage({ url: new URL('https://example.com/'), document }, { overrides });
}

const ids = (findings: { rule: string }[]) => findings.map((f) => f.rule).sort();

const good = `<!doctype html><html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Aster restaurant</title>
<meta name="description" content="A small restaurant.">
<link rel="canonical" href="https://example.com/">
<link rel="alternate" type="text/markdown" href="/index.md">
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Restaurant","name":"Aster"}</script>
</head><body><main>
<h1>Aster</h1>
<p>${'A neighbourhood restaurant serving seasonal food, with a small terrace and a short wine list. '.repeat(3)}</p>
<h2>Book</h2>
<form method="post" action="/actions/book" px-action="book" px-description="Book a table.">
  <label for="n">Name</label><input id="n" name="name" required>
  <button type="submit">Book</button>
</form>
<img src="/a.jpg" alt="The dining room">
<a href="/menu">Menu</a>
</main></body></html>`;

describe('page rules', () => {
  it('pass a well-formed page', () => {
    expect(run(good)).toEqual([]);
  });

  it('flag a bare page with the standard and platform errors', () => {
    const findings = run('<html><body><p>Hi</p></body></html>');
    expect(ids(findings.filter((f) => f.severity === 'error'))).toEqual(
      ['accessibility/lang', 'seo/canonical', 'seo/meta-description', 'seo/title', 'seo/viewport'].sort(),
    );
  });

  it('flag unlabelled controls, missing alt text, nameless buttons and duplicate ids', () => {
    const findings = run(good.replace('<label for="n">Name</label>', '').replace(' alt="The dining room"', '').replace('<button type="submit">Book</button>', '<button type="submit"></button><span id="n"></span>'));
    expect(ids(findings)).toEqual(
      expect.arrayContaining(['accessibility/control-label', 'accessibility/img-alt', 'accessibility/button-name', 'accessibility/duplicate-id']),
    );
    expect(findings.find((f) => f.rule === 'accessibility/control-label')?.element).toBe('input#n');
  });

  it('check JSON-LD validity', () => {
    const broken = good.replace('"@type":"Restaurant",', '').replace('{"@context"', '{"@context":"https://example.org","x"');
    const findings = run(broken).filter((f) => f.rule === 'seo/structured-data');
    expect(findings.map((f) => f.message).join(' ')).toMatch(/schema\.org.*@type/s);
    const unparsable = run(good.replace('"name":"Aster"}', '"name":}')).filter((f) => f.rule === 'seo/structured-data');
    expect(unparsable[0]?.message).toMatch(/not valid JSON/);
  });

  it('flag skipped heading levels and javascript: links', () => {
    const findings = run(good.replace('<h2>Book</h2>', '<h4>Book</h4>').replace('href="/menu"', 'href="javascript:void(0)"'));
    expect(ids(findings)).toEqual(['seo/crawlable-links', 'seo/heading-order']);
  });

  it('report invalid actions as errors and undeclared forms as warnings, but never sign-in forms', () => {
    const findings = run(
      good.replace(' px-description="Book a table."', '') +
        '<form method="post" action="/subscribe"><label for="e">Email</label><input id="e" name="email"></form>' +
        '<form method="post" action="/login"><label for="p">Password</label><input id="p" type="password" name="password"></form>',
    );
    const action = findings.find((f) => f.rule === 'agents/action-valid');
    expect(action?.severity).toBe('error');
    expect(action?.message).toMatch(/px-description/);
    const undeclared = findings.filter((f) => f.rule === 'agents/undeclared-form');
    expect(undeclared).toHaveLength(1);
    expect(undeclared[0]?.severity).toBe('warning');
    expect(undeclared[0]?.element).toBe('form[action="/subscribe"]');
  });

  it('warn when the HTML has little text before JavaScript runs', () => {
    const findings = run(good.replace(/<p>.*?<\/p>/s, '<div id="app"></div><script>render()</script>'));
    expect(ids(findings)).toContain('geo/server-rendered-text');
  });

  it('compare the page with its Markdown version', () => {
    const document = new DOMParser().parseFromString(good, 'text/html');
    const url = new URL('https://example.com/');
    const parity = (text: string, status = 200, type = 'text/markdown; charset=utf-8') =>
      checkPage({ url, document, markdown: { status, type, text } }).filter((f) => f.rule === 'geo/markdown-parity');

    const full = clean(document.querySelector('main')!.textContent);
    expect(parity(full)).toEqual([]);
    expect(parity('# Aster\n\nNothing else.')[0]?.message).toMatch(/missing \d+% of the page's words/);
    expect(parity('', 404, 'text/plain')[0]?.message).toMatch(/answered 404/);
    // Not fetched (for example in a browser toolbar): no finding either way.
    expect(checkPage({ url, document }).some((f) => f.rule === 'geo/markdown-parity')).toBe(false);
  });

  it('let a project change or turn off any rule', () => {
    const findings = run('<html><body></body></html>', { 'seo/canonical': 'warning', 'seo/title': 'off' });
    expect(findings.find((f) => f.rule === 'seo/canonical')?.severity).toBe('warning');
    expect(findings.some((f) => f.rule === 'seo/title')).toBe(false);
  });

  it('never make an emerging practice an error by default', () => {
    for (const rule of rules) {
      if (rule.evidence === 'emerging') expect(rule.severity, rule.id).toBe('warning');
    }
  });
});

describe('site rules', () => {
  const pages = ['https://example.com/', 'https://example.com/menu'];
  const sitemap = '<urlset><url><loc>https://example.com/</loc></url></urlset>';

  it('require a sitemap and warn about a missing robots.txt', () => {
    const findings = checkSiteFiles({ origin: 'https://example.com', pages, robotsTxt: null, sitemapXml: null });
    expect(ids(findings)).toEqual(['site/robots-txt', 'site/sitemap']);
    expect(findings.find((f) => f.rule === 'site/sitemap')?.severity).toBe('error');
  });

  it('warn about pages missing from the sitemap and about silent AI preferences', () => {
    const findings = checkSiteFiles({ origin: 'https://example.com', pages, robotsTxt: 'User-agent: *\nAllow: /\n', sitemapXml: sitemap });
    expect(ids(findings)).toEqual(['geo/ai-preferences', 'site/sitemap-coverage']);
    expect(findings.find((f) => f.rule === 'site/sitemap-coverage')?.message).toContain('/menu');
  });

  it('accept a Content-Signal line or a named AI crawler as an AI preference', () => {
    for (const robotsTxt of ['User-agent: *\nContent-Signal: ai-train=no\n', 'User-agent: GPTBot\nDisallow: /\n']) {
      const findings = checkSiteFiles({ origin: 'https://example.com', pages: [pages[0]!], robotsTxt, sitemapXml: sitemap });
      expect(findings).toEqual([]);
    }
  });
});
