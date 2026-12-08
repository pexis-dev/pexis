// @vitest-environment happy-dom
// Conformance for "Text while an action runs": the server's page, the browser
// library and the server's streamed reply, wired together. The text shows as
// escaped text while the action runs, and the region ends as the page renders it.
import { beforeAll, describe, expect, it } from 'vitest';
import { updateInPlace } from '../../client/src/in-place.js';
import { ActionForm, Region, createApp, css, defineAction, definePage, field } from '../../core/src/index.js';

const origin = location.origin;
const answers: string[] = [];
// Only answers use it, so the page has no rules for it until the first one.
const answer = css`color: rebeccapurple;`;
let release!: () => void;
const ask = defineAction({
  name: 'ask',
  title: 'Ask',
  description: 'Answers a question.',
  risk: 'write',
  public: true,
  input: { question: field.text({ label: 'Question', max: 200 }) },
  run: async (input, ctx) => {
    ctx.partial('Maple Street <b>has</b>');
    ctx.partial('Maple Street <b>has</b> the best yield.');
    await new Promise<void>((resolve) => (release = resolve));
    answers.push(`${input.question}: Maple Street.`);
    return { message: 'Answered.' };
  },
});
const page = definePage({
  path: '/',
  head: { title: 'Assistant', description: 'Assistant.' },
  render: () => (
    <Region id="chat">
      {answers.map((a) => <p class={answer}>{a}</p>)}
      <ActionForm action={ask} target="chat" />
    </Region>
  ),
});
const app = createApp({ origin, pages: [page], actions: [ask] });

beforeAll(async () => {
  const html = await (await app.fetch(new Request(`${origin}/`))).text();
  document.head.innerHTML = /<head>([\s\S]*)<\/head>/.exec(html)![1]!;
  document.body.innerHTML = /<main>([\s\S]*)<\/main>/.exec(html)![1]!;
  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(String(input), { ...init, headers: { ...(init?.headers as Record<string, string>), origin, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded' } });
    return app.fetch(request);
  }) as typeof fetch;
  updateInPlace(document);
});

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe('text while an action runs, end to end', () => {
  it('shows the text as escaped text, then the region as the page renders it', async () => {
    const form = document.querySelector<HTMLFormElement>('#chat form')!;
    form.querySelector<HTMLInputElement>('[name="question"]')!.value = 'Best yield?';
    form.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: form.querySelector('button') }));
    await until(() => document.querySelector('#chat .px-partial')?.textContent === 'Maple Street <b>has</b> the best yield.');
    const partial = document.querySelector('#chat .px-partial')!;
    expect(partial.textContent).toBe('Maple Street <b>has</b> the best yield.');
    expect(partial.querySelector('b')).toBeNull();
    expect(document.getElementById('chat')!.getAttribute('aria-busy')).toBe('true');
    release();
    await until(() => !document.getElementById('chat')!.hasAttribute('aria-busy'));
    expect(document.querySelector('#chat .px-partial')).toBeNull();
    expect(document.querySelector(`#chat .${answer.className}`)!.textContent).toBe('Best yield?: Maple Street.');
    expect(document.activeElement).toBe(document.querySelector('#chat .px-result'));
    // The answer's class was new to the page: its rules came with the result.
    expect(document.head.querySelector(`style[px-sheets="${answer.className}"]`)).not.toBeNull();
  });
});
