// What `pexis build --target cloudflare` makes, run on workerd, the engine
// Cloudflare Workers runs on: it refuses timers, network calls and random
// values while an app starts, which no test on Node can show.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import * as esbuild from 'esbuild';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { bundleOptions } from '../src/project.js';

const repo = resolve(import.meta.dirname, '../../..');
// Comes with the deploy trial's wrangler.
const workerd = createRequire(join(repo, 'examples/deploy-trial/package.json')).resolve('wrangler');
const engine = createRequire(workerd)('workerd').default as string;
// Inside the repository, so the app finds the workspace's packages.
const root = mkdtempSync(join(repo, 'node_modules', '.pexis-workers-'));
const open: (ChildProcess | Server)[] = [];
afterAll(() => {
  for (const o of open) 'kill' in o ? o.kill('SIGKILL') : (o.closeAllConnections(), o.close());
  rmSync(root, { recursive: true, force: true });
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return (server.address() as AddressInfo).port;
}

async function freePort(): Promise<number> {
  const server = createServer();
  const port = await listen(server);
  await new Promise((done) => server.close(done));
  return port;
}

/** Builds the app as `pexis build` does and serves it on workerd. */
async function run(name: string, source: string): Promise<{ url: string; log: () => string }> {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, 'app.tsx'), source);
  const outDir = join(dir, 'out');
  mkdirSync(outDir);
  await esbuild.build({ ...bundleOptions({ root: dir, appFile: join(dir, 'app.tsx'), outDir, mode: 'production', target: 'cloudflare' }), outdir: outDir });
  const port = await freePort();
  writeFileSync(
    join(dir, 'config.capnp'),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "main", worker = .app), (name = "internet", network = (allow = ["public", "private", "local"]))],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")]
);
const app :Workerd.Worker = (
  modules = [(name = "worker", esModule = embed "out/worker.js")],
  compatibilityDate = "2026-06-01",
  compatibilityFlags = ["nodejs_compat"]
);
`,
  );
  let log = '';
  const child = spawn(engine, ['serve', join(dir, 'config.capnp')], { stdio: ['ignore', 'pipe', 'pipe'] });
  open.push(child);
  child.stdout!.on('data', (d) => (log += d));
  child.stderr!.on('data', (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  await vi.waitFor(
    async () => {
      if (child.exitCode !== null) return; // Let the test show the log.
      await fetch(url);
    },
    { timeout: 15_000, interval: 100 },
  );
  return { url, log: () => log };
}

const page = `definePage({ path: '/', head: { title: 'Home', description: 'Home.' }, render: () => <p>Hello</p> })`;

describe('an app on the Workers engine', () => {
  it('starts with every plugin that can run there, and the admin says where the checks run', { timeout: 60_000 }, async () => {
    const { url, log } = await run(
      'plugins',
      `import { createApp, definePage } from '@pexis/core';
import { admin } from '@pexis/admin';
import { approvals } from '@pexis/approvals';
import { auth, memoryAccountStore } from '@pexis/auth';
import { defineLive, live } from '@pexis/client/live';
import { cloudflare } from '@pexis/cloudflare';
import { jobs } from '@pexis/jobs';
import { markdown } from '@pexis/markdown';
import { mcp } from '@pexis/mcp';
import { models } from '@pexis/models';
import { openapi } from '@pexis/openapi';
import { sessions } from '@pexis/sessions';
import { siteFiles } from '@pexis/site-files';
import { telemetry } from '@pexis/telemetry';
import { webhooks } from '@pexis/webhooks';
const orders = defineLive({ name: 'orders', push: true, render: async () => <p>None</p> });
export default createApp({
  origin: 'http://127.0.0.1',
  pages: [${page}],
  plugins: [cloudflare(), telemetry({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:9' } }), sessions(), auth({ providers: [], passwords: { store: memoryAccountStore(), sendResetLink() {} } }),
    models(), jobs({ jobs: [] }), webhooks({ webhooks: [] }), mcp(), approvals(), markdown(), openapi(), siteFiles(), live([orders]), admin({ password: 'correct horse battery' })],
});
`,
    );
    const home = await fetch(url).catch(() => null);
    expect(home?.status, log()).toBe(200);
    expect(await home!.text()).toContain('<p>Hello</p>');
    const checks = await fetch(`${url}/pexis/admin/checks`, { headers: { authorization: `Basic ${btoa('a:correct horse battery')}` } });
    expect(checks.status, log()).toBe(200);
    expect(await checks.text()).toContain('npx pexis check');
  });

  it('sends traces after the response, without holding it up', { timeout: 60_000 }, async () => {
    const names: string[] = [];
    const collector = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        for (const span of JSON.parse(body).resourceSpans[0].scopeSpans[0].spans) names.push(span.name);
        res.end('{}');
      });
    });
    open.push(collector);
    const port = await listen(collector);
    const { url, log } = await run(
      'traces',
      `import { createApp, definePage } from '@pexis/core';
import { cloudflare } from '@pexis/cloudflare';
import { telemetry } from '@pexis/telemetry';
export default createApp({ origin: 'http://127.0.0.1', pages: [${page}], plugins: [cloudflare(), telemetry({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:${port}' } })] });
`,
    );
    // One request was made to see that it is up; nothing may have been sent before it was answered.
    expect(names, log()).toEqual([]);
    await vi.waitFor(() => expect(names, log()).toEqual(['GET /']), { timeout: 10_000 });
  });
});
