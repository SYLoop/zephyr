// Runs the meeting helper's browser tests end to end (qa/README.md): starts the real server
// (`serve_for_e2e`), plays every qa/scenarios/*.json on a phone page with a fake clock, opens
// every window in light and dark, runs the desktop HUD's page, measures press-to-line latency, compares each help ratio with baseline.json,
// writes results.json (and screenshots of failures) into E2E_OUT, and stops the server.
//   node run.js [scenario-id ...]
// E2E_OUT (default ./out), E2E_BASELINE (default ./baseline.json; written when missing, or
// rewritten with E2E_UPDATE_BASELINE=1), E2E_PRESSES (latency presses in all, default 36).
const fs = require("fs");
const path = require("path");
const { hudPass, startServer, loadScenarios, launch, newPage, playScenario, slowListPass, windowPass, latencyPass, percentile } = require("./lib");

const OUT = path.resolve(process.env.E2E_OUT || path.join(__dirname, "out"));
const BASELINE = path.resolve(process.env.E2E_BASELINE || path.join(__dirname, "baseline.json"));
const PRESSES = Number(process.env.E2E_PRESSES || 36);
const P95_MS = 100;

const pct = (x) => (x === null ? "-" : (100 * x).toFixed(0) + "%");

async function main() {
  fs.mkdirSync(OUT, { recursive: true });
  const scenarios = loadScenarios(undefined, process.argv.slice(2));
  if (!scenarios.length) throw new Error("no scenarios");
  const t = Date.now();
  console.log(`web-e2e: ${scenarios.length} scenarios; starting the server (cargo test ... serve_for_e2e)`);
  const server = await startServer({ log: path.join(OUT, "server.log") });
  console.log(`web-e2e: server up in ${((Date.now() - t) / 1000).toFixed(0)} s`);
  const browser = await launch(server);
  const results = { scenarios: [], latency: null, baseline: null, failures: [] };
  try {
    for (const s of scenarios) {
      const page = await newPage(browser, server, { clock: true, view: "phone" });
      const r = await playScenario(page, s, { out: OUT });
      await page.context().close();
      results.scenarios.push(r);
      results.failures.push(...r.failures);
      console.log(`  ${s.id}: help ${pct(r.help)}, ${r.failures.length} failures`);
      for (const h of r.helps.filter((x) => !x.ok)) console.log(`    no help at ${h.at} (${JSON.stringify(h.expect)}): ${JSON.stringify(h.seen).slice(0, 300)}`);
    }
    // Every window, light and dark; the pictures stay in E2E_OUT.
    const windows = await windowPass((viewport, colorScheme) => newPage(browser, server, { context: { viewport, colorScheme } }), OUT);
    console.log(`  windows: ${windows.length} failures`);
    for (const f of windows) results.failures.push(`window ${f}`);
    // The desktop HUD's page; its screens stay in E2E_OUT to look at.
    const hud = await hudPass(browser, server, OUT);
    console.log(`  hud: ${hud.length} failures`);
    for (const f of hud) results.failures.push(`hud ${f}`);
    const slow = await newPage(browser, server);
    for (const f of await slowListPass(slow)) results.failures.push(`slow list: ${f}`);
    await slow.context().close();
    // The latency sample: N presses across the timed scenarios. A miss of the p95 gate measures
    // the whole sample once more, and the second sample decides (a busy machine's one slow burst is
    // not a regression; a real one misses twice). Both are kept in results.json.
    const timed = scenarios.filter((s) => !s.rules.includes("timer_only"));
    const per = Math.ceil(PRESSES / timed.length);
    const round = (x) => (x === null ? null : Math.round(x * 10) / 10);
    async function measure() {
      const samples = [];
      const by = {};
      const failures = [];
      for (const s of timed) {
        const page = await newPage(browser, server, { view: "phone" });
        try {
          by[s.id] = await latencyPass(page, s, per);
          samples.push(...by[s.id]);
        } catch (error) {
          failures.push(`${s.id} (latency): ${String(error.message).split("\n")[0]}`);
        }
        await page.context().close();
      }
      return { n: samples.length, p50_ms: round(percentile(samples, 50)), p95_ms: round(percentile(samples, 95)),
        max_ms: round(Math.max(...samples)), gate_p95_ms: P95_MS, by_scenario: by, failures };
    }
    const missed = (m) => m.n >= 30 && m.p95_ms >= P95_MS;
    let sample = await measure();
    if (missed(sample)) {
      console.log(`latency: p95 ${sample.p95_ms} ms missed the gate (< ${P95_MS} ms); measuring the sample once more`);
      const first = sample;
      sample = await measure();
      sample.first_attempt = { n: first.n, p50_ms: first.p50_ms, p95_ms: first.p95_ms, max_ms: first.max_ms };
    }
    const { failures: latencyFailures, ...latency } = sample;
    results.latency = latency;
    results.failures.push(...latencyFailures);
    if (latency.n < 30) results.failures.push(`latency: only ${latency.n} presses measured (30 needed)`);
    else if (latency.p95_ms >= P95_MS) results.failures.push(`latency: p95 ${latency.p95_ms} ms, the gate is < ${P95_MS} ms${latency.first_attempt ? " (on both attempts)" : ""}`);
  } finally {
    await browser.close();
    await server.stop();
  }

  // Help ratio: never below the committed baseline. The first run writes it.
  const now = Object.fromEntries(results.scenarios.map((r) => [r.id, r.help]));
  const had = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : null;
  if (!had || process.env.E2E_UPDATE_BASELINE === "1") {
    const ratios = { ...(had ? had.help : {}), ...now };
    fs.writeFileSync(BASELINE, JSON.stringify({ note: "help ratio per scenario: the share of Stuck moments where the expected help showed (qa/README.md)", help: ratios }, null, 2) + "\n");
    results.baseline = { written: BASELINE };
  } else {
    results.baseline = { file: BASELINE, help: had.help };
    for (const [id, ratio] of Object.entries(now)) {
      const was = had.help[id];
      if (was === undefined) results.failures.push(`${id}: no baseline help ratio; run with E2E_UPDATE_BASELINE=1 and commit baseline.json`);
      else if (ratio !== null && ratio + 1e-9 < was) results.failures.push(`${id}: help ratio ${pct(ratio)} fell below the baseline ${pct(was)}`);
    }
  }
  results.passed = results.failures.length === 0;
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(results, null, 2) + "\n");
  const l = results.latency;
  console.log(`latency: n=${l.n} p50=${l.p50_ms} ms p95=${l.p95_ms} ms (gate < ${P95_MS} ms)`);
  console.log(results.baseline.written ? `baseline written: ${BASELINE}` : `baseline: ${BASELINE}`);
  for (const f of results.failures) console.log("FAIL " + f);
  console.log(`web-e2e: ${results.passed ? "passed" : "FAILED"} in ${((Date.now() - t) / 1000).toFixed(0)} s; ${path.join(OUT, "results.json")}`);
  process.exitCode = results.passed ? 0 : 1;
}

main().catch((error) => {
  console.error("web-e2e: " + (error.stack || error));
  process.exitCode = 1;
});
