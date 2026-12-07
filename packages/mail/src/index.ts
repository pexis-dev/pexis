// Email, chosen by configuration like databases and models: the app names a
// provider in the environment and never imports a vendor's SDK. Every provider
// is one HTTPS request built here (SMTP is a socket), so nothing extra is
// installed and nothing changes in code when the provider does.
//
// Addresses, subjects and bodies are never logged: they hold personal data,
// and sign-in mail holds one-time links.

import { definePlugin, escapeHtml, html, raw, renderToString, type Context, type Markup, type Plugin } from '@pexis/core';
import { postmark, resend, sendgrid } from './http.js';
import { MailError, parseSender, type OutgoingEmail } from './shared.js';
import { hostCredentials } from './aws-credentials.js';
import { ses, type AwsCredentials } from './ses.js';
import { smtp } from './smtp.js';

export { MailError, parseSender, type AwsCredentials, type OutgoingEmail };

/** One email to send. */
export interface Email {
  /** Who it goes to: one address, or up to 50. */
  to: string | readonly string[];
  /** The subject line: one line, at most 200 characters. */
  subject: string;
  /** The plain-text body. Always sent: some people read only text, and it is what spam filters expect. */
  text: string;
  /**
   * An HTML body as well, written with JSX or html``, so everything in it is
   * escaped like a page. Keep it simple: mail programs support little CSS.
   */
  html?: Markup;
  /** Where replies go, when not to the sender. */
  replyTo?: string;
}

/** Sends email. From mailer(), or outbox() for development and tests. */
export interface Mailer {
  /** The provider's name, such as "sendgrid". */
  readonly provider: string;
  /** Sends one email. Throws MailError when the provider refuses it or cannot be reached. */
  send(email: Email): Promise<void>;
}

/** The providers mailer() knows. */
export type MailProvider = 'sendgrid' | 'ses' | 'resend' | 'postmark' | 'smtp' | 'outbox';

/**
 * Which provider sends mail, and its settings. From configFromEnv(), so
 * secrets stay in the environment.
 */
export interface MailConfig {
  /** The provider. */
  provider: MailProvider;
  /** The sender: `desk@example.com` or `Example Desk <desk@example.com>`. The provider must allow this address. */
  from: string;
  /** The API key or server token, for sendgrid, resend and postmark. */
  key?: string;
  /** The AWS region, for ses. */
  region?: string;
  /**
   * AWS credentials, for ses: a key pair, or a function called before each
   * email that returns current ones, for credentials that expire.
   * configFromEnv() gives such a function for the host's role when no key is set.
   */
  credentials?: AwsCredentials | (() => Promise<AwsCredentials>);
  /** The SMTP server, for smtp: `smtps://user:password@host:465`, or `smtp://…:587` with STARTTLS. */
  url?: string;
}

const PROVIDERS: readonly MailProvider[] = ['sendgrid', 'ses', 'resend', 'postmark', 'smtp', 'outbox'];
const KEYS: Partial<Record<MailProvider, string>> = { sendgrid: 'SENDGRID_API_KEY', resend: 'RESEND_API_KEY', postmark: 'POSTMARK_SERVER_TOKEN' };

/**
 * Reads the mail configuration from environment variables:
 * PEXIS_MAIL_PROVIDER (sendgrid, ses, resend, postmark, smtp or outbox) and
 * PEXIS_MAIL_FROM, plus each provider's own secret under its usual name:
 * SENDGRID_API_KEY, RESEND_API_KEY, POSTMARK_SERVER_TOKEN; for ses
 * AWS_REGION (or PEXIS_MAIL_REGION), AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY
 * and AWS_SESSION_TOKEN, which AWS Lambda sets, or with no key the host's role
 * (the ECS container endpoint, or EC2 instance metadata), fetched at the first
 * email and again before it expires; for smtp PEXIS_MAIL_SMTP_URL.
 * Returns null when PEXIS_MAIL_PROVIDER is unset. Throws, naming the missing
 * variable, when a provider is set without what it needs.
 *
 * @param env The environment variables, usually process.env.
 * @returns The configuration, or null when no provider is set.
 * @example
 * ```ts
 * // PEXIS_MAIL_PROVIDER=sendgrid PEXIS_MAIL_FROM="Desk <desk@example.com>" SENDGRID_API_KEY=…
 * plugins: [mail(mailer(configFromEnv(process.env)))]
 * ```
 */
export function configFromEnv(env: Record<string, string | undefined>): MailConfig | null {
  const provider = env.PEXIS_MAIL_PROVIDER?.trim().toLowerCase();
  if (!provider) return null;
  if (!PROVIDERS.includes(provider as MailProvider)) throw new Error(`PEXIS_MAIL_PROVIDER is "${provider}". Use one of: ${PROVIDERS.join(', ')}.`);
  const p = provider as MailProvider;
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`PEXIS_MAIL_PROVIDER is ${p}, so ${name} must be set too.`);
    return value;
  };
  const from = p === 'outbox' ? (env.PEXIS_MAIL_FROM?.trim() || 'Development <dev@localhost>') : need('PEXIS_MAIL_FROM');
  const keyName = KEYS[p];
  if (keyName) return { provider: p, from, key: need(keyName) };
  if (p === 'ses') {
    const region = env.PEXIS_MAIL_REGION?.trim() || need('AWS_REGION');
    // No key at all means the host's role; half a key pair is a mistake to name.
    if (!env.AWS_ACCESS_KEY_ID?.trim() && !env.AWS_SECRET_ACCESS_KEY?.trim()) return { provider: p, from, region, credentials: hostCredentials(env) };
    const sessionToken = env.AWS_SESSION_TOKEN?.trim();
    return { provider: p, from, region, credentials: { accessKeyId: need('AWS_ACCESS_KEY_ID'), secretAccessKey: need('AWS_SECRET_ACCESS_KEY'), ...(sessionToken ? { sessionToken } : {}) } };
  }
  if (p === 'smtp') return { provider: p, from, url: need('PEXIS_MAIL_SMTP_URL') };
  return { provider: p, from };
}

/** A provider's sending function, given an email that passed the checks. */
type Send = (email: OutgoingEmail) => Promise<void>;

/**
 * The mailer for a configuration, or null for null, so an app without mail
 * configured gets the development outbox from mail().
 *
 * @param config From configFromEnv(), or written out.
 * @returns A mailer, or null.
 */
export function mailer(config: MailConfig | null): Mailer | null {
  if (!config) return null;
  if (config.provider === 'outbox') return outbox(config.from);
  checkSender(config.from);
  const send: Send =
    config.provider === 'sendgrid' ? sendgrid(required(config.key, 'key'))
    : config.provider === 'resend' ? resend(required(config.key, 'key'))
    : config.provider === 'postmark' ? postmark(required(config.key, 'key'))
    : config.provider === 'ses' ? ses(required(config.region, 'region'), required(config.credentials, 'credentials'))
    : config.provider === 'smtp' ? smtp(required(config.url, 'url'))
    : unknownProvider(config.provider);
  return { provider: config.provider, send: async (email) => send(await prepare(config.from, email)) };
}

function required<T>(value: T | undefined, name: string): T {
  if (value === undefined || value === '') throw new Error(`mailer(): this provider needs ${name}.`);
  return value;
}

function unknownProvider(provider: string): never {
  throw new Error(`mailer(): unknown provider "${provider}". Use one of: ${PROVIDERS.join(', ')}.`);
}

/**
 * A mailer that sends nothing and keeps each email in memory, newest last:
 * for development, where mail() shows them at /pexis/mail, and for tests.
 * Keeps the last 50.
 *
 * @param from The sender to record.
 */
export function outbox(from = 'Development <dev@localhost>'): Mailer & { readonly sent: OutgoingEmail[] } {
  const sent: OutgoingEmail[] = [];
  return {
    provider: 'outbox',
    sent,
    async send(email) {
      sent.push(await prepare(from, email));
      if (sent.length > 50) sent.shift();
    },
  };
}

// --- Checks ---------------------------------------------------------------------------

// The HTML definition of a valid email address, as type="email" checks it.
const ADDRESS = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const isAddress = (text: string) => text.length <= 254 && ADDRESS.test(text);

function checkSender(from: string): void {
  // A line break in a header would let it start new headers.
  if (/[\r\n]/.test(from) || !isAddress(parseSender(from).email)) throw new Error('Mail: PEXIS_MAIL_FROM must be an address, or "Name <address>", on one line.');
}

async function prepare(from: string, email: Email): Promise<OutgoingEmail> {
  const to = typeof email.to === 'string' ? [email.to] : [...email.to];
  if (to.length === 0 || to.length > 50) throw new Error('Mail: send to between 1 and 50 addresses.');
  if (!to.every(isAddress)) throw new Error('Mail: a "to" address is not a valid email address.');
  if (email.replyTo !== undefined && !isAddress(email.replyTo)) throw new Error('Mail: replyTo is not a valid email address.');
  const subject = email.subject.trim();
  if (!subject || subject.length > 200 || /[\r\n]/.test(subject)) throw new Error('Mail: the subject must be one line of 1 to 200 characters.');
  if (!email.text.trim()) throw new Error('Mail: give the email a plain-text body.');
  const rendered = email.html === undefined ? undefined : await renderToString(email.html);
  return { from, to, subject, text: email.text, ...(rendered ? { html: rendered } : {}), ...(email.replyTo ? { replyTo: email.replyTo } : {}) };
}

// --- The plugin -------------------------------------------------------------------------

declare module '@pexis/core' {
  interface Context {
    /** Sends email. From @pexis/mail. */
    readonly mail: Mailer;
  }
}

const OUTBOX_PATH = '/pexis/mail';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
declare const process: { env: Record<string, string | undefined> };

function production(): boolean {
  try {
    // Read from the environment, not replaced by a build: on Node and Bun this
    // package is not bundled, so a build's define never reaches it, and the
    // built server sets NODE_ENV to production when it is unset. Written out in
    // full so a Workers build, which bundles every package, can replace it.
    return process.env.NODE_ENV === 'production';
  } catch {
    return false;
  }
}

/**
 * Adds `ctx.mail` to every request, and sends @pexis/auth's sign-in email
 * (password resets) when that plugin is installed too.
 *
 * With null (no PEXIS_MAIL_PROVIDER), development uses an outbox: nothing is
 * sent, and each email is shown at /pexis/mail, so links in it can be
 * followed. The outbox answers only when the site and the request are on
 * localhost, and 404 anywhere else. In production, null or an outbox is an
 * error at startup, so mail is never silently dropped.
 *
 * @experimental
 * @param sender From mailer(), or outbox() in tests.
 * @example
 * ```ts
 * import { configFromEnv, mail, mailer } from '@pexis/mail';
 *
 * createApp({ plugins: [sessions(), mail(mailer(configFromEnv(process.env))), auth({ … })] });
 *
 * // In an action:
 * await ctx.mail.send({ to: input.email, subject: 'Your booking', text: `See you on ${input.date}.` });
 * ```
 */
export function mail(sender: Mailer | null): Plugin {
  return definePlugin({
    name: 'mail',
    setup(api) {
      const chosen = sender ?? (production() ? null : outbox());
      if (!chosen || (chosen.provider === 'outbox' && production())) {
        throw new Error('mail(): no mail provider is configured, and this is production, where an outbox would drop every email. Set PEXIS_MAIL_PROVIDER and PEXIS_MAIL_FROM.');
      }
      api.use(async (ctx: Context, next) => {
        Object.defineProperty(ctx, 'mail', { configurable: true, enumerable: false, value: chosen });
        return next();
      });
      const kept = (chosen as { sent?: OutgoingEmail[] }).sent;
      if (chosen.provider === 'outbox' && kept) {
        api.memoryState('mail (the development outbox)', 'set PEXIS_MAIL_PROVIDER');
        console.warn(`[pexis] mail: no PEXIS_MAIL_PROVIDER, so email is kept in a development outbox at ${OUTBOX_PATH} and never sent. It is a development feature: it answers only on localhost, and never in production.`);
        // Its emails hold sign-in and reset links, so it stays out of reach of
        // anyone but the developer even if NODE_ENV was left unset on a server:
        // the site and the request must both be on this machine.
        const siteIsLocal = LOCAL_HOSTS.has(new URL(api.config.origin).hostname);
        api.route('GET', OUTBOX_PATH, (ctx) =>
          !production() && siteIsLocal && LOCAL_HOSTS.has(ctx.url.hostname) ? outboxPage(kept, ctx) : new Response('Not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } }),
        );
      }
    },
  });
}

// The development outbox: newest first, bodies as text, with this site's links
// made followable. Never registered in production, and shown only on localhost.
async function outboxPage(sent: readonly OutgoingEmail[], ctx: Context): Promise<Response> {
  const origin = ctx.url.origin;
  const linked = (text: string) =>
    raw(
      escapeHtml(text).replace(/https?:\/\/[^\s<>"']+/g, (url) => {
        // Escaped above, so &amp; is the only entity a URL can hold.
        const real = url.replaceAll('&amp;', '&');
        return URL.canParse(real) && new URL(real).origin === origin ? `<a href="${url}">${url}</a>` : url;
      }),
    );
  const items = [...sent].reverse().map(
    (m) => html`<article><h2>${m.subject}</h2><dl><dt>To</dt><dd>${m.to.join(', ')}</dd><dt>From</dt><dd>${m.from}</dd></dl><pre>${linked(m.text)}</pre></article>`,
  );
  const body = await renderToString(
    html`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Outbox</title></head><body><main><h1>Outbox</h1><p>Development only: nothing here was sent. Set PEXIS_MAIL_PROVIDER to send mail.</p>${items.length ? items : html`<p>No email yet.</p>`}</main></body></html>`,
  );
  return new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}
