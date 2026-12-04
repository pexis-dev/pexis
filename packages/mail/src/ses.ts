// Amazon SES through its v2 HTTPS API, signed with AWS Signature Version 4 in
// Web Crypto, so no AWS SDK is needed and it runs on every host. Credentials
// come from the environment, as AWS Lambda provides them, or from the host's
// role (aws-credentials.ts).

import { MailError, type OutgoingEmail } from './shared.js';

/** AWS credentials: a key pair, and a session token for temporary ones. */
export interface AwsCredentials {
  /** The access key ID, such as AWS_ACCESS_KEY_ID. */
  accessKeyId: string;
  /** The secret access key, such as AWS_SECRET_ACCESS_KEY. */
  secretAccessKey: string;
  /** The session token that temporary credentials come with, such as AWS_SESSION_TOKEN. */
  sessionToken?: string;
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256Hex = async (text: string) => hex(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, text: string): Promise<ArrayBuffer> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return crypto.subtle.sign('HMAC', k, encoder.encode(text));
}

// RFC 3986 encoding, as SigV4 requires: encodeURIComponent leaves !'()* alone.
const uriEncode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Signs a request with AWS Signature Version 4: returns the headers to send,
 * the Authorization header included.
 *
 * @param request The method, URL, headers (lowercase names) and body.
 * @param scope The region and service, such as us-east-1 and ses.
 * @param credentials The key pair, and a session token for temporary credentials.
 * @param now The signing time.
 */
export async function signV4(
  request: { method: string; url: string; headers: Record<string, string>; body: string },
  scope: { region: string; service: string },
  credentials: AwsCredentials,
  now = new Date(),
): Promise<Record<string, string>> {
  const url = new URL(request.url);
  const amzDate = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const day = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...request.headers, host: url.host, 'x-amz-date': amzDate };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;
  const names = Object.keys(headers).map((n) => n.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const canonicalHeaders = names.map((n) => `${n}:${lower[n]!.trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...url.searchParams].map(([k, v]) => [uriEncode(k), uriEncode(v)]).sort(([a, x], [b, y]) => (a! < b! ? -1 : a! > b! ? 1 : x! < y! ? -1 : x! > y! ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const path = url.pathname.split('/').map((segment) => uriEncode(decodeURIComponent(segment))).join('/');
  const canonicalRequest = [request.method, path || '/', query, canonicalHeaders, signedHeaders, await sha256Hex(request.body)].join('\n');
  const credentialScope = `${day}/${scope.region}/${scope.service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, await sha256Hex(canonicalRequest)].join('\n');
  let key = await hmac(encoder.encode(`AWS4${credentials.secretAccessKey}`), day);
  for (const part of [scope.region, scope.service, 'aws4_request']) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

/**
 * SES v2 SendEmail with a simple message: SES builds the MIME parts.
 * Credentials are a key pair, or a function asked before each email, for ones
 * that expire.
 */
export function ses(region: string, credentials: AwsCredentials | (() => Promise<AwsCredentials>)) {
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error(`Mail: "${region}" is not an AWS region, such as us-east-1.`);
  const url = `https://email.${region}.amazonaws.com/v2/email/outbound-emails`;
  return async (email: OutgoingEmail) => {
    const body = JSON.stringify({
      FromEmailAddress: email.from,
      Destination: { ToAddresses: email.to },
      ...(email.replyTo ? { ReplyToAddresses: [email.replyTo] } : {}),
      Content: {
        Simple: {
          Subject: { Data: email.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: email.text, Charset: 'UTF-8' }, ...(email.html ? { Html: { Data: email.html, Charset: 'UTF-8' } } : {}) },
        },
      },
    });
    const current = typeof credentials === 'function' ? await credentials() : credentials;
    const headers = await signV4({ method: 'POST', url, headers: { 'content-type': 'application/json' }, body }, { region, service: 'ses' }, current);
    // Host is set by fetch itself.
    delete headers.host;
    let response: Response;
    try {
      response = await fetch(url, { method: 'POST', headers, body });
    } catch {
      throw new MailError('Amazon SES could not be reached.');
    }
    await response.arrayBuffer().catch(() => undefined);
    if (!response.ok) throw new MailError(`Amazon SES refused the email (HTTP ${response.status}).`, response.status);
  };
}
