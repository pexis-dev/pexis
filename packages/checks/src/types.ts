/**
 * The version of the published ruleset these checks enforce, as named at the
 * top of RULES.md. Reports carry it so results can be compared across tools.
 */
export const RULESET_VERSION = '2026.12-draft';

/** How serious a finding is. Errors make `pexis check` exit with code 1; warnings are reported only. */
export type Severity = 'error' | 'warning';
/**
 * The area a rule belongs to: search engines (`seo`), answer engines (`aeo`),
 * generative engines and AI crawlers (`geo`), `accessibility`, AI `agents`
 * and `performance`.
 */
export type Category = 'seo' | 'aeo' | 'geo' | 'accessibility' | 'agents' | 'performance';
/** Why the rule exists. See RULES.md for how evidence sets the default severity. */
export type Evidence = 'standard' | 'platform' | 'pexis' | 'emerging';

/** One problem a rule found, before the engine adds the rule's details to make a `Finding`. */
export interface Issue {
  /** What is wrong and how to fix it, in a sentence or two of plain text. */
  message: string;
  /** A short description of the element, for example input[name="email"]. */
  element?: string;
}

interface RuleBase {
  /** The rule's name, `category/name`, as used in reports and overrides. */
  id: string;
  /** The area the rule belongs to. */
  category: Category;
  /** Why the rule exists, which sets how severe it may be. */
  evidence: Evidence;
  /** The severity a finding gets unless the project overrides it. */
  severity: Severity;
  /** What a passing page or site does, in one sentence. */
  summary: string;
  /**
   * Whether the rule also runs on pages kept out of search (`index: false`),
   * such as account pages. Default: false for `seo`, `aeo` and `geo` rules,
   * which are about being found, and true for the others.
   *
   * @experimental
   */
  privatePages?: boolean;
}

/** A file fetched while checking, such as a page's Markdown version. */
export interface FetchedText {
  /** The HTTP status code. */
  status: number;
  /** The Content-Type header, or an empty string when there was none. */
  type: string;
  /** The response body. */
  text: string;
}

/** What a page rule is given: one page, parsed, and what was fetched alongside it. */
export interface PageContext {
  /** The page's address. Findings are reported under its path and query. */
  url: URL;
  /** The parsed page. Scripts have not run, as a crawler sees it. */
  document: Document;
  /**
   * The page's linked Markdown version: undefined when it was not fetched
   * (for example in a browser toolbar), null when the page links none.
   */
  markdown?: FetchedText | null;
  /**
   * Sizes of the page's scripts and stylesheets, inline and same-origin
   * external, as the runner measured them. Undefined when not measured.
   */
  resources?: Resource[];
  /**
   * The site's own tool descriptors from /pexis/actions.json, keyed by name.
   * Undefined when not fetched; null when the site publishes none.
   */
  serverTools?: Record<string, unknown> | null;
}

/** One script or stylesheet a page loads, measured for the size budgets. */
export interface Resource {
  /** Whether it is JavaScript or CSS. */
  kind: 'script' | 'style';
  /** Absolute URL, or null for inline. */
  url: string | null;
  /** Its size in bytes before compression. */
  bytes: number;
  /** The file's text, for rules that read code. */
  text?: string;
}

/** What a site rule is given: the files that describe the whole site. */
export interface SiteContext {
  /** The site's public origin, without a trailing slash, for example `https://example.com`. */
  origin: string;
  /** Absolute URLs of the pages that were checked. */
  pages: string[];
  /** The text of /robots.txt, or null when it did not answer with status 200. */
  robotsTxt: string | null;
  /** The sitemap named in robots.txt, or else /sitemap.xml; null when it is missing or has no `<urlset>`. */
  sitemapXml: string | null;
  /** Whether the app's pages load data (a page has `load()`) and at least one page was read. */
  loadsData?: boolean;
  /** Whether any page read marks content as untrusted (`<Untrusted>`, `px-trust="untrusted"`). */
  marksUntrusted?: boolean;
}

/**
 * A rule that checks one page at a time. Plugins and apps can add their own
 * through `SiteCheckOptions.rules`.
 *
 * @category plugins
 */
export interface PageRule extends RuleBase {
  /** Always "page". */
  scope: 'page';
  /** Looks at one page and returns what is wrong with it, or an empty array when it passes. */
  check(ctx: PageContext): Issue[];
}

/**
 * A rule that checks the site as a whole, such as its robots.txt and sitemap.
 *
 * @category plugins
 */
export interface SiteRule extends RuleBase {
  /** Always "site". */
  scope: 'site';
  /** Looks at the site's files and returns what is wrong, or an empty array when it passes. */
  check(ctx: SiteContext): Issue[];
}

/**
 * Any check rule, for a page or for the whole site.
 *
 * @category plugins
 */
export type Rule = PageRule | SiteRule;

/** One problem found by a check, with the rule that found it and where. */
export interface Finding extends Issue {
  /** The id of the rule that found it, such as `seo/title`. */
  rule: string;
  /** The area the rule belongs to. */
  category: Category;
  /** Why the rule exists. */
  evidence: Evidence;
  /** How serious it is, after the project's overrides. */
  severity: Severity;
  /** The page path, or null for site-wide findings. */
  path: string | null;
}

/** Per-project severity overrides. "off" disables a rule. */
export type Overrides = Record<string, Severity | 'off'>;
