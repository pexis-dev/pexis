// Mail chosen by configuration: each provider's request, the checks every
// email passes, the development outbox, SigV4 signing and SMTP.
import { createServer, type Socket } from 'node:net';
import { createApp } from '@pexis/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configFromEnv, mail, mailer, MailError, outbox } from '../src/index.js';
import { hostCredentials } from '../src/aws-credentials.js';
import { signV4 } from '../src/ses.js';
import { mimeMessage, smtp } from '../src/smtp.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function captureFetch(status = 202) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(status >= 400 ? '{"errors":[{"message":"ada@example.com is blocked"}]}' : null, { status });
  });
  return calls;
}
const bodyOf = (call: { init: RequestInit }) => JSON.parse(call.init.body as string);
const headersOf = (call: { init: RequestInit }) => call.init.headers as Record<string, string>;

describe('configFromEnv', () => {
  it('is null without a provider, and names what a provider is missing', () => {
    expect(configFromEnv({})).toBeNull();
    expect(() => configFromEnv({ PEXIS_MAIL_PROVIDER: 'pigeon' })).toThrow(/Use one of: sendgrid/);
    expect(() => configFromEnv({ PEXIS_MAIL_PROVIDER: 'sendgrid', PEXIS_MAIL_FROM: 'desk@example.com' })).toThrow(/SENDGRID_API_KEY must be set/);
    expect(configFromEnv({ PEXIS_MAIL_PROVIDER: 'SendGrid', PEXIS_MAIL_FROM: 'desk@example.com', SENDGRID_API_KEY: 'SG.k' })).toEqual({ provider: 'sendgrid', from: 'desk@example.com', key: 'SG.k' });
    expect(configFromEnv({ PEXIS_MAIL_PROVIDER: 'ses', PEXIS_MAIL_FROM: 'a@example.com', AWS_REGION: 'us-east-2', AWS_ACCESS_KEY_ID: 'AK', AWS_SECRET_ACCESS_KEY: 'S', AWS_SESSION_TOKEN: 'T' })).toEqual({
      provider: 'ses',
      from: 'a@example.com',
      region: 'us-east-2',
      credentials: { accessKeyId: 'AK', secretAccessKey: 'S', sessionToken: 'T' },
    });
    expect(configFromEnv({ PEXIS_MAIL_PROVIDER: 'outbox' })).toMatchObject({ provider: 'outbox' });
  });
});

describe('every email', () => {
  it('is checked before any provider sees it', async () => {
    const box = outbox();
    await expect(box.send({ to: 'not an address', subject: 'Hi', text: 'x' })).rejects.toThrow(/not a valid email address/);
    await expect(box.send({ to: 'a@example.com', subject: 'Hi\r\nBcc: everyone@example.com', text: 'x' })).rejects.toThrow(/one line/);
    await expect(box.send({ to: 'a@example.com', subject: 'Hi', text: ' ' })).rejects.toThrow(/plain-text body/);
    await expect(box.send({ to: Array(51).fill('a@example.com'), subject: 'Hi', text: 'x' })).rejects.toThrow(/between 1 and 50/);
    expect(() => mailer({ provider: 'sendgrid', from: 'Desk\r\nBcc: x@example.com', key: 'k' })).toThrow(/one line/);
    await box.send({ to: 'a@example.com', subject: 'Hi', text: 'Plain', html: <p>{'<b>escaped</b>'}</p> });
    expect(box.sent[0]).toMatchObject({ to: ['a@example.com'], html: '<p>&lt;b&gt;escaped&lt;/b&gt;</p>' });
  });
});

describe('HTTPS providers', () => {
  const email = { to: 'ada@example.com', subject: 'Your booking', text: 'See you Friday.', html: <p>See you Friday.</p>, replyTo: 'help@example.com' };

  it('sends to SendGrid as its v3 API documents', async () => {
    const calls = captureFetch();
    await mailer({ provider: 'sendgrid', from: 'Desk <desk@example.com>', key: 'SG.secret' })!.send(email);
    expect(calls[0]!.url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(headersOf(calls[0]!).authorization).toBe('Bearer SG.secret');
    expect(bodyOf(calls[0]!)).toEqual({
      personalizations: [{ to: [{ email: 'ada@example.com' }] }],
      from: { email: 'desk@example.com', name: 'Desk' },
      reply_to: { email: 'help@example.com' },
      subject: 'Your booking',
      content: [{ type: 'text/plain', value: 'See you Friday.' }, { type: 'text/html', value: '<p>See you Friday.</p>' }],
    });
  });

  it('sends to Resend and Postmark', async () => {
    const calls = captureFetch(200);
    await mailer({ provider: 'resend', from: 'desk@example.com', key: 're_k' })!.send(email);
    await mailer({ provider: 'postmark', from: 'desk@example.com', key: 'pm' })!.send(email);
    expect(calls[0]!.url).toBe('https://api.resend.com/emails');
    expect(bodyOf(calls[0]!)).toMatchObject({ from: 'desk@example.com', to: ['ada@example.com'], reply_to: 'help@example.com' });
    expect(calls[1]!.url).toBe('https://api.postmarkapp.com/email');
    expect(headersOf(calls[1]!)['x-postmark-server-token']).toBe('pm');
    expect(bodyOf(calls[1]!)).toMatchObject({ To: 'ada@example.com', TextBody: 'See you Friday.', MessageStream: 'outbound' });
  });

  it('says a refusal happened with its status, never what the provider echoed back', async () => {
    captureFetch(403);
    const error = await mailer({ provider: 'sendgrid', from: 'desk@example.com', key: 'k' })!.send(email).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MailError);
    expect((error as MailError).status).toBe(403);
    expect((error as MailError).message).toBe('SendGrid refused the email (HTTP 403).');
  });
});

describe('Amazon SES', () => {
  it('signs as AWS documents (Signature Version 4 example)', async () => {
    // The worked example in AWS's SigV4 documentation: GET IAM ListUsers.
    const headers = await signV4(
      { method: 'GET', url: 'https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: '' },
      { region: 'us-east-1', service: 'iam' },
      { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
      new Date('2015-08-30T12:36:00Z'),
    );
    expect(headers.authorization).toBe(
      'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7',
    );
  });

  it('sends a signed SendEmail request to the region, with temporary credentials', async () => {
    const calls = captureFetch(200);
    await mailer({ provider: 'ses', from: 'desk@example.com', region: 'us-east-2', credentials: { accessKeyId: 'AK', secretAccessKey: 'S', sessionToken: 'TOKEN' } })!.send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
    expect(calls[0]!.url).toBe('https://email.us-east-2.amazonaws.com/v2/email/outbound-emails');
    const headers = headersOf(calls[0]!);
    expect(headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AK\/\d{8}\/us-east-2\/ses\/aws4_request, SignedHeaders=content-type;host;x-amz-date;x-amz-security-token, Signature=[0-9a-f]{64}$/);
    expect(headers['x-amz-security-token']).toBe('TOKEN');
    expect(bodyOf(calls[0]!)).toMatchObject({ FromEmailAddress: 'desk@example.com', Destination: { ToAddresses: ['a@example.com'] }, Content: { Simple: { Body: { Text: { Data: 'Hello' } } } } });
    expect(() => mailer({ provider: 'ses', from: 'a@example.com', region: 'evil.example/x', credentials: { accessKeyId: 'a', secretAccessKey: 'b' } })).toThrow(/not an AWS region/);
  });
});

describe("Amazon SES with the host's role", () => {
  const SES = 'https://email.us-east-2.amazonaws.com/v2/email/outbound-emails';
  const creds = (id: string, expiration: string) => JSON.stringify({ Code: 'Success', AccessKeyId: id, SecretAccessKey: 'secret', Token: `token-${id}`, Expiration: expiration });

  /** A fake AWS host: answers metadata and container requests, records every call. */
  function fakeHost(routes: Record<string, (init: RequestInit) => Response | Promise<Response>>) {
    const calls: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const route = routes[`${init.method ?? 'GET'} ${url}`];
      if (route) return route(init);
      if (url === SES) return new Response(null, { status: 200 });
      throw new TypeError('fetch failed');
    });
    return calls;
  }
  const sesConfig = (env: Record<string, string>) => configFromEnv({ PEXIS_MAIL_PROVIDER: 'ses', PEXIS_MAIL_FROM: 'desk@example.com', AWS_REGION: 'us-east-2', ...env });

  it('uses the role when no key is set, and names half a key pair', () => {
    const config = sesConfig({});
    expect(config).toMatchObject({ provider: 'ses', region: 'us-east-2' });
    expect(typeof config!.credentials).toBe('function');
    expect(() => sesConfig({ AWS_SECRET_ACCESS_KEY: 'S' })).toThrow(/AWS_ACCESS_KEY_ID must be set/);
    expect(() => sesConfig({ AWS_ACCESS_KEY_ID: 'AK' })).toThrow(/AWS_SECRET_ACCESS_KEY must be set/);
  });

  it('gets credentials from EC2 instance metadata with an IMDSv2 token, and signs with them', async () => {
    const calls = fakeHost({
      'PUT http://169.254.169.254/latest/api/token': (init) => {
        expect((init.headers as Record<string, string>)['x-aws-ec2-metadata-token-ttl-seconds']).toBe('21600');
        return new Response('imds-token');
      },
      'GET http://169.254.169.254/latest/meta-data/iam/security-credentials/': () => new Response('closeiq-web\n'),
      'GET http://169.254.169.254/latest/meta-data/iam/security-credentials/closeiq-web': () => new Response(creds('ASIA1', '2099-01-01T00:00:00Z')),
    });
    await mailer(sesConfig({}))!.send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
    const reads = calls.filter((c) => c.url.includes('security-credentials'));
    expect(reads.map((c) => (c.init.headers as Record<string, string>)['x-aws-ec2-metadata-token'])).toEqual(['imds-token', 'imds-token']);
    const send = calls.find((c) => c.url === SES)!;
    expect(headersOf(send).authorization).toMatch(/Credential=ASIA1\//);
    expect(headersOf(send)['x-amz-security-token']).toBe('token-ASIA1');
  });

  it('uses the container endpoint first, with its authorization token', async () => {
    const calls = fakeHost({
      'GET http://169.254.170.2/v2/credentials/abc': (init) => {
        expect((init.headers as Record<string, string>).authorization).toBe('container-token');
        return new Response(creds('ASIA2', '2099-01-01T00:00:00Z'));
      },
    });
    await mailer(sesConfig({ AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/v2/credentials/abc', AWS_CONTAINER_AUTHORIZATION_TOKEN: 'container-token' }))!.send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
    expect(calls.some((c) => c.url.includes('169.254.169.254'))).toBe(false);
    expect(headersOf(calls.find((c) => c.url === SES)!).authorization).toMatch(/Credential=ASIA2\//);
  });

  it('keeps credentials until five minutes before they expire, then fetches new ones once for emails sent together', async () => {
    let clock = Date.parse('2026-12-04T12:00:00Z');
    let issued = 0;
    const calls = fakeHost({
      'GET http://169.254.170.2/creds': () => new Response(creds(`ASIA${++issued}`, new Date(clock + 60 * 60_000).toISOString())),
    });
    const get = hostCredentials({ AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/creds' }, () => clock);
    expect((await get()).accessKeyId).toBe('ASIA1');
    clock += 50 * 60_000;
    expect((await get()).accessKeyId).toBe('ASIA1');
    clock += 6 * 60_000;
    const [a, b] = await Promise.all([get(), get()]);
    expect([a.accessKeyId, b.accessKeyId]).toEqual(['ASIA2', 'ASIA2']);
    expect(calls).toHaveLength(2);
    expect(a).toEqual({ accessKeyId: 'ASIA2', secretAccessKey: 'secret', sessionToken: 'token-ASIA2' });
  });

  it('refuses a plain-HTTP full URI to another host, so the token never crosses a network in the clear', async () => {
    fakeHost({});
    await expect(hostCredentials({ AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://evil.example/creds', AWS_CONTAINER_AUTHORIZATION_TOKEN: 't' })()).rejects.toThrow(/must use https/);
    fakeHost({ 'GET http://127.0.0.1:9911/creds': () => new Response(creds('ASIA3', '2099-01-01T00:00:00Z')) });
    expect((await hostCredentials({ AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://127.0.0.1:9911/creds' })()).accessKeyId).toBe('ASIA3');
  });

  it('says what to do when there is no role, and never puts credentials in an error', async () => {
    fakeHost({});
    const send = mailer(sesConfig({}))!.send({ to: 'a@example.com', subject: 'Hi', text: 'Hello' });
    await expect(send).rejects.toThrow(MailError);
    await expect(send).rejects.toThrow(/hop limit must be 2 or more/);
    await expect(hostCredentials({ AWS_EC2_METADATA_DISABLED: 'true' })()).rejects.toThrow(/AWS_EC2_METADATA_DISABLED is true/);
    fakeHost({
      'PUT http://169.254.169.254/latest/api/token': () => new Response('t'),
      'GET http://169.254.169.254/latest/meta-data/iam/security-credentials/': () => new Response('', { status: 404 }),
    });
    await expect(hostCredentials({})()).rejects.toThrow(/HTTP 404\). Does the instance have an IAM role/);
    fakeHost({ 'GET http://169.254.170.2/c': () => new Response(JSON.stringify({ AccessKeyId: 'ASIA4' })) });
    const error = await hostCredentials({ AWS_CONTAINER_CREDENTIALS_RELATIVE_URI: '/c' })().catch((e: Error) => e);
    expect(String(error)).toMatch(/gave no usable credentials/);
    expect(String(error)).not.toContain('ASIA4');
  });
});

describe('SMTP', () => {
  // A small SMTP server on this machine: plain connections are allowed only to such a server.
  async function fakeServer(options: { refuseRecipient?: boolean; startTlsInjected?: string } = {}) {
    const received: { commands: string[]; data: string } = { commands: [], data: '' };
    const server = createServer((socket: Socket) => {
      let inData = false;
      let buffer = '';
      socket.write('220 test ESMTP\r\n');
      let tlsStarted = false;
      socket.on('data', (chunk) => {
        // This fake speaks no TLS: a client that starts it is hung up on.
        if (tlsStarted) return void socket.destroy();
        buffer += chunk.toString('utf8');
        let end: number;
        while ((end = buffer.indexOf('\r\n')) !== -1) {
          const line = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (inData) {
            if (line === '.') {
              inData = false;
              socket.write('250 queued\r\n');
            } else received.data += `${line}\r\n`;
            continue;
          }
          received.commands.push(line);
          if (line.startsWith('EHLO')) socket.write(`250-test\r\n${options.startTlsInjected === undefined ? '' : '250-STARTTLS\r\n'}250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n`);
          else if (line === 'STARTTLS') {
            // The agreement and, in the same packet, what someone on the network added.
            socket.write(`220 go ahead\r\n${options.startTlsInjected}`);
            tlsStarted = true;
          }
          else if (line.startsWith('AUTH PLAIN')) socket.write('235 ok\r\n');
          else if (line.startsWith('MAIL FROM')) socket.write('250 ok\r\n');
          else if (line.startsWith('RCPT TO')) socket.write(options.refuseRecipient ? '550 no such user\r\n' : '250 ok\r\n');
          else if (line === 'DATA') {
            inData = true;
            socket.write('354 go ahead\r\n');
          } else if (line === 'QUIT') {
            socket.write('221 bye\r\n');
            socket.end();
          }
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const port = (server.address() as { port: number }).port;
    return { received, port, close: () => new Promise((resolve) => server.close(resolve)) };
  }

  it('signs in, sends the message with dots escaped, and quits', async () => {
    const server = await fakeServer();
    try {
      const send = mailer({ provider: 'smtp', from: 'Desk <desk@example.com>', url: `smtp://rep%40example.com:p%40ss@127.0.0.1:${server.port}` })!;
      await send.send({ to: ['a@example.com', 'b@example.com'], subject: 'Café hours', text: 'Open\n.\nlate', html: <p>Open late</p> });
      const [ehlo, auth, from, rcpt1, rcpt2, data, quit] = server.received.commands;
      expect(ehlo).toBe('EHLO pexis.localhost');
      expect(atob(auth!.slice('AUTH PLAIN '.length))).toBe('\0rep@example.com\0p@ss');
      expect([from, rcpt1, rcpt2, data, quit]).toEqual(['MAIL FROM:<desk@example.com>', 'RCPT TO:<a@example.com>', 'RCPT TO:<b@example.com>', 'DATA', 'QUIT']);
      expect(server.received.data).toContain('Subject: =?UTF-8?B?');
      expect(server.received.data).toContain('Content-Type: multipart/alternative');
    } finally {
      await server.close();
    }
  });

  it('closes the connection when plain text follows the server’s agreement to STARTTLS', async () => {
    // Whole replies, and a part of one.
    for (const injected of ['250-test\r\n250 AUTH PLAIN\r\n', '250-AUTH PL']) {
      const server = await fakeServer({ startTlsInjected: injected });
      try {
        const error = await smtp(`smtp://u:p@localhost:${server.port}`)({ from: 'desk@example.com', to: ['a@example.com'], subject: 'Hi', text: 'x' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(MailError);
        expect((error as MailError).message).toMatch(/more after agreeing to STARTTLS/);
        expect(server.received.commands.some((c) => c.startsWith('AUTH'))).toBe(false);
      } finally {
        await server.close();
      }
    }
  });

  it('starts TLS with a server named by its IP address', async () => {
    // Node refuses an IP address as a TLS server name, which used to throw a
    // TypeError here. Now the handshake starts; this fake then hangs up.
    const server = await fakeServer({ startTlsInjected: '' });
    try {
      const error = await smtp(`smtp://u:p@127.0.0.1:${server.port}`)({ from: 'desk@example.com', to: ['a@example.com'], subject: 'Hi', text: 'x' }).catch((e: unknown) => e);
      expect(error).not.toBeInstanceOf(TypeError);
      expect(String((error as Error).message)).not.toMatch(/servername|IP address/i);
      expect(server.received.commands).toContain('STARTTLS');
    } finally {
      await server.close();
    }
  });

  it('reports a refused recipient by its code alone', async () => {
    const server = await fakeServer({ refuseRecipient: true });
    try {
      const error = await smtp(`smtp://127.0.0.1:${server.port}`)({ from: 'desk@example.com', to: ['nobody@example.com'], subject: 'Hi', text: 'x' }).catch((e: unknown) => e);
      expect((error as MailError).message).toBe('The SMTP server refused a recipient (550).');
    } finally {
      await server.close();
    }
  });

  it('refuses to send in the clear across a network', async () => {
    // The fake server offers no STARTTLS. 0.0.0.0 reaches it, but is not a
    // name this client treats as this machine, so it stands in for a remote server.
    const server = await fakeServer();
    try {
      const error = await smtp(`smtp://u:p@0.0.0.0:${server.port}`)({ from: 'desk@example.com', to: ['a@example.com'], subject: 'Hi', text: 'x' }).catch((e: unknown) => e);
      expect((error as MailError).message).toMatch(/does not offer STARTTLS/);
      expect(server.received.commands.some((c) => c.startsWith('AUTH'))).toBe(false);
    } finally {
      await server.close();
    }
    expect(() => smtp('http://example.com')).toThrow(/smtp:\/\/ or smtps:\/\//);
  });

  it('writes base64 parts in lines MIME allows', () => {
    const message = mimeMessage({ from: 'desk@example.com', to: ['a@example.com'], subject: 'Hi', text: 'x'.repeat(500) }, new Date('2026-12-03T12:00:00Z'));
    expect(message).toContain('Date: Thu, 03 Dec 2026 12:00:00 +0000');
    expect(message.split('\r\n').every((line) => line.length <= 78)).toBe(true);
  });
});

describe('the plugin', () => {
  it('gives actions ctx.mail, and shows the development outbox with this site’s links followable', async () => {
    const box = outbox();
    const app = createApp({
      origin: 'http://localhost:3000',
      plugins: [mail(box)],
      pages: [],
    });
    await box.send({ to: 'ada@example.com', subject: 'Reset', text: 'Open http://localhost:3000/auth/password/reset?token=abc&x=1 or https://evil.example/' });
    const page = await (await app.fetch(new Request('http://localhost:3000/pexis/mail'))).text();
    expect(page).toContain('<a href="http://localhost:3000/auth/password/reset?token=abc&amp;x=1">');
    expect(page).not.toContain('href="https://evil.example');
    expect(page).toContain('<h1>Outbox</h1>');
  });

  it('shows the outbox only on localhost and outside production, and says once that it is for development', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    // A production build started without NODE_ENV, on a server with a public address.
    vi.stubEnv('NODE_ENV', undefined);
    const box = outbox();
    const server = createApp({ origin: 'http://203.0.113.7', plugins: [mail(box)], pages: [] });
    await box.send({ to: 'ada@example.com', subject: 'Sign in', text: 'Open http://203.0.113.7/auth/link?token=secret' });
    for (const url of ['http://203.0.113.7/pexis/mail', 'http://localhost/pexis/mail', 'http://127.0.0.1/pexis/mail']) {
      const response = await server.fetch(new Request(url));
      expect(response.status, url).toBe(404);
      expect(await response.text()).not.toContain('secret');
    }
    expect(warn.mock.calls.filter(([m]) => String(m).includes('development outbox'))).toHaveLength(1);

    const local = createApp({ origin: 'http://localhost:3000', plugins: [mail(box)], pages: [] });
    for (const url of ['http://localhost:3000/pexis/mail', 'http://127.0.0.1:3000/pexis/mail', 'http://[::1]:3000/pexis/mail']) expect((await local.fetch(new Request(url))).status, url).toBe(200);
    // A request for another name (a tunnel, a LAN address) does not see it.
    expect((await local.fetch(new Request('http://192.168.1.20:3000/pexis/mail'))).status).toBe(404);
    // Nor once the environment says production.
    vi.stubEnv('NODE_ENV', 'production');
    expect((await local.fetch(new Request('http://localhost:3000/pexis/mail'))).status).toBe(404);
    warn.mockRestore();
  });

  it('refuses to start in production without a provider', () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect(() => createApp({ origin: 'https://example.com', plugins: [mail(null)] })).toThrow(/no mail provider is configured/);
    expect(() => createApp({ origin: 'https://example.com', plugins: [mail(outbox())] })).toThrow(/no mail provider is configured/);
  });
});
