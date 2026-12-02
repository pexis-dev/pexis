// @vitest-environment happy-dom
import { checkSite, type PageRule } from '@pexis/checks';
import { ActionForm, createApp, defineAction, defineFieldKind, definePage, definePlugin, html, validate, type FieldBase } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { admin } from '../src/admin.js';

const origin = 'https://example.com';

// A custom field kind: an international phone number.
interface PhoneOptions extends FieldBase {
  /** Country calling code to suggest, such as "+44". */
  country?: string;
}
const PATTERN = '\\+[0-9 ]{7,20}';
const phone = defineFieldKind<PhoneOptions, string>({
  name: 'phone',
  schema: () => ({ type: 'string', pattern: `^(?:${PATTERN})$` }),
  control: (f, props) => html`<input type="tel"${props.attributes} pattern="${PATTERN}" autocomplete="tel" placeholder="${f.country ?? '+'}" value="${String(props.value ?? '')}">`,
  parse: (raw, f) =>
    typeof raw === 'string' && new RegExp(`^(?:${PATTERN})$`).test(raw)
      ? { value: raw.replace(/\s+/g, '') }
      : { error: `${f.label} must start with + and the country code.` },
  describe: () => 'international phone number',
});

const callback = defineAction({
  name: 'request_callback',
  title: 'Request a call back',
  description: 'Asks the restaurant to call you back.',
  risk: 'write',
  public: true,
  input: { name: field_text(), number: phone({ label: 'Phone', country: '+44' }) },
  run: (input) => {
    // The value is typed as string, from the field kind.
    const n: string = input.number;
    return { message: `We will call ${n}.` };
  },
});

function field_text() {
  return { kind: 'text' as const, label: 'Name' };
}

const page = definePage({
  path: '/',
  head: { title: 'Call back', description: 'Ask for a call back.', structuredData: { '@type': 'WebPage', name: 'Call back' } },
  render: () => (
    <>
      <h1>Call back</h1>
      <p>{'Leave your number and the restaurant will call you back about your booking, usually within the hour. '.repeat(3)}</p>
      <ActionForm action={callback} />
    </>
  ),
});

describe('custom field kinds', () => {
  it('validate and coerce with the kind’s own rules', () => {
    expect(validate(callback.input, { name: 'Ada', number: '+44 20 7946 0000' })).toEqual({ ok: true, value: { name: 'Ada', number: '+442079460000' } });
    const bad = validate(callback.input, { name: 'Ada', number: '020 7946' });
    expect(bad.ok === false && bad.errors.number).toMatch(/country code/);
  });

  it('render a form whose tool matches the server’s, checked by the real site checks', async () => {
    const app = createApp({ origin, pages: [page], actions: [callback] });
    const report = await checkSite({ handler: (r) => app.fetch(r), origin, paths: ['/'] });
    expect(report.findings.filter((f) => f.rule.startsWith('agents/'))).toEqual([]);
    const tools = (await (await app.fetch(new Request(`${origin}/pexis/actions.json`))).json()).tools;
    expect(tools[0].inputSchema.properties.number).toEqual({ title: 'Phone', type: 'string', pattern: `^(?:${PATTERN})$` });
  });

  it('refuse bad names', () => {
    expect(() => defineFieldKind({ name: 'Bad Name', schema: () => ({}), control: () => html``, parse: () => ({ value: 1 }) })).toThrow();
  });
});

describe('plugin check rules', () => {
  const noLorem: PageRule = {
    id: 'house-style/no-lorem',
    scope: 'page',
    category: 'seo',
    evidence: 'pexis',
    severity: 'error',
    summary: 'No placeholder text.',
    check: ({ document }) => (document.body?.textContent?.includes('lorem ipsum') ? [{ message: 'Placeholder text left on the page.' }] : []),
  };
  const lorem = definePage({ path: '/', head: { title: 'T', description: 'D.' }, render: () => <p>lorem ipsum</p> });

  it('run alongside the built-in rules', async () => {
    const app = createApp({ origin, pages: [lorem], plugins: [definePlugin({ name: 'house-style', setup: (api) => api.rule(noLorem) })] });
    expect(app.checkRules.map((r) => r.id)).toEqual(['house-style/no-lorem']);
    const report = await checkSite({ handler: (r) => app.fetch(r), origin, paths: ['/'], rules: app.checkRules as never });
    expect(report.findings.find((f) => f.rule === 'house-style/no-lorem')?.severity).toBe('error');
  });

  it('can be passed by the app directly, and cannot take a built-in prefix or repeat an id', () => {
    expect(createApp({ origin, checks: { rules: [noLorem] } }).checkRules).toHaveLength(1);
    expect(() => createApp({ origin, checks: { rules: [{ ...noLorem, id: 'seo/mine' }] } })).toThrow(/reserved/);
    expect(() => createApp({ origin, checks: { rules: [noLorem, noLorem] } })).toThrow(/Two check rules/);
    expect(() => createApp({ origin, checks: { rules: [{ ...noLorem, id: 'nope' }] } })).toThrow(/plugin\/rule-name/);
  });
});

describe('admin panels', () => {
  const password = 'correct-horse-battery';
  const auth = { authorization: `Basic ${btoa(`a:${password}`)}` };
  const tables = definePlugin({
    name: 'tables',
    setup: (api) =>
      api.adminPanel({
        path: 'tables',
        title: 'Tables',
        render: (ctx) => <p>Tables for {ctx.url.pathname} {'<script>'}</p>,
      }),
  });

  it('appear in the admin navigation and render escaped, behind the password', async () => {
    const app = createApp({ origin, plugins: [tables, admin({ password })] });
    const overview = await (await app.fetch(new Request(`${origin}/pexis/admin`, { headers: auth }))).text();
    expect(overview).toContain('href="/pexis/admin/tables"');
    const res = await app.fetch(new Request(`${origin}/pexis/admin/tables`, { headers: auth }));
    const body = await res.text();
    expect(body).toContain('<h1>Tables</h1>');
    expect(body).toContain('Tables for /pexis/admin/tables &lt;script&gt;');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect((await app.fetch(new Request(`${origin}/pexis/admin/tables`))).status).toBe(401);
  });

  it('cannot take a built-in path or repeat one', () => {
    const clash = definePlugin({ name: 'clash', setup: (api) => api.adminPanel({ path: 'checks', title: 'X', render: () => <p /> }) });
    expect(() => createApp({ origin, plugins: [clash] })).toThrow(/not checks/);
    expect(() => createApp({ origin, plugins: [tables, definePlugin({ name: 'again', setup: (api) => api.adminPanel({ path: 'tables', title: 'Y', render: () => <p /> }) })] })).toThrow(/Two admin panels/);
  });
});
