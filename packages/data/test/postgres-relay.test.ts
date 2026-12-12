// postgresRelay() against a real Postgres, skipped without one:
//   PEXIS_TEST_POSTGRES_URL=postgres://user@127.0.0.1:5432/pexis_test
// Each relay stands for one server process.

import { defineLive, live, LIVE_EVENTS_PATH } from '@pexis/client/live';
import { createApp, html } from '@pexis/core';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { postgresRelay, type PostgresRelay } from '../src/postgres.js';

const url = process.env.PEXIS_TEST_POSTGRES_URL;
const settle = (ms = 150) => new Promise((resolve) => setTimeout(resolve, ms));

describe('postgresRelay() without a database', () => {
  it('refuses a channel Postgres would need quoted', () => {
    expect(() => postgresRelay({ url: 'postgres://u@127.0.0.1:1/x', channel: 'Live-Changes' })).toThrow('lowercase letters, digits and underscores');
  });

  it('never shows the URL when the client cannot use it', () => {
    let message = '';
    try {
      postgresRelay({ url: 'postgres://user:secret-word@host:99999/x' });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain('postgres(): the client could not use the database URL');
    expect(message).not.toContain('secret-word');
  });
});

describe.skipIf(!url)('postgresRelay() with Postgres', () => {
  const relays: PostgresRelay[] = [];
  const relay = (channel = 'pexis_relay_test') => {
    const r = postgresRelay({ url: url!, channel });
    relays.push(r);
    return r;
  };
  afterAll(async () => {
    await Promise.all(relays.map((r) => r.close()));
  });

  /** How many connections listen on the channel, once it is `expected` (or after 2.5 seconds). */
  async function listening(channel: string, expected = 1) {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    try {
      for (let i = 0; i < 50; i++) {
        const { rows } = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE query = $1 AND state = 'idle'", [`LISTEN ${channel}`]);
        if (rows[0].n === expected) return rows[0].n as number;
        await settle(50);
      }
      const { rows } = await admin.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE query = $1 AND state = 'idle'", [`LISTEN ${channel}`]);
      return rows[0].n as number;
    } finally {
      await admin.end();
    }
  }

  it('carries a change from one process to every process listening, the sender included', async () => {
    const a = relay();
    const b = relay();
    const toA: string[] = [];
    const toB: string[] = [];
    a.subscribe((c) => toA.push(c));
    b.subscribe((c) => toB.push(c));
    expect(await listening('pexis_relay_test', 2)).toBe(2);
    await a.publish('stock?dish=soup');
    await settle();
    expect(toA).toEqual(['stock?dish=soup']);
    expect(toB).toEqual(['stock?dish=soup']);
  });

  it('keeps channels apart, and stops delivering once unsubscribed', async () => {
    const sender = relay('pexis_relay_other');
    const listener = relay('pexis_relay_other');
    const elsewhere = relay('pexis_relay_elsewhere');
    const heard: string[] = [];
    const strays: string[] = [];
    const stop = listener.subscribe((c) => heard.push(c));
    elsewhere.subscribe((c) => strays.push(c));
    await listening('pexis_relay_other');
    await sender.publish('menu');
    await settle();
    expect(heard).toEqual(['menu']);
    stop();
    await settle();
    // Its listening connection is closed, not just ignored.
    expect(await listening('pexis_relay_other', 0)).toBe(0);
    await sender.publish('menu');
    await settle();
    expect(heard).toEqual(['menu']);
    expect(strays).toEqual([]);
  });

  it('listens again after its connection is cut', async () => {
    const a = relay('pexis_relay_cut');
    const heard: string[] = [];
    a.subscribe((c) => heard.push(c));
    await listening('pexis_relay_cut');
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'LISTEN pexis_relay_cut'");
    await admin.end();
    await settle(200);
    expect(await listening('pexis_relay_cut')).toBe(1);
    await a.publish('board?board=1');
    await settle();
    expect(heard).toEqual(['board?board=1']);
  });

  it('takes a change made in one app to a page connected to another, as live() uses it', async () => {
    // Two server processes, each with its own copy of the region and its own relay.
    const process = (channel: string) => {
      const orders = defineLive({ name: 'orders', push: true, render: () => html`<p>Orders</p>` });
      const app = createApp({ origin: 'https://shop.example', pages: [], plugins: [live([orders], { relay: relay(channel) })] });
      return { orders, app };
    };
    const one = process('pexis_relay_apps');
    const two = process('pexis_relay_apps');
    const res = await two.app.fetch(new Request(`https://shop.example${LIVE_EVENTS_PATH}?r=orders`), { clientAddress: '203.0.113.9' });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe(': live\n\n');
    await listening('pexis_relay_apps');
    await one.orders.changed();
    expect(decoder.decode((await reader.read()).value)).toBe('event: changed\ndata: orders\n\n');
    await reader.cancel();
  });

  it('refuses a change Postgres could not send', async () => {
    await expect(relay().publish('x'.repeat(8000))).rejects.toThrow('under 8000 bytes');
  });
});
