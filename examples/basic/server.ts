// The first-milestone demo: one action, "Book a table", defined once. People
// use the form; an agent calls the same form as a tool. Run with `npm run demo`
// from the repository root, then open http://localhost:3000.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  createHandler,
  createRegistry,
  defineAction,
  field,
  html,
  htmlResponse,
  raw,
  renderForm,
  type SafeHtml,
} from '@pexis/server';
import { serve } from '@pexis/server/node';

const today = new Date().toISOString().slice(0, 10);
const bookings: { reference: string; name: string; date: string; party_size: number }[] = [];

const bookTable = defineAction({
  name: 'book_table',
  title: 'Book a table',
  description:
    'Reserve a table at Aster, a small restaurant. Needs a name, an email address, a date and the number of guests. Returns a booking reference.',
  risk: 'write',
  confirm: true,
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

function page(title: string, description: string, body: SafeHtml): SafeHtml {
  return html`<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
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
  return htmlResponse(page('Book a table at Aster', 'Reserve a table at Aster. A Pexis demo.', body));
}

const clientPath = fileURLToPath(import.meta.resolve('@pexis/client'));

const handler = createHandler({
  registry,
  layout: (title, body) => page(title, title, body),
  routes: {
    'GET /': () => home(),
    'GET /pexis/client.js': async () =>
      new Response(await readFile(clientPath, 'utf8'), {
        headers: { 'content-type': 'text/javascript; charset=utf-8' },
      }),
  },
});

const port = Number(process.env.PORT ?? 3000);
serve(handler, { port });
console.log(`Pexis demo running at http://localhost:${port}`);
