// Pexis browser library. Reads forms marked with px- attributes (see
// packages/spec/actions.md), describes them as tools, and lets an agent call
// them by filling and submitting the same form a person would use.
// No runtime dependencies.

/**
 * How much an action changes: `read` changes nothing, `write` changes data,
 * `irreversible` cannot be undone and always needs the user's approval.
 */
export type Risk = 'read' | 'write' | 'irreversible';

/** An action on the page described as a tool an agent can call, read from its form. */
export interface ToolDescriptor {
  /** The action's name, from the form's px-action: lowercase letters, digits and underscores. */
  name: string;
  /** A short name for people: the form's aria-label, else its submit button's text, else the name. */
  title: string;
  /** What the action does, from the form's px-description, written for a model to read. */
  description: string;
  /** How much the action changes, from px-risk; without it, `read` for a GET form and `write` otherwise. */
  risk: Risk;
  /** Whether the user must approve a call first: the form has px-confirm, or the risk is `irreversible`. */
  confirm: boolean;
  /** The action's input as JSON Schema: one property per input an agent fills, in document order. Buttons and hidden inputs are left out. */
  inputSchema: {
    /** Always `object`. */
    type: 'object';
    /** Each input by its control's name: its type, title (the label), description and limits. */
    properties: Record<string, Record<string, unknown>>;
    /** The names of the required inputs, in document order. */
    required: string[];
    /** Always false: a call may send only the inputs listed. */
    additionalProperties: false;
  };
}

/**
 * What callTool() returns. On success, `ok` is true with the server's status,
 * message and optional data. Otherwise `ok` is false with a `reason`:
 *
 * - `not_found`: no action with that name on the page.
 * - `invalid`: the values failed the form's checks or the server's; `errors` has a message per input name.
 * - `needs_confirmation`: the action needs approval and no `confirm` function was given.
 * - `declined`: the user did not approve.
 * - `rejected`: the server refused the call, with its status.
 * - `network`: the request could not be sent.
 */
export type CallResult =
  | { ok: true; status: number; message: string; data?: unknown }
  | {
      ok: false;
      reason: 'not_found' | 'invalid' | 'needs_confirmation' | 'declined' | 'rejected' | 'network';
      status?: number;
      message: string;
      errors?: Record<string, string>;
    };

/**
 * Asks the user whether an agent may call a tool with this input. Return or
 * resolve true only when the user approved. confirmDialog() is the built-in one.
 *
 * callTool() passes what the filled form will send, read back from the form
 * rather than taken from the agent's call: text as sent, true or false for a
 * checkbox, a list of values for a multiple choice, and rows for a list.
 */
export type ConfirmFn = (tool: ToolDescriptor, input: Record<string, unknown>) => boolean | Promise<boolean>;

/** Options for callTool(). */
export interface CallOptions {
  /**
   * Where to look for the action's form, such as one part of the page.
   *
   * @default document
   */
  root?: ParentNode;
  /** Asks the user to approve. Required for actions that need confirmation. */
  confirm?: ConfirmFn;
  /**
   * The function that sends the request, for tests or a wrapped fetch.
   *
   * @default globalThis.fetch
   */
  fetch?: typeof fetch;
  /**
   * Gets the text an action shows while it runs (`ctx.partial` on the
   * server), the whole text so far each time, such as a model's answer as it
   * is written. The result comes as always once the action finishes.
   *
   * @experimental
   */
  onText?: (text: string) => void;
}

const NAME = /^[a-z][a-z0-9_]{0,63}$/;
const RISKS: readonly string[] = ['read', 'write', 'irreversible'];
const SKIPPED_TYPES = new Set(['submit', 'button', 'reset', 'image', 'hidden']);
const FORBIDDEN_TYPES = new Set(['password', 'file']);

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/** Reads px-<name>, falling back to data-px-<name>. */
function pxAttr(el: Element, name: string): string | null {
  return el.getAttribute(`px-${name}`) ?? el.getAttribute(`data-px-${name}`);
}

function pxHas(el: Element, name: string): boolean {
  return el.hasAttribute(`px-${name}`) || el.hasAttribute(`data-px-${name}`);
}

function clean(text: string | null | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

// Label text without the text of any control nested inside the label.
function labelOwnText(label: Element): string {
  const copy = label.cloneNode(true) as Element;
  for (const nested of Array.from(copy.querySelectorAll('input, select, textarea'))) {
    nested.remove();
  }
  return clean(copy.textContent);
}

function labelFor(el: Element): string {
  const aria = el.getAttribute('aria-label');
  if (aria) return clean(aria);
  const id = el.getAttribute('id');
  if (id) {
    // The root, not the document: a list's template row is a fragment of its own.
    const root = el.getRootNode() as unknown as ParentNode;
    // A label planted in untrusted content cannot name a control outside it.
    const label = Array.from(root.querySelectorAll('label')).find((l) => l.getAttribute('for') === id && (!isInUntrusted(l) || isInUntrusted(el)));
    if (label) return labelOwnText(label);
  }
  const wrapping = el.closest('label');
  return wrapping ? labelOwnText(wrapping) : '';
}

const CONTROL_TAGS = new Set(['INPUT', 'SELECT', 'TEXTAREA']);
const LIST = '[px-list], [data-px-list]';
const ROW = '[px-item], [data-px-item]';

function isControl(el: Element): el is Control {
  return CONTROL_TAGS.has(el.tagName) && (el as Control).name !== '' && !(el as Control).disabled;
}

// Tag names rather than instanceof, so this works across frames and realms.
function controlsOf(form: HTMLFormElement): Control[] {
  return Array.from(form.elements).filter(isControl);
}

/** The form's lists (fieldsets with px-list), in document order. */
function listsOf(form: HTMLFormElement): Element[] {
  return Array.from(form.querySelectorAll(LIST)).filter((list) => list.closest('form') === form);
}

/** A list's own rows and its template, not those of anything nested in it. */
function rowsOf(list: Element): Element[] {
  return Array.from(list.querySelectorAll(ROW)).filter((row) => row.closest(LIST) === list);
}

function templateOf(list: Element): HTMLTemplateElement | undefined {
  return Array.from(list.children).find((child) => child.tagName === 'TEMPLATE') as HTMLTemplateElement | undefined;
}

function typeOf(el: Control): string {
  return el.tagName === 'INPUT' ? (el.getAttribute('type') ?? 'text').toLowerCase() : el.tagName.toLowerCase();
}

function numberAttr(el: Element, name: string): number | undefined {
  const v = el.getAttribute(name);
  if (v === null || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function intAttr(el: Element, name: string): number | undefined {
  const n = numberAttr(el, name);
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined;
}

function put(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined && value !== null && value !== '') target[key] = value;
}

function propertyFor(el: Control, type: string): Record<string, unknown> {
  const p: Record<string, unknown> = { title: labelFor(el) };
  put(p, 'description', pxAttr(el, 'description'));

  switch (type) {
    case 'select': {
      const values = Array.from((el as HTMLSelectElement).options)
        .map((o) => o.value)
        .filter((v) => v !== '');
      if ((el as HTMLSelectElement).multiple) {
        p.type = 'array';
        p.items = { type: 'string', enum: values };
        p.uniqueItems = true;
        if (el.hasAttribute('required')) p.minItems = 1;
      } else {
        p.type = 'string';
        p.enum = values;
      }
      break;
    }
    case 'checkbox': {
      p.type = 'boolean';
      if (el.hasAttribute('required')) p.const = true;
      break;
    }
    case 'number':
    case 'range': {
      const step = el.getAttribute('step');
      const min = numberAttr(el, 'min');
      const wholeStep = step === null || (step !== 'any' && Number.isInteger(Number(step)));
      const wholeMin = min === undefined || Number.isInteger(min);
      p.type = wholeStep && wholeMin ? 'integer' : 'number';
      put(p, 'minimum', min);
      put(p, 'maximum', numberAttr(el, 'max'));
      break;
    }
    case 'date': {
      p.type = 'string';
      p.format = 'date';
      put(p, 'formatMinimum', el.getAttribute('min'));
      put(p, 'formatMaximum', el.getAttribute('max'));
      break;
    }
    default: {
      p.type = 'string';
      if (type === 'email') p.format = 'email';
      if (type === 'url') p.format = 'uri';
      put(p, 'minLength', intAttr(el, 'minlength'));
      put(p, 'maxLength', intAttr(el, 'maxlength'));
      // HTML's pattern must match the whole value; a JSON Schema pattern only somewhere in it.
      const pattern = el.getAttribute('pattern');
      put(p, 'pattern', pattern === null ? undefined : `^(?:${pattern})$`);
    }
  }
  // The value the server uses when none is sent, typed like the input.
  const fallback = pxAttr(el, 'default');
  if (fallback !== null) p.default = p.type === 'integer' || p.type === 'number' ? Number(fallback) : fallback;
  return p;
}

/** Radio buttons or checkboxes sharing a name, titled by their fieldset's legend. */
function groupProperty(inputs: HTMLInputElement[]): Record<string, unknown> {
  const first = inputs[0]!;
  const legend = first.closest('fieldset')?.querySelector('legend');
  const p: Record<string, unknown> = { title: clean(legend?.textContent) || first.name };
  put(p, 'description', inputs.map((r) => pxAttr(r, 'description')).find(Boolean));
  if (typeOf(first) === 'radio') {
    p.type = 'string';
    p.enum = inputs.map((r) => r.value);
  } else {
    p.type = 'array';
    p.items = { type: 'string', enum: inputs.map((r) => r.value) };
    p.uniqueItems = true;
  }
  return p;
}

/** Checkboxes are a list when two or more share a name; one alone is a yes or no. */
function checkboxGroups(controls: Control[]): Set<string> {
  const counts = new Map<string, number>();
  for (const el of controls) if (typeOf(el) === 'checkbox') counts.set(el.name, (counts.get(el.name) ?? 0) + 1);
  return new Set([...counts].filter(([, n]) => n > 1).map(([name]) => name));
}

function titleOf(form: HTMLFormElement, name: string): string {
  const aria = form.getAttribute('aria-label');
  if (aria && clean(aria)) return clean(aria);
  const submit = form.querySelector('button:not([type]), button[type="submit"], input[type="submit"]');
  const text = submit?.tagName === 'INPUT' ? (submit as HTMLInputElement).value : submit?.textContent;
  return clean(text) || name;
}

/**
 * Derives the tool descriptor for one form, following "Deriving a tool" in the
 * spec. Throws if the form is not a valid Pexis action.
 *
 * It also throws on a form with a password or file input, which agents must
 * not fill.
 *
 * @param form A <form> with px-action and px-description.
 * @example
 * ```ts
 * const tool = formToTool(document.querySelector('form[px-action]')!);
 * ```
 */
export function formToTool(form: HTMLFormElement): ToolDescriptor {
  const name = pxAttr(form, 'action') ?? '';
  if (!NAME.test(name)) throw new Error(`Invalid px-action name "${name}".`);
  const description = clean(pxAttr(form, 'description'));
  if (!description) throw new Error(`Action "${name}" has no px-description.`);

  const riskAttr = pxAttr(form, 'risk');
  const method = (form.getAttribute('method') ?? 'get').toLowerCase();
  const risk = (riskAttr && RISKS.includes(riskAttr) ? riskAttr : method === 'get' ? 'read' : 'write') as Risk;
  const confirm = pxHas(form, 'confirm') || risk === 'irreversible';

  // Controls in a list's rows belong to the list, read from its template row.
  const own = derive(controlsOf(form).filter((el) => !el.closest(LIST)), name, (n) => n);
  const anchors = new Map(own.anchors);
  const all = { ...own.properties };
  const required = new Set(own.required);
  for (const list of listsOf(form)) {
    const derived = listProperty(list, name);
    if (derived.name in all) throw new Error(`Action "${name}" has two inputs named "${derived.name}".`);
    all[derived.name] = derived.property;
    anchors.set(derived.name, list);
    if (derived.required) required.add(derived.name);
  }
  // Document order, lists included.
  const order = [...anchors.keys()].sort((a, b) => (anchors.get(a)!.compareDocumentPosition(anchors.get(b)!) & 4 ? -1 : 1));
  const properties: Record<string, Record<string, unknown>> = {};
  for (const key of order) properties[key] = all[key]!;

  return {
    name,
    title: titleOf(form, name),
    description,
    risk,
    confirm,
    inputSchema: { type: 'object', properties, required: order.filter((key) => required.has(key)), additionalProperties: false },
  };
}

/**
 * The properties a set of controls describes, keyed by `keyOf(control name)`,
 * with the first control of each as its place in the document.
 */
function derive(controls: Control[], tool: string, keyOf: (name: string) => string): { properties: Record<string, Record<string, unknown>>; required: string[]; anchors: [string, Element][] } {
  const properties: Record<string, Record<string, unknown>> = {};
  const required: string[] = [];
  const anchors: [string, Element][] = [];
  const groups = new Map<string, HTMLInputElement[]>();
  const lists = checkboxGroups(controls);

  for (const el of controls) {
    const type = typeOf(el);
    if (FORBIDDEN_TYPES.has(type)) {
      throw new Error(`Action "${tool}" contains a ${type} input, which agents must not fill.`);
    }
    if (SKIPPED_TYPES.has(type)) continue;
    const key = keyOf(el.name);

    if (type === 'radio' || (type === 'checkbox' && lists.has(el.name))) {
      const group = groups.get(key);
      if (group) {
        group.push(el as HTMLInputElement);
        continue;
      }
      groups.set(key, [el as HTMLInputElement]);
      properties[key] = {}; // reserve document order; filled in below
      anchors.push([key, el]);
      continue;
    }
    if (key in properties) continue;

    properties[key] = propertyFor(el, type);
    anchors.push([key, el]);
    if (el.hasAttribute('required')) required.push(key);
  }

  for (const [groupName, group] of groups) {
    properties[groupName] = groupProperty(group);
    // A required checkbox in a group requires that one box, which no list schema
    // says, so only radio groups can be required.
    if (typeOf(group[0]!) === 'radio' && group.some((r) => r.hasAttribute('required'))) {
      // Keep required in document order.
      const order = Object.keys(properties);
      required.push(groupName);
      required.sort((a, b) => order.indexOf(a) - order.indexOf(b));
    }
  }
  return { properties, required, anchors };
}

/**
 * A list (a fieldset with px-list) as an array of objects. Its rows' fields
 * are read from its template row, whose controls are named `<list>.#.<field>`,
 * so a list with no rows yet is described too.
 */
function listProperty(list: Element, tool: string): { name: string; property: Record<string, unknown>; required: boolean } {
  const name = pxAttr(list, 'list') ?? '';
  if (!NAME.test(name)) throw new Error(`Action "${tool}" has a list with an invalid name "${name}".`);
  const template = templateOf(list);
  if (!template) throw new Error(`The list "${name}" in action "${tool}" has no <template> row to read its fields from.`);
  const prefix = `${name}.#.`;
  const controls = Array.from(template.content.querySelectorAll('input, select, textarea')).filter(isControl);
  for (const el of controls) {
    if (SKIPPED_TYPES.has(typeOf(el))) continue;
    if (!el.name.startsWith(prefix) || !NAME.test(el.name.slice(prefix.length))) {
      throw new Error(`The list "${name}" in action "${tool}" has a control named "${el.name}"; its rows' controls must be named ${prefix}<field>.`);
    }
  }
  const items = derive(controls, tool, (n) => n.slice(prefix.length));
  if (Object.keys(items.properties).length === 0) throw new Error(`The list "${name}" in action "${tool}" has no fields in its template row.`);
  const legend = Array.from(list.children).find((child) => child.tagName === 'LEGEND');
  const p: Record<string, unknown> = { title: clean(legend?.textContent) || name };
  put(p, 'description', pxAttr(list, 'description'));
  p.type = 'array';
  p.items = { type: 'object', properties: items.properties, required: items.required, additionalProperties: false };
  const min = Number(pxAttr(list, 'min-items') ?? 0);
  const max = pxAttr(list, 'max-items');
  if (Number.isInteger(min) && min > 0) p.minItems = min;
  if (max !== null && Number.isInteger(Number(max)) && Number(max) > 0) p.maxItems = Number(max);
  return { name, property: p, required: Number.isInteger(min) && min > 0 };
}

const UNTRUSTED = '[px-trust="untrusted"], [data-px-trust="untrusted"]';

/**
 * True when the element sits inside content from users or third parties.
 *
 * That is, inside an element with px-trust="untrusted" (or
 * data-px-trust="untrusted"), as <Untrusted> renders. Action forms there
 * never become tools.
 *
 * @param el The element to check.
 */
export function isInUntrusted(el: Element): boolean {
  return el.closest(UNTRUSTED) !== null;
}

// Action forms the page itself declared. A form inside untrusted content could
// have been planted by a user, so it never becomes a tool.
const EXCLUDED = '[px-agent="exclude"], [data-px-agent="exclude"]';

function actionForms(root: ParentNode): HTMLFormElement[] {
  return Array.from(root.querySelectorAll<HTMLFormElement>('form[px-action], form[data-px-action]')).filter((form) => {
    // Content the site marked for people only is never offered to agents.
    if (form.closest(EXCLUDED)) return false;
    if (isInUntrusted(form)) {
      console.warn(`[pexis] Ignored the action form "${pxAttr(form, 'action')}" because it is inside untrusted content.`);
      return false;
    }
    // A control in untrusted content joined to the form with form="..." would
    // be sent with it, so the form is not offered at all.
    if (Array.from(form.elements).some(isInUntrusted)) {
      console.warn(`[pexis] Ignored the action form "${pxAttr(form, 'action')}" because a control inside untrusted content belongs to it.`);
      return false;
    }
    return true;
  });
}

/**
 * Every valid action in root. Invalid ones are skipped with a console warning.
 *
 * Forms inside untrusted content, forms marked for people only, and a second
 * form with a name already seen are skipped too: quietly when it is a copy of
 * the same action (one per card in a list), with a warning when it differs.
 *
 * @param root Where to look. Default: `document`.
 * @example
 * ```ts
 * for (const tool of readTools()) console.log(tool.name, tool.risk);
 * ```
 */
export function readTools(root: ParentNode = document): ToolDescriptor[] {
  const tools: ToolDescriptor[] = [];
  const seen = new Map<string, string>();
  for (const form of actionForms(root)) {
    try {
      const tool = formToTool(form);
      const text = JSON.stringify(tool);
      const first = seen.get(tool.name);
      // A copy of the same action, such as one per card in a list, is the same tool.
      if (first !== undefined) {
        if (first !== text) console.warn(`[pexis] Skipping a second, different action named "${tool.name}".`);
        continue;
      }
      seen.set(tool.name, text);
      tools.push(tool);
    } catch (error) {
      console.warn(`[pexis] ${(error as Error).message}`);
    }
  }
  return tools;
}

function findForm(root: ParentNode, name: string): HTMLFormElement | undefined {
  return actionForms(root).find((f) => pxAttr(f, 'action') === name);
}

/** Sets the controls for one input: `key` is the name the form sends, `schema` the input's property. */
function setControls(controls: Control[], key: string, schema: Record<string, unknown> | undefined, value: unknown, errors: Record<string, string>): void {
  const many = schema?.type === 'array';
  if (many && !Array.isArray(value)) {
    errors[key] = 'Send a list of values.';
    return;
  }
  const chosen = many ? (value as unknown[]).map(String) : [];
  // The values a select, radio group or set of checkboxes can send. A value
  // outside them would be sent as nothing, so it is an error, never silently
  // dropped behind the person's approval.
  const offered: string[] = [];
  for (const el of controls.filter((c) => c.name === key)) {
    const type = typeOf(el);
    if (type === 'select') offered.push(...Array.from((el as HTMLSelectElement).options, (o) => o.value));
    else if (many || type === 'radio') offered.push((el as HTMLInputElement).value);
    if (many && type === 'select') for (const o of Array.from((el as HTMLSelectElement).options)) o.selected = chosen.includes(o.value);
    else if (many) (el as HTMLInputElement).checked = chosen.includes((el as HTMLInputElement).value);
    else if (type === 'checkbox') (el as HTMLInputElement).checked = value === true;
    else if (type === 'radio') (el as HTMLInputElement).checked = (el as HTMLInputElement).value === String(value);
    else el.value = value === null || value === undefined ? '' : String(value);
  }
  const wanted = many ? chosen : value === null || value === undefined || value === '' ? [] : [String(value)];
  if (offered.length > 0 && wanted.some((v) => !offered.includes(v))) errors[key] = 'This value is not one of the options.';
}

function isListSchema(schema: Record<string, unknown> | undefined): boolean {
  return schema?.type === 'array' && (schema.items as { type?: unknown } | undefined)?.type === 'object';
}

/**
 * Renames a row's controls from number `from` ("#" in the template) to `to`:
 * names (`lines.0.product`), ids (`<list id>-0-product`), and the attributes
 * that point at ids. The same steps as the core's rows script.
 */
function renumberRow(root: ParentNode, name: string, listId: string, from: string, to: string): void {
  const idFrom = `${listId}-${from}-`;
  const nameFrom = `${name}.${from}`;
  for (const el of Array.from(root.querySelectorAll('*'))) {
    for (const attr of ['id', 'for', 'aria-describedby', 'aria-labelledby']) {
      const value = el.getAttribute(attr);
      if (value !== null) el.setAttribute(attr, value.split(' ').map((t) => (t.startsWith(idFrom) ? `${listId}-${to}-${t.slice(idFrom.length)}` : t)).join(' '));
    }
    for (const attr of ['name', 'value']) {
      if (attr === 'value' && el.getAttribute('name') !== 'px-remove') continue;
      const value = el.getAttribute(attr);
      if (value === nameFrom || value?.startsWith(`${nameFrom}.`)) el.setAttribute(attr, `${name}.${to}${value.slice(nameFrom.length)}`);
    }
  }
}

/**
 * Gives a list exactly `count` rows, copies of its template numbered 0 on,
 * so a person sees each row the agent fills, with Add and Remove shown as
 * the list's limits allow.
 */
function setRows(list: Element, name: string, count: number): Element[] {
  const template = templateOf(list)!;
  for (const row of rowsOf(list)) row.remove();
  for (let i = 0; i < count; i++) {
    const copy = template.content.cloneNode(true) as DocumentFragment;
    renumberRow(copy, name, list.id, '#', String(i));
    for (const n of Array.from(copy.querySelectorAll('.px-n'))) n.textContent = String(i + 1);
    template.before(copy);
  }
  const rows = rowsOf(list);
  const min = Number(pxAttr(list, 'min-items') ?? 0) || 0;
  const max = Number(pxAttr(list, 'max-items') ?? Infinity);
  for (const remove of rows.map((row) => row.querySelector('button[name="px-remove"]'))) if (remove) (remove as HTMLElement).hidden = count <= min;
  const add = Array.from(list.querySelectorAll('button[name="px-add"]')).find((b) => b.closest(LIST) === list) as HTMLElement | undefined;
  if (add) add.hidden = count >= max;
  return rows;
}

function fill(form: HTMLFormElement, tool: ToolDescriptor, input: Record<string, unknown>): Record<string, string> {
  // Start from the form's defaults so a call submits only what the agent gave,
  // never values left over from an earlier call or half-typed by a person.
  form.reset();
  const errors: Record<string, string> = {};
  // Own names only: "constructor" or "toString" is no input, whatever an
  // object inherits.
  for (const key of Object.keys(input)) {
    if (!Object.hasOwn(tool.inputSchema.properties, key)) errors[key] = 'This action has no input with that name.';
  }
  // A list holds exactly the rows the call gives, none when it gives none.
  for (const list of listsOf(form)) {
    const name = pxAttr(list, 'list') ?? '';
    const schema = tool.inputSchema.properties[name];
    if (!isListSchema(schema)) continue;
    const given = Object.hasOwn(input, name) ? input[name] : [];
    if (!Array.isArray(given)) {
      errors[name] = 'Send a list of rows, one object for each.';
      setRows(list, name, 0);
      continue;
    }
    const max = typeof schema!.maxItems === 'number' ? schema!.maxItems : Infinity;
    const min = typeof schema!.minItems === 'number' ? schema!.minItems : 0;
    if (given.length > max) errors[name] = `Send at most ${max} rows.`;
    else if (given.length < min) errors[name] = `Send at least ${min} rows.`;
    const rows = setRows(list, name, Math.min(given.length, max));
    const fields = (schema!.items as { properties: Record<string, Record<string, unknown>> }).properties;
    rows.forEach((row, i) => {
      const values = given[i];
      if (typeof values !== 'object' || values === null || Array.isArray(values)) {
        errors[`${name}.${i}`] = 'Send each row as an object of its fields.';
        return;
      }
      const controls = Array.from(row.querySelectorAll('input, select, textarea')).filter(isControl);
      for (const [sub, value] of Object.entries(values as Record<string, unknown>)) {
        if (!Object.hasOwn(fields, sub)) errors[`${name}.${i}.${sub}`] = 'This action has no input with that name.';
        else setControls(controls, `${name}.${i}.${sub}`, fields[sub], value, errors);
      }
    });
  }
  const controls = controlsOf(form).filter((el) => !el.closest(LIST));
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(tool.inputSchema.properties, key) || isListSchema(tool.inputSchema.properties[key])) continue;
    setControls(controls, key, tool.inputSchema.properties[key], value, errors);
  }
  return errors;
}

function sentValue(data: FormData, key: string, schema: Record<string, unknown> | undefined): unknown {
  if (schema?.type === 'array') return data.getAll(key).filter((v) => typeof v === 'string');
  if (schema?.type === 'boolean') return data.has(key);
  const value = data.get(key);
  return typeof value === 'string' ? value : '';
}

/**
 * What the filled form will send, by input name: read back from the form,
 * not taken from the call, so the approval dialog shows what is submitted.
 */
function sentValues(form: HTMLFormElement, tool: ToolDescriptor): Record<string, unknown> {
  const data = new FormData(form);
  const values: Record<string, unknown> = {};
  for (const [name, schema] of Object.entries(tool.inputSchema.properties)) {
    if (!isListSchema(schema)) {
      values[name] = sentValue(data, name, schema);
      continue;
    }
    const fields = (schema.items as { properties: Record<string, Record<string, unknown>> }).properties;
    const list = listsOf(form).find((l) => pxAttr(l, 'list') === name);
    values[name] = (list ? rowsOf(list) : []).map((_row, i) => Object.fromEntries(Object.entries(fields).map(([sub, field]) => [sub, sentValue(data, `${name}.${i}.${sub}`, field)])));
  }
  return values;
}

function checkValidity(form: HTMLFormElement, tool: ToolDescriptor): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const el of controlsOf(form)) {
    // A row's control counts under the list it belongs to, by the name it sends.
    const list = el.closest(LIST);
    const listName = list ? (pxAttr(list, 'list') ?? '') : '';
    const owned = list ? Object.hasOwn(tool.inputSchema.properties, listName) && isListSchema(tool.inputSchema.properties[listName]) : Object.hasOwn(tool.inputSchema.properties, el.name);
    if (!owned || el.name in errors) continue;
    if (!el.checkValidity()) errors[el.name] = el.validationMessage || 'This value is not valid.';
  }
  return errors;
}

/**
 * Calls an action the way the spec describes: fill the visible form, check its
 * constraints, get the user's approval if required, then submit and return the
 * server's JSON reply. Dispatches a "pexis:result" event on the form.
 *
 * The form is reset first, so only the values given are sent. An input the
 * action does not have, or a value a select, radio group or checkbox cannot
 * take, is an error, so nothing is dropped silently. The approval shows what
 * the filled form will send. A call that fails returns a result saying why; it
 * throws only when the form itself is not a valid action.
 *
 * @param name The action's name.
 * @param input The values, by input name. A list input takes an array; a checkbox takes true or false.
 * @param options Where to look, how to ask for approval, and the fetch to use. Default: `{}`.
 * @example
 * ```ts
 * const result = await callTool('book_table', { name: 'Ada', guests: 2 }, { confirm: confirmDialog });
 * if (!result.ok) console.log(result.reason, result.message);
 * ```
 */
export async function callTool(
  name: string,
  input: Record<string, unknown>,
  options: CallOptions = {},
): Promise<CallResult> {
  const root = options.root ?? document;
  const form = findForm(root, name);
  if (!form) return { ok: false, reason: 'not_found', message: `No action named "${name}" on this page.` };

  const tool = formToTool(form);
  const unknown = fill(form, tool, input);
  const errors = { ...unknown, ...checkValidity(form, tool) };
  const result = await (async (): Promise<CallResult> => {
    if (Object.keys(errors).length > 0) {
      return { ok: false, reason: 'invalid', message: 'Some values need fixing.', errors };
    }
    if (tool.confirm) {
      if (!options.confirm) {
        return {
          ok: false,
          reason: 'needs_confirmation',
          message: `"${tool.title}" needs the user's approval, and no way to ask was provided.`,
        };
      }
      if (!(await options.confirm(tool, sentValues(form, tool)))) {
        return { ok: false, reason: 'declined', message: 'The user did not approve this action.' };
      }
    }
    return submit(form, options.fetch ?? fetch, options.onText);
  })();

  form.dispatchEvent(new CustomEvent('pexis:result', { detail: { tool: name, input, result } }));
  return result;
}

/**
 * Reads an action's streamed reply: the text events, given to onText as the
 * whole text so far, then the JSON result the last event carries.
 */
async function readStream(response: Response, onText: ((text: string) => void) | undefined): Promise<{ status: number; body: unknown }> {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { status: 502, body: null };
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const event = /^event: (.*)$/m.exec(block)?.[1];
      const data = /^data: (.*)$/m.exec(block)?.[1];
      if (!event || data === undefined) continue;
      const parsed: unknown = JSON.parse(data);
      if (event === 'append' && typeof parsed === 'string') text += parsed;
      else if (event === 'replace' && typeof parsed === 'string') text = parsed;
      else if (event === 'done') {
        await reader.cancel().catch(() => {});
        const done = parsed as { status?: number; result?: unknown };
        return { status: done.status ?? 502, body: done.result ?? null };
      } else continue;
      onText?.(text);
    }
  }
}

async function submit(form: HTMLFormElement, doFetch: typeof fetch, onText?: (text: string) => void): Promise<CallResult> {
  const method = (form.getAttribute('method') ?? 'get').toUpperCase() === 'POST' ? 'POST' : 'GET';
  const url = new URL(form.getAttribute('action') ?? '', form.ownerDocument.baseURI);
  // URL-encoded, like a plain HTML form: Pexis servers refuse multipart bodies.
  const data = new URLSearchParams();
  for (const [k, v] of new FormData(form)) if (typeof v === 'string') data.append(k, v);
  const init: RequestInit = { method, headers: { accept: 'application/json', ...(onText ? { 'px-stream': '1' } : {}) }, credentials: 'same-origin' };
  if (method === 'GET') {
    for (const [k, v] of data) url.searchParams.append(k, v);
  } else {
    init.body = data;
  }

  let response: Response;
  try {
    response = await doFetch(url, init);
  } catch {
    return { ok: false, reason: 'network', message: 'The request could not be sent.' };
  }

  let body: { ok?: boolean; message?: string; data?: unknown; errors?: Record<string, string> } = {};
  let status = response.status;
  try {
    if ((response.headers.get('content-type') ?? '').startsWith('text/event-stream')) {
      const streamed = await readStream(response, onText);
      status = streamed.status;
      body = (streamed.body ?? {}) as typeof body;
    } else body = (await response.json()) as typeof body;
  } catch {
    // Not JSON, or the stream broke off: fall through with what there is.
  }

  if (status >= 200 && status < 300 && body.ok === true) {
    const ok: CallResult = { ok: true, status, message: body.message ?? 'Done.' };
    if (body.data !== undefined) ok.data = body.data;
    return ok;
  }
  const failed: CallResult = {
    ok: false,
    reason: status === 422 ? 'invalid' : 'rejected',
    status,
    message: body.message ?? `The server replied with status ${status}.`,
  };
  if (body.errors) failed.errors = body.errors;
  return failed;
}

const DIALOG_CSS = `
  .px-confirm { max-width: min(28rem, calc(100vw - 2rem)); border: 1px solid #d8d2c4; border-radius: 12px; padding: 1.25rem; font: 15px/1.5 system-ui, sans-serif; color: #1b3a5c; }
  .px-confirm::backdrop { background: rgb(18 40 63 / .45); }
  .px-confirm h2 { font-size: 1.1rem; margin: 0 0 .5rem; }
  .px-confirm dl { display: grid; grid-template-columns: max-content 1fr; gap: .25rem .75rem; margin: .75rem 0 1rem; }
  .px-confirm dt { font-weight: 600; }
  .px-confirm dd { margin: 0; overflow-wrap: anywhere; }
  .px-confirm .px-confirm-actions { display: flex; gap: .5rem; justify-content: flex-end; }
  .px-confirm button { font: inherit; font-weight: 600; padding: .5rem 1rem; border-radius: 6px; border: 1px solid #1b3a5c; background: #fff; color: #1b3a5c; cursor: pointer; }
  .px-confirm button[value="allow"] { background: #1b3a5c; color: #fff; }
  .px-confirm button:focus-visible { outline: 3px solid #c4572e; outline-offset: 2px; }
`;

/**
 * The page's CSP nonce, read from an element that carries one.
 *
 * A script that adds a <style> or <script> to a page with a Content Security
 * Policy sets this nonce on it.
 *
 * @param doc The document to read. Default: `document`.
 */
export function pageNonce(doc: Document = document): string | undefined {
  const el = doc.querySelector<HTMLElement>('script[nonce], style[nonce]');
  // Browsers hide the nonce attribute after load but keep the property.
  return el?.nonce || el?.getAttribute('nonce') || undefined;
}

function display(value: unknown): string {
  if (Array.isArray(value)) return value.length ? value.map(String).join(', ') : '(none)';
  if (value === true) return 'Yes';
  if (value === false) return 'No';
  if (value === null || value === undefined || value === '') return '(empty)';
  return String(value);
}

/**
 * Asks the user to approve an agent's action in an accessible modal dialog,
 * showing exactly the values that will be submitted. Cancel has focus first,
 * and Escape cancels. Resolves true only on an explicit "Allow".
 *
 * An irreversible action's dialog says it cannot be undone. The dialog's
 * styles carry the page's nonce, so they work under a Content Security Policy.
 *
 * @param tool The tool the agent wants to call: its title names the dialog.
 * @param input The values the call will submit, shown by their labels.
 * @example
 * ```ts
 * exposeTools({ confirm: confirmDialog });
 * ```
 */
export function confirmDialog(tool: ToolDescriptor, input: Record<string, unknown>): Promise<boolean> {
  const doc = document;
  if (!doc.getElementById('px-confirm-style')) {
    const style = doc.createElement('style');
    style.id = 'px-confirm-style';
    // Under a Content Security Policy, an inserted <style> needs the page's nonce.
    const nonce = pageNonce(doc);
    if (nonce) style.nonce = nonce;
    style.textContent = DIALOG_CSS;
    doc.head.append(style);
  }
  const dialog = doc.createElement('dialog');
  dialog.className = 'px-confirm';
  const headingId = `px-confirm-${Math.random().toString(36).slice(2)}`;
  dialog.setAttribute('aria-labelledby', headingId);

  const heading = doc.createElement('h2');
  heading.id = headingId;
  heading.textContent = `An assistant wants to: ${tool.title}`;
  const intro = doc.createElement('p');
  intro.textContent = tool.risk === 'irreversible' ? 'This cannot be undone. It will submit:' : 'It will submit:';
  const list = doc.createElement('dl');
  for (const [name, value] of Object.entries(input)) {
    const schema = Object.hasOwn(tool.inputSchema.properties, name) ? tool.inputSchema.properties[name] : undefined;
    const term = doc.createElement('dt');
    term.textContent = String(schema?.title ?? name);
    const detail = doc.createElement('dd');
    if (isListSchema(schema) && Array.isArray(value)) {
      // One line per row, each value by its label, so the person sees every row they approve.
      const fields = (schema!.items as { properties: Record<string, { title?: unknown }> }).properties;
      const rows = doc.createElement('ol');
      for (const row of value) {
        const item = doc.createElement('li');
        item.textContent = Object.entries((row ?? {}) as Record<string, unknown>).map(([k, v]) => `${String((Object.hasOwn(fields, k) ? fields[k]?.title : undefined) ?? k)}: ${display(v)}`).join(', ');
        rows.append(item);
      }
      detail.append(value.length ? rows : doc.createTextNode('(none)'));
    } else {
      detail.textContent = display(value);
    }
    list.append(term, detail);
  }

  const form = doc.createElement('form');
  form.method = 'dialog';
  form.className = 'px-confirm-actions';
  const cancel = doc.createElement('button');
  cancel.value = 'cancel';
  cancel.textContent = 'Cancel';
  cancel.autofocus = true;
  const allow = doc.createElement('button');
  allow.value = 'allow';
  allow.textContent = 'Allow';
  form.append(cancel, allow);

  dialog.append(heading, intro, list, form);
  doc.body.append(dialog);

  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => {
        resolve(dialog.returnValue === 'allow');
        dialog.remove();
      },
      { once: true },
    );
    dialog.showModal();
  });
}

/** What exposeTools() returns and sets as window.pexis: the page's actions, for in-page agents. */
export interface PexisApi {
  /** The page's actions as tools, read again on every call, so they match the page as it is now. */
  tools(): ToolDescriptor[];
  /** Calls an action by name, as callTool() does, asking for approval in the page when the action needs it. */
  call(name: string, input: Record<string, unknown>, options?: CallOptions): Promise<CallResult>;
}

interface ModelContextLike {
  // The draft returns a promise and removes a tool when the signal aborts.
  registerTool(tool: Record<string, unknown>, options?: { signal?: AbortSignal }): unknown;
  // Earlier versions of the origin trial removed a tool by name instead.
  unregisterTool?(name: string): unknown;
}

// One API per root, so a page that calls exposeTools() twice (a plugin and a
// page script) does not register every tool with WebMCP twice.
const exposed = new WeakMap<ParentNode, PexisApi>();

/**
 * Registers the page's tools with WebMCP and keeps them in step with the
 * page: content swapped in place, or a page loaded into the layout, brings
 * other actions, and an agent must not be offered the last page's. Each tool
 * is withdrawn by aborting the signal it was registered with.
 */
function keepRegistered(modelContext: ModelContextLike, root: ParentNode, api: PexisApi): void {
  const registered = new Map<string, { text: string; controller: AbortController }>();
  const withdraw = (name: string, controller: AbortController): void => {
    controller.abort();
    registered.delete(name);
    try {
      modelContext.unregisterTool?.(name);
    } catch {
      // Already gone: the signal withdrew it.
    }
  };
  const sync = (): void => {
    const now = new Map(api.tools().map((tool) => [tool.name, tool] as const));
    for (const [name, entry] of [...registered]) {
      const tool = now.get(name);
      if (!tool || JSON.stringify(tool) !== entry.text) withdraw(name, entry.controller);
    }
    for (const tool of now.values()) {
      if (registered.has(tool.name)) continue;
      const controller = new AbortController();
      registered.set(tool.name, { text: JSON.stringify(tool), controller });
      // Kept as registered all the same: tried again only when the tool
      // changes, not on every change to the page, so a refusal is said once.
      const failed = (error: unknown): void => {
        // Withdrawn on purpose: the browser rejects the registration with the abort reason.
        if (controller.signal.aborted) return;
        console.warn(`[pexis] WebMCP registration failed for "${tool.name}":`, error);
      };
      try {
        const result = modelContext.registerTool(
          {
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { readOnlyHint: tool.risk === 'read', destructiveHint: tool.risk === 'irreversible' },
            execute: async (input: Record<string, unknown>) => {
              const called = await api.call(tool.name, input);
              return { content: [{ type: 'text', text: JSON.stringify(called) }] };
            },
          },
          { signal: controller.signal },
        );
        if (result instanceof Promise) result.catch(failed);
      } catch (error) {
        failed(error);
      }
    }
  };
  sync();
  // Once per burst of changes, after the update that made them.
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      sync();
    });
  }).observe(root as Node, { childList: true, subtree: true });
}

/**
 * Exposes the page's actions: as window.pexis for scripts and agents that run
 * page JavaScript, and through WebMCP where the browser provides it.
 *
 * The WebMCP API is a Chromium origin trial and its shape is still changing;
 * the registration below follows the draft of 8 December 2026. The tools
 * registered follow the page: when its actions change, such as after an
 * in-place update or a page loaded into the layout, tools that went or
 * changed are withdrawn and new ones registered.
 *
 * A second call for the same root returns the first API, unless it passes
 * its own `confirm`. The agentTools() plugin from @pexis/client/plugin calls
 * this on every page for you.
 *
 * @experimental The WebMCP part follows a draft browser API and will change with it.
 * @param options Where the actions are, and how to ask for approval. Default: `{}`.
 * @example
 * ```ts
 * import { exposeTools } from '@pexis/client';
 * exposeTools();
 * ```
 */
export function exposeTools(
  options: {
    /**
     * Where the actions are.
     *
     * @default document
     */
    root?: ParentNode;
    /**
     * Asks the user to approve calls that need it.
     *
     * @default confirmDialog
     */
    confirm?: ConfirmFn;
  } = {},
): PexisApi {
  const root = options.root ?? document;
  const existing = exposed.get(root);
  if (existing && !options.confirm) return existing;
  // Approval always happens in the page, in an accessible dialog, never in a
  // native confirm() that freezes the page and blocks assistive technology.
  const confirm = options.confirm ?? confirmDialog;
  const api: PexisApi = {
    tools: () => readTools(root),
    call: (name, input, callOptions = {}) => callTool(name, input, { root, confirm, ...callOptions }),
  };
  (globalThis as unknown as { pexis: PexisApi }).pexis = api;
  exposed.set(root, api);

  const doc = root instanceof Document ? root : document;
  const modelContext = ((doc as unknown as { modelContext?: ModelContextLike }).modelContext ??
    (navigator as unknown as { modelContext?: ModelContextLike }).modelContext);
  if (modelContext && typeof modelContext.registerTool === 'function') keepRegistered(modelContext, root, api);
  return api;
}
