// Rendering performance baseline: how long each demo page takes to render
// and how many bytes it sends, compared with scripts/perf-baseline.json.
//
//   node scripts/perf.mjs           compare; exits 1 on a large regression
//   node scripts/perf.mjs --update  write the current numbers as the baseline
//
// Bytes are exact, so they are compared closely. Time depends on the machine,
// so it is compared as a ratio to a fixed workload measured in the same run:
// a page that renders in 3 workloads' time here should do so on CI too. The
// time limit is loose (twice the baseline) because shared CI machines are
// noisy; it catches a page that became much slower, not a few percent.
// Run `npm run build` first.
//
// The ratio is not quite the same everywhere: CI's machines measure pages at
// about 1.5 times a fast laptop's ratio. CI is where the check is enforced, so
// the baseline's ratios are CI's, the median of its recent runs ("Rendering
// performance against the baseline" in the Install test job). After --update
// on another machine, replace the ratios with CI's before committing.

import { readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

const BASELINE = new URL('./perf-baseline.json', import.meta.url);
const RUNS = 60;
const WARMUP = 10;
const BYTES_SLACK = 0.1; // 10% more bytes, plus a little for small pages
const BYTES_FLOOR = 512;
const TIME_SLACK = 2; // twice the baseline ratio

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// The fixed workload: string building and escaping, like rendering does,
// with no Pexis code in it, so a change to Pexis cannot move the yardstick.
function workload() {
  let out = '';
  for (let i = 0; i < 4000; i++) out += `<li class="item">${String(i).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</li>`;
  return out.length;
}

function measureWorkload() {
  for (let i = 0; i < WARMUP; i++) workload();
  const times = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    workload();
    times.push(performance.now() - t);
  }
  return median(times);
}

const demo = (await import('../examples/basic/dist/app.js')).default;

// The demo's pages are small; this one is large enough that a slower renderer
// shows above the noise: many components, attributes, escaping, styles and an
// async component.
const { createApp, definePage, css } = await import('@pexis/core');
const { jsx } = await import('@pexis/core/jsx-runtime');
const row = css`display: flex; gap: 0.5rem;`;
const Item = ({ n }) => jsx('li', { class: row, 'data-n': String(n), children: [jsx('a', { href: `/items/${n}`, children: `Item ${n} <&> "${n}"` }), jsx('span', { children: n % 2 ? 'odd' : 'even' })] });
const Slow = async () => {
  await Promise.resolve();
  return jsx('p', { children: 'Loaded.' });
};
const big = createApp({
  origin: 'https://perf.example',
  pages: [
    definePage({
      path: '/big',
      head: { title: 'A large page', description: 'Two thousand list items, for timing the renderer.' },
      render: () => jsx('main', { children: [jsx('h1', { children: 'Items' }), jsx('ul', { children: Array.from({ length: 2000 }, (_, n) => jsx(Item, { n })) }), jsx(Slow, {})] }),
    }),
  ],
});

const targets = [...(await demo.entries()).map((path) => ({ app: demo, path })), { app: big, path: '/big', name: 'synthetic /big' }];

const unit = measureWorkload();
const pages = {};
for (const { app, path, name = path } of targets) {
  const render = async () => {
    const res = await app.fetch(new Request(app.config.origin + path));
    const body = await res.text();
    if (res.status !== 200) throw new Error(`${path} answered ${res.status}`);
    return body;
  };
  for (let i = 0; i < WARMUP; i++) await render();
  const times = [];
  let body = '';
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    body = await render();
    times.push(performance.now() - t);
  }
  const ms = median(times);
  pages[name] = { bytes: Buffer.byteLength(body), gzip: gzipSync(body).length, ms: Number(ms.toFixed(3)), ratio: Number((ms / unit).toFixed(2)) };
}

const rows = Object.entries(pages).map(([path, p]) => `  ${path.padEnd(24)} ${String(p.bytes).padStart(7)} B  ${String(p.gzip).padStart(6)} B gzip  ${p.ms.toFixed(2).padStart(6)} ms  ${p.ratio.toFixed(2).padStart(6)}×`);
console.log(`Workload: ${unit.toFixed(3)} ms\n${rows.join('\n')}`);

if (process.argv.includes('--update')) {
  // Only bytes and ratios are kept: milliseconds belong to this machine.
  const kept = Object.fromEntries(Object.entries(pages).map(([path, p]) => [path, { bytes: p.bytes, gzip: p.gzip, ratio: p.ratio }]));
  await writeFile(BASELINE, `${JSON.stringify({ pages: kept }, null, 2)}\n`);
  console.log(`\nWrote ${BASELINE.pathname}`);
  process.exit(0);
}

const baseline = JSON.parse(await readFile(BASELINE, 'utf8')).pages;
const problems = [];
const notes = [];
for (const [path, now] of Object.entries(pages)) {
  const was = baseline[path];
  if (!was) {
    notes.push(`${path} is new; run \`node scripts/perf.mjs --update\` to add it to the baseline.`);
    continue;
  }
  for (const key of ['bytes', 'gzip']) {
    const limit = Math.round(was[key] * (1 + BYTES_SLACK) + BYTES_FLOOR);
    if (now[key] > limit) problems.push(`${path}: ${now[key]} ${key === 'gzip' ? 'gzipped bytes' : 'bytes'}, over the limit of ${limit} (baseline ${was[key]}).`);
  }
  // Tiny pages vary by whole multiples in relative terms, so a page must also
  // be a full workload slower before it counts.
  if (now.ratio > Math.max(was.ratio * TIME_SLACK, was.ratio + 1)) problems.push(`${path}: renders in ${now.ratio}× the workload, over twice the baseline of ${was.ratio}×.`);
}
for (const path of Object.keys(baseline)) if (!pages[path]) notes.push(`${path} is in the baseline but no longer a page.`);

for (const n of notes) console.log(`note: ${n}`);
if (problems.length) {
  console.error(`\n${problems.map((p) => `regression: ${p}`).join('\n')}\n\nIf the change is intended, run \`node scripts/perf.mjs --update\` and commit the baseline with a reason.`);
  process.exit(1);
}
console.log('\nNo regressions against the baseline.');
