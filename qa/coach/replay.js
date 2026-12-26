// What the coach's notes look like on the HUD, by the clock of a sound file: reads what the listening
// part said about it (hud/src/speech.rs, `listens_to_files`), gives each note to the real page
// (/hud.html, its files from crates/zephyr/assets/web) at its second, and writes what was on screen.
//   node replay.js NOTES.txt OUT [practice|real|real-off] [HINT,HINT...]
// NOTES.txt: that test's output. OUT/<sound>.jsonl: a line at each change:
//   {t, live, practice, on, cues, kinds, hint, main, words, mic, sound}
// OUT/<sound>.end.json: what the numbers after it are. HINT: a second at which a hint is asked for, with
// "AI hints" on. Only a check: the app has none of this. It needs Playwright and no server: a stand-in
// answers the page.
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const WEB = path.resolve(__dirname, "../../crates/zephyr/assets/web");
const [notes, out, mode = "practice", hints = ""] = process.argv.slice(2);
const TYPE = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".woff2": "font/woff2" };

function scenes() {
  const all = [];
  for (const line of fs.readFileSync(notes, "utf8").split("\n").filter((l) => l.startsWith("{"))) {
    const got = JSON.parse(line);
    if (got.sound) all.push({ name: got.sound, notes: [] });
    else if (got.facts) Object.assign(all[all.length - 1], got);
    else all[all.length - 1].notes.push(got);
  }
  return all;
}

async function play(browser, scene) {
  const real = mode !== "practice";
  const on = mode !== "real-off";
  const own = ["left", "notice", "order", "cards", "qs", "blank"];
  const show = own.concat(on ? ["um", "loud", "face"] : [], hints ? ["hints"] : []);
  const step = (line) => ({ lines: [line], keys: "" });
  const card = { id: 1, i: 0, text: "x", name: "Payment outage", fits: "failure", kw: "", tag: null, todo: false, steps: ["Double charges at checkout", "Stop it before the sale", "Rolled back in 20 min", "0 repeats"].map(step) };
  const started = Math.floor(Date.now() / 1000);
  const meeting = { id: 1, title: "t", kind: "interview", play: real ? "real" : "practice", phase: "live", person: "Northwind", purpose: "", lang: "en", minutes: 45, started, call_at: started, plan_at: null, aids: show, show, told: hints && real ? "yes" : null, mic: false, cur: 0, cards: [card], notes: [], reqs_done: [], rungs: 0, stages: [], problem: null, error: null };
  const context = await browser.newContext({ viewport: { width: 1440, height: 420 } });
  await context.route("https://z.test/**", (r) => {
    const name = new URL(r.request().url()).pathname;
    const file = path.join(WEB, name);
    if (name.startsWith("/api")) return r.fulfill({ status: 200, body: "{}" });
    return fs.existsSync(file) ? r.fulfill({ path: file, contentType: TYPE[path.extname(file)] }) : r.fulfill({ status: 404 });
  });
  await context.routeWebSocket("wss://z.test/api/ws", (ws) => ws.onMessage((text) => {
    const { id, method } = JSON.parse(text);
    const result = method.endsWith("_list") ? { meetings: [meeting] } : method.endsWith("_ladder") ? { rung: 1, ai: true, pre: "Start with ", kw: "the result", post: "" } : meeting;
    ws.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }));
  await context.addInitScript(() => {
    window.told = {};
    window.sounds = 0;
    window.zephyrHud = { types: true, tell: (m) => Object.assign(window.told, m) };
    for (const kind of ["AudioContext", "Audio"]) window[kind] = class { constructor() { window.sounds++; } };
  });
  const page = await context.newPage();
  await page.clock.install({ time: started * 1000 });
  await page.goto("https://z.test/hud.html");
  await page.locator(".zi-band").waitFor();
  const key = (name) => page.evaluate((k) => { for (const down of [true, false]) window.dispatchEvent(new CustomEvent("zephyr:key", { detail: { key: k, down } })); }, name);
  await key("space");
  await key("1");
  await page.locator(".zi-card .say").first().waitFor();
  const look = () => page.evaluate(() => {
    const cues = [...document.querySelectorAll("[data-coach]")];
    const text = (n) => (n ? (n.innerText || n.textContent || "").replace(/\s+/g, " ").trim() : "");
    return { cues: cues.map(text), kinds: cues.map((n) => n.dataset.coach), hint: !!document.querySelector("[data-hint]"), main: text(document.querySelector(".zi-card")), words: text(document.getElementById("hud")), mic: !!window.told.mic, sound: window.sounds > 0 };
  });
  const lines = [];
  let last = "";
  let now = 0;
  const write = async () => {
    const seen = await look();
    if (JSON.stringify(seen) === last) return;
    last = JSON.stringify(seen);
    lines.push(Object.assign({ t: Math.round(now * 100) / 100, live: true, practice: !real, on: real && on }, seen));
  };
  await write();
  const events = scene.notes.map((n) => [n.t, "note", n.turn ? { turn: true } : n.gone ? { gone: n.gone } : { note: n.note }]).concat(hints.split(",").filter(Boolean).flatMap((t) => [[+t, "help"], [+t + 5, "space"]])).sort((a, b) => a[0] - b[0]);
  const to = async (t) => {
    while (now < t) {
      const some = Math.min(0.5, t - now);
      await page.clock.runFor(Math.max(1, Math.round(some * 1000)));
      now += some;
      await write();
    }
  };
  for (const [t, what, note] of events) {
    await to(t);
    if (what === "note") await page.evaluate((n) => window.dispatchEvent(new CustomEvent("zephyr:voice", { detail: n })), note);
    else if (what === "help") { await key("help"); await page.waitForTimeout(30); await key("help"); await page.waitForTimeout(60); }
    else await key(what);
    await write();
  }
  await to(scene.check.seconds + 4);
  await context.close();
  fs.writeFileSync(path.join(out, scene.name + ".jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const f = scene.facts;
  const round = (x) => Math.round(x * 10) / 10;
  const end = { answers: scene.check.lengths.map(round), words: f.words, fillers: f.fillers, per100: round((100 * f.fillers) / Math.max(1, f.words + f.fillers)), longest_pause: round(scene.check.pause), grades: {}, sessions_before: 0, total: null };
  fs.writeFileSync(path.join(out, scene.name + ".end.json"), JSON.stringify(end));
  console.log(scene.name, lines.filter((l) => l.cues.length).map((l) => l.t + " " + l.kinds[0]).join(", ") || "no note", JSON.stringify(end));
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch();
  await Promise.all(scenes().map((s) => play(browser, s)));
  await browser.close();
})().catch((error) => { console.error(error); process.exit(1); });
