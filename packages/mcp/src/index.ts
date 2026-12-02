// The app's actions as Model Context Protocol tools, at POST /pexis/mcp.
//
// The tools come from the same registry as the forms, /pexis/actions.json and
// the OpenAPI description, and every call goes through the app's own action
// endpoint, so permission checks, validation, rate limits and action events
// are exactly what a form or a script gets. This plugin never runs an action
// itself.
//
// Stateless and JSON-only: protocol version 2026-07-28, where each request
// carries its version in _meta, and the older initialize-based versions back
// to 2025-03-26 for clients that have not moved yet. No sessions are kept, no
// event stream is opened, and the server never sends requests of its own.
//
// Actions that need the person's approval of the values (confirm, and every
// irreversible action) are offered only when @pexis/approvals is installed.
// The actions spec requires that approval, and MCP cannot guarantee a client
// asks for it, so such a call is staged there and the tool returns a link for
// the person to approve on the site. Without approvals they are left out.
// People-only actions (agents: false) are always left out.
//
// Signing in: with oauthServer() from @pexis/auth/server, a client may send an
// OAuth access token. It is checked only here (as ctx.bearer), and the person
// it acts for reaches the actions in process (Connection.agent), never as a
// header: the core then refuses actions outside the token's scopes, actions
// that need approval, and people-only actions. Without a token, tools work as
// before for actions anyone may call, and a call a permission check refuses
// answers 401 with the standard challenge, so the client knows to sign in.

import { BodyError, definePlugin, describeAction, readBodyText, type Action, type Context, type Plugin, type PluginApi } from '@pexis/core';

export const MCP_PATH = '/pexis/mcp';

const CURRENT = '2026-07-28';
/** Versions with the initialize handshake, newest first. */
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26'] as const;
const SUPPORTED = [CURRENT, ...LEGACY];
// Before 2025-06-18 clients did not send the version header after initialize.
const NO_HEADER_VERSION = '2025-03-26';
const META = 'io.modelcontextprotocol/';
/** How long clients may cache the tool list. Actions are fixed once the app is created. */
const TTL_MS = 300_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

// Request headers the action endpoint needs to treat the call as this client's:
// who is signed in, which language, and which program is calling. With a
// token, only the language and program: the person comes from the token.
const FORWARDED = ['cookie', 'authorization', 'accept-language', 'user-agent'];
const FORWARDED_WITH_TOKEN = ['accept-language', 'user-agent'];
const UNAUTHORIZED = -32001;

export interface McpOptions {
  /** Server name shown by clients. Default: the site's host name. */
  name?: string;
  /** Your server's version. Default "1.0.0". */
  version?: string;
  /** Guidance for the model on how to use these tools. Never put user content here. */
  instructions?: string;
  /**
   * 'required' refuses every call without a valid token from oauthServer()
   * (@pexis/auth/server). Default 'optional': anonymous calls work for actions
   * anyone may call. Experimental.
   */
  signIn?: 'optional' | 'required';
}

/** Answered as an HTTP 401 or 403 with WWW-Authenticate, at every protocol version. */
class Challenge extends Error {
  readonly status: 401 | 403;
  readonly error: 'invalid_token' | 'insufficient_scope' | undefined;
  readonly scope: string | undefined;
  constructor(status: 401 | 403, message: string, error?: 'invalid_token' | 'insufficient_scope', scope?: string) {
    super(message);
    this.status = status;
    this.error = error;
    this.scope = scope;
  }
}

/** The scope an action needs: actions:write includes reading. */
const scopeFor = (action: Action): string => (action.risk === 'read' ? 'actions:read' : 'actions:write');
const covers = (scopes: readonly string[], needed: string) => scopes.includes(needed) || scopes.includes('actions:write');

type Id = string | number;
type Params = Record<string, unknown>;

class RpcError extends Error {
  readonly code: number;
  readonly status: number;
  readonly data: unknown;
  constructor(code: number, message: string, status: number, data?: unknown) {
    super(message);
    this.code = code;
    this.status = status;
    this.data = data;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function reply(id: Id | null, body: { result: unknown } | { error: { code: number; message: string; data?: unknown } }, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: '2.0', id, ...body }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

const failure = (id: Id | null, error: RpcError): Response =>
  reply(id, { error: { code: error.code, message: error.message, ...(error.data === undefined ? {} : { data: error.data }) } }, error.status);

/** Header values that are not plain ASCII arrive as =?base64?…?=. Null when undecodable. */
function headerValue(raw: string | null): string | null {
  if (raw === null) return null;
  const encoded = /^=\?base64\?([A-Za-z0-9+/]*={0,2})\?=$/.exec(raw);
  if (!encoded) return raw;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded[1]!), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

const APPROVALS_PATH = '/pexis/approvals';
const APPROVAL_LINK = /^\/pexis\/approvals\/([A-Za-z0-9_-]{43})$/;
// Hyphens cannot appear in action names, so this never collides with one.
const STATUS_TOOL = 'pexis-approval-status';
const STATUSES = ['pending', 'running', 'done', 'failed', 'declined', 'expired'];

/** Offered with approvals, so a client can learn what the person decided without opening the link itself. */
const statusTool = {
  name: STATUS_TOOL,
  title: 'Check an approval',
  description:
    'Says whether the person has approved a request you staged: pending, running, done, failed, declined or expired, with a message when there is one. Pass the approvalUrl a tool returned. Checking changes nothing; ask again later while it is pending.',
  inputSchema: {
    type: 'object',
    properties: { approvalUrl: { type: 'string', format: 'uri', description: 'The approvalUrl returned when the request was staged.' } },
    required: ['approvalUrl'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object',
    properties: {
      action: { type: 'string' },
      status: { type: 'string', enum: STATUSES },
      expiresAt: { type: 'string', format: 'date-time' },
      message: { type: ['string', 'null'] },
    },
    required: ['action', 'status', 'expiresAt'],
  },
  annotations: { title: 'Check an approval', readOnlyHint: true, destructiveHint: false, idempotentHint: true },
};
const NEEDS_APPROVAL = ' Needs the person’s approval: calling it returns a link for them to check the details and approve, and nothing happens until they do.';

function toolOf(action: Action): Record<string, unknown> {
  const tool = describeAction(action);
  const read = tool.risk === 'read';
  return {
    name: tool.name,
    title: tool.title,
    description: tool.confirm ? tool.description + NEEDS_APPROVAL : tool.description,
    inputSchema: tool.inputSchema,
    // Hints only; the server enforces everything itself.
    annotations: { title: tool.title, readOnlyHint: read, destructiveHint: tool.risk === 'irreversible', idempotentHint: read },
  };
}

function addQuery(params: URLSearchParams, name: string, value: unknown): void {
  if (value === undefined || value === null) return;
  if (Array.isArray(value)) for (const item of value) addQuery(params, name, item);
  else params.append(name, typeof value === 'object' ? JSON.stringify(value) : String(value));
}

interface ActionReply {
  ok?: unknown;
  message?: unknown;
  data?: unknown;
  errors?: unknown;
}

interface StagedReply extends ActionReply {
  approval?: { url?: unknown; expiresAt?: unknown };
}

function toolResult(status: number, body: StagedReply | null): Record<string, unknown> {
  const message = typeof body?.message === 'string' ? body.message : `The action failed (HTTP ${status}).`;
  if (status === 202 && body?.ok === true && typeof body.approval?.url === 'string') {
    const staged = { status: 'pending', approvalUrl: body.approval.url, expiresAt: body.approval.expiresAt };
    return { content: [{ type: 'text', text: `${message}\nLink: ${staged.approvalUrl}\nExpires: ${String(staged.expiresAt)}` }], structuredContent: staged };
  }
  if (status === 200 && body?.ok === true) {
    if (body.data === undefined) return { content: [{ type: 'text', text: message }] };
    const structured = { message, data: body.data };
    return { content: [{ type: 'text', text: JSON.stringify(structured) }], structuredContent: structured };
  }
  const lines = [message];
  if (isObject(body?.errors)) for (const [field, problem] of Object.entries(body.errors)) lines.push(`${field}: ${String(problem)}`);
  return { content: [{ type: 'text', text: lines.join('\n') }], isError: true };
}

/**
 * Serves the app's actions as MCP tools at /pexis/mcp.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period. MCP itself is still changing.
 */
export function mcp(options: McpOptions = {}): Plugin {
  return definePlugin({
    name: 'mcp',
    setup(api: PluginApi) {
      // Known at request time, once every plugin is set up.
      const offered = (action: Action): boolean => action.agents !== false && (!action.confirm || api.hasPlugin('approvals'));
      let tools: Record<string, unknown>[] | undefined;
      const listTools = () => (tools ??= [...api.actions().filter(offered).map(toolOf), ...(api.hasPlugin('approvals') ? [statusTool] : [])]);

      const signedInSupported = () => api.hasPlugin('oauth-server');
      const agentOf = (ctx: Context) => (ctx.bearer?.ok ? ctx.bearer.agent : undefined);
      const connectionOf = (ctx: Context) => {
        const agent = agentOf(ctx);
        return { ...(ctx.clientAddress ? { clientAddress: ctx.clientAddress } : {}), ...(agent ? { agent } : {}) };
      };

      function forwardedHeaders(ctx: Context): Headers {
        const headers = new Headers({ accept: 'application/json' });
        // With sign-in installed, Authorization is never passed on: a token is for this endpoint only.
        const names = agentOf(ctx) ? FORWARDED_WITH_TOKEN : signedInSupported() ? FORWARDED.filter((h) => h !== 'authorization') : FORWARDED;
        for (const header of names) {
          const value = ctx.request.headers.get(header);
          if (value !== null) headers.set(header, value);
        }
        return headers;
      }

      async function approvalStatus(args: Record<string, unknown>, ctx: Context): Promise<Record<string, unknown>> {
        const unknownArgs = Object.keys(args).filter((key) => key !== 'approvalUrl');
        if (unknownArgs.length > 0) throw new RpcError(INVALID_PARAMS, `${STATUS_TOOL} takes only approvalUrl.`, 400);
        let link: URL | null = null;
        try {
          link = typeof args.approvalUrl === 'string' ? new URL(args.approvalUrl) : null;
        } catch {
          link = null;
        }
        // Only this site's own approval links. The request goes through the app
        // itself, never to the URL as given, so nothing here fetches elsewhere.
        const secret = link && link.origin === new URL(api.config.origin).origin && !link.search && !link.hash ? APPROVAL_LINK.exec(link.pathname)?.[1] : undefined;
        if (!secret) return { content: [{ type: 'text', text: 'Pass the approvalUrl this site returned when the request was staged.' }], isError: true };
        const response = await api.fetch(new Request(new URL(`${APPROVALS_PATH}/${secret}`, ctx.url), { headers: forwardedHeaders(ctx) }), connectionOf(ctx));
        const body = (await response.json().catch(() => null)) as { approval?: Record<string, unknown> } | null;
        const approval = body?.approval;
        if (response.status !== 200 || !isObject(approval) || !STATUSES.includes(String(approval.status))) {
          return { content: [{ type: 'text', text: response.status === 404 ? 'No such approval request. It may have been removed after 30 days.' : `Could not check the approval (HTTP ${response.status}).` }], isError: true };
        }
        const structured = { action: String(approval.action), status: String(approval.status), expiresAt: String(approval.expiresAt), message: typeof approval.message === 'string' ? approval.message : null };
        const text = [`${structured.action}: ${structured.status}.`, structured.message].filter(Boolean).join(' ');
        return { content: [{ type: 'text', text }], structuredContent: structured };
      }
      const serverInfo = () => ({ name: options.name ?? new URL(api.config.origin).hostname, version: options.version ?? '1.0.0' });
      const instructions = options.instructions ? { instructions: options.instructions } : {};

      async function callTool(params: Params, ctx: Context): Promise<Record<string, unknown>> {
        const name = params.name;
        const args = params.arguments ?? {};
        if (typeof name !== 'string') throw new RpcError(INVALID_PARAMS, 'tools/call needs a tool name.', 400);
        if (!isObject(args)) throw new RpcError(INVALID_PARAMS, 'Tool arguments must be a JSON object.', 400);
        if (name === STATUS_TOOL && api.hasPlugin('approvals')) return approvalStatus(args, ctx);
        const action = api.actions().find((a) => a.name === name);
        if (!action || !offered(action)) throw new RpcError(INVALID_PARAMS, `Unknown tool: ${name.slice(0, 64)}`, 400);
        const agent = agentOf(ctx);
        if (agent && !covers(agent.scopes, scopeFor(action))) {
          throw new Challenge(403, `${action.name} needs the ${scopeFor(action)} scope, which the person did not grant.`, 'insufficient_scope', scopeFor(action));
        }

        // Through the action endpoint, or to approvals for the person to
        // decide, as this client, so nothing is skipped.
        const staged = action.confirm;
        const target = new URL(staged ? APPROVALS_PATH : `/actions/${action.name}`, ctx.url);
        const headers = forwardedHeaders(ctx);
        const init: RequestInit = { method: staged ? 'POST' : action.method, headers };
        if (staged) {
          headers.set('content-type', 'application/json');
          init.body = JSON.stringify({ action: action.name, input: args });
        } else if (action.method === 'GET') {
          for (const [key, value] of Object.entries(args)) addQuery(target.searchParams, key, value);
        } else {
          headers.set('content-type', 'application/json');
          init.body = JSON.stringify(args);
        }
        const response = await api.fetch(new Request(target, init), connectionOf(ctx));
        const body = (await response.json().catch(() => null)) as StagedReply | null;
        // Refused by a permission check, with no token: say how to sign in.
        if (response.status === 403 && !agent && signedInSupported()) {
          throw new Challenge(401, `${action.name} needs you to sign in.`, undefined, scopeFor(action));
        }
        return toolResult(response.status, body);
      }

      async function current(method: string, params: Params, ctx: Context): Promise<unknown> {
        const meta = params._meta as Record<string, unknown>;
        const version = meta[`${META}protocolVersion`];
        if (typeof version !== 'string') throw new RpcError(INVALID_PARAMS, `_meta["${META}protocolVersion"] must be a string.`, 400);
        if (version !== CURRENT) throw new RpcError(UNSUPPORTED_VERSION, 'Unsupported protocol version', 400, { supported: SUPPORTED, requested: version });
        if (ctx.request.headers.get('mcp-protocol-version') !== version) throw new RpcError(HEADER_MISMATCH, 'Header mismatch: MCP-Protocol-Version must equal the version in _meta.', 400);
        if (!isObject(meta[`${META}clientCapabilities`])) throw new RpcError(INVALID_PARAMS, `_meta["${META}clientCapabilities"] is required.`, 400);
        if (headerValue(ctx.request.headers.get('mcp-method')) !== method) throw new RpcError(HEADER_MISMATCH, 'Header mismatch: Mcp-Method must equal the method.', 400);
        if (method === 'tools/call' && headerValue(ctx.request.headers.get('mcp-name')) !== params.name) {
          throw new RpcError(HEADER_MISMATCH, 'Header mismatch: Mcp-Name must equal the tool name.', 400);
        }
        const resultMeta = { _meta: { [`${META}serverInfo`]: serverInfo() } };
        switch (method) {
          case 'server/discover':
            return { resultType: 'complete', supportedVersions: SUPPORTED, capabilities: { tools: {} }, ...instructions, ttlMs: TTL_MS, cacheScope: 'public', ...resultMeta };
          case 'tools/list':
            return { resultType: 'complete', tools: listTools(), ttlMs: TTL_MS, cacheScope: 'public', ...resultMeta };
          case 'tools/call':
            return { resultType: 'complete', ...(await callTool(params, ctx)), ...resultMeta };
          default:
            throw new RpcError(METHOD_NOT_FOUND, 'Method not found', 404);
        }
      }

      async function legacy(method: string, params: Params, ctx: Context): Promise<unknown> {
        if (method === 'initialize') {
          const requested = params.protocolVersion;
          const version = (LEGACY as readonly unknown[]).includes(requested) ? (requested as string) : LEGACY[0];
          return { protocolVersion: version, capabilities: { tools: {} }, serverInfo: serverInfo(), ...instructions };
        }
        const version = ctx.request.headers.get('mcp-protocol-version') ?? NO_HEADER_VERSION;
        if (!(LEGACY as readonly string[]).includes(version)) throw new RpcError(UNSUPPORTED_VERSION, 'Unsupported protocol version', 400, { supported: SUPPORTED, requested: version });
        // Older clients read JSON-RPC errors only from successful HTTP replies.
        try {
          switch (method) {
            case 'ping':
              return {};
            case 'tools/list':
              return { tools: listTools() };
            case 'tools/call':
              return await callTool(params, ctx);
            default:
              throw new RpcError(METHOD_NOT_FOUND, 'Method not found', 200);
          }
        } catch (error) {
          if (error instanceof RpcError) throw new RpcError(error.code, error.message, 200, error.data);
          throw error;
        }
      }

      const resourceMetadata = () => `${new URL(api.config.origin).origin}/.well-known/oauth-protected-resource${MCP_PATH}`;
      function challenged(id: Id | null, challenge: Challenge): Response {
        const params = [`resource_metadata="${resourceMetadata()}"`];
        if (challenge.error) params.push(`error="${challenge.error}"`);
        if (challenge.scope) params.push(`scope="${challenge.scope}"`);
        const response = reply(id, { error: { code: UNAUTHORIZED, message: challenge.message } }, challenge.status);
        response.headers.set('www-authenticate', `Bearer ${params.join(', ')}`);
        return response;
      }

      api.route('POST', MCP_PATH, async (ctx) => {
        // A token that is not valid is never treated as no token.
        if (ctx.bearer && !ctx.bearer.ok) return challenged(null, new Challenge(401, 'The access token is not valid. Sign in again.', 'invalid_token'));
        if (!ctx.bearer && options.signIn === 'required') {
          if (!signedInSupported()) console.error("[pexis] mcp({ signIn: 'required' }) needs oauthServer() from @pexis/auth/server.");
          return challenged(null, new Challenge(401, 'Sign in to use these tools.', undefined, 'actions:read'));
        }
        // Cross-site browser posts were already refused by the core's CSRF
        // check, which is the Origin validation MCP asks servers to do.
        const type = (ctx.request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
        if (type !== 'application/json') return failure(null, new RpcError(INVALID_REQUEST, 'Send a JSON-RPC message as application/json.', 415));
        let message: unknown;
        try {
          message = JSON.parse(await readBodyText(ctx.request, api.maxBodyBytes));
        } catch (error) {
          if (error instanceof BodyError) return failure(null, new RpcError(INVALID_REQUEST, error.message, error.status));
          return failure(null, new RpcError(PARSE_ERROR, 'The body is not valid JSON.', 400));
        }
        if (Array.isArray(message)) return failure(null, new RpcError(INVALID_REQUEST, 'Send one JSON-RPC message per request; batches are not supported.', 400));
        if (!isObject(message) || message.jsonrpc !== '2.0') return failure(null, new RpcError(INVALID_REQUEST, 'Not a JSON-RPC 2.0 message.', 400));
        // A reply to a server request: this server never sends any, so there is nothing to match.
        if (message.method === undefined && ('result' in message || 'error' in message)) return new Response(null, { status: 202 });
        const { method, params = {} } = message;
        const hasId = 'id' in message;
        const id = message.id;
        if (hasId && typeof id !== 'string' && typeof id !== 'number') return failure(null, new RpcError(INVALID_REQUEST, 'The id must be a string or a number.', 400));
        if (typeof method !== 'string') return failure(hasId ? (id as Id) : null, new RpcError(INVALID_REQUEST, 'The message needs a method.', 400));
        // Notifications (initialized, cancelled) need no reply, and nothing here is long-running enough to cancel.
        if (!hasId) return new Response(null, { status: 202 });
        if (!isObject(params)) return failure(id as Id, new RpcError(INVALID_PARAMS, 'params must be a JSON object.', 400));

        try {
          // The current version names itself in _meta; older ones do not.
          const versioned = isObject(params._meta) && `${META}protocolVersion` in params._meta;
          if (!versioned && ctx.request.headers.get('mcp-protocol-version') === CURRENT) {
            throw new RpcError(INVALID_PARAMS, `Requests at ${CURRENT} carry the version and client capabilities in params._meta.`, 400);
          }
          const result = versioned ? await current(method, params, ctx) : await legacy(method, params, ctx);
          return reply(id as Id, { result });
        } catch (error) {
          if (error instanceof Challenge) return challenged(id as Id, error);
          if (error instanceof RpcError) return failure(id as Id, error);
          throw error;
        }
      });

      // No event stream and no sessions to end.
      const notAllowed = () => new Response('Use POST.', { status: 405, headers: { allow: 'POST', 'content-type': 'text/plain; charset=utf-8' } });
      api.route('GET', MCP_PATH, notAllowed);
      api.route('DELETE', MCP_PATH, notAllowed);
    },
  });
}
