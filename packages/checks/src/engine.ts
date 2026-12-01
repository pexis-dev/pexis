import { rules as defaultRules } from './rules.js';
import type { Finding, Overrides, PageContext, Rule, SiteContext } from './types.js';

function resolve(rule: Rule, overrides: Overrides): Rule['severity'] | 'off' {
  return overrides[rule.id] ?? rule.severity;
}

function toFindings(rule: Rule, severity: Rule['severity'], path: string | null, issues: ReturnType<Rule['check']>): Finding[] {
  return issues.map((issue) => ({
    ...issue,
    rule: rule.id,
    category: rule.category,
    evidence: rule.evidence,
    severity,
    path,
  }));
}

/** Runs the page rules on one parsed document. Works in a browser or in Node. */
export function checkPage(ctx: PageContext, options: { overrides?: Overrides; rules?: readonly Rule[] } = {}): Finding[] {
  const overrides = options.overrides ?? {};
  const findings: Finding[] = [];
  for (const rule of options.rules ?? defaultRules) {
    if (rule.scope !== 'page') continue;
    const severity = resolve(rule, overrides);
    if (severity === 'off') continue;
    findings.push(...toFindings(rule, severity, ctx.url.pathname + ctx.url.search, rule.check(ctx)));
  }
  return findings;
}

export function checkSiteFiles(ctx: SiteContext, options: { overrides?: Overrides; rules?: readonly Rule[] } = {}): Finding[] {
  const overrides = options.overrides ?? {};
  const findings: Finding[] = [];
  for (const rule of options.rules ?? defaultRules) {
    if (rule.scope !== 'site') continue;
    const severity = resolve(rule, overrides);
    if (severity === 'off') continue;
    findings.push(...toFindings(rule, severity, null, rule.check(ctx)));
  }
  return findings;
}
