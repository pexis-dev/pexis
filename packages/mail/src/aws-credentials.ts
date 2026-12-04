// Short-lived AWS credentials from the host, for a server whose role is
// allowed to send through SES, so no long-lived key sits in the environment.
// This follows the AWS SDKs' own order after environment keys: the container
// endpoint (ECS, Fargate, App Runner) and then EC2 instance metadata (IMDSv2).
// Plain fetch, so it needs no SDK; credentials are cached and fetched again
// before they expire, and are never logged.

import { MailError } from './shared.js';
import type { AwsCredentials } from './ses.js';

/** Credentials and when they stop working, from the host. */
interface Expiring extends AwsCredentials {
  expires: number;
}

// The SDKs refresh five minutes early, so a slow send never signs with
// credentials that expire on the way.
const REFRESH_EARLY_MS = 5 * 60_000;
const ECS_HOST = 'http://169.254.170.2';
const IMDS = 'http://169.254.169.254';
// IMDS answers within milliseconds on EC2; elsewhere the address goes
// nowhere, so wait briefly rather than for the default network timeout.
const IMDS_TIMEOUT_MS = 2000;

// A full container URI over plain HTTP may only point at the host itself or
// the link-local addresses ECS and EKS use, as the SDKs require, so the
// authorization token is never sent across a network in the clear.
const PLAIN_HTTP_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '169.254.170.2', '169.254.170.23', '[fd00:ec2::23]']);

/**
 * A function that returns the host's AWS credentials, fetching them on the
 * first send and again shortly before they expire. Reads the container
 * endpoint from AWS_CONTAINER_CREDENTIALS_FULL_URI or
 * AWS_CONTAINER_CREDENTIALS_RELATIVE_URI (with AWS_CONTAINER_AUTHORIZATION_TOKEN),
 * and otherwise asks EC2 instance metadata, unless AWS_EC2_METADATA_DISABLED
 * is true.
 */
export function hostCredentials(env: Record<string, string | undefined>, now: () => number = Date.now): () => Promise<AwsCredentials> {
  let cached: Expiring | undefined;
  let pending: Promise<Expiring> | undefined;
  return async () => {
    if (cached && cached.expires - REFRESH_EARLY_MS > now()) return cached;
    // Emails sent together share one fetch.
    pending ??= fetchCredentials(env, now).finally(() => {
      pending = undefined;
    });
    cached = await pending;
    const { accessKeyId, secretAccessKey, sessionToken } = cached;
    return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) };
  };
}

async function fetchCredentials(env: Record<string, string | undefined>, now: () => number): Promise<Expiring> {
  const full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI?.trim();
  const relative = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI?.trim();
  if (relative) return fromContainer(`${ECS_HOST}${relative.startsWith('/') ? '' : '/'}${relative}`, env, now);
  if (full) return fromContainer(checkFullUri(full), env, now);
  if (env.AWS_EC2_METADATA_DISABLED?.trim().toLowerCase() === 'true') {
    throw new MailError('Amazon SES: no AWS credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or run where the host gives a role (AWS_EC2_METADATA_DISABLED is true).');
  }
  return fromInstanceMetadata(now);
}

function checkFullUri(uri: string): string {
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw new MailError('Amazon SES: AWS_CONTAINER_CREDENTIALS_FULL_URI is not a URL.');
  }
  if (url.protocol === 'https:') return uri;
  if (url.protocol === 'http:' && PLAIN_HTTP_HOSTS.has(url.hostname)) return uri;
  throw new MailError('Amazon SES: AWS_CONTAINER_CREDENTIALS_FULL_URI must use https, or http to this machine or the ECS or EKS credential address.');
}

async function fromContainer(uri: string, env: Record<string, string | undefined>, now: () => number): Promise<Expiring> {
  const token = env.AWS_CONTAINER_AUTHORIZATION_TOKEN?.trim();
  let response: Response;
  try {
    response = await fetch(uri, { headers: token ? { authorization: token } : {}, signal: AbortSignal.timeout(5000) });
  } catch {
    throw new MailError('Amazon SES: the container credentials endpoint could not be reached.');
  }
  if (!response.ok) {
    await response.arrayBuffer().catch(() => undefined);
    throw new MailError(`Amazon SES: the container credentials endpoint refused (HTTP ${response.status}).`, response.status);
  }
  return parseCredentials(await response.json().catch(() => null), 'the container credentials endpoint', now);
}

async function fromInstanceMetadata(now: () => number): Promise<Expiring> {
  const get = async (path: string, init: RequestInit) => {
    let response: Response;
    try {
      response = await fetch(`${IMDS}${path}`, { ...init, signal: AbortSignal.timeout(IMDS_TIMEOUT_MS) });
    } catch {
      return null;
    }
    if (!response.ok) {
      await response.arrayBuffer().catch(() => undefined);
      throw new MailError(`Amazon SES: EC2 instance metadata refused (HTTP ${response.status}). Does the instance have an IAM role?`, response.status);
    }
    return response;
  };
  // IMDSv2 only: a session token first, so a forwarded request cannot read the
  // role's credentials.
  const tokenResponse = await get('/latest/api/token', { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' } });
  if (!tokenResponse) {
    throw new MailError('Amazon SES: no AWS credentials. Set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or run on AWS with a role. In a container on EC2, the instance metadata hop limit must be 2 or more.');
  }
  const headers = { 'x-aws-ec2-metadata-token': await tokenResponse.text() };
  const path = '/latest/meta-data/iam/security-credentials/';
  const roles = await get(path, { headers });
  const role = roles ? (await roles.text()).split('\n')[0]?.trim() : '';
  if (!role) throw new MailError('Amazon SES: this EC2 instance has no IAM role.');
  const answer = await get(`${path}${encodeURIComponent(role)}`, { headers });
  if (!answer) throw new MailError('Amazon SES: EC2 instance metadata stopped answering.');
  const body = (await answer.json().catch(() => null)) as { Code?: string } | null;
  if (body?.Code && body.Code !== 'Success') throw new MailError('Amazon SES: EC2 instance metadata has no credentials for the role yet.');
  return parseCredentials(body, 'EC2 instance metadata', now);
}

function parseCredentials(body: unknown, source: string, now: () => number): Expiring {
  const b = (body ?? {}) as Record<string, unknown>;
  const accessKeyId = typeof b.AccessKeyId === 'string' ? b.AccessKeyId : '';
  const secretAccessKey = typeof b.SecretAccessKey === 'string' ? b.SecretAccessKey : '';
  const sessionToken = typeof b.Token === 'string' ? b.Token : undefined;
  const expires = typeof b.Expiration === 'string' ? Date.parse(b.Expiration) : NaN;
  if (!accessKeyId || !secretAccessKey) throw new MailError(`Amazon SES: ${source} gave no usable credentials.`);
  // With no expiry given, ask again in an hour, as the role's own credentials rotate.
  return { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}), expires: Number.isFinite(expires) ? expires : now() + 3600_000 };
}
