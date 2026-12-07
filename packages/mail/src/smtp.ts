// SMTP over Node's built-in sockets (Node and Bun), for any mail server.
// TLS is required, from the start (smtps://, port 465) or by STARTTLS
// (smtp://), except to a server on this machine, such as a local test inbox.
// Workers have no node:net, so there an HTTPS provider is the way.

import { MailError, parseSender, type OutgoingEmail } from './shared.js';

interface Socket {
  write(data: string): boolean;
  on(event: 'data', listener: (chunk: Uint8Array) => void): this;
  on(event: 'error' | 'close' | 'timeout', listener: (error?: Error) => void): this;
  removeAllListeners(event?: string): this;
  setTimeout(ms: number): this;
  destroy(): void;
  end(): void;
}
interface Net {
  connect(options: { host: string; port: number }, ready: () => void): Socket;
}
interface Tls {
  connect(options: { host?: string; port?: number; socket?: Socket; servername?: string }, ready: () => void): Socket;
}

function builtin<T>(id: string): T {
  const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
  const found = proc?.getBuiltinModule?.(id) as T | undefined;
  if (!found) throw new Error('Mail: SMTP needs Node or Bun. On Cloudflare Workers, use sendgrid, ses, resend or postmark.');
  return found;
}

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const TIMEOUT_MS = 30_000;

// TLS server names (SNI) are host names only: Node refuses an IP address there.
// The certificate is still checked against the IP address.
const serverName = (host: string): { servername?: string } => (/^[\d.]+$|:/.test(host) ? {} : { servername: host });

/** Reads SMTP replies (one or more lines, the last with a space after the code) from a socket. */
class Conversation {
  private buffer = '';
  private waiting: ((reply: { code: number; lines: string[] }) => void) | null = null;
  private failure: Error | null = null;
  private fail: ((error: Error) => void) | null = null;
  private lines: string[] = [];
  // A whole reply arrived that no command was waiting for.
  private unasked = false;
  private socket!: Socket;

  constructor(socket: Socket) {
    this.attach(socket);
  }

  attach(socket: Socket): void {
    this.socket = socket;
    const decoder = new TextDecoder();
    socket.setTimeout(TIMEOUT_MS);
    socket.on('data', (chunk) => {
      this.buffer += decoder.decode(chunk, { stream: true });
      let end: number;
      while ((end = this.buffer.indexOf('\r\n')) !== -1) {
        const line = this.buffer.slice(0, end);
        this.buffer = this.buffer.slice(end + 2);
        this.lines.push(line);
        if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) {
          const reply = { code: Number(line.slice(0, 3)), lines: this.lines };
          this.lines = [];
          const resolve = this.waiting;
          this.waiting = null;
          if (resolve) resolve(reply);
          else this.unasked = true;
        }
      }
    });
    const stop = (error: Error) => {
      this.failure ??= error;
      this.fail?.(this.failure);
    };
    socket.on('error', () => stop(new MailError('The SMTP connection failed.')));
    socket.on('timeout', () => {
      stop(new MailError('The SMTP server stopped answering.'));
      socket.destroy();
    });
    socket.on('close', () => stop(new MailError('The SMTP server closed the connection.')));
  }

  /**
   * Detaches from the plain socket before TLS takes it over. Anything the
   * server sent after its last reply is an error, never kept: it came before
   * TLS, so anyone on the network could have written it, and it would be read
   * as the server's first replies over TLS (CVE-2011-0411 and its kin).
   */
  release(): Socket {
    const leftover = this.unasked || this.buffer !== '' || this.lines.length > 0;
    this.buffer = '';
    this.lines = [];
    this.unasked = false;
    if (leftover) {
      this.socket.destroy();
      throw new MailError('The SMTP server sent more after agreeing to STARTTLS, so the connection was closed before TLS.');
    }
    this.socket.removeAllListeners('data');
    this.socket.removeAllListeners('error');
    this.socket.removeAllListeners('timeout');
    this.socket.removeAllListeners('close');
    return this.socket;
  }

  reply(): Promise<{ code: number; lines: string[] }> {
    if (this.failure) return Promise.reject(this.failure);
    return new Promise((resolve, reject) => {
      this.waiting = resolve;
      this.fail = reject;
    });
  }

  /** Sends a command and waits for a reply with the expected code. `what` names the step in errors, never the values sent. */
  async command(line: string | null, expect: number, what: string): Promise<string[]> {
    const pending = this.reply();
    if (line !== null) this.socket.write(`${line}\r\n`);
    const reply = await pending;
    if (reply.code !== expect) throw new MailError(`The SMTP server refused ${what} (${reply.code}).`, reply.code);
    return reply.lines;
  }

  writeRaw(data: string): void {
    this.socket.write(data);
  }

  close(): void {
    this.socket.end();
  }
}

const base64 = (text: string) => {
  let binary = '';
  for (const byte of new TextEncoder().encode(text)) binary += String.fromCharCode(byte);
  return btoa(binary);
};
// Lines of at most 76 characters, as MIME requires.
const wrapped = (text: string) => base64(text).replace(/.{1,76}/g, '$&\r\n');
// Headers are ASCII: anything else is sent as an RFC 2047 encoded word.
const headerText = (text: string) => (/^[\x20-\x7e]*$/.test(text) ? text : `=?UTF-8?B?${base64(text)}?=`);
const randomId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');

/**
 * The email as an RFC 5322 message: plain text, or text and HTML as
 * multipart/alternative, every part base64 so no line is too long.
 *
 * @param email The checked email.
 * @param now The Date header's time.
 */
export function mimeMessage(email: OutgoingEmail, now = new Date()): string {
  const from = parseSender(email.from);
  const domain = from.email.split('@')[1]!;
  const fromHeader = from.name ? `${headerText(from.name.replace(/["\\]/g, ''))} <${from.email}>` : from.email;
  const headers = [
    `From: ${fromHeader}`,
    `To: ${email.to.join(', ')}`,
    ...(email.replyTo ? [`Reply-To: ${email.replyTo}`] : []),
    `Subject: ${headerText(email.subject)}`,
    `Date: ${now.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${randomId()}@${domain}>`,
    'MIME-Version: 1.0',
  ];
  const part = (type: string, body: string) => `Content-Type: ${type}; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapped(body)}`;
  if (!email.html) return `${headers.join('\r\n')}\r\n${part('text/plain', email.text)}`;
  const boundary = `px-${randomId()}`;
  return `${headers.join('\r\n')}\r\nContent-Type: multipart/alternative; boundary="${boundary}"\r\n\r\n--${boundary}\r\n${part('text/plain', email.text)}--${boundary}\r\n${part('text/html', email.html)}--${boundary}--\r\n`;
}

/** Sends through the server in an smtp:// or smtps:// URL, with the user and password in it. */
export function smtp(address: string) {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('Mail: PEXIS_MAIL_SMTP_URL is not a URL, such as smtps://user:password@smtp.example.com:465.');
  }
  if (url.protocol !== 'smtp:' && url.protocol !== 'smtps:') throw new Error('Mail: PEXIS_MAIL_SMTP_URL must start with smtp:// or smtps://.');
  const host = url.hostname;
  const implicitTls = url.protocol === 'smtps:';
  const port = Number(url.port || (implicitTls ? 465 : 587));
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const local = LOCAL.has(host);

  return async (email: OutgoingEmail) => {
    const net = builtin<Net>('node:net');
    const tls = builtin<Tls>('node:tls');
    const socket = await new Promise<Socket>((resolve, reject) => {
      const s: Socket = implicitTls ? tls.connect({ host, port, ...serverName(host) }, () => resolve(s)) : net.connect({ host, port }, () => resolve(s));
      s.on('error', () => reject(new MailError('The SMTP server could not be reached.')));
    });
    const talk = new Conversation(socket);
    try {
      await talk.command(null, 220, 'the connection');
      const name = 'pexis.localhost';
      let features = await talk.command(`EHLO ${name}`, 250, 'EHLO');
      if (!implicitTls) {
        if (features.some((line) => /^250[ -]STARTTLS\b/i.test(line))) {
          await talk.command('STARTTLS', 220, 'STARTTLS');
          const plain = talk.release();
          const secured = await new Promise<Socket>((resolve, reject) => {
            const s = tls.connect({ socket: plain, ...serverName(host) }, () => resolve(s));
            s.on('error', () => reject(new MailError('TLS with the SMTP server failed.')));
          });
          talk.attach(secured);
          features = await talk.command(`EHLO ${name}`, 250, 'EHLO');
        } else if (!local) {
          // Never send a password or mail in the clear across a network.
          throw new MailError('The SMTP server does not offer STARTTLS. Use smtps:// or a server that does.');
        }
      }
      if (user) {
        const auth = features.find((line) => /^250[ -]AUTH\b/i.test(line)) ?? '';
        if (/\bPLAIN\b/i.test(auth)) {
          await talk.command(`AUTH PLAIN ${base64(`\0${user}\0${password}`)}`, 235, 'the user name or password');
        } else if (/\bLOGIN\b/i.test(auth)) {
          await talk.command('AUTH LOGIN', 334, 'AUTH LOGIN');
          await talk.command(base64(user), 334, 'the user name');
          await talk.command(base64(password), 235, 'the user name or password');
        } else {
          throw new MailError('The SMTP server offers no sign-in this client knows (PLAIN or LOGIN).');
        }
      }
      await talk.command(`MAIL FROM:<${parseSender(email.from).email}>`, 250, 'the sender');
      for (const to of email.to) await talk.command(`RCPT TO:<${to}>`, 250, 'a recipient');
      await talk.command('DATA', 354, 'DATA');
      // A line starting with a dot gets another, so it cannot end the message early.
      const message = mimeMessage(email).replace(/\r\n\./g, '\r\n..');
      const ending = talk.reply();
      talk.writeRaw(`${message.endsWith('\r\n') ? message : `${message}\r\n`}.\r\n`);
      const done = await ending;
      if (done.code !== 250) throw new MailError(`The SMTP server refused the message (${done.code}).`, done.code);
      await talk.command('QUIT', 221, 'QUIT').catch(() => undefined);
    } finally {
      talk.close();
    }
  };
}
