// permission(ctx, input): "may this person act on this record?" is declared on
// the action, not checked inside run (PEX-121).
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { defineAction } from '../src/registry.js';
import { field } from '../src/schema.js';

const origin = 'https://example.com';
const owners: Record<string, string> = { car1: 'ada', car2: 'grace' };
const seen: unknown[] = [];
const price = defineAction({
  name: 'price_car',
  title: 'Price a car',
  description: 'Sets the asking price of one of your cars.',
  risk: 'write',
  input: { car: field.text({ label: 'Car', max: 10 }), price: field.number({ label: 'Price', min: 1 }) },
  permission: (ctx, input) => {
    seen.push(input);
    const who = ctx.request.headers.get('x-test-user');
    return input === undefined ? who !== null : owners[input.car] === who;
  },
  run: (input) => ({ message: `${input.car} is now ${input.price}.` }),
});
const app = createApp({ origin, actions: [price] });
const post = (body: Record<string, unknown>, user?: string) =>
  app.fetch(new Request(`${origin}/actions/price_car`, { method: 'POST', body: JSON.stringify(body), headers: { origin, accept: 'application/json', 'content-type': 'application/json', 'sec-fetch-site': 'same-origin', ...(user ? { 'x-test-user': user } : {}) } }));

describe('permission with the input', () => {
  it('gets the checked values, so it can refuse someone else’s record', async () => {
    expect((await post({ car: 'car1', price: 9000 }, 'ada')).status).toBe(200);
    expect(seen.at(-1)).toEqual({ car: 'car1', price: 9000 });
    expect((await post({ car: 'car2', price: 9000 }, 'ada')).status).toBe(403);
  });

  it('gets undefined for values that fail the checks, and refuses before showing any field error', async () => {
    const refused = await post({ car: 'car1', price: -5 });
    expect(refused.status).toBe(403);
    expect(await refused.text()).not.toContain('Price');
    expect(seen.at(-1)).toBeUndefined();
    expect((await post({ car: 'car1', price: -5 }, 'ada')).status).toBe(422);
  });
});
