import { raw } from './html.js';
import { toJsonSchema, type Field, type Fields, type Infer, type ObjectSchema } from './schema.js';
import type { Context } from './types.js';

export type Risk = 'read' | 'write' | 'irreversible';

/** Actions receive the full request context, including fields plugins add. */
export type ActionContext = Context;

export interface ActionResult {
  /** Shown to a person and returned to an agent. */
  message: string;
  data?: unknown;
  /**
   * One link to show with the message, such as the page for what was just
   * made: a path on this site, or a URL on its own origin. Anything else is
   * dropped and logged, never rendered. People see it with the message;
   * agents get it as an absolute URL.
   */
  link?: ResultLink;
}

/** A link in an action's result. */
export interface ResultLink {
  href: string;
  text: string;
}

/** Values run() refused, from invalid(). */
export interface Invalid {
  readonly pexisInvalid: true;
  readonly errors: Readonly<Record<string, string>>;
}

/**
 * Refuses values from inside run(), for rules the field definitions cannot
 * express: a date in the past, a slot already taken. The caller gets 422 with
 * these errors, and a person sees the form again with each message under its
 * field. Keys are field names.
 *
 *   if (input.pickup < today()) return invalid({ pickup: 'Choose a date from tomorrow on.' });
 */
export function invalid(errors: Record<string, string>): Invalid {
  if (Object.keys(errors).length === 0) throw new Error('invalid(): name at least one field and what is wrong with it.');
  return { pexisInvalid: true, errors: { ...errors } };
}

export function isInvalid(value: unknown): value is Invalid {
  return typeof value === 'object' && value !== null && (value as { pexisInvalid?: unknown }).pexisInvalid === true;
}

export interface ActionDefinition<F extends Fields> {
  /** Tool name: lowercase letters, digits and underscores, starting with a letter. */
  name: string;
  /** Short name for people, used as the form's accessible name and button text. */
  title: string;
  /** What the action does and what it returns, written for a model to read. */
  description: string;
  input: F;
  risk: Risk;
  /** Require the user's approval before an agent submits. Always true for irreversible actions. */
  confirm?: boolean;
  /**
   * Declares that anyone may call this action, such as a public booking or
   * contact form. The admin warns about actions that change data and have
   * neither a permission check nor this declaration.
   */
  public?: boolean;
  /**
   * Offer this action to AI agents. Default true. False keeps it out of
   * /pexis/actions.json and WebMCP, renders its form as a plain form, and
   * refuses agent-style (JSON) calls. Browser agents that fill in the form
   * like a person cannot be told apart, so protect sensitive actions with
   * re-authentication as well.
   */
  agents?: boolean;
  /**
   * How the person can reverse this write when an agent with a token made it
   * (see @pexis/approvals). The undo is another registered action, run as the
   * person. It must be idempotent, and should check the thing is still as this
   * write left it. A write with outside effects (mail, payments) is
   * irreversible, or its undo must compensate. Experimental.
   */
  undo?: UndoDefinition<F>;
  // Method syntax keeps these bivariant, so actions with different inputs can
  // share one registry.
  permission?(ctx: ActionContext): boolean | Promise<boolean>;
  run(input: Infer<F>, ctx: ActionContext): ActionResult | Invalid | Promise<ActionResult | Invalid>;
}

/** How a write is undone. Experimental. */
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

export interface Action<F extends Fields = Fields> extends ActionDefinition<F> {
  confirm: boolean;
  method: 'GET' | 'POST';
}

export interface ToolDescriptor {
  name: string;
  title: string;
  description: string;
  risk: Risk;
  confirm: boolean;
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
  if (def.public === true && def.permission) {
    throw new Error(`Action "${def.name}" is declared public but also has a permission check; choose one.`);
  }
  for (const [key, f] of Object.entries(def.input)) {
    if (!NAME.test(key)) throw new Error(`Field "${key}" in action "${def.name}" has an invalid name.`);
    const forbidden = forbiddenInput(f, key);
    if (forbidden) {
      throw new Error(
        `Field "${key}" in action "${def.name}" asks for ${forbidden}. Actions never take passwords or files, because agents would be handed them: sign people in with @pexis/auth, and take files in a form of your own outside actions.`,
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
    confirm: def.risk === 'irreversible' || def.confirm === true,
    // Reads are safe to repeat, so they use GET like any search form.
    method: def.risk === 'read' ? 'GET' : 'POST',
  };
}

/**
 * Checks an action file found in actions/: it must default-export one action,
 * named like the file. Used by the generated pexis.gen.ts.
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

export interface Registry {
  get(name: string): Action | undefined;
  list(): readonly Action[];
  describe(): ToolDescriptor[];
}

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
