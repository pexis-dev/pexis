// @vitest-environment happy-dom
// Conformance for "Updating part of the page": the server's page, the browser
// library and the server's fragment, wired together. A submission goes to the
// real action endpoint, the region is swapped, and the form that comes back
// still describes the same tool.
import { beforeAll, describe, expect, it } from 'vitest';
import { formToTool } from '../../client/src/index.js';
import { updateInPlace } from '../../client/src/in-place.js';
import { ActionForm, Region, createApp, defineAction, definePage, describeAction, field } from '../../core/src/index.js';

const origin = location.origin;
const note = defineAction({
  name: 'save_note',
  title: 'Save a note',
  description: 'Saves a note and returns its number.',
  risk: 'write',
  public: true,
  input: { title: field.text({ label: 'Title', min: 3, max: 40 }), pinned: field.boolean({ label: 'Pinned' }) },
  run: (input) => {
    saved.push(input.title);
    return { message: `Saved “${input.title}” as note ${saved.length}.` };
  },
});
const saved: string[] = [];
const page = definePage({
  path: '/',
  head: { title: 'Notes', description: 'Notes.' },
  render: () => (
    <Region id="note">
      <ul>{saved.map((t) => <li>{t}</li>)}</ul>
      <ActionForm action={note} target="note" />
    </Region>
  ),
});
const app = createApp({ origin, pages: [page], actions: [note] });
const sent: Request[] = [];

beforeAll(async () => {
  const html = await (await app.fetch(new Request(`${origin}/`))).text();
  document.body.innerHTML = /<main>([\s\S]*)<\/main>/.exec(html)![1]!;
  // The page's fetch is the app itself, with the headers a same-origin fetch carries.
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } });
    sent.push(request.clone());
    return app.fetch(request);
  }) as typeof fetch;
  updateInPlace(document);
});

const submit = async (title: string) => {
  const form = document.querySelector<HTMLFormElement>('#note form')!;
  form.querySelector<HTMLInputElement>('[name="title"]')!.value = title;
  form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button') }));
  for (let i = 0; i < 20 && document.getElementById('note')!.hasAttribute('aria-busy'); i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 0));
};

describe('updating part of the page, end to end', () => {
  it('reads the same tool before and after a swap', async () => {
    const before = formToTool(document.querySelector('form')!);
    expect(before).toEqual(describeAction(note));
    await submit('Shopping');
    expect(sent.at(-1)!.headers.get('px-target')).toBe('note');
    expect(sent.at(-1)!.headers.get('px-page')).toBe(location.pathname + location.search);
    expect(document.querySelector('#note .px-result')!.textContent).toBe('Saved “Shopping” as note 1.');
    // Just above the form that was sent, after the list, marked as a success.
    expect(document.querySelector('#note form')!.previousElementSibling).toBe(document.querySelector('#note .px-result'));
    expect(document.querySelector('#note .px-result')!.getAttribute('data-kind')).toBe('ok');
    // The region came back as the page now renders it: the list shows the note.
    expect([...document.querySelectorAll('#note li')].map((li) => li.textContent)).toEqual(['Shopping']);
    expect(formToTool(document.querySelector('#note form')!)).toEqual(before);
    expect(document.activeElement).toBe(document.querySelector('#note .px-result'));
  });

  it('shows the server’s errors in place and focuses the field', async () => {
    // Too short for the server; happy-dom does not run the browser's own check here.
    await submit('ab');
    const field = document.getElementById('note-title')!;
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(document.getElementById('note-title-error')!.textContent).not.toBe('');
    expect(document.activeElement).toBe(field);
    expect(formToTool(document.querySelector('#note form')!)).toEqual(describeAction(note));
  });
});
