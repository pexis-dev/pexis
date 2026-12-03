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

/**
 * Runs the page rules on one parsed document. Works in a browser or in Node.
 *
 * Rules that need what was not fetched, such as the Markdown version or
 * script sizes, skip themselves. The dev toolbar uses this on the live page.
 *
 * @category plugins
 * @param ctx The page and what was fetched alongside it.
 * @param options Severity overrides and which rules to run. Default: `{}`.
 * @returns The findings, each under the page's path and query.
 */
export function checkPage(
  ctx: PageContext,
  options: {
    /** Severities by rule id; "off" skips the rule. */
    overrides?: Overrides;
    /** The rules to run; only page rules are used. Default: the built-in `rules`. */
    rules?: readonly Rule[];
  } = {},
): Finding[] {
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

/**
 * Runs the site rules, such as those for robots.txt and the sitemap, once for
 * the whole site.
 *
 * @category plugins
 * @param ctx The site's origin, the pages checked, and its robots.txt and sitemap.
 * @param options Severity overrides and which rules to run. Default: `{}`.
 * @returns The findings, each with a null path.
 */
export function checkSiteFiles(
  ctx: SiteContext,
  options: {
    /** Severities by rule id; "off" skips the rule. */
    overrides?: Overrides;
    /** The rules to run; only site rules are used. Default: the built-in `rules`. */
    rules?: readonly Rule[];
  } = {},
): Finding[] {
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
