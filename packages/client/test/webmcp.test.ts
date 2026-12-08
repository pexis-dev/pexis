// @vitest-environment happy-dom
// WebMCP tools follow the page: when its actions change, as after an in-place
// update or a page loaded into the layout, the tools that went or changed are
// withdrawn and new ones registered, so an agent is never offered the last
// page's. The fake follows the draft of 8 December 2026: registerTool returns
// a promise, rejects a name already registered, and withdraws a tool when its
// signal aborts.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exposeTools } from '../src/index.js';

interface Registered {
  name: string;
  description: string;
}

class FakeModelContext {
  readonly tools = new Map<string, Registered>();
  registrations = 0;
  refuse = false;
  registerTool(tool: Registered, options: { signal?: AbortSignal } = {}): Promise<undefined> {
    this.registrations++;
    if (this.refuse) return Promise.reject(new DOMException('No permission.', 'NotAllowedError'));
    if (this.tools.has(tool.name)) return Promise.reject(new DOMException('Already registered.', 'InvalidStateError'));
    this.tools.set(tool.name, tool);
    options.signal?.addEventListener('abort', () => this.tools.delete(tool.name));
    return Promise.resolve(undefined);
  }
}

const form = (name: string, description = `Does ${name}.`) =>
  `<form method="post" action="/actions/${name}" px-action="${name}" px-description="${description}"><label for="${name}-q">Words</label><input id="${name}-q" name="q"><button>Go</button></form>`;

// Mutations are seen after the update that made them.
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

let context: FakeModelContext;
let root: HTMLElement;

beforeEach(() => {
  context = new FakeModelContext();
  Object.defineProperty(document, 'modelContext', { value: context, configurable: true });
  // A root of its own per test: exposeTools() keeps one API per root.
  root = document.createElement('div');
  document.body.replaceChildren(root);
});

afterEach(() => {
  delete (document as Document & { modelContext?: unknown }).modelContext;
  vi.restoreAllMocks();
});

describe('WebMCP tools', () => {
  it('follow the page when its content is replaced', async () => {
    root.innerHTML = `<div id="page">${form('book_table')}${form('find_dish')}</div>`;
    exposeTools({ root });
    expect([...context.tools.keys()]).toEqual(['book_table', 'find_dish']);
    // Another page loaded into the layout.
    root.querySelector('#page')!.innerHTML = form('find_dish') + form('leave_review');
    await settle();
    expect([...context.tools.keys()].sort()).toEqual(['find_dish', 'leave_review']);
    root.querySelector('#page')!.replaceChildren();
    await settle();
    expect(context.tools.size).toBe(0);
  });

  it('register a changed tool again, and leave an unchanged one alone', async () => {
    root.innerHTML = `<div id="page">${form('find_dish')}</div>`;
    exposeTools({ root });
    expect(context.registrations).toBe(1);
    // The same form rendered again, as an in-place update does.
    root.querySelector('#page')!.innerHTML = form('find_dish');
    await settle();
    expect(context.registrations).toBe(1);
    root.querySelector('#page')!.innerHTML = form('find_dish', 'Finds a dish by name.');
    await settle();
    expect(context.registrations).toBe(2);
    expect(context.tools.get('find_dish')!.description).toBe('Finds a dish by name.');
  });

  it('report a refused registration once, not on every change to the page', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    context.refuse = true;
    root.innerHTML = `<div id="page">${form('find_dish')}</div><p id="clock">1</p>`;
    exposeTools({ root });
    await settle();
    for (const n of [2, 3, 4]) {
      root.querySelector('#clock')!.textContent = String(n);
      await settle();
    }
    expect(context.registrations).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('withdraw a tool by name where the browser has unregisterTool', async () => {
    const unregisterTool = vi.fn();
    Object.assign(context, { unregisterTool });
    root.innerHTML = `<div id="page">${form('find_dish')}</div>`;
    exposeTools({ root });
    root.querySelector('#page')!.replaceChildren();
    await settle();
    expect(unregisterTool).toHaveBeenCalledWith('find_dish');
  });
});
