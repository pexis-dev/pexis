<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/jobs

Pexis plugin: background jobs that run after the response, retry with backoff, run on a schedule, and act for the person who enqueued them.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/jobs
```

```ts
import { field } from '@pexis/core';
import { jobStore } from '@pexis/data';
import { defineJob, jobs } from '@pexis/jobs';

export const sendReceipt = defineJob({
  name: 'send_receipt',
  input: { booking: field.text({ label: 'Booking' }) },
  async run(ctx, input) {
    const to = ctx.user?.email; // the person who enqueued it
    if (!to) return;
    await ctx.mail.send({ to, subject: 'Your booking', text: `Reference ${input.booking}.` });
  },
});

createApp({ plugins: [data({ db }), sessions(), mail(sender), jobs({ jobs: [sendReceipt], store: jobStore(db), loadUser: (id) => findUser(db, id) })] });

// In an action's run():
await ctx.enqueue(sendReceipt, { booking: reference }, { key: reference });
```

A job runs inside a request the app makes to itself, so `ctx.db`, `ctx.call` and `ctx.mail` work as in an action. It acts for the person who enqueued it: `ctx.user` is that person, and `ctx.agent` says it is a job (`clientId` `job:send_receipt`), so the core refuses actions that need approval or are for people only, and staff actions refuse it. A scheduled job (`everySeconds`) acts for no one.

Pass `loadUser`, the same loader the app uses elsewhere (such as `oauthServer({ loadUser })`). It looks the person up again before each attempt: `ctx.user` is them as they are now, and when it returns null, for an account deleted or banned since, the job fails without running. Without `loadUser`, a job runs as the person was when it was enqueued, even after they lose their roles.

Jobs run at least once: a failed attempt is retried 30 seconds later, then 1, 2 and 4 minutes, up to an hour apart, five attempts by default; an attempt that runs out of time (`timeoutSeconds`, 60 by default) or whose server stops runs again. Make a job's work safe to repeat. When the server stops (a deploy, or `pexis dev` reloading), `ctx.signal` is aborted in running jobs and each attempt cut off is recorded at once, to run again as soon as a server is back, so pass `ctx.signal` to `fetch` and `spawn`. `key` stops the same work being enqueued twice. Input values are deleted when a job finishes and never logged. A failed attempt is recorded by the error's name only, such as `TypeError in job send_receipt (attempt 2)`, never its message, which can quote input values. The admin shows counts and the latest failures.

On a Node or Bun server, a job enqueued without `delaySeconds` starts as soon as the response is sent, in the same process. Other due jobs run on the app's tick: every 30 seconds on Node and Bun, on a Cron Trigger on Cloudflare Workers, and on a scheduled event on AWS Lambda. Pass `store: jobStore(db)` from `@pexis/data` when several servers share the work, or jobs must survive a restart.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/jobs
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
