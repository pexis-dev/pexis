import { toJsonSchema, type Fields, type Infer, type ObjectSchema } from './schema.js';
import type { Context } from './types.js';

export type Risk = 'read' | 'write' | 'irreversible';

/** Actions receive the full request context, including fields plugins add. */
export type ActionContext = Context;

export interface ActionResult {
  /** Shown to a person and returned to an agent. */
  message: string;
  data?: unknown;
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
  // Method syntax keeps these bivariant, so actions with different inputs can
  // share one registry.
  permission?(ctx: ActionContext): boolean | Promise<boolean>;
  run(input: Infer<F>, ctx: ActionContext): ActionResult | Promise<ActionResult>;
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
  for (const key of Object.keys(def.input)) {
    if (!NAME.test(key)) throw new Error(`Field "${key}" in action "${def.name}" has an invalid name.`);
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
