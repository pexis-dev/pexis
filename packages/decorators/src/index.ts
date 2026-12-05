// Annotation-style pages and actions, for people who prefer Angular-, Java- or
// C#-style declarations: @Controller, @Page, @Action, and @Field.text() and
// the other field kinds on an input class. Every decorator records metadata only; controllers() turns a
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
  type Action as BuiltAction,
  type ActionResult,
  type Invalid,
  type BooleanField,
  type ChoiceField,
  type ChoicesField,
  type Context,
  type CustomField,
  type DateField,
  type FileField,
  type Field as FieldDefinition,
  type FieldBase,
  type HeadData,
  type IntegerField,
  type ListField,
  type Markup,
  type NumberField,
  type Page as BuiltPage,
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

function fields(meta: Metadata): Record<string, FieldDefinition> {
  // Metadata objects inherit from a parent class's, so copy before writing.
  if (!Object.hasOwn(meta, FIELDS)) meta[FIELDS] = { ...((meta[FIELDS] as Record<string, FieldDefinition>) ?? {}) };
  return meta[FIELDS] as Record<string, FieldDefinition>;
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

function fieldDecorator(make: () => FieldDefinition): FieldDecorator {
  return (_value, context) => {
    if (typeof context.name !== 'string') throw new Error('Field decorators need a named field.');
    if (context.static || context.private) throw new Error(`@Field.${make().kind}() on "${String(context.name)}": use a public instance field.`);
    fields(needMetadata(context))[context.name] = make();
  };
}

/**
 * Field decorators, named like the function style's field.text() and the
 * others. A namespace rather than @Text, @Number and @Date, which would hide
 * JavaScript's own Number, Boolean and Date in the files that import them.
 *
 * Put them on the public instance fields of an action's input class, and pass
 * the class as the action's `input`. Each takes the same options as the
 * matching `field.*` function, without `kind`.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @example
 * ```ts
 * class BookingInput {
 *   @Field.text({ label: 'Your name', max: 80 })
 *   name!: string;
 *
 *   @Field.integer({ label: 'Guests', min: 1, max: 12 })
 *   guests!: number;
 * }
 * ```
 * @example A custom field kind
 * ```ts
 * class ArrivalInput {
 *   @Field.custom(inputs.time, { label: 'Arrival time' })
 *   time!: string;
 * }
 * ```
 */
export const Field = {
  /** A line of text, as `field.text()`. */
  text: (options: Omit<TextField, 'kind'>): FieldDecorator => fieldDecorator(() => field.text(options)),
  /** A whole number, as `field.integer()`. */
  integer: (options: Omit<IntegerField, 'kind'>): FieldDecorator => fieldDecorator(() => field.integer(options)),
  /** A number that may have decimals, as `field.number()`. */
  number: (options: Omit<NumberField, 'kind'>): FieldDecorator => fieldDecorator(() => field.number(options)),
  /** A date, as `field.date()`. */
  date: (options: Omit<DateField, 'kind'>): FieldDecorator => fieldDecorator(() => field.date(options)),
  /** One value from a list of options, as `field.choice()`. */
  choice: (options: Omit<ChoiceField, 'kind'>): FieldDecorator => fieldDecorator(() => field.choice(options)),
  /** Any number of values from a list of options, as checkboxes, as `field.choices()`. */
  choices: (options: Omit<ChoicesField, 'kind'>): FieldDecorator => fieldDecorator(() => field.choices(options)),
  /** A yes or no checkbox, as `field.boolean()`. */
  boolean: (options: Omit<BooleanField, 'kind'>): FieldDecorator => fieldDecorator(() => field.boolean(options)),
  /** A file, for people-only actions, as `field.file()`. */
  file: (options: Omit<FileField, 'kind'>): FieldDecorator => fieldDecorator(() => field.file(options)),
  /**
   * Rows of the same fields, as `field.list()`: `row` is a class whose fields
   * carry @Field decorators, declared before the class that uses it.
   *
   * @example
   * ```ts
   * class Line {
   *   @Field.text({ label: 'Product' }) product!: string;
   *   @Field.integer({ label: 'Quantity', min: 1 }) quantity!: number;
   * }
   * class OrderInput {
   *   @Field.list({ label: 'Order lines', itemLabel: 'Line', min: 1, row: Line }) lines!: Line[];
   * }
   * ```
   */
  list: (options: Omit<ListField, 'kind' | 'fields'> & { row: abstract new () => unknown }): FieldDecorator =>
    fieldDecorator(() => {
      const { row, ...rest } = options;
      return field.list({ ...rest, fields: inputFields(row) });
    }),
  /** A custom field kind, such as one from @pexis/components' inputs. */
  custom: <O extends FieldBase>(make: (options: O) => CustomField<O, unknown>, options: O): FieldDecorator => fieldDecorator(() => make(options)),
};

// --- Pages and actions --------------------------------------------------------------

/**
 * What @Page takes besides its path: the same options as definePage(), except
 * the path and render, which come from the decorator and the method.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 */
export interface PageOptions {
  /** The page's title and description, fixed or built from the loaded data. */
  head: HeadData | ((data: any, ctx: Context) => HeadData);
  /** Loads data for the page, passed to the method as `data`. Return notFound() or redirect(url) to stop. */
  load?: (ctx: Context) => unknown;
  /** For paths with parameters: the parameter values of every public URL, for the sitemap and the checks. */
  entries?: () => Record<string, string>[] | Promise<Record<string, string>[]>;
  /**
   * Whether search engines may list the page. False adds noindex and leaves
   * the page out of the sitemap and checks.
   *
   * @default true
   */
  index?: boolean;
  /** The page's language, such as `fr`. Overrides the app language. */
  lang?: string;
}

type RenderMethod = (props: { data: any; ctx: Context; params: Record<string, string> }) => Markup | null | undefined;

/**
 * Marks a method as a page. The method renders the page body.
 *
 * The method receives `{ data, ctx, params }`, like a definePage() render.
 * Throws on a static or private method.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param path The page's path, after the controller's base path: "/", "/:id".
 * @param options The page's head, and how it loads its data.
 * @example
 * ```tsx
 * class Menu {
 *   @Page('/menu', { head: { title: 'Menu', description: 'What we serve.' } })
 *   show() {
 *     return <h1>Menu</h1>;
 *   }
 * }
 * ```
 */
export function Page(path: string, options: PageOptions) {
  return (_method: RenderMethod, context: ClassMethodDecoratorContext): void => {
    if (context.static || context.private) throw new Error('@Page needs a public instance method.');
    members(needMetadata(context)).push({ kind: 'page', method: context.name, path, options });
  };
}

/**
 * What @Action takes: the same options as defineAction(), except that the
 * input is a decorated class and the method itself runs the action.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 */
export interface ActionOptions {
  /** Tool name: lowercase letters, digits and underscores, starting with a letter. */
  name: string;
  /** Short name for people, used as the form's accessible name and button text. */
  title: string;
  /** What the action does and what it returns, written for a model to read. */
  description: string;
  /** How much the action changes: `read`, `write` or `irreversible`. Sets the form's method and whether people and agents must confirm. */
  risk: Risk;
  /** A class whose fields are decorated with @Field.text(), @Field.integer() and the others. Leave it out for an action that takes no input. */
  input?: abstract new () => unknown;
  /** Require the user's approval before an agent submits. Always true for irreversible actions. */
  confirm?: boolean;
  /**
   * Declares that anyone may call this action, such as a public booking or
   * contact form. Use this or `permission`, not both.
   */
  public?: boolean;
  /**
   * Offer this action to AI agents. Default true. False keeps it out of the
   * tool lists and refuses agent-style (JSON) calls; protect sensitive
   * actions on the server as well.
   */
  agents?: boolean;
  /**
   * Who may run the action, checked on the server before every call. Return
   * false to refuse with 403. An action needs this or `public: true`.
   */
  permission?: (ctx: Context) => boolean | Promise<boolean>;
}

type RunMethod = (input: any, ctx: Context) => ActionResult | Invalid | Promise<ActionResult | Invalid>;

/**
 * Marks a method as an action. The method runs it, with the validated input.
 *
 * The method receives the input (an object with the input class's fields) and
 * the context, and returns a result as an action's run() does. Throws on a
 * static or private method.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param options The action's name, title, description, risk, input class and permission.
 * @example
 * ```ts
 * class Contact {
 *   @Action({ name: 'send_message', title: 'Send', description: 'Sends a message to the restaurant.', risk: 'write', public: true, input: MessageInput })
 *   send(input: MessageInput) {
 *     return { message: 'Sent.' };
 *   }
 * }
 * ```
 */
export function Action(options: ActionOptions) {
  return (_method: RunMethod, context: ClassMethodDecoratorContext): void => {
    if (context.static || context.private) throw new Error('@Action needs a public instance method.');
    members(needMetadata(context)).push({ kind: 'action', method: context.name, options });
  };
}

/**
 * Marks a class whose methods are pages and actions, with a path prefix for its @Page paths.
 *
 * Pexis creates one instance of the class, with no constructor arguments.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param basePath A path such as `/bookings`, put before every @Page path of the class. A trailing slash is dropped. Default: `''`, no prefix.
 * @example
 * ```tsx
 * @Controller('/bookings')
 * export default class Bookings {
 *   @Page('/', { head: { title: 'Bookings', description: 'Your bookings.' } })
 *   list() {
 *     return <h1>Bookings</h1>;
 *   }
 * }
 * ```
 */
export function Controller(basePath = '') {
  if (basePath && !/^\/[A-Za-z0-9._~/-]*$/.test(basePath)) throw new Error(`@Controller("${basePath}"): use a path such as /bookings.`);
  return (_class: abstract new () => unknown, context: ClassDecoratorContext): void => {
    needMetadata(context)[BASE] = basePath.replace(/\/$/, '');
  };
}

function metadataOf(target: object): Metadata | undefined {
  return (target as Record<symbol, Metadata | undefined>)[METADATA];
}

/**
 * The fields of a decorated input class, as an action input.
 *
 * Throws when the class has no decorated fields.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param inputClass A class whose fields carry @Field decorators.
 * @example
 * ```ts
 * const input = inputFields(BookingInput); // { name: field.text(...), ... }
 * ```
 */
export function inputFields(inputClass: abstract new () => unknown): Record<string, FieldDefinition> {
  const meta = metadataOf(inputClass);
  const found = meta?.[FIELDS] as Record<string, FieldDefinition> | undefined;
  if (!found || Object.keys(found).length === 0) throw new Error(`${inputClass.name} has no decorated fields. Use @Field.text(), @Field.integer() and the others on its fields.`);
  return { ...found };
}

function joinPath(base: string, path: string): string {
  const joined = `${base}${path === '/' && base ? '' : path}`;
  return joined || '/';
}

// Built actions, keyed by the decorated method, for actionFor().
const actionsByMethod = new WeakMap<Function, BuiltAction>();

/**
 * The registered action for a decorated method, to render its form.
 *
 * Throws when the method is not an @Action of a class that controllers() or
 * the `controllers/` folder has loaded.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param method The decorated method, such as `this.book`.
 * @example
 * ```tsx
 * <ActionForm action={actionFor(this.book)} />
 * ```
 */
export function actionFor(method: Function): BuiltAction {
  const found = actionsByMethod.get(method);
  if (!found) throw new Error(`actionFor: ${method.name || 'this method'} is not an @Action of a class in controllers/ or passed to controllers().`);
  return found;
}

/**
 * Turns decorated classes into pages and actions.
 *
 * For tools and tests; apps use controllers() or the `controllers/` folder.
 * Throws when a class has no @Page or @Action methods.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param classes The @Controller classes.
 * @example
 * ```ts
 * const { pages, actions } = fromControllers(Bookings);
 * ```
 */
export function fromControllers(...classes: (new () => object)[]): { pages: BuiltPage[]; actions: BuiltAction[] } {
  const pages: BuiltPage[] = [];
  const actions: BuiltAction[] = [];
  for (const Class of classes) {
    const meta = metadataOf(Class);
    const list = (meta?.[MEMBERS] as Member[] | undefined) ?? [];
    if (list.length === 0) throw new Error(`${Class.name} has no @Page or @Action methods.`);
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
          run: (value: unknown, ctx: Context) => method.call(instance, value, ctx) as ActionResult | Invalid | Promise<ActionResult | Invalid>,
        } as never) as BuiltAction;
        actionsByMethod.set(method, built);
        actions.push(built);
      }
    }
  }
  return { pages, actions };
}

/**
 * A plugin that adds the pages and actions of decorated controller classes.
 *
 * The pexis command finds classes in an app's `controllers/` folder without it; use it for
 * classes kept elsewhere.
 *
 * @experimental Still being designed: may change, or go, without a deprecation period.
 * @param classes The @Controller classes.
 * @example
 * ```ts
 * createApp({ plugins: [controllers(Bookings, Menu)] });
 * ```
 */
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
