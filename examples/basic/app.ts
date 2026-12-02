// The demo app: one action, "Book a table", defined once. People use the
// form; an agent calls the same form as a tool. server.ts serves it, and
// `npm run check` runs the build checks against it.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createAdmin } from '@pexis/admin';
import {
  createHandler,
  createRegistry,
  defineAction,
  field,
  html,
  htmlResponse,
  raw,
  jsonLd,
  renderForm,
  robotsTxt,
  sitemapXml,
  textResponse,
  type SafeHtml,
} from '@pexis/server';

const today = new Date().toISOString().slice(0, 10);
const bookings: { reference: string; name: string; date: string; party_size: number }[] = [];

const bookTable = defineAction({
  name: 'book_table',
  title: 'Book a table',
  description:
    'Reserve a table at Aster, a small restaurant. Needs a name, an email address, a date and the number of guests. Returns a booking reference.',
  risk: 'write',
  confirm: true,
  // A restaurant's booking form is open to everyone on purpose.
  public: true,
  input: {
    name: field.text({ label: 'Your name', min: 1, max: 80, autocomplete: 'name' }),
    email: field.text({
      label: 'Email',
      format: 'email',
      autocomplete: 'email',
      description: 'We send the confirmation here.',
    }),
    date: field.date({ label: 'Date', min: today }),
    party_size: field.integer({ label: 'Number of guests', min: 1, max: 12 }),
    seating: field.choice({
      label: 'Seating',
      options: [
        { value: 'inside', label: 'Inside' },
        { value: 'terrace', label: 'Terrace' },
      ],
    }),
    notes: field.text({
      label: 'Notes',
      multiline: true,
      max: 500,
      optional: true,
      description: 'Allergies, access needs or a special occasion.',
    }),
  },
  run(input) {
    const reference = `AST-${String(bookings.length + 1).padStart(4, '0')}`;
    bookings.push({ reference, name: input.name, date: input.date, party_size: input.party_size });
    return {
      message: `Booked a table for ${input.party_size} on ${input.date} under ${input.name}. Your reference is ${reference}.`,
      data: { reference },
    };
  },
});

const registry = createRegistry([bookTable]);

const styles = raw(`
  body { font: 16px/1.5 system-ui, sans-serif; color: #1b3a5c; background: #f6f3ec; margin: 0; }
  main { max-width: 40rem; margin: 0 auto; padding: 2rem 1.25rem 4rem; }
  h1 { font-size: 1.75rem; margin: 0 0 .25rem; }
  section { background: #fff; border: 1px solid #e4ded1; border-radius: 12px; padding: 1.25rem; margin-top: 1.5rem; }
  .px-field { display: grid; gap: .25rem; margin-bottom: 1rem; }
  .px-field-checkbox { display: flex; gap: .5rem; align-items: center; }
  label { font-weight: 600; }
  .px-hint, .px-optional { color: #5b6472; font-size: .875rem; margin: 0; }
  .px-error { color: #a3261b; font-size: .875rem; margin: 0; }
  input, select, textarea { font: inherit; padding: .5rem .625rem; border: 1px solid #b9b2a3; border-radius: 6px; }
  button { font: inherit; font-weight: 600; padding: .625rem 1rem; border-radius: 6px; border: 0; background: #1b3a5c; color: #fff; cursor: pointer; }
  button.secondary { background: #c4572e; }
  :focus-visible { outline: 3px solid #c4572e; outline-offset: 2px; }
  pre { background: #12283f; color: #f6f3ec; padding: 1rem; border-radius: 8px; overflow: auto; font-size: .8125rem; }
  [role=status] { font-weight: 600; }
`);

export const origin = process.env.SITE_ORIGIN ?? 'http://localhost:3000';
export const paths = ['/'];

interface PageMeta {
  title: string;
  description: string;
  /** Path of the page; set for public pages so they get a canonical URL. */
  path?: string;
  structuredData?: Record<string, unknown>;
}

function page(meta: PageMeta, body: SafeHtml): SafeHtml {
  return html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${meta.title}</title>
<meta name="description" content="${meta.description}">
${meta.path === undefined ? '' : html`<link rel="canonical" href="${new URL(meta.path, origin).href}">`}
${meta.structuredData ? html`<script type="application/ld+json">${raw(jsonLd(meta.structuredData))}</script>` : ''}
<style>${styles}</style>
</head>
<body><main>${body}</main></body>
</html>`;
}

const sampleInput = {
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  date: today,
  party_size: 2,
  seating: 'terrace',
  notes: 'A quiet table, please.',
};

function home(): Response {
  const body = html`
<h1>Aster</h1>
<p>A demo of Pexis: one action, defined once on the server, usable by a person and by an AI agent.</p>

<section aria-labelledby="book-heading">
  <h2 id="book-heading">Book a table</h2>
  ${renderForm(bookTable)}
</section>

<section aria-labelledby="agent-heading">
  <h2 id="agent-heading">Try it as an agent</h2>
  <p>This button plays the part of an agent. It fills the same form above, asks for your approval, then submits.</p>
  <button type="button" class="secondary" id="agent-demo">Let an agent book a table</button>
  <p role="status" id="agent-result"></p>
  <details>
    <summary>What an agent sees on this page</summary>
    <pre id="tools"></pre>
  </details>
</section>

<script type="module">
  import { exposeTools } from '/pexis/client.js';
  const confirmWithUser = (tool, input) =>
    window.confirm('An agent wants to: ' + tool.title + '\\n\\n' + JSON.stringify(input, null, 2) + '\\n\\nAllow it?');
  const api = exposeTools({ confirm: confirmWithUser });
  document.getElementById('tools').textContent = JSON.stringify(api.tools(), null, 2);
  document.getElementById('agent-demo').addEventListener('click', async () => {
    const result = await api.call('book_table', ${raw(JSON.stringify(sampleInput))});
    document.getElementById('agent-result').textContent = result.ok
      ? result.message
      : result.message + (result.errors ? ' ' + Object.values(result.errors).join(' ') : '');
  });
</script>`;
  return htmlResponse(
    page(
      {
        title: 'Book a table at Aster',
        description: 'Reserve a table at Aster, a small neighbourhood restaurant. A Pexis demo.',
        path: '/',
        structuredData: {
          '@type': 'Restaurant',
          name: 'Aster',
          url: new URL('/', origin).href,
          servesCuisine: 'Seasonal',
          acceptsReservations: true,
          potentialAction: {
            '@type': 'ReserveAction',
            target: new URL(`/actions/${bookTable.name}`, origin).href,
          },
        },
      },
      body,
    ),
  );
}

const clientPath = fileURLToPath(import.meta.resolve('@pexis/client'));

// The admin password comes from the environment. Without one, a random
// password is made for this run and printed by server.ts.
export const adminPasswordFromEnv = process.env.PEXIS_ADMIN_PASSWORD !== undefined;
export const adminPassword = process.env.PEXIS_ADMIN_PASSWORD ?? crypto.randomUUID();

const admin = createAdmin({
  registry,
  password: adminPassword,
  // Read lazily: the handler below is defined after the admin.
  site: { handler: () => handler, origin, paths },
});

export const handler = createHandler({
  registry,
  onAction: admin.record,
  extensions: [admin.extension],
  layout: (title, body) => page({ title, description: title }, body),
  routes: {
    'GET /': () => home(),
    'GET /robots.txt': () =>
      textResponse(
        robotsTxt({
          sitemap: new URL('/sitemap.xml', origin).href,
          disallow: ['/actions/', '/pexis/admin', '/pexis/dev/'],
          contentSignals: { search: true, aiInput: true, aiTrain: false },
        }),
        'text/plain; charset=utf-8',
      ),
    'GET /sitemap.xml': () =>
      textResponse(sitemapXml(paths.map((p) => new URL(p, origin).href)), 'application/xml; charset=utf-8'),
    'GET /pexis/client.js': async () =>
      new Response(await readFile(clientPath, 'utf8'), {
        headers: { 'content-type': 'text/javascript; charset=utf-8' },
      }),
  },
});

