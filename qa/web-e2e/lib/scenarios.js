// The shared scenarios, qa/scenarios/*.json (schema in qa/README.md), read and checked.
const fs = require("fs");
const path = require("path");

const DIR = path.resolve(__dirname, "../../scenarios");

const KINDS = ["chat", "interview", "coding"];
const EVENTS = ["call_start", "say", "silence", "stuck", "mark", "next", "note", "clock", "end", "wrap"];
// The switches (crates/zephyr/src/meeting.rs, CODE_AIDS and TALK_AIDS), and those a model makes.
const AIDS = { coding: ["left", "breaks", "place", "steps", "reqs", "reading", "checks", "plan"], interview: ["left", "notice", "talk", "order", "cards", "qs", "blank", "um", "loud", "face", "pick", "hints", "content"], chat: [] };
const AI = ["pick", "hints", "content", "plan"];
const EXPECTS = ["card", "own_notes", "calm", "none", "rung", "text"];
// The rules a scenario may ask for; the player checks each (player.js `RULES`).
const RULES = ["english_only", "label_visible_while_ai", "label_visible_while_aids", "no_ladder_in_real",
  "no_ai_hint_in_real", "timer_only", "break_reminder_every_20", "no_break_after_end"];

// "MM:SS" (minutes may pass 59) as seconds from the call's start.
function secs(at) {
  const m = /^(\d+):([0-5]\d)$/.exec(String(at));
  if (!m) throw new Error(`bad time "${at}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

function check(s, file) {
  const bad = (why) => { throw new Error(`${file}: ${why}`); };
  if (!s.id || path.basename(file, ".json") !== s.id) bad("id must be the file's name");
  if (!KINDS.includes(s.kind)) bad("kind");
  if (s.kind === "chat" ? s.play !== null : !["practice", "real"].includes(s.play)) bad("play");
  if (!Array.isArray(s.aids) || s.aids.some((a) => !AIDS[s.kind].includes(a))) bad("aids");
  if (s.lang !== "en") bad("lang: every scenario is English");
  if (!(s.minutes >= 5 && s.minutes <= 240)) bad("minutes");
  if (!s.setup || !s.prep || !s.prep.title) bad("setup and prep.title");
  const keys = new Set();
  for (const c of s.prep.cards || []) {
    if (!c.key || keys.has(c.key)) bad("card keys must be there and unique");
    keys.add(c.key);
    if (c.tag && !["they_ask", "my_q"].includes(c.tag)) bad("card tag " + c.tag);
    if (c.todo && s.kind !== "chat") bad("promises are chat only");
    if (c.kw && !c.text.includes(c.kw)) bad(`card ${c.key}: kw must be in its text`);
  }
  if (s.prep.problem_id && s.kind !== "coding") bad("problem_id is coding only");
  let last = -1;
  let started = false;
  for (const e of s.timeline) {
    if (!EVENTS.includes(e.type)) bad("event type " + e.type);
    const t = secs(e.at);
    if (t < last) bad(`timeline out of order at ${e.at}`);
    last = t;
    if (e.type === "call_start") started = true;
    else if (!started && e.type !== "say" && e.type !== "silence") bad("the timeline starts with call_start");
    if (e.type === "stuck") {
      const k = Object.keys(e.expect || {});
      if (k.length !== 1 || !EXPECTS.includes(k[0])) bad(`stuck at ${e.at}: expect one of ${EXPECTS.join(", ")}`);
      if (e.expect.card && !keys.has(e.expect.card)) bad(`stuck at ${e.at}: no card ${e.expect.card}`);
    }
  }
  if (s.timeline.filter((e) => e.type === "end").length !== 1) bad("one end");
  for (const r of s.rules) if (!RULES.includes(r)) bad("unknown rule " + r);
  return s;
}

// Every scenario in `dir` (default qa/scenarios), sorted by id; `only` keeps the ids named.
function loadScenarios(dir = DIR, only) {
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => check(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")), f))
    .filter((s) => !only || !only.length || only.includes(s.id));
}

module.exports = { loadScenarios, secs, RULES, AIDS, AI, DIR };
