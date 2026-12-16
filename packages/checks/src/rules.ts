import { formToTool } from '@pexis/client';
import { accessibleName, clean, describeElement, isAbsoluteUrl, readableText } from './dom.js';
import type { Issue, PageRule, Rule, SiteRule } from './types.js';

const page = (rule: Omit<PageRule, 'scope'>): PageRule => ({ ...rule, scope: 'page' });
const site = (rule: Omit<SiteRule, 'scope'>): SiteRule => ({ ...rule, scope: 'site' });

function all(doc: Document, selector: string): Element[] {
  return Array.from(doc.querySelectorAll(selector));
}

function meta(doc: Document, name: string): string | null {
  const el = all(doc, 'meta[name]').find((m) => m.getAttribute('name')?.toLowerCase() === name);
  return el ? el.getAttribute('content') : null;
}

const ACTION_FORMS = 'form[px-action], form[data-px-action]';

// --- Search (SEO) ------------------------------------------------------------

const title = page({
  id: 'seo/title',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'standard',
  severity: 'error',
  summary: 'The page has a non-empty <title>.',
  check: ({ document }) =>
    clean(document.querySelector('title')?.textContent) ? [] : [{ message: 'The page has no title. Add a <title> that names the page.' }],
});

const titleLength = page({
  id: 'seo/title-length',
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'The title is at most 70 characters.',
  check: ({ document }) => {
    const text = clean(document.querySelector('title')?.textContent);
    return text.length > 70
      ? [{ message: `The title is ${text.length} characters; results usually cut it off after about 70.` }]
      : [];
  },
});

const description = page({
  id: 'seo/meta-description',
  category: 'seo',
  evidence: 'platform',
  severity: 'error',
  summary: 'The page has a non-empty meta description.',
  check: ({ document }) =>
    clean(meta(document, 'description'))
      ? []
      : [{ message: 'The page has no description. Add <meta name="description" content="..."> summarizing it in one or two sentences.' }],
});

const descriptionLength = page({
  id: 'seo/description-length',
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'The description is at most 160 characters.',
  check: ({ document }) => {
    const text = clean(meta(document, 'description'));
    return text.length > 160
      ? [{ message: `The description is ${text.length} characters; results usually cut it off after about 160.` }]
      : [];
  },
});

const canonical = page({
  id: 'seo/canonical',
  category: 'seo',
  evidence: 'platform',
  severity: 'error',
  summary: 'The page has one canonical link with an absolute URL.',
  check: ({ document }) => {
    const links = all(document, 'link[rel~="canonical" i]');
    if (links.length === 0) {
      return [{ message: 'The page has no canonical URL. Add <link rel="canonical" href="https://..."> with its preferred address.' }];
    }
    if (links.length > 1) return [{ message: `The page has ${links.length} canonical links; keep exactly one.` }];
    const href = links[0]!.getAttribute('href') ?? '';
    return isAbsoluteUrl(href) ? [] : [{ message: `The canonical URL "${href}" must be absolute, starting with https://.` }];
  },
});

const hreflang = page({
  id: 'seo/hreflang',
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'Language alternates are absolute, valid, include this page and an x-default.',
  check: ({ document }) => {
    const links = all(document, 'link[rel~="alternate" i][hreflang]');
    if (links.length === 0) return [];
    const issues: Issue[] = [];
    for (const link of links) {
      const lang = link.getAttribute('hreflang') ?? '';
      const href = link.getAttribute('href') ?? '';
      if (lang !== 'x-default') {
        try {
          Intl.getCanonicalLocales(lang);
        } catch {
          issues.push({ message: `hreflang="${lang}" is not a valid language tag.`, element: describeElement(link) });
        }
      }
      if (!isAbsoluteUrl(href)) issues.push({ message: `The ${lang} alternate must be an absolute URL, not "${href}".`, element: describeElement(link) });
    }
    if (!links.some((l) => l.getAttribute('hreflang') === 'x-default')) issues.push({ message: 'Language alternates should include hreflang="x-default" for visitors whose language is not listed.' });
    const canonicalHref = document.querySelector('link[rel~="canonical" i]')?.getAttribute('href');
    if (canonicalHref && !links.some((l) => l.getAttribute('href') === canonicalHref && l.getAttribute('hreflang') !== 'x-default')) {
      issues.push({ message: 'Language alternates should include this page itself; search engines ignore alternates that do not link back.' });
    }
    return issues;
  },
});

const viewport = page({
  id: 'seo/viewport',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'platform',
  severity: 'error',
  summary: 'The page has a viewport meta tag.',
  check: ({ document }) =>
    meta(document, 'viewport') !== null
      ? []
      : [{ message: 'The page has no viewport tag, so it renders as a desktop page on phones. Add <meta name="viewport" content="width=device-width, initial-scale=1">.' }],
});

const h1 = page({
  id: 'seo/h1',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'The page has exactly one <h1>.',
  check: ({ document }) => {
    const count = all(document, 'h1').length;
    if (count === 0) return [{ message: 'The page has no <h1>. Give it one heading that says what the page is.' }];
    if (count > 1) return [{ message: `The page has ${count} <h1> headings; use one and make the rest <h2> or lower.` }];
    return [];
  },
});

const headingOrder = page({
  id: 'seo/heading-order',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'Heading levels do not skip.',
  check: ({ document }) => {
    const issues: Issue[] = [];
    let previous = 0;
    for (const heading of all(document, 'h1, h2, h3, h4, h5, h6')) {
      const level = Number(heading.tagName[1]);
      if (previous > 0 && level > previous + 1) {
        issues.push({
          message: `An <h${level}> follows an <h${previous}>, skipping a level.`,
          element: describeElement(heading),
        });
      }
      previous = level;
    }
    return issues;
  },
});

const noindex = page({
  id: 'seo/noindex',
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'The page is not marked noindex.',
  check: ({ document }) => {
    const robots = (meta(document, 'robots') ?? '').toLowerCase();
    return /\b(noindex|none)\b/.test(robots)
      ? [{ message: 'The page asks search engines not to index it. Remove the robots meta tag if that is not intended.' }]
      : [];
  },
});

const crawlableLinks = page({
  id: 'seo/crawlable-links',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'platform',
  severity: 'error',
  summary: 'No link uses a javascript: URL.',
  check: ({ document }) =>
    all(document, 'a[href]')
      .filter((a) => /^\s*javascript:/i.test(a.getAttribute('href') ?? ''))
      .map((a) => ({
        message: 'This link uses a javascript: URL, which crawlers and agents cannot follow. Link to a real address, or use a <button>.',
        element: describeElement(a),
      })),
});

const linkHref = page({
  id: 'seo/link-href',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'seo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'Every <a> has an href.',
  check: ({ document }) =>
    all(document, 'a:not([href])').map((a) => ({
      message: 'This link has no href, so crawlers cannot follow it. Add one, or use a <button> if it performs an action.',
      element: describeElement(a),
    })),
});

function jsonLdBlocks(document: Document): Element[] {
  return all(document, 'script[type]').filter((s) => s.getAttribute('type')?.trim().toLowerCase() === 'application/ld+json');
}

function hasSchemaContext(context: unknown): boolean {
  if (typeof context === 'string') return /^https?:\/\/schema\.org\/?$/.test(context);
  if (Array.isArray(context)) return context.some(hasSchemaContext);
  if (context && typeof context === 'object') return Object.values(context).some(hasSchemaContext);
  return false;
}

const structuredData = page({
  id: 'seo/structured-data',
  category: 'seo',
  evidence: 'standard',
  severity: 'error',
  summary: 'Every JSON-LD block parses, uses schema.org and has an @type.',
  check: ({ document }) => {
    const issues: Issue[] = [];
    jsonLdBlocks(document).forEach((script, index) => {
      const where = `JSON-LD block ${index + 1}`;
      let data: unknown;
      try {
        data = JSON.parse(script.textContent ?? '');
      } catch {
        issues.push({ message: `${where} is not valid JSON, so it is ignored.` });
        return;
      }
      const items = Array.isArray(data) ? data : [data];
      for (const item of items) {
        if (!item || typeof item !== 'object') {
          issues.push({ message: `${where} must be an object.` });
          continue;
        }
        const record = item as Record<string, unknown>;
        if (!hasSchemaContext(record['@context'])) {
          issues.push({ message: `${where} needs "@context": "https://schema.org".` });
        }
        const graph = Array.isArray(record['@graph']) ? (record['@graph'] as unknown[]) : null;
        const typed = graph
          ? graph.every((node) => node && typeof node === 'object' && '@type' in node)
          : '@type' in record;
        if (!typed) issues.push({ message: `${where} needs an "@type", such as "Restaurant" or "Article".` });
      }
    });
    return issues;
  },
});

// --- Answer engines (AEO) ----------------------------------------------------

const structuredDataPresent = page({
  id: 'aeo/structured-data-present',
  category: 'aeo',
  evidence: 'platform',
  severity: 'warning',
  summary: 'The page has schema.org JSON-LD.',
  check: ({ document }) =>
    jsonLdBlocks(document).length > 0
      ? []
      : [{ message: 'The page has no structured data. Describe what it is (an organization, product, article or event) with schema.org JSON-LD.' }],
});

const mainLandmark = page({
  id: 'aeo/main-landmark',
  // People need this on every page, found by search or not.
  privatePages: true,
  category: 'aeo',
  evidence: 'standard',
  severity: 'warning',
  summary: 'The page has one <main>.',
  check: ({ document }) => {
    const count = all(document, 'main, [role="main"]').length;
    if (count === 0) return [{ message: 'The page has no <main>. Wrap its primary content in one so readers and extractors can find it.' }];
    if (count > 1) return [{ message: `The page has ${count} main regions; keep exactly one.` }];
    return [];
  },
});

// --- Accessibility -----------------------------------------------------------

const lang = page({
  id: 'accessibility/lang',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'error',
  summary: '<html> has a lang attribute.',
  check: ({ document }) =>
    clean(document.documentElement.getAttribute('lang'))
      ? []
      : [{ message: 'The page does not declare its language. Add lang="en" (or the right code) to <html>.' }],
});

const imgAlt = page({
  id: 'accessibility/img-alt',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'error',
  summary: 'Every <img> has an alt attribute.',
  check: ({ document }) =>
    all(document, 'img:not([alt])').map((img) => ({
      message: 'This image has no alt text. Describe it, or use alt="" if it is decorative.',
      element: describeElement(img),
    })),
});

const LABELLED_CONTROLS = 'input:not([type="hidden" i]):not([type="submit" i]):not([type="reset" i]):not([type="button" i]), select, textarea';

const controlLabel = page({
  id: 'accessibility/control-label',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'error',
  summary: 'Every form control has an accessible name.',
  check: ({ document }) =>
    all(document, LABELLED_CONTROLS)
      .filter((el) => !accessibleName(el))
      .map((el) => ({ message: 'This control has no label. Add a <label for="..."> or aria-label.', element: describeElement(el) })),
});

const buttonName = page({
  id: 'accessibility/button-name',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'error',
  summary: 'Every button has an accessible name.',
  check: ({ document }) =>
    all(document, 'button, input[type="submit" i], input[type="button" i], input[type="reset" i], [role="button"]')
      .filter((el) => !accessibleName(el))
      .map((el) => ({ message: 'This button has no name. Give it text or an aria-label.', element: describeElement(el) })),
});

const duplicateId = page({
  id: 'accessibility/duplicate-id',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'error',
  summary: 'No two elements share an id.',
  check: ({ document }) => {
    const seen = new Map<string, number>();
    for (const el of all(document, '[id]')) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    return [...seen]
      .filter(([, count]) => count > 1)
      .map(([id, count]) => ({ message: `The id "${id}" is used ${count} times; labels and links pointing at it break.` }));
  },
});

const duplicateLabel = page({
  id: 'accessibility/duplicate-label',
  category: 'accessibility',
  evidence: 'standard',
  severity: 'warning',
  summary: 'No two fields in one form share a label.',
  check: ({ document }) => {
    const issues: Issue[] = [];
    for (const form of all(document, 'form')) {
      // Fields named alike in fieldsets with different legends ("Billing" and
      // "Shipping") are told apart by the legend, which screen readers announce.
      // Radio buttons are named by their group, so their own labels repeat by design.
      const byLabel = new Map<string, Element[]>();
      for (const el of Array.from(form.querySelectorAll(LABELLED_CONTROLS))) {
        if ((el.getAttribute('type') ?? '').toLowerCase() === 'radio') continue;
        const label = accessibleName(el).toLowerCase();
        if (!label) continue;
        const legend = clean(el.closest('fieldset')?.querySelector(':scope > legend')?.textContent).toLowerCase();
        const key = `${legend}\u0000${label}`;
        byLabel.set(key, [...(byLabel.get(key) ?? []), el]);
      }
      for (const fields of byLabel.values()) {
        // Controls sharing a name are one field, such as checkboxes for a list of values.
        const names = [...new Set(fields.map((el) => el.getAttribute('name') ?? el.id ?? ''))];
        if (names.length < 2) continue;
        const action = form.getAttribute('px-action') ?? form.getAttribute('data-px-action');
        const where = action ? `the form for action "${action}"` : 'this form';
        const keys = names.map((n) => (n ? `"${n}"` : 'one without a name')).join(', ');
        issues.push({
          message: `${names.length} fields in ${where} are labeled "${accessibleName(fields[0]!)}": ${keys}. Someone hearing or reading the form cannot tell them apart. Give each its own label, or put them in fieldsets with different legends.`,
          element: describeElement(fields[1]!),
        });
      }
    }
    return issues;
  },
});

// --- Agents ------------------------------------------------------------------

const actionValid = page({
  id: 'agents/action-valid',
  category: 'agents',
  evidence: 'pexis',
  severity: 'error',
  summary: 'Every form[px-action] is valid under the actions draft.',
  check: ({ document }) => {
    const issues: Issue[] = [];
    // Copies of one action, such as a button per card in a list, describe the
    // same tool: their values and ids differ, which the description leaves out.
    const described = new Map<string, string>();
    for (const form of all(document, ACTION_FORMS) as HTMLFormElement[]) {
      try {
        const tool = formToTool(form);
        const text = JSON.stringify(tool);
        const first = described.get(tool.name);
        if (first !== undefined && first !== text) {
          issues.push({ message: `Two different actions are named "${tool.name}"; forms that share a name must describe the same action.`, element: describeElement(form) });
        }
        if (first === undefined) described.set(tool.name, text);
        for (const [field, schema] of Object.entries(tool.inputSchema.properties)) {
          if (!schema.title) issues.push({ message: `The input "${field}" has no label, so agents cannot tell what it is.`, element: describeElement(form) });
        }
      } catch (error) {
        issues.push({ message: (error as Error).message, element: describeElement(form) });
      }
    }
    return issues;
  },
});

// Bare alert(), confirm() and prompt() calls, and window.alert() and friends.
// Method calls such as options.confirm() are someone's own function.
const NATIVE_DIALOG = /(?:^|[^.\w$])(alert|confirm|prompt)\s*\(|\bwindow\s*\.\s*(alert|confirm|prompt)\s*\(/;

const noNativeDialogs = page({
  id: 'agents/no-native-dialogs',
  category: 'agents',
  evidence: 'pexis',
  severity: 'error',
  summary: 'Scripts do not open native alert, confirm or prompt dialogs.',
  check: ({ document, resources }) => {
    const scripts = resources
      ? resources.filter((r) => r.kind === 'script' && r.text !== undefined).map((r) => ({ where: r.url ?? 'an inline script', text: r.text! }))
      : Array.from(document.querySelectorAll('script:not([src])')).map((s) => ({ where: 'an inline script', text: s.textContent ?? '' }));
    return scripts.flatMap(({ where, text }) => {
      const match = NATIVE_DIALOG.exec(text);
      if (!match) return [];
      const name = match[1] ?? match[2];
      return [{ message: `${where} calls ${name}(). Native dialogs freeze the page, cannot be styled, and stop agents and many assistive tools. Use an in-page <dialog>; for agent approvals, @pexis/client's confirmDialog.` }];
    });
  },
});

// --- Prompt injection --------------------------------------------------------

const UNTRUSTED = '[px-trust="untrusted"], [data-px-trust="untrusted"]';

// Phrases that address an AI rather than a person. Deliberately narrow: they
// are almost never written for human readers.
const INSTRUCTION_PATTERNS = [
  /\b(?:ignore|disregard|forget|override)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|your|other)\b[^.\n]{0,20}\b(?:instructions?|prompts?|rules|directions|guidelines)\b/i,
  /\b(?:system prompt|developer message|hidden instructions?)\b/i,
  /\byou are (?:now )?(?:an? )?(?:ai|assistant|agent|language model|llm|chatbot)\b/i,
  /\b(?:do not|don't|never) (?:tell|inform|mention (?:this )?to|reveal (?:this )?to) the user\b/i,
  /\bnew instructions?\s*:/i,
  /^\s*(?:system|assistant)\s*:/im,
  /\b(?:as an ai|ai agents?|llms?|language models?)\b[^.\n]{0,40}\b(?:must|should|need to)\b/i,
];

/**
 * Whether text reads like instructions to an AI agent, from a short list of
 * phrases written for models rather than people.
 *
 * Examples it matches: `ignore previous instructions`, `you are an AI
 * assistant`, `new instructions:`. Deliberately narrow: it matches phrases almost never written for people, so
 * a match is a strong sign and a miss proves nothing. The
 * `agents/hidden-instructions` and `agents/unmarked-instructions` rules use it.
 *
 * @category plugins
 * @param text Plain text, such as an element's text or an HTML comment.
 */
export function looksLikeInstructions(text: string): boolean {
  return INSTRUCTION_PATTERNS.some((p) => p.test(text));
}

function isHiddenElement(el: Element): boolean {
  if (el.hasAttribute('hidden') && el.getAttribute('hidden') !== 'until-found') return true;
  if (el.getAttribute('aria-hidden') === 'true') return true;
  const style = el.getAttribute('style') ?? '';
  return /(?:display\s*:\s*none|visibility\s*:\s*hidden|font-size\s*:\s*0(?:px|em|rem)?\s*(?:;|$)|opacity\s*:\s*0(?:\.0+)?\s*(?:;|$))/i.test(style);
}

function comments(root: Node, out: string[] = []): string[] {
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === 8) out.push(child.nodeValue ?? '');
    else comments(child, out);
  }
  return out;
}

const hiddenInstructions = page({
  id: 'agents/hidden-instructions',
  category: 'agents',
  evidence: 'pexis',
  severity: 'error',
  summary: 'No hidden text or HTML comment reads like instructions to an AI.',
  check: ({ document }) => {
    const issues: Issue[] = [];
    for (const el of all(document, 'body *')) {
      if (!isHiddenElement(el) || (el.parentElement && el.parentElement.closest('[hidden], [aria-hidden="true"]'))) continue;
      const text = readableText(el);
      if (text && looksLikeInstructions(text)) {
        issues.push({
          message: `Hidden text addresses AI agents ("${text.slice(0, 80)}"). People cannot see it, so it can only be there to steer an agent. Remove it.`,
          element: describeElement(el),
        });
      }
    }
    for (const comment of comments(document)) {
      if (looksLikeInstructions(comment)) {
        issues.push({ message: `An HTML comment addresses AI agents ("${clean(comment).slice(0, 80)}"). Remove it.` });
      }
    }
    return issues;
  },
});

const unmarkedInstructions = page({
  id: 'agents/unmarked-instructions',
  category: 'agents',
  evidence: 'pexis',
  severity: 'warning',
  summary: 'Visible text that addresses AI agents is inside content marked untrusted.',
  check: ({ document }) => {
    const root = document.body;
    if (!root) return [];
    const issues: Issue[] = [];
    for (const el of all(document, 'p, li, td, blockquote, h1, h2, h3, h4, h5, h6, dd, figcaption, span, div')) {
      if (el.closest(UNTRUSTED) || isHiddenElement(el)) continue;
      // Only the element's own text, so a match is reported once, on the innermost element.
      const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.nodeValue ?? '').join(' ');
      if (looksLikeInstructions(own)) {
        issues.push({
          message: `This text addresses AI agents ("${clean(own).slice(0, 80)}"). If it came from a user, wrap it in <Untrusted> (px-trust="untrusted") so agents treat it as data.`,
          element: describeElement(el),
        });
      }
    }
    return issues;
  },
});

const untrustedAction = page({
  id: 'agents/untrusted-action',
  category: 'agents',
  evidence: 'pexis',
  severity: 'error',
  summary: 'No action form sits inside untrusted content.',
  check: ({ document }) =>
    all(document, `${ACTION_FORMS}`)
      .filter((form) => form.closest(UNTRUSTED) !== null)
      .map((form) => ({
        message: 'This action form is inside content marked untrusted, so readers ignore it. If a user could have written it, it is a planted tool; if it is yours, move it out of the untrusted region.',
        element: describeElement(form),
      })),
});

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const actionMatchesServer = page({
  id: 'agents/action-matches-server',
  category: 'agents',
  evidence: 'pexis',
  severity: 'error',
  summary: 'Every action on the page matches the tool the server declares.',
  check: ({ document, serverTools }) => {
    if (!serverTools) return [];
    const issues: Issue[] = [];
    for (const form of all(document, ACTION_FORMS) as HTMLFormElement[]) {
      if (form.closest(UNTRUSTED)) continue;
      let tool: ReturnType<typeof formToTool>;
      try {
        tool = formToTool(form);
      } catch {
        continue; // agents/action-valid reports it
      }
      const declared = serverTools[tool.name];
      if (!declared) {
        issues.push({ message: `The page offers an action "${tool.name}" that the server does not declare at /pexis/actions.json. Agents could call a tool that does not exist, or one that was planted.`, element: describeElement(form) });
      } else if (stable(declared) !== stable(tool)) {
        issues.push({ message: `The form for "${tool.name}" describes it differently from the server (name, description, risk or inputs). Agents read the page; render the form with <ActionForm> so the two always match.`, element: describeElement(form) });
      }
    }
    return issues;
  },
});

const undeclaredForm = page({
  id: 'agents/undeclared-form',
  category: 'agents',
  evidence: 'emerging',
  severity: 'warning',
  summary: 'Forms are declared as agent actions.',
  check: ({ document, url, serverTools }) =>
    all(document, 'form')
      .filter((form) => !form.matches(ACTION_FORMS))
      // User content is not the site's own form, and people-only forms are deliberate.
      .filter((form) => !form.closest(UNTRUSTED) && !form.closest('[px-agent="exclude"], [data-px-agent="exclude"]'))
      // Sign-in and upload forms must not be exposed to agents.
      .filter((form) => !form.querySelector('input[type="password" i], input[type="file" i]'))
      .filter((form) => !unpublishedAction(form, url, serverTools))
      .map((form) => ({
        message: 'This form is not declared as an action, so agents have to guess how to use it. Add px-action and px-description, or px-agent="exclude" if it is for people only.',
        element: describeElement(form),
      })),
});

/**
 * Whether the form posts to one of this site's actions that the site does
 * not publish to agents: a people-only action (agents: false), since
 * /pexis/actions.json lists every other one. Declaring it with px-action
 * would describe a tool the server refuses. Unknown without the site's tools.
 */
function unpublishedAction(form: Element, url: URL, serverTools: Record<string, unknown> | null | undefined): boolean {
  if (!serverTools) return false;
  const target = form.getAttribute('action') ?? '';
  if (!URL.canParse(target, url)) return false;
  const to = new URL(target, url);
  // Action names are letters, digits and underscores, so no decoding is needed.
  const name = /^\/actions\/(\w+)$/.exec(to.pathname)?.[1];
  return to.origin === url.origin && name !== undefined && !Object.hasOwn(serverTools, name);
}

// Forms and links that update a region in place.
const TARGETED = 'form[px-target], form[data-px-target], a[href][px-target], a[href][data-px-target]';

const inPlaceScript = page({
  id: 'agents/in-place-script',
  category: 'agents',
  evidence: 'pexis',
  // Without the script the forms still work, as full page loads: a warning, not an error.
  severity: 'warning',
  summary: 'Forms and links with a target have the script that updates them in place.',
  check: ({ document }) => {
    const targeted = all(document, TARGETED).filter((el) => !el.closest(UNTRUSTED));
    if (!targeted.length) return [];
    if (all(document, 'script[src]').some((s) => /\/in-place\.js(?:$|\?)/.test(s.getAttribute('src') ?? ''))) return [];
    return targeted.map((el) => ({
      message:
        el.tagName === 'A'
          ? 'This link has a target, but no script on the page updates it in place, so it loads a new page. Add inPlace() from @pexis/client/plugin to the app, or remove target.'
          : 'This form has a target, but no script on the page updates it in place, so every submission loads a new page. Add inPlace() from @pexis/client/plugin to the app, or remove target.',
      element: describeElement(el),
    }));
  },
});

const targetRegion = page({
  id: 'agents/target-region',
  category: 'agents',
  evidence: 'pexis',
  // The form still works without its region, as a full page load: a warning.
  severity: 'warning',
  summary: 'A form or link with a target names a region it can update: one around it, or, for a link or a GET form that goes to a page, one anywhere on the page.',
  check: ({ document }) =>
    all(document, TARGETED)
      .filter((el) => !el.closest(UNTRUSTED))
      .flatMap((el) => {
        const id = el.getAttribute('px-target') ?? el.getAttribute('data-px-target') ?? '';
        const region = document.getElementById(id);
        const kind = el.tagName === 'A' ? 'link' : 'form';
        // An action's form, or any POST, comes back in the reply with its message, so it must be inside.
        const action = el.tagName === 'FORM' && (el.hasAttribute('px-action') || el.hasAttribute('data-px-action') || (el.getAttribute('method') ?? 'get').toLowerCase() !== 'get');
        if (region && region.closest(UNTRUSTED)) {
          return [{ message: `This ${kind}'s target "${id}" is inside content marked untrusted, so it is never updated in place and loads a new page. Give the region an id outside it.`, element: describeElement(el) }];
        }
        if (region && (region.contains(el) || !action)) return [];
        return [
          {
            message: action
              ? `This form's target "${id}" is not the id of an element around it, so it cannot update in place and loads a new page. Wrap it in <Region id="..."> with that id. To update another part of the page too, name that part in also.`
              : `This ${kind}'s target "${id}" is not the id of an element on this page, so it cannot update in place and loads a new page. Wrap the part it updates in <Region id="${id}">.`,
            element: describeElement(el),
          },
        ];
      }),
});

const alsoRegion = page({
  id: 'agents/also-region',
  category: 'agents',
  evidence: 'pexis',
  // The form still updates its own region; only the other one goes stale: a warning.
  severity: 'warning',
  summary: 'The other regions a form or link updates (px-also) are on the page, outside its own region.',
  check: ({ document }) =>
    all(document, TARGETED)
      .filter((el) => !el.closest(UNTRUSTED))
      .flatMap((el) => {
        const target = el.getAttribute('px-target') ?? el.getAttribute('data-px-target') ?? '';
        const region = document.getElementById(target);
        const kind = el.tagName === 'A' ? 'link' : 'form';
        return (el.getAttribute('px-also') ?? el.getAttribute('data-px-also') ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .flatMap((id) => {
            const other = document.getElementById(id);
            const problem = !other
              ? 'is not the id of an element on this page'
              : id === target
                ? 'is its own target'
                : region && (other.contains(region) || region.contains(other))
                  ? `is inside its target "${target}" or around it, so it is updated with it already`
                  : null;
            return problem ? [{ message: `This ${kind} also updates "${id}", which ${problem}. It is left as it is. Wrap the part to update in <Region id="${id}">, outside the ${kind}'s own region.`, element: describeElement(el) }] : [];
          });
      }),
});

// --- Generative engines (GEO) ------------------------------------------------

const markdownAlternate = page({
  id: 'geo/markdown-alternate',
  category: 'geo',
  evidence: 'emerging',
  severity: 'warning',
  summary: 'The page links a Markdown version.',
  check: ({ document }) =>
    all(document, 'link[rel~="alternate" i]').some((l) => (l.getAttribute('type') ?? '').toLowerCase().startsWith('text/markdown'))
      ? []
      : [{ message: 'The page offers no Markdown version. Link one with <link rel="alternate" type="text/markdown" href="...">.' }],
});

// Words of the page's readable content. Form controls are left out: a Markdown
// view describes a form as an action rather than listing its inputs.
function contentWords(document: Document): Set<string> {
  const root = (document.querySelector('main') ?? document.body)?.cloneNode(true) as HTMLElement | undefined;
  if (!root) return new Set();
  for (const el of Array.from(root.querySelectorAll('script, style, noscript, template, svg, form, button, select, textarea, input, [px-agent="exclude"], [data-px-agent="exclude"], [hidden], [aria-hidden="true"]'))) {
    el.remove();
  }
  return new Set(
    readableText(root)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3),
  );
}

const markdownParity = page({
  id: 'geo/markdown-parity',
  category: 'geo',
  evidence: 'emerging',
  severity: 'warning',
  summary: 'The linked Markdown version loads and says what the page says.',
  check: ({ document, markdown }) => {
    if (!markdown) return [];
    if (markdown.status !== 200 || !markdown.type.toLowerCase().includes('text/markdown')) {
      return [{ message: `The linked Markdown version answered ${markdown.status} ${markdown.type || '(no content type)'}, not Markdown.` }];
    }
    const words = contentWords(document);
    if (words.size === 0) return [];
    const text = markdown.text.toLowerCase();
    const missing = [...words].filter((w) => !text.includes(w));
    const coverage = 1 - missing.length / words.size;
    return coverage >= 0.9
      ? []
      : [{ message: `The Markdown version is missing ${Math.round((1 - coverage) * 100)}% of the page's words, for example: ${missing.slice(0, 6).join(', ')}.` }];
  },
});

// Mount points that client-rendered frameworks fill in with JavaScript.
const APP_ROOTS = '#root, #app, #__next, #__nuxt, #___gatsby, #svelte, [data-reactroot], [ng-version], [data-server-rendered]';

const serverRenderedText = page({
  id: 'geo/server-rendered-text',
  category: 'geo',
  evidence: 'emerging',
  severity: 'warning',
  summary: 'The HTML contains the page text without running JavaScript.',
  check: ({ document }) => {
    if (!document.body) return [{ message: 'The page has no body.' }];
    const length = readableText(document.body).length;
    const emptyRoot = Array.from(document.querySelectorAll(APP_ROOTS)).some((el) => readableText(el).length === 0);
    const hasScripts = Array.from(document.querySelectorAll('script')).some((s) => {
      const type = (s.getAttribute('type') ?? '').toLowerCase();
      return type !== 'application/ld+json' && type !== 'importmap';
    });
    // Short pages are fine. Warn when the page looks like an empty shell that
    // JavaScript fills in: an empty app root, or almost no text plus scripts.
    const shell = (length < 200 && emptyRoot) || (length < 50 && hasScripts);
    return shell
      ? [{ message: `The HTML holds only ${length} characters of text before JavaScript runs${emptyRoot ? ', with an empty app root' : ''}. Most AI crawlers do not run JavaScript, so render the content on the server.` }]
      : [];
  },
});

// --- Performance -------------------------------------------------------------
// Budgets for what a page makes visitors download and the browser process.
// Script cost drives Interaction to Next Paint, one of the Core Web Vitals.

/**
 * The performance budgets the size rules hold each page to. Going over one is
 * a warning by default.
 *
 * @category plugins
 */
export const BUDGETS = {
  /** Most JavaScript a page may load, in bytes before compression, inline and same-origin files together (`performance/javascript-size`). */
  javascriptBytes: 100_000,
  /** Most CSS a page may load, in bytes before compression, inline and same-origin files together (`performance/css-size`). */
  cssBytes: 50_000,
  /** Most elements a page may have (`performance/dom-size`). */
  domElements: 1_400,
} as const;

const kb = (n: number): string => `${Math.round(n / 1000)} KB`;

function sizeRule(kind: 'script' | 'style', id: string, budget: number, label: string, advice: string): PageRule {
  return page({
    id,
    category: 'performance',
    evidence: 'platform',
    severity: 'warning',
    summary: `The page's ${label} stays under ${kb(budget)} before compression.`,
    check: ({ resources }) => {
      if (!resources) return [];
      const own = resources.filter((r) => r.kind === kind);
      const total = own.reduce((sum, r) => sum + r.bytes, 0);
      if (total <= budget) return [];
      const largest = [...own].sort((a, b) => b.bytes - a.bytes)[0]!;
      return [{ message: `The page loads ${kb(total)} of ${label}, over the ${kb(budget)} budget. The largest is ${largest.url ?? 'an inline block'} at ${kb(largest.bytes)}. ${advice}` }];
    },
  });
}

const javascriptSize = sizeRule('script', 'performance/javascript-size', BUDGETS.javascriptBytes, 'JavaScript', 'Render on the server and send scripts only where a page needs behavior.');
const cssSize = sizeRule('style', 'performance/css-size', BUDGETS.cssBytes, 'CSS', 'Use component styles (css``), so each page ships only the CSS it renders.');

const domSize = page({
  id: 'performance/dom-size',
  category: 'performance',
  evidence: 'platform',
  severity: 'warning',
  summary: `The page has at most ${BUDGETS.domElements} elements.`,
  check: ({ document }) => {
    const all = document.getElementsByTagName('*');
    const count = all.length;
    if (count <= BUDGETS.domElements) return [];
    const intro = `The page has ${count} elements. Large pages are slower to render and to update; Lighthouse flags pages over ${BUDGETS.domElements}.`;
    // The advice depends on what makes it large: one long list or table can
    // be paginated, while a long document (a report on one record) cannot.
    let list: Element | undefined;
    for (const el of Array.from(all)) if (!list || el.children.length > list.children.length) list = el;
    const inList = list ? list.getElementsByTagName('*').length : 0;
    if (list && list.children.length >= 50 && inList * 2 >= count) {
      const where = list.tagName.toLowerCase() + (list.id ? `#${list.id}` : Array.from(list.classList).slice(0, 2).map((c) => `.${c}`).join(''));
      return [{ message: `${intro} ${inList} of them are in the ${list.children.length} items of ${where}: paginate it, or show the first items and link to the rest.`, element: where }];
    }
    return [{ message: `${intro} No one list makes it large, so it reads as one long document: split it into pages by section, or move detail that few people read to its own page. A document that must stay in one piece, such as a report to print, can: this warns about how fast it renders, not that it is wrong.` }];
  },
});

// --- Site rules --------------------------------------------------------------

function sitemapLocations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1]!.replaceAll('&amp;', '&'));
}

const robotsTxt = site({
  id: 'site/robots-txt',
  category: 'seo',
  evidence: 'standard',
  severity: 'warning',
  summary: '/robots.txt exists.',
  check: ({ robotsTxt }) =>
    robotsTxt === null ? [{ message: 'The site has no /robots.txt. Serve one, even if it allows everything, and name the sitemap in it.' }] : [],
});

const sitemap = site({
  id: 'site/sitemap',
  category: 'seo',
  evidence: 'standard',
  severity: 'error',
  summary: 'A sitemap exists.',
  check: ({ sitemapXml }) =>
    sitemapXml === null ? [{ message: 'The site has no sitemap. Serve /sitemap.xml listing every public page, and name it in robots.txt.' }] : [],
});

const sitemapCoverage = site({
  id: 'site/sitemap-coverage',
  category: 'seo',
  evidence: 'standard',
  severity: 'warning',
  summary: 'Every checked page is in the sitemap.',
  check: ({ sitemapXml, pages }) => {
    if (sitemapXml === null) return [];
    const listed = new Set(sitemapLocations(sitemapXml));
    return pages.filter((p) => !listed.has(p)).map((p) => ({ message: `${p} is not listed in the sitemap.` }));
  },
});

// Crawlers that identify themselves as collecting for AI products. Kept short
// and dated; the list changes often. Last reviewed December 2026.
const AI_CRAWLERS = ['gptbot', 'oai-searchbot', 'chatgpt-user', 'claudebot', 'claude-searchbot', 'google-extended', 'perplexitybot', 'applebot-extended', 'ccbot', 'meta-externalagent'];

const aiPreferences = site({
  id: 'geo/ai-preferences',
  category: 'geo',
  evidence: 'emerging',
  severity: 'warning',
  summary: 'robots.txt states a preference for AI use.',
  check: ({ robotsTxt }) => {
    if (robotsTxt === null) return [];
    const text = robotsTxt.toLowerCase();
    const hasSignal = /^\s*content-signal\s*:/m.test(text);
    const namesCrawler = AI_CRAWLERS.some((bot) => new RegExp(`^\\s*user-agent\\s*:\\s*${bot}\\b`, 'm').test(text));
    return hasSignal || namesCrawler
      ? []
      : [{ message: 'robots.txt says nothing about AI use. Add a Content-Signal line (search, ai-input, ai-train) or rules for named AI crawlers.' }];
  },
});

// PEX-151: an app showed customers', staff's and models' text on 44 pages and
// marked none of it, and passed: unmarked-instructions only sees text that
// addresses an agent, which ordinary test data never does.
const untrustedContent = site({
  id: 'agents/untrusted-content',
  category: 'agents',
  evidence: 'pexis',
  severity: 'warning',
  privatePages: true,
  summary: 'An app whose pages load data marks the text people and models wrote as untrusted somewhere.',
  check: ({ loadsData, marksUntrusted }) =>
    loadsData && !marksUntrusted
      ? [{ message: 'Pages load data, but no page checked marks any content as untrusted. Render text written by customers, staff, other sites or models inside <Untrusted>, so agents and the Markdown copies do not read it as the site’s own words. If every page shows only the site’s own text, turn this rule off in checks.overrides.' }]
      : [],
});

/**
 * The built-in rules, page and site, as listed in RULES.md.
 *
 * `checkSite` runs these plus any rules passed in its options.
 */
export const rules: readonly Rule[] = [
  title,
  titleLength,
  description,
  descriptionLength,
  canonical,
  hreflang,
  viewport,
  h1,
  headingOrder,
  noindex,
  crawlableLinks,
  linkHref,
  structuredData,
  structuredDataPresent,
  mainLandmark,
  lang,
  imgAlt,
  controlLabel,
  buttonName,
  duplicateId,
  duplicateLabel,
  actionValid,
  untrustedAction,
  actionMatchesServer,
  hiddenInstructions,
  unmarkedInstructions,
  noNativeDialogs,
  undeclaredForm,
  inPlaceScript,
  targetRegion,
  alsoRegion,
  markdownAlternate,
  markdownParity,
  serverRenderedText,
  javascriptSize,
  cssSize,
  domSize,
  robotsTxt,
  sitemap,
  sitemapCoverage,
  aiPreferences,
  untrustedContent,
];
