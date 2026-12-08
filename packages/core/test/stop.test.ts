import { createApp, definePlugin } from '@pexis/core';
import { describe, expect, it, vi } from 'vitest';

const origin = 'https://shop.example';

describe('app.stop()', () => {
  it('aborts ctx.signal on running requests, then runs the plugins’ stop work once', async () => {
    const order: string[] = [];
    let started!: () => void;
    let signal: AbortSignal | undefined;
    const running = new Promise<void>((resolve) => (started = resolve));
    const slow = definePlugin({
      name: 'slow',
      setup(api) {
        api.route('GET', '/slow', async (ctx) => {
          signal = ctx.signal;
          started();
          await new Promise<void>((resolve) => ctx.signal.addEventListener('abort', () => resolve()));
          order.push(`aborted: ${(ctx.signal.reason as Error).message}`);
          return new Response('stopped');
        });
        api.onStop(async () => {
          order.push(`stop work, signal aborted: ${signal?.aborted}`);
        });
        api.onStop(() => {
          throw new TypeError('secret value 42');
        });
      },
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({ origin, plugins: [slow] });
    const response = app.fetch(new Request(`${origin}/slow`));
    await running;
    await app.stop();
    await app.stop();
    expect(order.sort()).toEqual(['aborted: The server is stopping.', 'stop work, signal aborted: true']);
    expect(await (await response).text()).toBe('stopped');
    // The error's name only, once.
    expect(error.mock.calls).toEqual([['[pexis] Work at stop failed:', 'TypeError']]);
    // A request after the stop starts with its signal aborted.
    let aborted = false;
    const after = createApp({ origin, plugins: [definePlugin({ name: 'peek', setup: (api) => api.route('GET', '/', (ctx) => ((aborted = ctx.signal.aborted), new Response('ok'))) })] });
    await after.stop();
    await after.fetch(new Request(`${origin}/`));
    expect(aborted).toBe(true);
    error.mockRestore();
  });
});
