<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://pexis.dev/brand/pexis-logo-dark.svg">
    <img src="https://pexis.dev/brand/pexis-logo-light.svg" alt="Pexis" height="56">
  </picture>
</p>

# @pexis/mail

Pexis plugin: email at `ctx.mail`, through SendGrid, Amazon SES, Resend, Postmark or SMTP, chosen by configuration. No vendor SDK is installed, and changing provider changes no code.

> **Experimental.** Still being designed: this API may change, or go, without a deprecation period. See the [API reference](https://github.com/pexis-dev/pexis/blob/main/packages/core/API.md#experimental).

```bash
npm install @pexis/mail
```

```tsx
import { configFromEnv, mail, mailer } from '@pexis/mail';

createApp({ plugins: [mail(mailer(configFromEnv(process.env)))] });

// In an action or a page's load:
await ctx.mail.send({ to: input.email, subject: 'Your booking', text: `See you on ${input.date}.`, html: <p>See you on {input.date}.</p> });
```

Set `PEXIS_MAIL_PROVIDER` to `sendgrid`, `ses`, `resend`, `postmark` or `smtp`, and `PEXIS_MAIL_FROM` to the sender (`Desk <desk@example.com>`), which the provider must allow. Each provider reads its secret under its usual name:

| Provider | Variables |
|---|---|
| SendGrid | `SENDGRID_API_KEY` |
| Amazon SES | `AWS_REGION` (or `PEXIS_MAIL_REGION`), and `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` (AWS Lambda sets these). With no key, the host's role (see below) |
| Resend | `RESEND_API_KEY` |
| Postmark | `POSTMARK_SERVER_TOKEN` |
| SMTP | `PEXIS_MAIL_SMTP_URL`: `smtps://user:password@host:465`, or `smtp://…:587` with STARTTLS |

With no provider set, development uses an outbox: nothing is sent, and each email is shown at `/pexis/mail`, where its links work. The outbox answers only on `localhost`, `127.0.0.1` or `[::1]`, and only outside production; anywhere else it is a 404. In production, no provider is an error at startup, so mail is never dropped silently.

Every email has a plain-text body and a one-line subject, and its addresses are checked. The HTML body is JSX, escaped like a page. SES requests are signed (AWS Signature Version 4) in Web Crypto, so every provider but SMTP runs on Node, Bun and Cloudflare Workers; SMTP needs Node or Bun, and TLS except to a server on the same machine. `send` throws `MailError`, whose message names the provider and status and never an address or the content.

**SES without a key.** On AWS, leave the keys out and give the server a role that allows `ses:SendEmail`. Pexis then gets short-lived credentials the way the AWS SDKs do: from the container endpoint on ECS and Fargate (`AWS_CONTAINER_CREDENTIALS_RELATIVE_URI` or `AWS_CONTAINER_CREDENTIALS_FULL_URI`, set by the platform), or else from EC2 instance metadata (IMDSv2), and fetches new ones before they expire. `AWS_REGION` is still needed. A container on EC2 reaches instance metadata only when the instance's hop limit (`HttpPutResponseHopLimit`) is 2 or more. Credentials are never logged.

**Outside a request**, such as in a background job, use the mailer itself: `const sender = mailer(configFromEnv(process.env))`, pass `mail(sender)` to the app, and call `await sender.send(...)` in the job. `mailer()` returns `null` when no provider is set, and the development outbox exists only inside the app, so a job checks for `null`.

With `@pexis/auth`'s password sign-in, the plugin also sends password-reset links.

## More

- The API reference, every export with its options, defaults and examples: https://pexis.dev/docs/packages/mail
- The guide for building with Pexis: [`AGENTS.md` in the `@pexis/core` package](https://github.com/pexis-dev/pexis/blob/main/packages/core/AGENTS.md)
- Source, issues and the other packages: https://github.com/pexis-dev/pexis

MIT licensed. Part of [Pexis](https://github.com/pexis-dev/pexis/blob/main/README.md), by Intelligant AI.
