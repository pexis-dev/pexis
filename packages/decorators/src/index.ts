// Annotation-style pages and actions, for people who prefer Java- or C#-style
// declarations. Every decorator records metadata only; controllers() turns a
// decorated class into ordinary definePage and defineAction definitions, so
// forms, tools, OpenAPI, Markdown, checks and the admin behave exactly as with
// the function style.
//
// Uses JavaScript's standard decorators (not TypeScript's older
// experimentalDecorators). They cannot decorate parameters, so an action's
// input is a decorated class. Compile with pexis dev or pexis build (esbuild).

import {
  defineAction,
  definePage,
  definePlugin,
  field,
  type Action,
  type ActionResult,
  type BooleanField,
  type ChoiceField,
  type Context,
  type CustomField,
  type DateField,
  type Field,
  type FieldBase,
  type HeadData,
  type IntegerField,
  type Markup,
  type NumberField,
  type Page,
  type Plugin,
  type Risk,
  type Signal,
  type TextField,
} from '@pexis/core';

// Decorator metadata (Symbol.metadata) is not in every engine yet. TypeScript
// and esbuild attach it when the symbol exists, so define it on import, before
// any decorated class is evaluated.
(Symbol as { metadata?: symbol }).metadata ??= Symbol.for('Symbol.metadata');
const METADATA: symbol = (Symbol as unknown as { metadata: symbol }).metadata;

const FIELDS = Symbol.for('pexis.decorators.fields');
const MEMBERS = Symbol.for('pexis.decorators.members');
const BASE = Symbol.for('pexis.decorators.base');

type Metadata = Record<symbol, unknown>;

interface PageMember {
  kind: 'page';
  method: string | symbol;
  path: string;
  options: PageOptions;
}
interface ActionMember {
  kind: 'action';
  method: string | symbol;
  options: ActionOptions;
}
type Member = PageMember | ActionMember;

function fields(meta: Metadata): Record<string, Field> {
  // Metadata objects inherit from a parent class's, so copy before writing.
  if (!Object.hasOwn(meta, FIELDS)) meta[FIELDS] = { ...((meta[FIELDS] as Record<string, Field>) ?? {}) };
  return meta[FIELDS] as Record<string, Field>;
}

function members(meta: Metadata): Member[] {
  if (!Object.hasOwn(meta, MEMBERS)) meta[MEMBERS] = [...((meta[MEMBERS] as Member[]) ?? [])];
  return meta[MEMBERS] as Member[];
}

function needMetadata(context: { metadata?: object | undefined; name?: unknown }): Metadata {
  if (!context.metadata) {
    throw new Error('Decorator metadata is missing. Compile with pexis dev or pexis build, and import @pexis/decorators before defining decorated classes.');
  }
  return context.metadata as Metadata;
}

// --- Field decorators ---------------------------------------------------------------

type FieldDecorator = (value: undefined, context: ClassFieldDecoratorContext) => void;

function fieldDecorator(make: () => Field): FieldDecorator {
  return (_value, context) => {
    if (typeof context.name !== 'string') throw new Error('Field decorators need a named field.');
    if (context.static || context.private) throw new Error(`@${make().kind} on "${String(context.name)}": use a public instance field.`);
    fields(needMetadata(context))[context.name] = make();
  };
}

export const text = (options: Omit<TextField, 'kind'>): FieldDecorator => fieldDecorator(() => field.text(options));
export const integer = (options: Omit<IntegerField, 'kind'>): FieldDecorator => fieldDecorator(() => field.integer(options));
export const number = (options: Omit<NumberField, 'kind'>): FieldDecorator => fieldDecorator(() => field.number(options));
export const date = (options: Omit<DateField, 'kind'>): FieldDecorator => fieldDecorator(() => field.date(options));
export const choice = (options: Omit<ChoiceField, 'kind'>): FieldDecorator => fieldDecorator(() => field.choice(options));
export const boolean = (options: Omit<BooleanField, 'kind'>): FieldDecorator => fieldDecorator(() => field.boolean(options));

/** A decorator for a custom field kind: const Phone = kindDecorator(phone); then @Phone({ label: 'Phone' }). */
export function kindDecorator<O extends FieldBase>(make: (options: O) => CustomField<O, unknown>): (options: O) => FieldDecorator {
  return (options) => fieldDecorator(() => make(options));
}

// --- Pages and actions --------------------------------------------------------------

export interface PageOptions {
  head: HeadData | ((data: any, ctx: Context) => HeadData);
  load?: (ctx: Context) => unknown;
  entries?: () => Record<string, string>[] | Promise<Record<string, string>[]>;
  index?: boolean;
  lang?: string;
}

type RenderMethod = (props: { data: any; ctx: Context; params: Record<string, string> }) => Markup | null | undefined;

/** Marks a method as a page. The method renders the page body. */
export function page(path: string, options: PageOptions) {
  return (_method: RenderMethod, context: ClassMethodDecoratorContext): void => {
    if (context.static || context.private) throw new Error('@page needs a public instance method.');
    members(needMetadata(context)).push({ kind: 'page', method: context.name, path, options });
  };
}

export interface ActionOptions {
  name: string;
  title: string;
  description: string;
  risk: Risk;
  /** A class whose fields are decorated with @text, @integer and the others. */
  input?: abstract new () => unknown;
  confirm?: boolean;
  public?: boolean;
  agents?: boolean;
  permission?: (ctx: Context) => boolean | Promise<boolean>;
}

type RunMethod = (input: any, ctx: Context) => ActionResult | Promise<ActionResult>;

/** Marks a method as an action. The method runs it, with the validated input. */
export function action(options: ActionOptions) {
  return (_method: RunMethod, context: ClassMethodDecoratorContext): void => {
    if (context.static || context.private) throw new Error('@action needs a public instance method.');
    members(needMetadata(context)).push({ kind: 'action', method: context.name, options });
  };
}

/** Sets a path prefix for every @page in the class. */
export function controller(basePath = '') {
  if (basePath && !/^\/[A-Za-z0-9._~/-]*$/.test(basePath)) throw new Error(`@controller("${basePath}"): use a path such as /bookings.`);
  return (_class: abstract new () => unknown, context: ClassDecoratorContext): void => {
    needMetadata(context)[BASE] = basePath.replace(/\/$/, '');
  };
}

function metadataOf(target: object): Metadata | undefined {
  return (target as Record<symbol, Metadata | undefined>)[METADATA];
}

/** The fields of a decorated input class, as an action input. */
export function inputFields(inputClass: abstract new () => unknown): Record<string, Field> {
  const meta = metadataOf(inputClass);
  const found = meta?.[FIELDS] as Record<string, Field> | undefined;
  if (!found || Object.keys(found).length === 0) throw new Error(`${inputClass.name} has no decorated fields. Use @text, @integer and the others on its fields.`);
  return { ...found };
}

function joinPath(base: string, path: string): string {
  const joined = `${base}${path === '/' && base ? '' : path}`;
  return joined || '/';
}

// Built actions, keyed by the decorated method, for actionFor().
const actionsByMethod = new WeakMap<Function, Action>();

/**
 * The registered action for a decorated method, to render its form:
 * <ActionForm action={actionFor(this.book)} />
 */
export function actionFor(method: Function): Action {
  const found = actionsByMethod.get(method);
  if (!found) throw new Error(`actionFor: ${method.name || 'this method'} is not an @action of a class passed to controllers().`);
  return found;
}

/** Turns decorated classes into pages and actions. */
export function fromControllers(...classes: (new () => object)[]): { pages: Page[]; actions: Action[] } {
  const pages: Page[] = [];
  const actions: Action[] = [];
  for (const Class of classes) {
    const meta = metadataOf(Class);
    const list = (meta?.[MEMBERS] as Member[] | undefined) ?? [];
    if (list.length === 0) throw new Error(`${Class.name} has no @page or @action methods.`);
    const base = (meta?.[BASE] as string | undefined) ?? '';
    // One instance per controller, created once, with no constructor arguments.
    const instance = new Class() as Record<string | symbol, (...args: unknown[]) => unknown>;
    for (const member of list) {
      const method = instance[member.method];
      if (typeof method !== 'function') throw new Error(`${Class.name}.${String(member.method)} is not a method.`);
      if (member.kind === 'page') {
        const { head, load, entries, index, lang } = member.options;
        pages.push(
          definePage({
            path: joinPath(base, member.path),
            head: head as HeadData,
            ...(load ? { load: load as (ctx: Context) => unknown } : {}),
            ...(entries ? { entries } : {}),
            ...(index !== undefined ? { index } : {}),
            ...(lang ? { lang } : {}),
            render: (props: { data: unknown; ctx: Context; params: Record<string, string> }) => method.call(instance, props) as Markup | null | undefined,
          } as never),
        );
      } else {
        const { input, ...rest } = member.options;
        const built = defineAction({
          ...rest,
          input: input ? inputFields(input) : {},
          run: (value: unknown, ctx: Context) => method.call(instance, value, ctx) as ActionResult | Promise<ActionResult>,
        } as never) as Action;
        actionsByMethod.set(method, built);
        actions.push(built);
      }
    }
  }
  return { pages, actions };
}

/** A plugin that adds the pages and actions of decorated controller classes. */
export function controllers(...classes: (new () => object)[]): Plugin {
  const { pages, actions } = fromControllers(...classes);
  return definePlugin({
    name: 'controllers',
    setup(api) {
      for (const p of pages) api.page(p);
      for (const a of actions) api.action(a);
    },
  });
}

export type { Signal };
