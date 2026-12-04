// Providers with an HTTPS API: one fetch each, the request shaped as each
// vendor documents it. Error messages carry the status, never the body: a
// provider's reply can echo addresses back.

import { MailError, parseSender, type OutgoingEmail } from './shared.js';

async function post(provider: string, url: string, headers: Record<string, string>, body: unknown): Promise<void> {
  let response: Response;
  try {
    response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  } catch {
    throw new MailError(`${provider} could not be reached.`);
  }
  // Drained either way, so the connection can be reused.
  await response.arrayBuffer().catch(() => undefined);
  if (!response.ok) throw new MailError(`${provider} refused the email (HTTP ${response.status}).`, response.status);
}

/** SendGrid's v3 Mail Send API. Answers 202 when it accepts the email. */
export function sendgrid(key: string) {
  return async (email: OutgoingEmail) => {
    const from = parseSender(email.from);
    await post('SendGrid', 'https://api.sendgrid.com/v3/mail/send', { authorization: `Bearer ${key}` }, {
      personalizations: [{ to: email.to.map((address) => ({ email: address })) }],
      from,
      ...(email.replyTo ? { reply_to: { email: email.replyTo } } : {}),
      subject: email.subject,
      // SendGrid wants text/plain first when both are given.
      content: [{ type: 'text/plain', value: email.text }, ...(email.html ? [{ type: 'text/html', value: email.html }] : [])],
    });
  };
}

/** Resend's emails API. */
export function resend(key: string) {
  return async (email: OutgoingEmail) => {
    await post('Resend', 'https://api.resend.com/emails', { authorization: `Bearer ${key}` }, {
      from: email.from,
      to: email.to,
      subject: email.subject,
      text: email.text,
      ...(email.html ? { html: email.html } : {}),
      ...(email.replyTo ? { reply_to: email.replyTo } : {}),
    });
  };
}

/** Postmark's email API, on its transactional ("outbound") stream. */
export function postmark(token: string) {
  return async (email: OutgoingEmail) => {
    await post('Postmark', 'https://api.postmarkapp.com/email', { 'x-postmark-server-token': token, accept: 'application/json' }, {
      From: email.from,
      To: email.to.join(', '),
      Subject: email.subject,
      TextBody: email.text,
      ...(email.html ? { HtmlBody: email.html } : {}),
      ...(email.replyTo ? { ReplyTo: email.replyTo } : {}),
      MessageStream: 'outbound',
    });
  };
}
