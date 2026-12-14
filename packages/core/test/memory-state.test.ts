import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, definePlugin } from '../src/index.js';
import { memoryRateStore } from '../src/rate-limit.js';
import { memoryStateWarning } from '../src/app.js';

// State kept in one server's memory is lost on restart and split between
// servers; in production the app says so once, at startup (PEX-65).

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
  vi.restoreAllMocks();
});

const keepsSessions = definePlugin({
  name: 'keeps-sessions',
  setup(api) {
    api.memoryState('sessions', 'sessions({ store: sessionStore(db) })');
  },
});

function warningsFor(options: Parameters<typeof createApp>[0]): string[] {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  createApp(options);
  return warn.mock.calls.map((c) => String(c[0]));
}

describe('state kept in memory', () => {
  it('warns once in production, listing each piece and how to store it', () => {
    process.env.NODE_ENV = 'production';
    const warnings = warningsFor({ origin: 'https://app.example', plugins: [keepsSessions] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('- rate limits (actions): security: { rateLimit: { store: rateLimitStore(db) } }');
    expect(warnings[0]).toContain('- sessions: sessions({ store: sessionStore(db) })');
    expect(warnings[0]).toContain('PEXIS_SINGLE_INSTANCE=1');
  });

  it('says nothing in development, for one declared server, or when everything has a store', () => {
    process.env.NODE_ENV = 'development';
    expect(warningsFor({ origin: 'https://app.example', plugins: [keepsSessions] })).toEqual([]);

    process.env.NODE_ENV = 'production';
    process.env.PEXIS_SINGLE_INSTANCE = '1';
    expect(warningsFor({ origin: 'https://app.example', plugins: [keepsSessions] })).toEqual([]);

    delete process.env.PEXIS_SINGLE_INSTANCE;
    expect(warningsFor({ origin: 'https://app.example', security: { rateLimit: { store: memoryRateStore() } } })).toEqual([]);
    expect(warningsFor({ origin: 'https://app.example', security: { rateLimit: false } })).toEqual([]);
  });

  it('builds the message only when there is something to say', () => {
    expect(memoryStateWarning([], { production: true, singleInstance: false })).toBeNull();
    expect(memoryStateWarning(['x: y'], { production: false, singleInstance: false })).toBeNull();
    expect(memoryStateWarning(['x: y'], { production: true, singleInstance: true })).toBeNull();
    expect(memoryStateWarning(['x: y'], { production: true, singleInstance: false })).toMatch(/^\[pexis\] .*\n {2}- x: y\n/);
  });
});
