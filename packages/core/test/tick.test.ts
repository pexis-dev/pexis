import { describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin } from '../src/index.js';

describe('app.tick', () => {
  it('runs every plugin’s work, once at a time, and keeps going when one fails', async () => {
    const ran: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createApp({
      origin: 'https://shop.example',
      plugins: [
        definePlugin({ name: 'slow', setup: (api) => api.tick(async () => { ran.push('slow'); await gate; }) }),
        definePlugin({ name: 'broken', setup: (api) => api.tick(async () => { ran.push('broken'); throw new Error('nope'); }) }),
      ],
    });
    const first = app.tick();
    // A second call while the first runs joins it instead of starting again.
    const second = app.tick();
    release();
    await Promise.all([first, second]);
    expect(ran).toEqual(['slow', 'broken']);
    expect(error.mock.calls.flat().join(' ')).toContain('nope');
    await app.tick();
    expect(ran).toEqual(['slow', 'broken', 'slow', 'broken']);
    error.mockRestore();
  });

  it('does nothing when no plugin has work', async () => {
    await expect(createApp({ origin: 'https://shop.example' }).tick()).resolves.toBeUndefined();
  });
});
