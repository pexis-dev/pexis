// An OpenAPI 3.1 description of the app's actions, built from the same
// definitions as the forms and the agent tools, so the three never disagree.
// People-only actions (agents: false) are left out.

import { definePlugin, describeAction, type Action, type Plugin } from '@pexis/core';

/** What openapi() and openApiDocument() take: the document's `info`. */
export interface OpenApiOptions {
  /** API title. Default: the site's host name. */
  title?: string;
  /**
   * Your API version.
   *
   * @default "1.0.0"
   */
  version?: string;
  /** A description of the API, for the document's `info.description`. */
  description?: string;
}

const resultSchema = {
  type: 'object',
  required: ['ok', 'message'],
  properties: { ok: { const: true }, message: { type: 'string' }, data: {} },
};
const errorSchema = {
  type: 'object',
  required: ['ok', 'message'],
  properties: { ok: { const: false }, message: { type: 'string' } },
};
const invalidSchema = {
  type: 'object',
  required: ['ok', 'message', 'errors'],
  properties: { ok: { const: false }, message: { type: 'string' }, errors: { type: 'object', additionalProperties: { type: 'string' } } },
};

const error = (description: string, schema = '#/components/schemas/Error') => ({ description, content: { 'application/json': { schema: { $ref: schema } } } });

function operation(action: Action): Record<string, unknown> {
  const tool = describeAction(action);
  const op: Record<string, unknown> = {
    operationId: action.name,
    summary: action.title,
    description: action.description,
    'x-pexis-risk': action.risk,
    'x-pexis-confirm': action.confirm,
    'x-pexis-permission': action.permission ? 'checked' : action.public ? 'public' : 'none',
    responses: {
      '200': { description: 'Done.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Result' } } } },
      '403': error('Not allowed, or a cross-site browser request.'),
      '422': error('Some values need fixing.', '#/components/schemas/Invalid'),
    },
  };
  if (action.method === 'GET') {
    op.parameters = Object.entries(tool.inputSchema.properties).map(([name, schema]) => ({
      name,
      in: 'query',
      required: tool.inputSchema.required.includes(name),
      schema,
      ...(typeof schema.description === 'string' ? { description: schema.description } : {}),
    }));
  } else {
    // A form sends a list's rows as lines.0.product, which OpenAPI's form
    // encoding cannot describe: such actions are described as JSON only.
    const rows = Object.values(tool.inputSchema.properties).some((p) => p.type === 'array' && (p.items as { type?: unknown } | undefined)?.type === 'object');
    op.requestBody = {
      required: true,
      content: {
        'application/json': { schema: tool.inputSchema },
        ...(rows ? {} : { 'application/x-www-form-urlencoded': { schema: tool.inputSchema } }),
      },
    };
    Object.assign(op.responses as Record<string, unknown>, {
      '400': error('The body could not be read.'),
      '413': error('The body is too large.'),
      '415': error('Send JSON or a URL-encoded form.'),
    });
  }
  return op;
}

/**
 * An OpenAPI 3.1 description of the actions: one operation per action at
 * `/actions/<name>`, with its input schema and the JSON replies. People-only
 * actions (`agents: false`) are left out.
 *
 * @param actions The app's actions.
 * @param origin The app's public origin, for `servers`.
 * @param options The document's title, version and description.
 */
export function openApiDocument(actions: readonly Action[], origin: string, options: OpenApiOptions = {}): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const action of actions) {
    if (action.agents === false) continue;
    paths[`/actions/${action.name}`] = { [action.method.toLowerCase()]: operation(action) };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: options.title ?? new URL(origin).hostname,
      version: options.version ?? '1.0.0',
      ...(options.description ? { description: options.description } : {}),
    },
    servers: [{ url: origin }],
    paths,
    components: { schemas: { Result: resultSchema, Error: errorSchema, Invalid: invalidSchema } },
  };
}

/**
 * Serves an OpenAPI 3.1 description of the app's actions at
 * /pexis/openapi.json, built from the same definitions as the forms and the
 * agent tools, so the three never disagree. Each caller sees the public
 * actions and those whose `permission` allows them, asked about the caller
 * alone, so a staff-only app describes its staff actions only to staff.
 *
 * @param options The document's title, version and description.
 * @example
 * ```ts
 * createApp({ origin, actions, plugins: [openapi({ title: 'Aster bookings' })] });
 * ```
 */
export function openapi(options: OpenApiOptions = {}): Plugin {
  return definePlugin({
    name: 'openapi',
    setup(api) {
      let cached: string | undefined;
      api.route('GET', '/pexis/openapi.json', async (ctx) => {
        const actions = api.actions();
        // With no permission checks, everyone gets the same document: build it once.
        if (!actions.some((a) => a.permission)) {
          cached ??= JSON.stringify(openApiDocument(actions, api.config.origin, options));
          return new Response(cached, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300' } });
        }
        // Otherwise only what this caller may run (PEX-162), as /pexis/actions.json
        // does: signed out, a staff-only app describes no staff action.
        const allowed = await Promise.all(actions.map(async (a) => !a.permission || (await Promise.resolve().then(() => a.permission!(ctx, undefined)).then(Boolean, () => false))));
        const body = JSON.stringify(openApiDocument(actions.filter((_, i) => allowed[i]), api.config.origin, options));
        return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });
      });
    },
  });
}
