export const RULESET_VERSION = '2026.12-draft';

export type Severity = 'error' | 'warning';
export type Category = 'seo' | 'aeo' | 'geo' | 'accessibility' | 'agents';
/** Why the rule exists. See RULES.md for how evidence sets the default severity. */
export type Evidence = 'standard' | 'platform' | 'pexis' | 'emerging';

export interface Issue {
  message: string;
  /** A short description of the element, for example input[name="email"]. */
  element?: string;
}

interface RuleBase {
  id: string;
  category: Category;
  evidence: Evidence;
  severity: Severity;
  summary: string;
}

export interface FetchedText {
  status: number;
  type: string;
  text: string;
}

export interface PageContext {
  url: URL;
  document: Document;
  /**
   * The page's linked Markdown version: undefined when it was not fetched
   * (for example in a browser toolbar), null when the page links none.
   */
  markdown?: FetchedText | null;
}

export interface SiteContext {
  origin: string;
  /** Absolute URLs of the pages that were checked. */
  pages: string[];
  robotsTxt: string | null;
  sitemapXml: string | null;
}

export interface PageRule extends RuleBase {
  scope: 'page';
  check(ctx: PageContext): Issue[];
}

export interface SiteRule extends RuleBase {
  scope: 'site';
  check(ctx: SiteContext): Issue[];
}

export type Rule = PageRule | SiteRule;

export interface Finding extends Issue {
  rule: string;
  category: Category;
  evidence: Evidence;
  severity: Severity;
  /** The page path, or null for site-wide findings. */
  path: string | null;
}

/** Per-project severity overrides. "off" disables a rule. */
export type Overrides = Record<string, Severity | 'off'>;
