#!/usr/bin/env node
// Fake-mic plumbing smoke (groundwork for M2, mic input): Chromium plays a gen.py WAV as its
// microphone (--use-file-for-fake-audio-capture), the test-only page in ./page records the level
// over time through getUserMedia + AnalyserNode, and this script checks that the speech and the
// silences land where the sidecar timeline says, within --tolerance ms (default 300).
//
//   node qa/audio/micsmoke.mjs out/mic-smoke.wav [--tolerance 300] [--report out/mic-smoke.report.json]
//
// The timeline is <wav minus .wav>.timeline.json. One shift (when Chromium started the file,
// relative to the page's first sample) is estimated from the first speech onset and must be
// under 1.5 s; every other boundary is then checked against it.
import { chromium } from 'playwright-core';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  if (i < 0) return dflt;
  const v = argv[i + 1];
  argv.splice(i, 2);
  return v;
};
const tol = Number(opt('--tolerance', 300));
const reportPath = opt('--report', null);
const wav = argv[0] && path.resolve(argv[0]);
if (!wav || !fs.existsSync(wav)) {
  console.error('usage: micsmoke.mjs <file.wav> [--tolerance ms] [--report file.json]');
  process.exit(2);
}
const tl = JSON.parse(fs.readFileSync(wav.replace(/\.wav$/, '.timeline.json'), 'utf8'));

// Serve ./page on loopback (getUserMedia needs a secure context; http://127.0.0.1 is one).
const types = { '.html': 'text/html', '.js': 'text/javascript' };
const server = http.createServer((req, res) => {
  const f = path.join(here, 'page', path.basename(new URL(req.url, 'http://x').pathname) || 'index.html');
  if (!fs.existsSync(f)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[path.extname(f)] || 'text/plain' }).end(fs.readFileSync(f));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/index.html`;

const browser = await chromium.launch({
  args: [
    '--no-sandbox',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    `--use-file-for-fake-audio-capture=${wav}%noloop`,
    '--autoplay-policy=no-user-gesture-required',
  ],
});
let samples, info;
try {
  const page = await browser.newPage();
  await page.goto(url);
  info = await page.evaluate(() => window.probe.start());
  await page.waitForTimeout(tl.duration_ms + 1500);
  samples = await page.evaluate(() => window.probe.samples);
} finally {
  await browser.close();
  server.close();
}

// --- analysis -------------------------------------------------------------------------------
const MERGE = 400, MIN_RUN = 100;
const pct = (arr, p) => [...arr].sort((a, b) => a - b)[Math.floor((arr.length - 1) * p)];
const dbs = samples.map((s) => s[1]);
const floor = pct(dbs, 0.1), peak = pct(dbs, 0.98);
const thresh = Math.max(floor + 12, peak - 30, -60);
const runs = [];
for (const [t, db] of samples) {
  if (db <= thresh) continue;
  const last = runs[runs.length - 1];
  if (last && t - last[1] <= MERGE) last[1] = t;
  else runs.push([t, t]);
}
const detected = runs.filter(([s, e]) => e - s >= MIN_RUN);
const expected = [];
for (const seg of tl.segments.filter((s) => s.kind === 'speech')) {
  for (const [s, e] of seg.voiced || []) {
    const last = expected[expected.length - 1];
    if (last && s - last[1] <= MERGE) last[1] = e;
    else expected.push([s, e]);
  }
}
const failures = [];
const shift = detected.length && expected.length ? detected[0][0] - expected[0][0] : NaN;
if (!(Math.abs(shift) < 1500)) failures.push(`start shift ${shift} ms (want |shift| < 1500)`);
const pairs = [];
const used = new Set();
for (const [es, ee] of expected) {
  const s = es + shift, e = ee + shift;
  let best = -1, bestOv = 0;
  detected.forEach(([ds, de], i) => {
    const ov = Math.min(e, de) - Math.max(s, ds);
    if (ov > bestOv) (bestOv = ov), (best = i);
  });
  if (best < 0) {
    failures.push(`speech ${es}-${ee} ms: nothing heard`);
    continue;
  }
  used.add(best);
  const [ds, de] = detected[best];
  const on = ds - s, off = de - e;
  pairs.push({ expected: [es, ee], heard: [ds - shift, de - shift], onset_err: on, offset_err: off });
  if (Math.abs(on) > tol) failures.push(`speech ${es}-${ee} ms: onset off by ${on} ms`);
  if (Math.abs(off) > tol) failures.push(`speech ${es}-${ee} ms: end off by ${off} ms`);
}
detected.forEach(([ds, de], i) => {
  if (!used.has(i)) failures.push(`unexpected sound ${ds - shift}-${de - shift} ms`);
});
const silences = [];
for (const seg of tl.segments.filter((s) => s.kind === 'silence')) {
  const s = seg.start_ms + shift + tol, e = seg.end_ms + shift - tol;
  const inside = samples.filter(([t]) => t >= s && t <= e);
  const loud = inside.filter(([, db]) => db > thresh).length;
  const frac = inside.length ? loud / inside.length : 1;
  silences.push({ window: [seg.start_ms, seg.end_ms], samples: inside.length, loud_fraction: +frac.toFixed(3) });
  if (!inside.length) failures.push(`silence ${seg.start_ms}-${seg.end_ms} ms: no samples (recording too short?)`);
  else if (frac > 0.05) failures.push(`silence ${seg.start_ms}-${seg.end_ms} ms: ${(frac * 100).toFixed(0)}% loud`);
}
const report = {
  wav: path.basename(wav), variant: tl.variant, device: info?.label, context_rate: info?.rate,
  samples: samples.length, floor_db: floor, peak_db: peak, thresh_db: thresh, shift_ms: shift,
  tolerance_ms: tol, speech: pairs, silences, failures, ok: failures.length === 0,
};
if (reportPath) fs.writeFileSync(reportPath, JSON.stringify(report, null, 1));
const maxErr = Math.max(0, ...pairs.flatMap((p) => [Math.abs(p.onset_err), Math.abs(p.offset_err)]));
console.log(
  `micsmoke ${report.wav} (${report.variant}): ${pairs.length}/${expected.length} speech spans, ` +
    `${silences.length} silences, shift ${shift} ms, worst boundary error ${maxErr} ms, thresh ${thresh} dB -> ` +
    (report.ok ? 'PASS' : 'FAIL'),
);
for (const f of failures) console.log('  -', f);
process.exit(report.ok ? 0 : 1);
