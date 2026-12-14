<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/admin

Pexis admin: checks, actions, recent activity, the staff audit log and plugin panels, read-only and behind a password. Changes by the site's staff are people-only actions, made by staff who sign in one by one.

```bash
npm install @pexis/admin
```

```ts
import { admin } from '@pexis/admin';
createApp({ plugins: [admin({ password: process.env.PEXIS_ADMIN_PASSWORD })] });
```

At `/pexis/admin`. Opt-in only: an app has it only when it installs it and adds it. Read-only and script-free; the password must be at least 12 characters and come from the environment. An address is locked out for 15 minutes after 10 tries; once it has signed in, only its wrong passwords count. Activity shows field names only, never values.

## Staff changes

```ts
import { admin, staffAction } from '@pexis/admin';
import { auditStore, sql } from '@pexis/data';

// After sessions() and auth({ providers }):
admin({ password: process.env.PEXIS_ADMIN_PASSWORD, staff: process.env.PEXIS_ADMIN_STAFF, audit: auditStore(db) });

// actions/hide-review.ts
export default staffAction({
  name: 'hide_review',
  title: 'Hide review',
  description: 'Hides a review from the site.',
  risk: 'write',
  input: { review: field.integer({ label: 'Review', min: 1 }) },
  record: (input) => `review:${input.review}`,
  async run(input, ctx) {
    await ctx.db.run(sql`UPDATE reviews SET hidden = 1 WHERE id = ${input.review}`);
    return { message: 'Review hidden.' };
  },
});
```

- `staff` lists user ids (`ctx.user.id`, such as `google:1098765432`) or email addresses, separated by commas. An email counts only when the sign-in provider verified it, even for an app whose user ids are email addresses: an entry with `@` is never matched as an id. Read it from the environment, never from source code; unset means nobody.
- A staff action is an ordinary action with `agents: false`. It runs only for a signed-in member of the staff list, only from a form a browser submits on the site (Fetch Metadata), and, when its risk is `irreversible`, only within five minutes of signing in. Put `requireRecentSignIn(ctx)` from `@pexis/auth` on the page with the form. `isStaff(ctx)` tells a page whether to show it.
- Every call is recorded before it runs: who, which action, which record (from `record()`, an id, never personal data), the field names and the outcome. Never the values. The log is at `/pexis/admin/audit`.
- `auditStore(db)` from `@pexis/data` keeps the log in the database; `memoryAuditStore()` keeps it in memory, for tests.

## Moderation queues

`moderationQueue({ name, title, path, pending, approve, reject })` is a plugin for content staff approve before it shows, such as reviews. It adds the staff actions `<name>_approve` and `<name>_reject` (audited by item id, never the content), a page at `path` that only staff can see, listing what waits inside `<Untrusted>` with a form per decision, and a count in the admin. `approve` and `reject` return false when the item is no longer waiting; make the change conditional on that, so two decisions at once cannot both apply. Experimental.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/admin
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
