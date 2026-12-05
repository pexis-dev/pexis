// Standard decorators are compiled by esbuild (what pexis dev and build use),
// because the test runner's own compiler does not support them yet.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it } from 'vitest';

// Inside the repository, so the compiled files resolve the workspace packages.
const cache = join(process.cwd(), 'node_modules', '.cache');
mkdirSync(cache, { recursive: true });
const dir = mkdtempSync(join(cache, 'pexis-decorators-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function compile(name: string, source: string): Promise<Record<string, unknown>> {
  const entry = join(dir, `${name}.tsx`);
  writeFileSync(entry, source);
  const out = join(dir, `${name}.mjs`);
  await esbuild.build({
    entryPoints: [entry],
    outfile: out,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    jsx: 'automatic',
    jsxImportSource: '@pexis/core',
    packages: 'external',
    absWorkingDir: process.cwd(),
    logLevel: 'silent',
  });
  return import(pathToFileURL(out).href);
}

const header = `import { Action, actionFor, Controller, controllers, Field, fromControllers, Page } from '@pexis/decorators';
import { ActionForm, createApp, defineFieldKind, html } from '@pexis/core';`;

describe('decorators', () => {
  it('turn a decorated class into the same pages and actions as the function style', async () => {
    const mod = await compile(
      'basic',
      `${header}
class Input {
  @Field.text({ label: 'Name', max: 40 }) name!: string;
  @Field.integer({ label: 'Guests', min: 1, max: 8 }) guests!: number;
  @Field.number({ label: 'Tip', min: 0 }) tip!: number;
  @Field.date({ label: 'Day' }) day!: string;
  @Field.choice({ label: 'Room', options: [{ value: 'a', label: 'A' }] }) room!: 'a';
  @Field.boolean({ label: 'Highchair' }) highchair!: boolean;
}
@Controller('/shop')
class Shop {
  calls = 0;
  @Page('/', { head: { title: 'Shop', description: 'The shop.' } })
  home() { return <><h1>Shop</h1><ActionForm action={actionFor(this.reserve)} /></>; }
  @Page('/items/:id', { head: (d) => ({ title: d, description: 'An item.' }), load: (ctx) => 'Item ' + ctx.params.id, entries: () => [{ id: '7' }] })
  item({ data }) { return <p>{data}</p>; }
  @Action({ name: 'reserve', title: 'Reserve', description: 'Reserves.', risk: 'write', public: true, input: Input })
  reserve(input, ctx) { this.calls += 1; return { message: input.name + ' x' + input.guests + ' #' + this.calls + ' ' + ctx.url.pathname }; }
}
export const parts = fromControllers(Shop);
export default createApp({ origin: 'https://shop.example', plugins: [controllers(Shop)] });`,
    );
    const { pages, actions } = mod.parts as { pages: { path: string }[]; actions: { name: string; input: Record<string, { kind: string }> }[] };
    expect(pages.map((p) => p.path)).toEqual(['/shop', '/shop/items/:id']);
    expect(actions[0]!.name).toBe('reserve');
    expect(Object.entries(actions[0]!.input).map(([k, f]) => `${k}:${f.kind}`)).toEqual(['name:text', 'guests:integer', 'tip:number', 'day:date', 'room:choice', 'highchair:boolean']);

    const app = mod.default as { fetch(r: Request): Promise<Response>; entries(): Promise<string[]> };
    expect(await app.entries()).toEqual(['/shop', '/shop/items/7']);
    expect(await (await app.fetch(new Request('https://shop.example/shop/items/7'))).text()).toContain('<p>Item 7</p>');
    const home = await (await app.fetch(new Request('https://shop.example/shop'))).text();
    expect(home).toContain('px-action="reserve"');
    const call = () =>
      app.fetch(
        new Request('https://shop.example/actions/reserve', {
          method: 'POST',
          headers: { accept: 'application/json', 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'Ada', guests: '3', tip: '2.5', day: '2026-12-24', room: 'a' }),
        }),
      );
    // One instance per controller, so state is kept, and the method gets the context.
    expect((await (await call()).json()).message).toBe('Ada x3 #1 /actions/reserve');
    expect((await (await call()).json()).message).toBe('Ada x3 #2 /actions/reserve');
    expect((await (await app.fetch(new Request('https://shop.example/actions/reserve', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ada', guests: 99 }) }))).status)).toBe(422);
  });

  it('cover every field kind the function style has: choices, files and lists of rows', async () => {
    const mod = await compile(
      'kinds',
      `${header}
import { field } from '@pexis/core';
class Line {
  @Field.text({ label: 'Product' }) product!: string;
  @Field.integer({ label: 'Quantity', min: 1 }) quantity!: number;
}
class OrderInput {
  @Field.choices({ label: 'Extras', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] }) extras!: string[];
  @Field.list({ label: 'Order lines', itemLabel: 'Line', min: 1, max: 5, row: Line }) lines!: Line[];
}
class PhotoInput {
  @Field.file({ label: 'Photo', accept: ['image/png'], maxBytes: 1000 }) photo!: File;
}
@Controller('/')
class Shop {
  @Action({ name: 'order', title: 'Order', description: 'Orders.', risk: 'write', public: true, input: OrderInput })
  order(input) { return { message: input.lines.map((l) => l.quantity + ' ' + l.product).join(', ') }; }
  @Action({ name: 'photo', title: 'Photo', description: 'Sends a photo.', risk: 'write', public: true, agents: false, input: PhotoInput })
  photo() { return { message: 'ok' }; }
}
export const parts = fromControllers(Shop);
export const expected = field.list({ label: 'Order lines', itemLabel: 'Line', min: 1, max: 5, fields: { product: field.text({ label: 'Product' }), quantity: field.integer({ label: 'Quantity', min: 1 }) } });
export default createApp({ origin: 'https://shop.example', plugins: [controllers(Shop)] });`,
    );
    const { actions } = mod.parts as { actions: { name: string; input: Record<string, { kind: string }> }[] };
    expect(Object.entries(actions[0]!.input).map(([k, f]) => `${k}:${f.kind}`)).toEqual(['extras:choices', 'lines:list']);
    expect(actions[0]!.input.lines).toEqual(mod.expected);
    expect(actions[1]!.input.photo!.kind).toBe('file');
    const app = mod.default as { fetch(r: Request): Promise<Response> };
    const res = await app.fetch(
      new Request('https://shop.example/actions/order', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ lines: [{ product: 'Tea', quantity: 2 }] }) }),
    );
    expect(await res.json()).toMatchObject({ ok: true, message: '2 Tea' });
  });

  it('support custom field kinds', async () => {
    const mod = await compile(
      'custom',
      `${header}
const slug = defineFieldKind({
  name: 'slug',
  schema: () => ({ type: 'string', pattern: '[a-z0-9-]+' }),
  control: (f, p) => html\`<input type="text"\${p.attributes} pattern="[a-z0-9-]+" value="\${String(p.value ?? '')}">\`,
  parse: (raw) => (typeof raw === 'string' && /^[a-z0-9-]+$/.test(raw) ? { value: raw } : { error: 'Use lowercase letters, digits and hyphens.' }),
});
class In { @Field.custom(slug, { label: 'Slug' }) slug!: string; }
class C { @Action({ name: 'go', title: 'Go', description: 'Goes.', risk: 'read', input: In }) go(i) { return { message: i.slug }; } }
export const parts = fromControllers(C);`,
    );
    const actions = (mod.parts as { actions: { input: Record<string, { kind: string }> }[] }).actions;
    expect(actions[0]!.input.slug!.kind).toBe('custom');
  });

  it('give clear errors for mistakes', async () => {
    const mod = await compile(
      'errors',
      `${header}
class Empty {}
class NoFields {}
class Bad { @Action({ name: 'x', title: 'X', description: 'X.', risk: 'read', input: NoFields }) x() { return { message: '' }; } }
export const empty = () => fromControllers(Empty);
export const noFields = () => fromControllers(Bad);
export const badController = () => Controller('no slash');`,
    );
    expect(() => (mod.empty as () => void)()).toThrow(/no @Page or @Action/);
    expect(() => (mod.noFields as () => void)()).toThrow(/no decorated fields/);
    expect(() => (mod.badController as () => void)()).toThrow(/use a path/);
  });
});
