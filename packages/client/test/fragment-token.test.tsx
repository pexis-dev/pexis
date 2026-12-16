// PEX-150: links whose one-time token is in the fragment had no supported page.
import { createApp, defineAction, definePage, field } from '@pexis/core';
import { describe, expect, it } from 'vitest';
import { FragmentToken, fragmentTokens } from '../src/plugin.js';

const origin = 'https://example.com';
const verify = defineAction({
  name: 'verify_email',
  title: 'Verify email',
  description: 'Checks the emailed token.',
  risk: 'write',
  public: true,
  agents: false,
  input: { token: field.text({ label: 'Token', hidden: true, max: 200 }) },
  run: () => ({ message: 'Verified.' }),
});
const page = definePage({
  path: '/verify',
  head: { title: 'Verify', description: 'Verifies an email.' },
  render: () => (
    <FragmentToken action={verify} field="token">
      <p>Turn on JavaScript and open the link again.</p>
    </FragmentToken>
  ),
});
const plain = definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Home</p> });

describe('FragmentToken', () => {
  const app = createApp({ origin, pages: [page, plain], actions: [verify], plugins: [fragmentTokens()] });

  it('renders the message and a hidden people-only form, and loads the script only there', async () => {
    const html = await (await app.fetch(new Request(`${origin}/verify`))).text();
    expect(html).toMatch(/<div data-fragment-token="token"><div data-fragment-message><p>Turn on JavaScript and open the link again\.<\/p><\/div><div hidden><form method="post" action="\/actions\/verify_email"[^>]*px-agent="exclude"/);
    expect(html).toMatch(/<div hidden><div class="px-field[^"]*">.*<input type="text" id="verify_email-token" name="token" required maxlength="200" value="">/s);
    expect(html).toMatch(/<script type="module" src="\/pexis\/fragment-token\.js\?v=[^"]+" nonce="[^"]+"><\/script>/);
    expect(await (await app.fetch(new Request(`${origin}/`))).text()).not.toContain('fragment-token.js');
    const script = await app.fetch(new Request(`${origin}/pexis/fragment-token.js`));
    expect(await script.text()).toContain('history.replaceState');
  });

  it('refuses an action agents could call, or a field that is not hidden text', async () => {
    const agentish = defineAction({ ...verify, name: 'verify_agentish', agents: true });
    const visible = defineAction({ ...verify, name: 'verify_visible', input: { token: field.text({ label: 'Token' }) } });
    for (const [action, problem] of [[agentish, /people-only write action/], [visible, /hidden text field/]] as const) {
      const bad = definePage({ path: '/bad', head: { title: 'Bad', description: 'Bad.' }, render: () => <FragmentToken action={action} field="token" /> });
      const errors: unknown[] = [];
      const original = console.error;
      console.error = (...args: unknown[]) => errors.push(args.join(' '));
      try {
        const res = await createApp({ origin, pages: [bad], actions: [action], plugins: [fragmentTokens()] }).fetch(new Request(`${origin}/bad`));
        expect(res.status).toBe(500);
      } finally {
        console.error = original;
      }
      expect(String(errors)).toMatch(problem);
    }
  });
});
