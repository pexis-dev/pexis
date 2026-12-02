import { checkSite } from '@pexis/checks';
import { ActionForm, createApp, defineAction, definePage } from '@pexis/core';
import { siteFiles } from '@pexis/site-files';
import { describe, expect, it } from 'vitest';
import { Accordion, Button, Card, Dialog, Image, inputs, Menu, Notice, Tabs, theme } from '../src/index.js';

const origin = 'https://cafe.example';

const order = defineAction({
  name: 'order',
  title: 'Place order',
  description: 'Orders a meal for pickup.',
  risk: 'write',
  public: true,
  input: {
    pickup: inputs.time({ label: 'Pickup time' }),
    size: inputs.radio({ label: 'Size', options: [{ value: 's', label: 'Small' }, { value: 'l', label: 'Large' }] }),
    spice: inputs.range({ label: 'Spice', min: 0, max: 5 }),
    tip: inputs.amount({ label: 'Tip', currency: 'USD', max: 100, optional: true }),
    colour: inputs.color({ label: 'Napkin colour', optional: true }),
    when: inputs.dateTime({ label: 'Deliver at', optional: true }),
  },
  run: (input) => ({ message: `Ordered ${input.size} at ${input.pickup}, spice ${input.spice}, tip ${input.tip ?? 0}.` }),
});

const filler = 'Our kitchen cooks everything to order with seasonal produce from nearby farms. '.repeat(3);

const home = definePage({
  path: '/',
  head: { title: 'Cafe', description: 'A small cafe with a short menu and a terrace.' },
  render: () => (
    <>
      <h1>Cafe</h1>
      <p>{filler}</p>
      <Tabs label="Sections" tabs={[{ href: '/', label: 'Menu' }, { href: '/hours', label: 'Hours' }]} />
      <Card title="Today">
        <p>Soup of the day.</p>
      </Card>
      <Dialog title="Allergens" trigger="Show allergens">
        <p>Contains nuts.</p>
      </Dialog>
      <Menu trigger="More" label="More pages" items={[{ href: '/hours', label: 'Hours' }]} />
      <Accordion items={[{ title: 'Do you take bookings?', content: <p>Yes, for six or more.</p> }, { title: 'Is there parking?', content: <p>On the street.</p> }]} />
      <Notice tone="success">
        <p>Open today.</p>
      </Notice>
      <Image src="/soup.jpg" alt="A bowl of tomato soup" width={640} height={480} />
      <Button href="/hours" variant="secondary">
        Hours
      </Button>
    </>
  ),
});

const hours = definePage({ path: '/hours', head: { title: 'Hours', description: 'When the cafe is open each day of the week.' }, render: () => <><h1>Hours</h1><p>{filler}</p></> });

const makeApp = () => createApp({ origin, pages: [home, hours], actions: [order], styles: [theme({ accent: '#7a2e8c' })], plugins: [siteFiles()] });
const page = async () => (await makeApp().fetch(new Request(`${origin}/`))).text();

describe('components', () => {
  it('render native elements that need no script', async () => {
    const html = await page();
    expect(html).toMatch(/<button type="button" class="[^"]+" data-variant="primary" commandfor="(dialog-\w+)" command="show-modal">Show allergens<\/button><dialog id="\1"/);
    expect(html).toMatch(/<dialog id="(dialog-\w+)" class="[^"]+" aria-labelledby="\1-title" closedby="any"><h2 id="\1-title">Allergens<\/h2>/);
    expect(html).toMatch(/popovertarget="(popover-\w+)">More<\/button><div id="\1" popover="auto"/);
    expect(html).toMatch(/<details name="accordion-\w+"><summary>Do you take bookings\?<\/summary>/);
    expect(html).toContain('<a href="/" aria-current="page">Menu</a>');
    expect(html).toContain('<a href="/hours">Hours</a>');
    expect(html).toContain('role="status"');
    expect(html).toMatch(/<img class="[^"]+" src="\/soup.jpg" alt="A bowl of tomato soup" width="640" height="480" loading="lazy" decoding="async" fetchpriority="auto">/);
    expect(html).toContain('--px-accent: #7a2e8c;');
    // Nothing here ships JavaScript.
    expect(html).not.toMatch(/<script(?! type="application\/ld\+json")/);
  });

  it('include only the styles of the components a page uses', async () => {
    const app = createApp({ origin, pages: [definePage({ path: '/', head: { title: 'A', description: 'Just a notice on this page.' }, render: () => <Notice>Hi</Notice> })] });
    const html = await (await app.fetch(new Request(`${origin}/`))).text();
    expect(html).toContain('border-left: 4px solid');
    expect(html).not.toContain('::backdrop');
  });

  it('pass the accessibility, search and agent checks', async () => {
    const app = makeApp();
    const report = await checkSite({ handler: (r) => app.fetch(r), origin, paths: await app.entries() });
    expect(report.findings.filter((f) => f.severity === 'error')).toEqual([]);
  });

  it('refuse images that would shift the layout, and theme values that are not plain CSS', () => {
    expect(() => Image({ src: '/a.jpg', alt: '', width: 0, height: 10 })).toThrow(/width and height/);
    expect(() => theme({ accent: 'red; } body { display: none' })).toThrow(/simple CSS value/);
  });
});

describe('input kinds', () => {
  const post = (body: Record<string, string>) =>
    makeApp().fetch(new Request(`${origin}/actions/order`, { method: 'POST', body: new URLSearchParams(body), headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' } }));

  it('render standard controls with matching constraints', async () => {
    const app = createApp({ origin, pages: [definePage({ path: '/', head: { title: 'Order', description: 'Order a meal for pickup.' }, render: () => <ActionForm action={order} /> })], actions: [order] });
    const form = await (await app.fetch(new Request(`${origin}/`))).text();
    expect(form).toContain('<input type="time" id="order-pickup" name="pickup" required pattern=');
    expect(form).toMatch(/<fieldset class="px-field"><legend>Size<\/legend><div class="px-radio"><input type="radio" id="order-size-0" name="size" value="s" required> <label for="order-size-0">Small<\/label>/);
    expect(form).toContain('min="0" max="5" value="3"');
    expect(form).toContain('<abbr title="USD">USD</abbr> <input type="number" step="0.01" inputmode="decimal"');
  });

  it('validate on the server', async () => {
    const ok = await post({ pickup: '12:30', size: 'l', spice: '4', tip: '2.50', colour: '#AABBCC', when: '2026-12-24T18:00' });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { message: string }).message).toBe('Ordered l at 12:30, spice 4, tip 2.5.');

    const bad = await post({ pickup: '25:00', size: 'xl', spice: '9', tip: '1.005', colour: 'red', when: '2026-02-31T10:00' });
    expect(bad.status).toBe(422);
    const { errors } = (await bad.json()) as { errors: Record<string, string> };
    expect(Object.keys(errors).sort()).toEqual(['colour', 'pickup', 'size', 'spice', 'tip', 'when']);
    expect(errors.tip).toMatch(/two decimal places/);
    expect(errors.when).toMatch(/not a real date/);
  });
});
