import type { Report } from './runner.js';
import type { Finding } from './types.js';

function line(f: Finding): string {
  const severity = f.severity === 'error' ? 'error  ' : 'warning';
  const where = f.element ? ` (${f.element})` : '';
  return `  ${severity}  ${f.rule.padEnd(30)} ${f.message}${where}`;
}

/**
 * Plain-text report, grouped by page, errors first.
 *
 * Pages with no findings are listed as "ok", and the last line counts the
 * errors and warnings. This is what `pexis check` prints.
 *
 * @param report The result of `checkSite`.
 * @returns The report as lines of text.
 */
export function formatReport(report: Report): string {
  const out: string[] = [`Pexis checks, ruleset ${report.ruleset}, ${report.origin}`, ''];
  const groups = new Map<string, Finding[]>();
  for (const f of report.findings) {
    const key = f.path ?? 'Site';
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  for (const page of report.pages) {
    const path = new URL(page).pathname;
    if (!groups.has(path)) out.push(`${path}  ok`);
  }
  for (const [where, findings] of groups) {
    out.push(where);
    findings.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'error' ? -1 : 1));
    out.push(...findings.map(line));
  }
  out.push('');
  out.push(`${report.errors} ${report.errors === 1 ? 'error' : 'errors'}, ${report.warnings} ${report.warnings === 1 ? 'warning' : 'warnings'}`);
  return out.join('\n');
}
