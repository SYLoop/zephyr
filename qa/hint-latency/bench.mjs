// Hint latency and one-line quality across models (M1, docs/qa.md "Hint latency").
//
// Each sample is a Stuck moment from qa/scenarios where an AI hint may show (a chat, or a practice
// with hints on; never a real interview or test). The model gets what M1 may send without the other
// person's consent: the cards, the card on now, the owner's typed notes, the minutes in. With
// --heard it also gets the other person's last line (M3, consent only; fixtures are fictional).
// It must answer one JSON object {"card": "<key>|none", "line": "..."}: one line of at most 12
// words with one **keyword**.
//
//   node bench.mjs --models models.json [--n 100] [--heard] [--out out] [--gap-ms 300]
//
// models.json: [{"name": "ember", "proto": "openai"|"anthropic", "base": "https://...",
//   "model": "...", "key_file": "/path", "headers": {...}}]. A key is read from its file, never
//   from argv or the environment of a child. Samples are interleaved across the models (round
//   robin over the same moment), one request at a time, so a slow minute of the network hits all.
// Writes out/results.json (every sample) and out/summary.md, and prints the summary.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf("--" + k); return i < 0 ? d : args[i + 1]; };
const flag = (k) => args.includes("--" + k);
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCEN = path.resolve(opt("scenarios", path.join(HERE, "..", "scenarios")));
const OUT = path.resolve(opt("out", path.join(HERE, "out")));
const N = Number(opt("n", 100));
const GAP = Number(opt("gap-ms", 300));
const HEARD = flag("heard");
const LIMIT_MS = 3000; // past this the cue card stays (design §6.6)
const models = JSON.parse(fs.readFileSync(opt("models", path.join(HERE, "models.json")), "utf8"));

const secs = (at) => { const [m, s] = at.split(":").map(Number); return m * 60 + s; };

// Every Stuck moment an AI hint may answer, with the state the app would have then.
function moments() {
  const out = [];
  for (const f of fs.readdirSync(SCEN).filter((f) => f.endsWith(".json")).sort()) {
    const s = JSON.parse(fs.readFileSync(path.join(SCEN, f), "utf8"));
    const ai = s.kind === "chat" || s.aids.some((a) => ["pick", "hints", "content", "plan"].includes(a));
    if (!ai) continue;
    const cards = s.prep.cards;
    let cur = 0, start = 0, heard = "";
    const notes = [];
    for (const e of s.timeline) {
      if (e.type === "call_start") start = secs(e.at);
      if (e.type === "next") cur = Math.min(cur + 1, cards.length - 1);
      if (e.type === "go") cur = Math.max(0, cards.findIndex((c) => c.key === e.card));
      if (e.type === "note") notes.push(e.text);
      if (e.type === "say") heard = e.text;
      if (e.type !== "stuck") continue;
      const want = e.expect || {};
      out.push({
        id: `${s.id}@${e.at}`, kind: s.kind, play: s.play, minutes: s.minutes,
        min: Math.floor((secs(e.at) - start) / 60), cards, cur: cards[cur] ? cards[cur].key : null,
        notes: notes.slice(-3), heard, purpose: s.prep.purpose, person: s.prep.person,
        want: want.card ? want.card : want.calm ? "none" : null,
      });
    }
  }
  return out;
}

const SYSTEM = [
  "You help someone who just blanked during a live video call. They pressed one button.",
  "Give ONE line they can read in a glance and say or use right away.",
  "Rules: at most 12 words; English; mark exactly one keyword as **keyword**;",
  "use only the cards, notes and facts given, never invent facts about them;",
  "pick the card that fits now; if none fits, give a calm steadying line and card \"none\".",
  'Answer with JSON only: {"card": "<card key or none>", "line": "<the line>"}',
].join(" ");

function prompt(m) {
  const tag = (c) => (c.tag === "they_ask" ? " (they may ask)" : c.tag === "my_q" ? " (my question)" : "") + (c.todo ? " (promise)" : "");
  const lines = [
    `Meeting: ${m.kind}${m.play ? " " + m.play : ""}, ${m.min} of ${m.minutes} min in. With: ${m.person || "-"}. Purpose: ${m.purpose || "-"}.`,
    "Cards:", ...m.cards.map((c) => `- ${c.key}: ${c.text}${tag(c)}`),
    `On screen now: ${m.cur || "none"}.`,
    "My notes: " + (m.notes.length ? m.notes.join(" | ") : "none"),
  ];
  if (HEARD && m.heard) lines.push(`They just said: "${m.heard}"`);
  return lines.join("\n");
}

async function call(model, m) {
  const key = fs.readFileSync(model.key_file, "utf8").trim();
  const user = prompt(m);
  const anth = model.proto === "anthropic";
  const url = model.base.replace(/\/$/, "") + (anth ? "/messages" : "/chat/completions");
  const headers = { "content-type": "application/json", "user-agent": "zephyr-hint-bench/1.0", ...(model.headers || {}) };
  if (anth) { headers["x-api-key"] = key; headers["anthropic-version"] = "2023-06-01"; } else headers.authorization = "Bearer " + key;
  if (model.session) headers["x-opencode-session"] = crypto.randomUUID();
  const body = anth
    ? { model: model.model, max_tokens: 120, temperature: 0.2, stream: true, system: SYSTEM, messages: [{ role: "user", content: user }] }
    : { model: model.model, max_tokens: 120, temperature: 0.2, stream: true, messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }] };
  if (model.extra) Object.assign(body, model.extra);
  const t0 = performance.now();
  let first = null, text = "";
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal: ctl.signal });
    if (!res.ok) return { error: `HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`, ms: performance.now() - t0 };
    const dec = new TextDecoder();
    let buf = "";
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const raw = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!raw.startsWith("data:")) continue;
        const data = raw.slice(5).trim();
        if (data === "[DONE]") continue;
        let ev;
        try { ev = JSON.parse(data); } catch { continue; }
        const piece = anth
          ? (ev.type === "content_block_delta" && ev.delta && ev.delta.text) || ""
          : (ev.choices && ev.choices[0] && ev.choices[0].delta && ev.choices[0].delta.content) || "";
        if (piece) { if (first === null) first = performance.now() - t0; text += piece; }
      }
    }
    return { first, ms: performance.now() - t0, text };
  } catch (e) {
    return { error: String(e.name === "AbortError" ? "timeout 20 s" : e.message), ms: performance.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

function grade(m, r) {
  if (r.error) return { ok: false };
  const j = r.text.match(/\{[\s\S]*\}/);
  let got;
  try { got = JSON.parse(j ? j[0] : ""); } catch { return { ok: false, parse: false }; }
  const line = String(got.line || "");
  const words = line.replace(/\*\*/g, "").split(/\s+/).filter(Boolean).length;
  const bold = (line.match(/\*\*[^*]+\*\*/g) || []).length;
  return { ok: true, parse: true, card: String(got.card || ""), line, words,
    short: words <= 12, bold: bold === 1, hit: m.want === null ? null : String(got.card) === m.want };
}

const pct = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)]; };
const ratio = (xs) => (xs.length ? xs.filter(Boolean).length / xs.length : null);

async function main() {
  const ms = moments();
  if (!ms.length) throw new Error("no AI-hint moments in " + SCEN);
  fs.mkdirSync(OUT, { recursive: true });
  console.log(`hint bench: ${ms.length} moments, ${N} samples a model, models: ${models.map((x) => x.name).join(", ")}${HEARD ? ", with their last line" : ""}`);
  const samples = [];
  for (let i = 0; i < N; i++) {
    const m = ms[i % ms.length];
    for (const model of models) {
      const r = await call(model, m);
      const g = grade(m, r);
      samples.push({ model: model.name, moment: m.id, want: m.want, first_ms: r.first, total_ms: r.ms, error: r.error || null, text: r.text || null, ...g });
      await new Promise((ok) => setTimeout(ok, GAP));
    }
    if ((i + 1) % 10 === 0) console.log(`  ${i + 1}/${N}`);
  }
  const rows = models.map((model) => {
    const s = samples.filter((x) => x.model === model.name);
    const good = s.filter((x) => !x.error);
    const tot = good.map((x) => x.total_ms);
    return {
      model: model.name, id: model.model, n: s.length, errors: s.length - good.length,
      first_p50: pct(good.map((x) => x.first_ms).filter((x) => x !== null), 50), first_p95: pct(good.map((x) => x.first_ms).filter((x) => x !== null), 95),
      total_p50: pct(tot, 50), total_p95: pct(tot, 95), over_3s: s.length ? (s.length - good.filter((x) => x.total_ms <= LIMIT_MS).length) / s.length : null,
      json_ok: ratio(good.map((x) => x.parse)), short: ratio(good.filter((x) => x.parse).map((x) => x.short)),
      bold_one: ratio(good.filter((x) => x.parse).map((x) => x.bold)), card_hit: ratio(good.filter((x) => x.parse && x.hit !== null).map((x) => x.hit)),
    };
  });
  const f = (x) => (x === null ? "-" : Math.round(x));
  const p = (x) => (x === null ? "-" : (100 * x).toFixed(0) + "%");
  const md = [
    `| model | n | errors | first token p50 / p95 ms | whole line p50 / p95 ms | over 3 s (or error) | JSON | ≤12 words | one **kw** | right card |`,
    `|---|---|---|---|---|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r.model} (${r.id}) | ${r.n} | ${r.errors} | ${f(r.first_p50)} / ${f(r.first_p95)} | ${f(r.total_p50)} / ${f(r.total_p95)} | ${p(r.over_3s)} | ${p(r.json_ok)} | ${p(r.short)} | ${p(r.bold_one)} | ${p(r.card_hit)} |`),
  ].join("\n");
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ at: new Date().toISOString(), heard: HEARD, moments: ms.length, rows, samples }, null, 1));
  fs.writeFileSync(path.join(OUT, "summary.md"), md + "\n");
  console.log(md);
}

main().catch((e) => { console.error("hint bench:", e.message); process.exit(1); });
