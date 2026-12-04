// What the providers share with the rest of the package.

/**
 * An email after checks, as providers receive it.
 *
 * @category plugins
 */
export interface OutgoingEmail {
  /** The sender, as configured: `desk@example.com` or `Example Desk <desk@example.com>`. */
  from: string;
  /** The recipients' addresses. */
  to: string[];
  /** The subject line. */
  subject: string;
  /** The plain-text body. */
  text: string;
  /** The HTML body, rendered. */
  html?: string;
  /** Where replies go. */
  replyTo?: string;
}

/**
 * Why a provider did not send an email. Carries no address or content, so
 * it is safe to log.
 */
export class MailError extends Error {
  /** Always "MailError", so it can be told apart after crossing a boundary that loses the class. */
  override readonly name = 'MailError';
  /** The provider's HTTP status or SMTP reply code, when it gave one. */
  readonly status?: number;
  /**
   * A failed send, with a message safe to log.
   *
   * @param message What went wrong, without addresses or content.
   * @param status The provider's HTTP status or SMTP reply code, when it gave one.
   */
  constructor(message: string, status?: number) {
    super(message);
    if (status !== undefined) this.status = status;
  }
}

/**
 * The address and display name in `Name <address>` or `address`.
 *
 * @category plugins
 * @param sender The sender as configured.
 */
export function parseSender(sender: string): { name?: string; email: string } {
  const named = /^\s*(.*?)\s*<([^<>]+)>\s*$/.exec(sender);
  const email = (named ? named[2]! : sender).trim();
  const name = named?.[1]?.replace(/^"(.*)"$/, '$1').trim();
  return { email, ...(name ? { name } : {}) };
}

