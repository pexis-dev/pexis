import { raw } from './html.js';
import { toJsonSchema, type Field, type Fields, type Infer, type ObjectSchema } from './schema.js';
import type { Context } from './types.js';

/**
 * How much an action changes. `read` changes nothing and is sent as a GET
 * form; `write` changes data; `irreversible` cannot be undone, so people
 * confirm it on the page and agents must get the person's approval.
 */
export type Risk = 'read' | 'write' | 'irreversible';

/** Actions receive the full request context, including fields plugins add. */
export type ActionContext = Context;

/** What an action's `run` returns when it succeeds. */
export interface ActionResult {
  /** Shown to a person and returned to an agent. */
  message: string;
  /** Structured data for agents and scripts, returned as `data` in the JSON reply. People see only the message. */
  data?: unknown;
  /**
   * One link to show with the message, such as the page for what was just
   * made: a path on this site, or a URL on its own origin. A link to another
   * site needs `external: true`. Anything else is dropped and logged, never
   * rendered. People see it with the message; agents get it as an absolute URL.
   */
  link?: ResultLink;
  /**
   * Sends a person who submitted the form to the link, where the message is
   * shown once, instead of showing the message with the link. A form sent
   * in place stays on the page and shows the link in the message. Agents and
   * scripts get the link as usual. A link to another site (`external`) is
   * followed without the message, which that site cannot show, from a short
   * page of this site that goes on by itself, so the Content Security
   * Policy's `form-action` can stay `'self'`.
   */
  redirect?: boolean;
}

/** A link in an action's result. */
export interface ResultLink {
  /** A path on this site, or a URL on its own origin; with `external`, a full http or https URL on another site. */
  href: string;
  /** The link's text. */
  text: string;
  /**
   * Allows a link to another site, such as the address a payment or sign-in
   * provider returned for this person. Only write and irreversible actions
   * may return one: they are POSTs, which the cross-site check lets only the
   * site's own pages and agents send, whereas a read is a GET anyone can link
   * to. Never build it from a value the caller sent, or the action sends
   * people wherever a crafted form says. A URL with a user name or password in
   * it is refused.
   *
   * @experimental
   */
  external?: boolean;
}

/** A request run() refused, from invalid(). */
export interface Invalid {
  /** Marks the object as a refusal from invalid(). */
  readonly pexisInvalid: true;
  /** One message per field name; empty when the whole request was refused. */
  readonly errors: Readonly<Record<string, string>>;
  /** Why the whole request was refused, when invalid() was given a message. */
  readonly message?: string;
}

/**
 * Refuses a request from inside run(), for rules the field definitions cannot
 * express. Nothing should have changed when it is returned. The caller gets
 * 422, agents get the message and errors, and a person sees them on the page
 * the form was on.
 *
 * Name the fields at fault (a date in the past) so each message shows under
 * its field, or give one message when no single field is at fault (the car
 * was sold an hour ago).
 *
 * @param errors One message per field name, at least one; or one message for the whole request.
 * @example
 * ```ts
 * if (input.pickup < today()) return invalid({ pickup: 'Choose a date from tomorrow on.' });
 * if (car.sold) return invalid('That car was sold. Nothing was changed.');
 * ```
 */
export function invalid(errors: Record<string, string> | string): Invalid {
  if (typeof errors === 'string') {
    const message = errors.trim();
    if (!message) throw new Error('invalid(): say what is wrong, for the person to read.');
    return { pexisInvalid: true, errors: {}, message };
  }
  if (Object.keys(errors).length === 0) throw new Error('invalid(): name at least one field and what is wrong with it, or give one message.');
  return { pexisInvalid: true, errors: { ...errors } };
}

export function isInvalid(value: unknown): value is Invalid {
  return typeof value === 'object' && value !== null && (value as { pexisInvalid?: unknown }).pexisInvalid === true;
}

/** What defineAction() takes: everything an action is, declared once. */
export interface ActionDefinition<F extends Fields> {
  /** Tool name: lowercase letters, digits and underscores, starting with a letter. */
  name: string;
  /** Short name for people, used as the form's accessible name and button text. */
  title: string;
  /** What the action does and what it returns, written for a model to read. */
  description: string;
  /**
   * The fields the action takes, by name, made with `field.*` or a custom field
   * kind. They become the form's controls, the tool's input schema and the
   * typed input `run` receives. Use `{}` for an action that takes no input,
   * shown as a single button.
   */
  input: F;
  /** How much the action changes: `read`, `write` or `irreversible`. Sets the form's method and whether people and agents must confirm. */
  risk: Risk;
  /**
   * Require the user's approval before an agent submits. Always true for
   * irreversible actions.
   *
   * `{ text }` also asks people on the page, with no script: the button opens
   * a step that shows `text` above a "Yes, …" button. On an irreversible
   * action, which always has that step, it replaces the default "This cannot
   * be undone. Check the values above before you go on." An empty text shows
   * no line, only the button.
   *
   * @example
   * ```ts
   * confirm: { text: 'You can sign in again at any time.' }
   * ```
   */
  confirm?: boolean | { text: string };
  /**
   * Declares that anyone may call this action, such as a public booking or
   * contact form. The admin warns about actions that change data and have
   * neither a permission check nor this declaration.
   */
  public?: boolean;
  /**
   * Offer this action to AI agents. Default true. False keeps it out of
   * /pexis/actions.json and WebMCP, renders its form as a plain form, and
   * refuses agent-style calls: those that ask for JSON or send a JSON body,
   * which an HTML form cannot send. Browser agents that fill in the form
   * like a person cannot be told apart, so protect sensitive actions with
   * re-authentication as well.
   */
  agents?: boolean;
  /**
   * For people-only actions (`agents: false`) whose form is written by hand
   * on one of the site's pages: a refusal (`invalid()`, with field errors or
   * only a message) also sends the person back to that page, with each
   * problem named in the notice at the top, instead of to a page with the
   * action's own form. That form shows the message, each error under its
   * field and what was typed, so leave this off when the page uses
   * `<ActionForm>`. A refused permission and failures always go back.
   *
   * @default false
   */
  errorsGoBack?: boolean;
  /**
   * How long a request to this action may take before the caller gets 503
   * "took too long", in place of the app's `security.timeoutSeconds`: for
   * actions that do slow work inside the request, such as rendering a video.
   * False for no limit. Calls through MCP or ctx.call keep their own
   * request's limit.
   */
  timeoutSeconds?: number | false;
  /**
   * How the person can reverse this write when an agent with a token made it
   * (see @pexis/approvals). The undo is another registered action, run as the
   * person. It must be idempotent, and should check the thing is still as this
   * write left it. A write with outside effects (mail, payments) is
   * irreversible, or its undo must compensate.
   *
   * @experimental
   */
  undo?: UndoDefinition<F>;
  // Method syntax keeps these bivariant, so actions with different inputs can
  // share one registry.
  /**
   * Who may run the action, checked on the server before every call from a
   * form, an agent or `ctx.call`. Return false to refuse with 403. An action
   * needs this or `public: true`.
   *
   * `input` is the checked values, so the check can be about the record
   * itself: may this person change this car? It is undefined when the values
   * did not pass the field checks; decide from `ctx` alone then, and the
   * caller gets 422 with the errors if you allow it, or 403 if not.
   *
   * @example
   * ```ts
   * permission: async (ctx, input) => !input || (await cars.ownerOf(input.car)) === ctx.user?.id,
   * ```
   */
  permission?(ctx: ActionContext, input: Infer<F> | undefined): boolean | Promise<boolean>;
  /**
   * Does the work, with input already validated against the fields. Returns a
   * result with a message, or invalid() to refuse values with a message per
   * field. Throwing answers 500 without showing the error.
   */
  run(input: Infer<F>, ctx: ActionContext): ActionResult | Invalid | Promise<ActionResult | Invalid>;
}

/**
 * How a write is undone.
 *
 * @experimental
 */
export interface UndoDefinition<F extends Fields> {
  /** The registered action that reverses this one, such as cancel_booking. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  action: Action<any>;
  /**
   * The undo action's input, from this write's input and result. Take it from
   * result.data naming what this write created; return null when the write
   * changed nothing, so there is nothing to undo.
   */
  input(input: Infer<F>, result: ActionResult): Record<string, unknown> | null;
  /** How long the person can undo it, in hours. Default 24, at most 168. */
  hours?: number;
}

/** An action, as defineAction() returns it: the definition with its defaults filled in. */
export interface Action<F extends Fields = Fields> extends ActionDefinition<F> {
  /** Whether an agent needs the person's approval first: as declared, and always true for irreversible actions. */
  confirm: boolean;
  /**
   * The line people read before they confirm on the page, from `confirm: { text }`.
   * Undefined when the action did not set one.
   */
  confirmText?: string;
  /** The form's method: GET for `read` actions, POST otherwise. */
  method: 'GET' | 'POST';
}

/**
 * An action as the tool description agents read, in `/pexis/actions.json`,
 * MCP and the page's own forms.
 *
 * @category plugins
 */
export interface ToolDescriptor {
  /** The action's name. */
  name: string;
  /** The action's title. */
  title: string;
  /** What the action does, for a model to read. */
  description: string;
  /** How much the action changes. */
  risk: Risk;
  /** Whether the agent must get the person's approval first. */
  confirm: boolean;
  /** The input as JSON Schema (draft 2020-12). */
  inputSchema: ObjectSchema;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const PASSWORD_HINTS = new Set(['current-password', 'new-password', 'one-time-code']);

/**
 * Why a field asks for a password or a file, or null. The actions spec
 * forbids both: agents must never be handed credentials or files through an
 * action. Custom field kinds are rendered once to see what control they make.
 */
function forbiddenInput(f: Field, name: string): string | null {
  // A secret field is a password input by design; where it may be used is checked in defineAction.
  if (f.kind === 'text' && f.secret === true) return null;
  if (f.kind === 'text' && f.autocomplete && f.autocomplete.split(/\s+/).some((token) => PASSWORD_HINTS.has(token))) return 'a password';
  if (f.kind !== 'custom') return null;
  const control = f.fieldKind.control(f, { id: `check-${name}`, name, value: undefined, required: false, invalid: false, attributes: raw('') }).value;
  for (let at = control.toLowerCase().indexOf('<input'); at !== -1; at = control.toLowerCase().indexOf('<input', at + 6)) {
    const end = control.indexOf('>', at);
    const tag = control.slice(at, end === -1 ? undefined : end);
    const type = /\btype\s*=\s*["']?([a-z]+)/i.exec(tag)?.[1]?.toLowerCase();
    if (type === 'password') return 'a password';
    if (type === 'file') return 'a file';
  }
  return null;
}
const RISKS: readonly Risk[] = ['read', 'write', 'irreversible'];

/**
 * Declares an action once: its name, input fields, risk, who may run it, and
 * what it does. The same definition becomes the form people fill in, the tool
 * agents call (in `/pexis/actions.json`, MCP and the page), the JSON endpoint
 * `POST /actions/<name>` and an OpenAPI operation. The server validates every
 * call against the fields and checks the permission before `run`.
 *
 * Throws when the definition is invalid: a bad name, an empty title or
 * description, `public` together with `permission`, a field that asks for a
 * password or a file, or a broken undo.
 *
 * @param def The action: name, title, description, input, risk, and run.
 * @returns The action, with `confirm` and `method` filled in.
 * @example
 * A booking form
 * ```ts
 * export default defineAction({
 *   name: 'book_table',
 *   title: 'Book a table',
 *   description: 'Reserves a table. Returns a booking reference.',
 *   risk: 'write',
 *   public: true,
 *   input: {
 *     name: field.text({ label: 'Name', max: 80 }),
 *     guests: field.integer({ label: 'Guests', min: 1, max: 12 }),
 *   },
 *   run: async (input, ctx) => ({ message: `Booked for ${input.guests}, ${input.name}.` }),
 * });
 * ```
 */
export function defineAction<F extends Fields>(def: ActionDefinition<F>): Action<F> {
  if (!NAME.test(def.name)) {
    throw new Error(
      `Action name "${def.name}" must start with a lowercase letter and use only lowercase letters, digits and underscores (64 characters at most).`,
    );
  }
  if (def.title.trim() === '') throw new Error(`Action "${def.name}" needs a title.`);
  if (def.description.trim() === '') throw new Error(`Action "${def.name}" needs a description.`);
  if (!RISKS.includes(def.risk)) {
    throw new Error(`Action "${def.name}" has risk "${String(def.risk)}"; use read, write or irreversible.`);
  }
  const limit = def.timeoutSeconds;
  if (limit !== undefined && limit !== false && (typeof limit !== 'number' || !Number.isFinite(limit) || limit <= 0)) {
    throw new Error(`Action "${def.name}": timeoutSeconds must be a number of seconds above 0, or false.`);
  }
  if (def.errorsGoBack && def.agents !== false) {
    throw new Error(`Action "${def.name}" sets errorsGoBack, which is only for people-only actions (agents: false): agents and scripts get the errors as JSON.`);
  }
  if (def.public === true && def.permission) {
    throw new Error(`Action "${def.name}" is declared public but also has a permission check; choose one.`);
  }
  for (const [key, f] of Object.entries(def.input)) {
    if (!NAME.test(key)) throw new Error(`Field "${key}" in action "${def.name}" has an invalid name.`);
    if (f.kind === 'file' && (def.agents !== false || def.risk === 'read')) {
      throw new Error(`Field "${key}" in action "${def.name}" is a file, which only people-only write actions take (agents: false, risk write or irreversible): agents are never handed files, and reads are sent as GET.`);
    }
    if (f.kind === 'text' && f.secret) {
      if (def.agents !== false || def.risk === 'read') {
        throw new Error(`Field "${key}" in action "${def.name}" is a secret, which only people-only write actions take (agents: false, risk write or irreversible): agents must never be handed one, and reads are sent as GET, in the address.`);
      }
      if (f.multiline || f.default !== undefined || f.hidden || f.format) {
        throw new Error(`Field "${key}" in action "${def.name}" is a secret, so it cannot be multiline, have a default, be hidden or have a format: it is a password input the person fills in.`);
      }
    }
    if (f.kind === 'list' && Object.values(f.fields as Fields).some((sf) => sf.kind === 'text' && sf.secret)) {
      throw new Error(`Field "${key}" in action "${def.name}" is a list with a secret in its rows, which rows cannot hold: ask for the secret in a field of its own.`);
    }
    if (f.hidden === 'once' && f.kind !== 'text') {
      throw new Error(`Field "${key}" in action "${def.name}" is hidden: 'once', which only text fields can be: the form fills it with a random id.`);
    }
    if (f.kind === 'list' && def.risk === 'read') {
      throw new Error(`Field "${key}" in action "${def.name}" is a list, which only write actions take: reads are sent as GET, and rows do not belong in a link. Use risk "write", or separate fields.`);
    }
  }
  // A list's rows are checked like the action's own fields.
  const checked: [string, Field][] = Object.entries(def.input).flatMap(([key, f]): [string, Field][] => (f.kind === 'list' ? Object.entries(f.fields as Fields).map(([sub, sf]): [string, Field] => [`${key}.${sub}`, sf]) : [[key, f]]));
  for (const [key, f] of checked) {
    const forbidden = forbiddenInput(f, key);
    if (forbidden) {
      throw new Error(
        `Field "${key}" in action "${def.name}" asks for ${forbidden}. Actions never take passwords, and take files only with field.file() in people-only actions, because agents would be handed them: sign people in with @pexis/auth.`,
      );
    }
    // A broken pattern would otherwise only show up on the first request.
    if (f.kind === 'text' && f.pattern !== undefined) {
      try {
        new RegExp(`^(?:${f.pattern})$`, 'v');
      } catch (error) {
        throw new Error(`Field "${key}" in action "${def.name}" has a pattern that is not a valid regular expression: ${(error as Error).message}`);
      }
    }
  }
  const confirm = def.confirm;
  if (confirm !== undefined && typeof confirm !== 'boolean') {
    if (typeof confirm !== 'object' || confirm === null || typeof confirm.text !== 'string') {
      throw new Error(`Action "${def.name}": confirm must be true, false or { text: '...' }.`);
    }
    if (def.risk === 'read') throw new Error(`Action "${def.name}" is a read, which changes nothing, so there is nothing for people to confirm. Leave out confirm.text.`);
  }
  if (def.undo) {
    const u = def.undo;
    if (def.risk !== 'write') throw new Error(`Action "${def.name}" declares an undo, but only write actions can be undone: reads change nothing, and irreversible actions cannot be undone.`);
    const hours = u.hours ?? 24;
    if (!Number.isInteger(hours) || hours < 1 || hours > 168) throw new Error(`Action "${def.name}": undo.hours must be a whole number from 1 to 168.`);
    const target = u.action;
    if (!target || typeof target.name !== 'string') throw new Error(`Action "${def.name}": undo.action must be a defined action.`);
    // The undo runs as the person through the action endpoint, so it must be a
    // plain write that endpoint will run: not people-only, not needing approval.
    if (target.risk !== 'write') throw new Error(`Action "${def.name}": its undo "${target.name}" must have risk "write".`);
    if (target.confirm) throw new Error(`Action "${def.name}": its undo "${target.name}" cannot need approval.`);
    if (target.agents === false) throw new Error(`Action "${def.name}": its undo "${target.name}" cannot be people-only.`);
    if (target.undo) throw new Error(`Action "${def.name}": its undo "${target.name}" cannot declare an undo of its own.`);
    if (typeof u.input !== 'function') throw new Error(`Action "${def.name}": undo.input must be a function.`);
  }
  return {
    ...def,
    // Irreversible actions cannot opt out of confirmation.
    confirm: def.risk === 'irreversible' || (confirm !== undefined && confirm !== false),
    ...(typeof confirm === 'object' ? { confirmText: confirm.text.trim() } : {}),
    // Reads are safe to repeat, so they use GET like any search form.
    method: def.risk === 'read' ? 'GET' : 'POST',
  };
}

/**
 * Checks an action file found in actions/: it must default-export one action,
 * named like the file. Used by the generated pexis.gen.ts.
 *
 * @category plugins
 * @param file The file's path, for error messages.
 * @param name The action name the file's name implies.
 * @param value The file's default export.
 * @returns The action, when it is one and its name matches.
 */
export function actionFile(file: string, name: string, value: unknown): Action {
  const action = value as Partial<Action> | undefined;
  if (!action || typeof action.run !== 'function' || typeof action.name !== 'string' || (action.method !== 'GET' && action.method !== 'POST')) {
    throw new Error(`${file} must default-export defineAction({ ... }).`);
  }
  if (action.name !== name) {
    throw new Error(`${file} defines the action "${action.name}". Rename the file to ${action.name}, or the action to "${name}", so each action is found by its name.`);
  }
  return action as Action;
}

/**
 * An action as the tool description agents read, with its input as JSON Schema.
 *
 * @category plugins
 * @param action A defined action.
 */
export function describeAction(action: Action): ToolDescriptor {
  return {
    name: action.name,
    title: action.title,
    description: action.description,
    risk: action.risk,
    confirm: action.confirm,
    inputSchema: toJsonSchema(action.input),
  };
}

/**
 * The registry of actions behind createApp: one place every action is
 * declared, looked up and described.
 *
 * @category plugins
 */
export interface Registry {
  /** The action with this name, or undefined. */
  get(name: string): Action | undefined;
  /** Every action, in the order given. */
  list(): readonly Action[];
  /** The tool descriptions of the actions offered to agents (not `agents: false` ones). */
  describe(): ToolDescriptor[];
}

/**
 * Builds a registry from actions. Throws when two share a name.
 *
 * @category plugins
 * @param actions The app's actions.
 */
export function createRegistry(actions: readonly Action[]): Registry {
  const byName = new Map<string, Action>();
  for (const action of actions) {
    if (byName.has(action.name)) throw new Error(`Two actions are named "${action.name}".`);
    byName.set(action.name, action);
  }
  return {
    get: (name) => byName.get(name),
    list: () => [...byName.values()],
    // Actions marked agents: false are never offered as tools.
    describe: () => [...byName.values()].filter((a) => a.agents !== false).map(describeAction),
  };
}
