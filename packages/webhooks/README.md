<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/webhooks

Pexis plugin: receives signed webhooks from services such as Stripe and GitHub. It checks each signature, refuses old and repeated deliveries, and runs each event once.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/webhooks
```

```ts
import { webhookStore } from '@pexis/data';
import { defineWebhook, stripe, webhooks } from '@pexis/webhooks';

export const payments = defineWebhook({
  name: 'stripe',
  path: '/webhooks/stripe',
  verify: stripe(process.env.STRIPE_WEBHOOK_SECRET),
  async handle(ctx, event) {
    const { type, data } = event.json as { type: string; data: { object: { id: string } } };
    if (type === 'checkout.session.completed') await ctx.enqueue(fulfill, { session: data.object.id }, { key: data.object.id });
  },
});

createApp({ plugins: [webhooks({ webhooks: [payments], store: webhookStore(db) })] });
```

Verifiers for Stripe (`stripe()`), GitHub (`github()`) and Standard Webhooks (`standardWebhooks()`, used by Svix, Resend, Clerk and others) are built in. Each takes the secret from an environment variable, or several secrets while you rotate. The signature is checked over the raw body, within the app's body limit, in constant time. A delivery signed more than five minutes ago is refused. Each event is handled once, by its id and by its body, so retries and replays don't run twice, even under a new GitHub delivery id (GitHub signs neither the id nor a timestamp, so a GitHub delivery without an id is refused). A handler that throws answers 500 and gives the event back, so the service's retry runs it.

Webhooks are not actions: they have no form, no agent tool and no person, and the signature is their only permission. A webhook without a secret answers 503 in development and stops the app from starting in production. Bodies are never logged, and error messages have the body's values removed. Services wait only seconds, so put slow work in a background job (`@pexis/jobs`).

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/webhooks
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
