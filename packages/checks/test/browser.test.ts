// The browser checks' thresholds and overrides. The measuring itself runs in
// real browsers: browser-tests/vitals.e2e.ts.
import { describe, expect, it } from 'vitest';
import { checkInBrowser, findingsFor, type BrowserPage, type Measurement } from '../src/browser.js';

const good: Measurement = { lcp: 800, cls: 0.02, blockingTime: 40, textChecked: 12, contrast: [] };

describe('browser checks', () => {
  it('passes a page within the Core Web Vitals thresholds', () => {
    expect(findingsFor('/', good)).toEqual([]);
  });

  it('warns past each threshold', () => {
    const findings = findingsFor('/', { ...good, lcp: 3100, cls: 0.25, blockingTime: 450, contrast: [{ element: 'p', ratio: 2.1, needed: 4.5, text: 'Faint' }] });
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([
      ['performance/lcp', 'warning'],
      ['performance/cls', 'warning'],
      ['performance/blocking-time', 'warning'],
      ['accessibility/contrast', 'warning'],
    ]);
    expect(findings[0]!.message).toContain('3.1 s');
    expect(findings[3]).toMatchObject({ element: 'p', path: '/', message: '"Faint" has a contrast of 2.1:1; it needs 4.5:1.' });
  });

  it('skips what the engine does not report', () => {
    expect(findingsFor('/', { textChecked: 0, contrast: [] })).toEqual([]);
  });

  it('applies overrides', () => {
    const m: Measurement = { ...good, cls: 0.5, contrast: [{ element: 'p', ratio: 2, needed: 4.5, text: 'Faint' }] };
    const findings = findingsFor('/', m, { 'accessibility/contrast': 'error', 'performance/cls': 'off' });
    expect(findings.map((f) => [f.rule, f.severity])).toEqual([['accessibility/contrast', 'error']]);
  });

  it('warns when the page is wider than a phone, naming the element past the edge', () => {
    const findings = findingsFor('/deals', { ...good, overflow: { viewport: 375, width: 612, farthest: { element: 'div.cards', past: 237 } } });
    expect(findings).toEqual([
      {
        rule: 'accessibility/reflow',
        category: 'accessibility',
        evidence: 'standard',
        severity: 'warning',
        path: '/deals',
        element: 'div.cards',
        message: 'The page is 612px wide on a screen 375px wide, so it scrolls sideways. div.cards reaches 237px past its edge. Let it wrap or shrink, or put content that must stay wide, such as a table, in a box with overflow-x: auto.',
      },
    ]);
    expect(findingsFor('/', { ...good, overflow: { viewport: 375, width: 375 } })).toEqual([]);
    expect(findingsFor('/', { ...good, overflow: { viewport: 375, width: 400 } }, { 'accessibility/reflow': 'off' })).toEqual([]);
  });

  it('loads each path in the phone page too, when one is given', async () => {
    const visited: string[] = [];
    const fake = (name: string, result: unknown): BrowserPage => ({
      async goto(url) {
        visited.push(`${name} ${url}`);
      },
      async evaluate() {
        return result as never;
      },
    });
    const findings = await checkInBrowser({ page: fake('desktop', good), phone: fake('phone', { viewport: 375, width: 500 }), baseUrl: 'http://127.0.0.1:4100', paths: ['/'] });
    expect(visited).toEqual(['desktop http://127.0.0.1:4100/', 'phone http://127.0.0.1:4100/']);
    expect(findings.map((f) => f.rule)).toEqual(['accessibility/reflow']);
    // Turned off, the phone page is not even loaded.
    visited.length = 0;
    await checkInBrowser({ page: fake('desktop', good), phone: fake('phone', {}), baseUrl: 'http://127.0.0.1:4100', paths: ['/'], overrides: { 'accessibility/reflow': 'off' } });
    expect(visited).toEqual(['desktop http://127.0.0.1:4100/']);
  });

  it('loads each path from the base URL', async () => {
    const visited: string[] = [];
    const page: BrowserPage = {
      async goto(url) {
        visited.push(url);
      },
      async evaluate() {
        return good as never;
      },
    };
    expect(await checkInBrowser({ page, baseUrl: 'http://127.0.0.1:4100', paths: ['/', '/menu'] })).toEqual([]);
    expect(visited).toEqual(['http://127.0.0.1:4100/', 'http://127.0.0.1:4100/menu']);
  });
});
