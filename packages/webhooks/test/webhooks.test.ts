import { createHmac } from 'node:crypto';
import { createApp } from '@pexis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineWebhook, github, memoryWebhookStore, standardWebhooks, stripe, webhooks, type Verifier, type WebhookEvent } from '../src/index.js';
import { checkWebhookStore } from './store-contract.js';

const ORIGIN = 'https://shop.example';
const STRIPE_SECRET = 'whsec_test_stripe_secret';
const GITHUB_SECRET = 'a github secret';
// A Standard Webhooks secret: whsec_ and 24 random bytes in base64.
const STANDARD_SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const hmac = (secret: string | Buffer, data: string, encoding: 'hex' | 'base64') => createHmac('sha256', secret).update(data).digest(encoding);
const seconds = () => Math.floor(Date.now() / 1000);

function stripeRequest(body: string, opts: { secret?: string; at?: number; path?: string; headers?: Record<string, string> } = {}) {
  const t = opts.at ?? seconds();
  const signature = `t=${t},v1=${hmac(opts.secret ?? STRIPE_SECRET, `${t}.${body}`, 'hex')}`;
  return new Request(`${ORIGIN}${opts.path ?? '/webhooks/stripe'}`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': signature, ...opts.headers } });
}

function makeApp(opts: { fail?: boolean; verify?: Verifier } = {}) {
  const handled: WebhookEvent[] = [];
  let failing = opts.fail ?? false;
  const handle = (_ctx: unknown, event: WebhookEvent) => {
    handled.push(event);
    if (failing) throw new Error(`could not fulfill ${(event.json as { data?: { email?: string } } | undefined)?.data?.email ?? 'it'}`);
  };
  const app = createApp({
    origin: ORIGIN,
    plugins: [
      webhooks({
        store: memoryWebhookStore(),
        webhooks: [
          defineWebhook({ name: 'stripe', path: '/webhooks/stripe', verify: opts.verify ?? stripe(STRIPE_SECRET), handle }),
          defineWebhook({ name: 'github', path: '/webhooks/github', verify: github(GITHUB_SECRET), handle }),
          defineWebhook({ name: 'resend', path: '/webhooks/resend', verify: standardWebhooks(STANDARD_SECRET), handle }),
        ],
      }),
    ],
  });
  return { app, handled, recover: () => (failing = false) };
}

describe('a webhook store', () => {
  it('in memory, keeps the store contract', async () => {
    await checkWebhookStore(memoryWebhookStore());
  });
});

describe('verifiers, against the services’ own examples', () => {
  it('GitHub: the example in GitHub’s documentation verifies', async () => {
    // docs.github.com, "Validating webhook deliveries": the secret, payload and signature it gives.
    const request = new Request(`${ORIGIN}/`, {
      method: 'POST',
      headers: { 'x-hub-signature-256': 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17', 'x-github-delivery': 'd-1' },
    });
    expect(await github("It's a Secret to Everybody").verify(request, 'Hello, World!', Date.now())).toEqual({ ok: true, id: 'd-1' });
    expect(await github("It's a Secret to Everybody").verify(request, 'Hello, World?', Date.now())).toEqual({ ok: false, reason: 'signature' });
  });

  it('Standard Webhooks: the example in Svix’s documentation verifies', async () => {
    const request = new Request(`${ORIGIN}/`, {
      method: 'POST',
      headers: { 'webhook-id': 'msg_p5jXN8AQM9LWM0D4loKWxJek', 'webhook-timestamp': '1614265330', 'webhook-signature': 'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=' },
    });
    const verify = standardWebhooks(STANDARD_SECRET);
    expect(await verify.verify(request, '{"test": 2432232314}', 1614265330_000)).toEqual({ ok: true, id: 'msg_p5jXN8AQM9LWM0D4loKWxJek' });
    // The same delivery an hour later is too old.
    expect(await verify.verify(request, '{"test": 2432232314}', 1614265330_000 + 3_600_000)).toEqual({ ok: false, reason: 'expired' });
  });

  it('accept any of several secrets during a rotation, and refuse malformed headers', async () => {
    const body = '{"id":"evt_1"}';
    expect(await stripe(['whsec_new', STRIPE_SECRET]).verify(stripeRequest(body), body, Date.now())).toEqual({ ok: true, id: 'evt_1' });
    for (const header of ['', 't=1', 'v1=abc', 't=x,v1=00', `t=${seconds()},v1=zz`]) {
      const request = new Request(`${ORIGIN}/`, { method: 'POST', headers: { 'stripe-signature': header } });
      expect(await stripe(STRIPE_SECRET).verify(request, body, Date.now())).toEqual({ ok: false, reason: 'signature' });
    }
  });

  it('are not set up without a secret', () => {
    expect(stripe(undefined).configured).toBe(false);
    expect(github('').configured).toBe(false);
    expect(standardWebhooks([]).configured).toBe(false);
  });
});

describe('webhooks', () => {
  it('runs a Stripe event once, and answers repeats without running them again', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
    const first = await app.fetch(stripeRequest(body));
    expect(first.status).toBe(200);
    expect(handled).toEqual([{ id: 'evt_1', text: body, json: { id: 'evt_1', type: 'checkout.session.completed' } }]);
    // Stripe retries with a new signature and timestamp; the event id is the same.
    const again = await app.fetch(stripeRequest(body, { at: seconds() + 1 }));
    expect(again.status).toBe(200);
    expect(await again.text()).toBe('Already received.');
    expect(handled).toHaveLength(1);
  });

  it('refuses a bad signature, a wrong secret and an old timestamp, running nothing', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ id: 'evt_2' });
    const tampered = stripeRequest(body);
    const forged = await app.fetch(new Request(tampered, { body: JSON.stringify({ id: 'evt_2', amount: 1 }) }));
    expect(forged.status).toBe(401);
    expect((await app.fetch(stripeRequest(body, { secret: 'whsec_someone_else' }))).status).toBe(401);
    const old = await app.fetch(stripeRequest(body, { at: seconds() - 301 }));
    expect(old.status).toBe(401);
    expect(await old.text()).toMatch(/too old/);
    expect((await app.fetch(new Request(`${ORIGIN}/webhooks/stripe`, { method: 'POST', body }))).status).toBe(401);
    expect(handled).toEqual([]);
  });

  it('verifies GitHub deliveries and refuses a repeated delivery id', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ action: 'opened' });
    const send = () =>
      app.fetch(new Request(`${ORIGIN}/webhooks/github`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-github-delivery': 'abc-123', 'x-hub-signature-256': `sha256=${hmac(GITHUB_SECRET, body, 'hex')}` } }));
    expect((await send()).status).toBe(200);
    expect(await (await send()).text()).toBe('Already received.');
    expect(handled.map((e) => e.id)).toEqual(['abc-123']);
  });

  it('refuses a GitHub body sent again under a new delivery id, or with none', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ action: 'opened', number: 7 });
    const signed = { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmac(GITHUB_SECRET, body, 'hex')}` };
    const send = (headers: Record<string, string>) => app.fetch(new Request(`${ORIGIN}/webhooks/github`, { method: 'POST', body, headers }));
    expect((await send({ ...signed, 'x-github-delivery': 'first' })).status).toBe(200);
    // The delivery id is not signed, so a replay can choose any.
    expect(await (await send({ ...signed, 'x-github-delivery': 'made-up' })).text()).toBe('Already received.');
    expect((await send(signed)).status).toBe(401);
    expect(handled.map((e) => e.id)).toEqual(['first']);
  });

  it('refuses a signed body sent again when the scheme gives no event id', async () => {
    // A Stripe body without an id, replayed inside the five minutes with a new signature.
    const { app, handled } = makeApp();
    const body = JSON.stringify({ type: 'ping' });
    expect((await app.fetch(stripeRequest(body))).status).toBe(200);
    expect(await (await app.fetch(stripeRequest(body, { at: seconds() + 1 }))).text()).toBe('Already received.');
    expect(handled).toHaveLength(1);
  });

  it('gives the body back too when a handler fails, so a GitHub redelivery runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, handled, recover } = makeApp({ fail: true });
    const body = JSON.stringify({ action: 'closed' });
    const send = () => app.fetch(new Request(`${ORIGIN}/webhooks/github`, { method: 'POST', body, headers: { 'x-github-delivery': 'd-9', 'x-hub-signature-256': `sha256=${hmac(GITHUB_SECRET, body, 'hex')}` } }));
    expect((await send()).status).toBe(500);
    recover();
    expect((await send()).status).toBe(200);
    expect(await (await send()).text()).toBe('Already received.');
    expect(handled).toHaveLength(2);
  });

  it('verifies Standard Webhooks deliveries', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ type: 'email.delivered' });
    const t = String(seconds());
    const key = Buffer.from(STANDARD_SECRET.slice(6), 'base64');
    const response = await app.fetch(
      new Request(`${ORIGIN}/webhooks/resend`, { method: 'POST', body, headers: { 'webhook-id': 'msg_1', 'webhook-timestamp': t, 'webhook-signature': `v1,${hmac(key, `msg_1.${t}.${body}`, 'base64')}` } }),
    );
    expect(response.status).toBe(200);
    expect(handled.map((e) => e.id)).toEqual(['msg_1']);
  });

  it('gives a failed event back, so the service’s retry runs it, and never logs the body', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, handled, recover } = makeApp({ fail: true });
    const body = JSON.stringify({ id: 'evt_3', data: { email: 'ada@example.com' } });
    const failed = await app.fetch(stripeRequest(body));
    expect(failed.status).toBe(500);
    const logged = error.mock.calls.flat().map(String).join(' ');
    expect(logged).toContain('Webhook "stripe" failed for event evt_3');
    expect(logged).not.toContain('ada@example.com');
    recover();
    expect((await app.fetch(stripeRequest(body))).status).toBe(200);
    expect(handled).toHaveLength(2);
  });

  it('refuses a POST from another site’s page before reading it', async () => {
    const { app, handled } = makeApp();
    const body = JSON.stringify({ id: 'evt_4' });
    const response = await app.fetch(stripeRequest(body, { headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }));
    expect(response.status).toBe(403);
    expect(handled).toEqual([]);
  });

  it('refuses a body over the app’s limit', async () => {
    const { app } = makeApp();
    const body = JSON.stringify({ id: 'evt_5', pad: 'x'.repeat(1_000_001) });
    expect((await app.fetch(stripeRequest(body))).status).toBe(413);
  });

  it('without a secret, answers 503 in development and refuses to start in production', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { app, handled } = makeApp({ verify: stripe(undefined) });
    expect(warn.mock.calls.flat().join(' ')).toMatch(/Webhook "stripe" has no Stripe secret/);
    expect((await app.fetch(stripeRequest('{"id":"evt_6"}'))).status).toBe(503);
    expect(handled).toEqual([]);
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => makeApp({ verify: stripe(undefined) })).toThrow(/has no Stripe secret/);
  });

  it('refuses definitions it cannot serve', () => {
    const verify = stripe(STRIPE_SECRET);
    const handle = () => {};
    expect(() => defineWebhook({ name: 'Stripe', path: '/w', verify, handle })).toThrow(/must start with a lowercase letter/);
    expect(() => defineWebhook({ name: 'w', path: 'webhooks', verify, handle })).toThrow(/must start with "\/"/);
    expect(() => defineWebhook({ name: 'w', path: '/webhooks/:id', verify, handle })).toThrow(/no parameters/);
    const hook = defineWebhook({ name: 'w', path: '/w', verify, handle });
    expect(() => webhooks({ webhooks: [hook, hook] })).toThrow(/two webhooks are named "w"/);
  });
});
