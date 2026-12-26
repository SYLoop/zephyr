// The overlay (docs/hud.md): the live meeting as three shapes over the call or the editor. The pill
// always says the mode, where you are and the time left; a tap of Option+Shift+Space shows the next
// thing to say in a few big words; holding it shows the whole list. `ZephyrHud(box, options)` draws
// it into `box`: the desktop HUD's page (/hud.html) runs it on the live meeting, and the web app
// (meeting.js) uses the same one for its preview, for trying the keys and on the phone. An interview
// has shapes of its own (interview.js); this file has the keys, the clock and the connection of all.
//
// The rules are the daemon's (DESIGN §4.27), and this keeps them on screen: only what is in the
// meeting's `show`, each switch by itself, and with none of them nothing at all; where a model helps,
// the label says so all the while. It speaks English.
// Nothing moves, blinks or makes a sound, and only what the clock knows is said unasked, in the
// pill, for 20 seconds.
"use strict";

(() => {
  const HOLD_MS = 350;
  const LONG_MS = 600; // Option+Shift+/ held this long opens the answer
  const DIM = 20; // seconds until a line nobody presses again goes dim,
  const FOLD = 120; // and until it folds back into the pill
  const NOTICE = 20;
  const LONG_STEP = 12 * 60;
  const BREAK = 20 * 60;
  const SOON = 15 * 60; // how long before a planned start the pill says so
  const PICK = 3 * 60; // how long to choose a method
  const ASKED = 10 * 60; // the question typed stays over the answer at most this long
  const POLL = 10; // seconds between reads of the meeting: another device may change it

  const THINK = "“Let me think for a second.”";
  const AGAIN = "“Could you say that last part again?”";
  const STAGES = {
    Read: ["Say it back", "in one sentence, out loud"],
    Example: ["One example by hand", "before any code"],
    Plan: ["Pick one way", "in 3 minutes, then type"],
    Code: ["Smallest version", "that runs"],
    Test: ["Run the sample", "then one edge case"],
  };
  // What was approved, in the pill's few words.
  const AID = { left: "the time left", place: "where I was", breaks: "breaks", steps: "my steps", reqs: "requirements", reading: "reading help", checks: "last checks", plan: "the AI plan" };
  const STAGE_NAME = { Read: "Reading", Test: "Testing" };
  // Kept in sight while the code is written, where the talking stops first; the owner's own
  // sentence instead, if they wrote one.
  const ALOUD = "“I'm trying … because …”";
  // Before handing in; the owner's own list instead, if they wrote one.
  const CHECKS = ["Sample run", "Empty input", "Prints removed"];

  const now = () => Date.now() / 1000;
  // Control and direction marks never reach the screen (app.js).
  const clean = (text) => String(text || "").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");
  const cut = (s, n) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, "") + "…");
  const wordsOf = (text) => clean(text).trim().split(/\s+/).filter(Boolean);
  const upper = (s) => (/^[a-z][^A-Z]/.test(s) ? s[0].toUpperCase() + s.slice(1) : s);

  // A line as {cue, rest}: what is big and what is small. The words the owner chose (`kw`) are big;
  // without them up to nine words are big as they stand, and of a longer line those before its first
  // comma, else its first six.
  function split(text, kw) {
    const t = clean(text).trim();
    const w = wordsOf(t);
    const key = clean(kw).trim();
    if (key && key !== t && t.includes(key)) return { cue: upper(key.replace(/[.,;:!]+$/, "")), rest: t };
    if (w.length <= 9) return { cue: t, rest: "" };
    const at = w.findIndex((s, i) => i >= 2 && i <= 7 && /[,;:.!?]$/.test(s)) + 1;
    const k = at || 6;
    return { cue: w.slice(0, k).join(" ").replace(/[,;:]$/, "") + (at ? "" : "…"), rest: (at ? "" : "… ") + w.slice(k).join(" ") };
  }

  // A story card's parts: written with " / " or " → " between them, else its sentences.
  function parts(text) {
    const t = clean(text);
    const by = t.split(/\s+(?:\/|→)\s+/).map((s) => s.trim()).filter(Boolean);
    if (by.length > 1) return by;
    return (t.match(/[^.!?]+[.!?]*/g) || [t]).map((s) => s.trim()).filter(Boolean);
  }

  // A card in two or three words: its name, the words chosen, else its first clause.
  const nameOf = (card) => clean(card.name || card.kw || card.text.split(/[:.,;?!/]/)[0]).trim().replace(/[.,;:!]+$/, "");

  function el(name, cls, text) {
    const node = document.createElement(name);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = clean(text);
    return node;
  }

  // `options`: `rpc(method, params)` asks the daemon (none: a preview, which changes only its own
  // copy); `core(message)` tells the desktop app something; `meeting` is drawn from the start;
  // `keep`: the place is kept on this device; `numbers`: the keys 1 to 9 reach this page; `find`:
  // looks for a live meeting now; `rows`:
  // how much of a chat's list shows at once.
  function ZephyrHud(box, options) {
    const o = Object.assign({ core: () => null, keep: false, numbers: true, types: true, rows: 5 }, options);
    const ui = {
      m: null, // the live meeting
      soon: null, // the prep whose start is near
      out: false, // nobody is signed in
      offline: false,
      open: "", // "" | "line" | "card"
      what: "", // on the line: "now" | "say" | "req" | "pre"; on the card: "now" | "rung"
      say: null, // what the line or card says when it is not the item on now
      since: 0, // when the line or card was opened or pressed last
      held: null, // while the key is held: what was open before
      kept: false, // the list is kept open
      moved: false, // a story was chosen in the list
      hidden: false,
      notice: null, // {text, until}
      told: {}, // clock notices given already, by name
      pre: 0, // which of the lines before the start comes next
      must: false, // the next tap opens the one thing not asked yet
      field: false, // the question is being typed
      skipped: [], // requirements said "not yet" to in this go
      ending: false, // an interview: asked whether it is over
      typed: "", // what is being typed in an interview's field
      coach: null, // {text, until}: what the coach noticed
      listened: null, // the interview the coach's numbers will be of
      mic: false, // the app listens how long the owner talks
      noai: false, // the daemon has no model for hints: what needs one is skipped
      rungs: {}, // the ladder's answers read so far, by rung (and card)
      at: null, // this meeting's own place: see `place`
    };
    box.classList.add("zh");
    const slots = { pill: el("div"), line: el("div"), card: el("div") };
    slots.line.setAttribute("role", "status");
    slots.line.setAttribute("aria-live", "polite");
    box.replaceChildren(slots.pill, slots.line, slots.card);

    // A preview has no daemon behind it: its own copy of the meeting answers.
    const quiet = async (method, p) => {
      const m = ui.m;
      if (method === "zephyr.meeting_set") {
        if (p.cur !== undefined) m.cur = p.cur;
        if (p.told) m.told = p.told;
        if (p.aids) m.aids = p.aids;
        if (p.told || p.aids) m.show = window.ZephyrFeatures.shows(m);
        if (p.req) m.reqs_done = (m.reqs_done || []).filter((i) => i !== p.req.index).concat(p.req.on ? [p.req.index] : []);
        return m;
      }
      if (method === "zephyr.meeting_note") return { note: { id: 0, at: now(), text: p.text, card: p.card } };
      if (method === "zephyr.meeting_ladder") return { rung: p.rung, ai: true, pre: "", kw: "A hint for this comes here", post: "", methods: [], steps: [{ pre: "", kw: "Its steps come here", post: "" }], code: "# the code comes here" };
      throw new Error("not set up");
    };
    const rpc = o.rpc || quiet;

    // ---- what the meeting is, and what may show ----

    const isCode = (m) => m.kind === "coding";
    const practice = (m) => m.play === "practice";
    const real = (m) => m.play === "real";
    const isTalk = (m) => m.kind === "interview";
    // Whether something may show, by its switch's name; a chat has no switches.
    const may = (m, aid) => m.kind === "chat" || (m.show || []).includes(aid);
    // The owner still has to ask them: what waits for the yes is not here.
    const waits = (m) => isCode(m) && real(m) && m.told === "ask" && window.ZephyrFeatures.toTell(m.kind, m.aids || []).length > 0;
    // A test with no more than the time on: no key does anything.
    const timeOnly = (m) => isCode(m) && !(m.show || []).some((a) => a !== "left") && !waits(m);
    const ladder = (m) => isCode(m) && may(m, "plan") && !!(m.problem && (m.problem.id || (m.problem.reqs || []).length));
    const tagged = (m, name) => (m.cards || []).filter((c) => c.tag === name);

    // The problem's example, [given, gives]: a built-in one's, or the owner's line with an arrow.
    function example(m) {
      if (!may(m, "reading")) return null;
      const p = m.problem || {};
      if (p.example) return p.example;
      const own = (p.lines || p.reqs || []).find((line) => /→|->/.test(line));
      return own ? own.split(/→|->/).slice(0, 2).map((s) => s.trim()) : null;
    }

    // The problem to read aloud, a sentence at a time.
    function sentences(m) {
      if (!may(m, "reading")) return [];
      const p = m.problem || {};
      if (p.text) return (clean(p.text).match(/[^.!?]+[.!?]*/g) || []).map((s) => s.trim()).filter(Boolean);
      return (p.lines || p.reqs || []).filter((line) => !/→|->/.test(line));
    }

    // The steps of the code: the problem's own once that hint is open, else the ones the owner wrote.
    const hinted = (m) => ladder(m) && ui.at.rung >= 3 && !!ui.rungs[3];
    function steps(m) {
      if (hinted(m)) return ui.rungs[3].steps.map((s) => split([s.pre, s.kw, s.post].join("")));
      if (!may(m, "steps")) return [];
      return (m.cards || []).filter((c) => !["they_ask", "if_blank", "say", "check"].includes(c.tag)).map((c) => split(c.text, c.kw));
    }

    // What taps go through, in order; each item has a name for the pill and one or more beats.
    // A chat: the owner's lines, the goal, the words to end with, and what to answer if they ask.
    // A test: its stages with the steps in the middle, as far as they may show.
    function list(m) {
      if (isCode(m)) return track(m);
      const cards = (m.cards || []).map((c, i) => [c, i]);
      const one = ([c, i], more) => {
        const b = split(c.text, c.kw);
        return Object.assign({ name: c.kw || c.name ? upper(nameOf(c)) : b.cue, card: i, beats: [b] }, more);
      };
      const by = (tag) => cards.filter(([c]) => c.tag === tag);
      // "Why us? The team ships every week": the question is its name, the answer is what is big.
      const asked = ([c, i]) => {
        const [, q, a] = clean(c.text).match(/^(.{2,80}?\?)\s+(.+)$/) || [];
        return q ? { name: q, card: i, beats: [split(a, c.kw)], top: "If they ask" } : one([c, i], { top: "If they ask" });
      };
      const said = cards.filter(([c]) => !c.tag || c.tag === "my_q");
      const lines = said.map((x) => one(x, { must: x[0].tag === "my_q", top: x[0].todo ? "You promised" : "" }));
      const goal = clean(m.purpose).trim();
      if (goal && !said.some(([c]) => c.text.trim().toLowerCase() === goal.toLowerCase())) lines.push({ name: goal, beats: [split(goal)], must: true, top: "Your goal" });
      else if (lines.length && !lines.some((l) => l.must)) lines[lines.length - 1].must = true;
      return lines.concat(by("close").map((x) => one(x, { top: "To end" })), by("they_ask").map((x) => Object.assign(asked(x), { aside: true })));
    }

    function track(m) {
      if (timeOnly(m)) return [];
      const place = may(m, "place");
      const stage = (st) => ({ stage: st, name: STAGE_NAME[st] || st, top: (STAGE_NAME[st] || st) + " · tip", beats: [{ cue: STAGES[st][0], rest: STAGES[st][1] }] });
      const read = sentences(m);
      const own = steps(m);
      const ex = example(m);
      const last = may(m, "checks") ? checksOf(m) : [];
      const said = may(m, "steps") ? tagged(m, "say")[0] : null;
      const aloud = said ? clean(said.text) : real(m) ? "" : ALOUD; // in a real test only their own words
      const code = own.map((s, i) => ({ stage: "Code", i, name: "Step " + (i + 1) + " of " + own.length, beats: [{ cue: s.cue, rest: s.rest || aloud }] }));
      return [
        ...(place ? [stage("Read")] : []),
        ...read.map((t, i) => ({ stage: "Read", name: "Reading", top: "Read it aloud · " + (i + 1) + " of " + read.length, beats: [split(t)] })),
        ...(place ? [stage("Example")] : ex ? [Object.assign(stage("Example"), { top: "Example", beats: [split(ex[0] + " → " + ex[1])] })] : []),
        ...(place ? [stage("Plan")] : []),
        ...(code.length ? code : place ? [Object.assign(stage("Code"), { beats: [{ cue: STAGES.Code[0], rest: said ? clean(said.text) : STAGES.Code[1] }] })] : []),
        ...(place ? [stage("Test")] : last.length ? [{ stage: "Test", name: "Last checks", top: "Before you hand in", beats: [{ cue: last[0], rest: last.slice(1).join(" · ") }] }] : []),
      ];
    }

    const last = (m) => list(m).length - 1;
    function here(m) {
      const all = list(m);
      // Only what is shown stops at the last: after a start the steps come later than the place.
      return all[Math.min(ui.at.s, all.length - 1)] || null;
    }
    const first = (m, stage) => Math.max(0, list(m).findIndex((i) => i.stage === stage));

    // The question being answered, in the owner's own two or three words: typed over the HUD, in the
    // Zephyr window or on the phone. " / " or " + " makes two parts.
    function question(m) {
      if (isCode(m)) return null;
      // By its number, and by when it was first seen here: the server's clock may not be this one's.
      const at = ui.at;
      const typed = (m.notes || []).filter((n) => n.text.trim() && n.id > (at.answered || 0)).pop();
      if (!typed) return null;
      if (at.heard !== typed.id) Object.assign(at, { heard: typed.id, heardAt: now() });
      if (now() - at.heardAt >= ASKED) return null;
      const all = clean(typed.text).split(/\s*[/+]\s*/).map((s) => s.trim()).filter(Boolean);
      return all.length ? all : null;
    }

    // What is still to be checked: the requirements, and before handing in the checks too.
    const checksOf = (m) => {
      const own = tagged(m, "check").map((c) => clean(c.text));
      return own.length || real(m) ? own : CHECKS; // in a real test only their own list
    };
    const reqsOf = (m) => (may(m, "reqs") && m.problem && m.problem.reqs ? m.problem.reqs : []);
    function unchecked(m) {
      const done = m.reqs_done || [];
      const reqs = reqsOf(m).map((text, i) => ({ key: "r" + i, i, text, done: done.includes(i) }));
      const at = here(m);
      const ticks = ui.at.checks || [];
      const checks = at && at.stage === "Test" && may(m, "checks") ? checksOf(m).map((text, i) => ({ key: "c" + i, i, check: true, text, done: ticks.includes(i) })) : [];
      const all = reqs.concat(checks);
      return { all, next: all.find((x) => !x.done && !ui.skipped.includes(x.key)) || null };
    }

    // ---- the place, kept on this device: the item on now and since when, what was told, the
    // highest hint opened here. The daemon keeps the card (`cur`); the rest is only the overlay's.

    function place(m) {
      let at = null;
      try {
        at = o.keep ? JSON.parse(localStorage.getItem("zephyr-hud")) : null;
      } catch (_) {
        // none, or not ours
      }
      if (at && at.id === m.id && (isTalk(m) ? at.iv : at.s !== undefined)) return at;
      if (isTalk(m)) return talk.place(m);
      // Opened while the call already runs: at the line, or the stage, that is on now.
      const all = ((ui.at = { rung: 0 }), list(m));
      const stage = ((m.stages || []).slice(-1)[0] || {}).stage;
      const s = Math.max(0, all.findIndex((x) => (isCode(m) ? x.stage === stage : x.card === m.cur)));
      const before = isCode(m) ? [] : all.slice(0, s).map((_, i) => i);
      return { id: m.id, s, b: 0, since: now(), rung: 0, cur: m.cur, stage, seen: before, used: [] };
    }

    function keep() {
      if (!o.keep) return;
      try {
        localStorage.setItem("zephyr-hud", JSON.stringify(ui.at));
      } catch (_) {
        // a full or closed store: the place is only lost at the next start
      }
    }

    // Goes to item `s`. The daemon keeps which card that is, for the phone and the other way round.
    function go(m, s) {
      const at = ui.at;
      const to = Math.max(0, Math.min(last(m), s));
      if (to !== at.s) {
        at.since = now();
        delete ui.told.step;
        delete ui.told.plan;
      }
      at.s = to;
      at.b = 0;
      at.help = 0;
      const item = here(m);
      if (!isCode(m) && item && item.card !== undefined && item.card !== m.cur) {
        m.cur = at.cur = item.card;
        rpc("zephyr.meeting_set", { id: m.id, cur: item.card }).catch(() => null);
      }
      keep();
      pace(m);
    }

    // Tells the daemon which stage of a coding test began, for the look back at its end.
    function pace(m) {
      const item = isCode(m) && !timeOnly(m) && may(m, "place") ? here(m) : null;
      const stage = item && item.stage;
      if (!o.rpc || !stage || ui.at.stage === stage) return;
      const before = ui.at.stage;
      ui.at.stage = stage;
      keep();
      rpc("zephyr.meeting_set", { id: m.id, stage }).catch(() => {
        if (ui.at && ui.at.id === m.id && ui.at.stage === stage) ui.at.stage = before; // the next read tries again
      });
    }

    function leave() {
      Object.assign(ui, { m: null, soon: null, open: "", what: "", say: null, held: null, kept: false, moved: false, notice: null, told: {}, pre: 0, must: false, field: false, skipped: [], rungs: {}, ending: false, typed: "", must: false, coach: null, at: null });
    }

    // The meeting as the daemon has it now.
    function take(m) {
      if (m.phase !== "live") {
        if (ui.m) o.core({ open: "wrap", id: m.id }); // it ended: the rest is the ordinary window's
        return leave();
      }
      if (!ui.m || ui.m.id !== m.id) {
        leave();
        ui.hidden = false; // hidden in the last call, or with none on: a new one begins in sight
        ui.at = place(m);
      }
      ui.m = m;
      if (isTalk(m)) return talk.take(m);
      if (m.kind === "chat") typedElsewhere(m);
      // An error pasted in the Zephyr window: what it means comes up here once.
      if (m.error && m.error.at !== ui.at.error) {
        ui.at.error = m.error.at;
        keep();
        show("line", "say", Object.assign({ ai: "AI · your error" }, split([m.error.pre, m.error.kw, m.error.post].join(""))));
      }
      // The card another device moved to is the one on now here too.
      if (!isCode(m) && ui.at.cur !== m.cur) {
        ui.at.cur = m.cur;
        const s = list(m).findIndex((i) => i.card === m.cur);
        if (s >= 0) go(m, s);
      }
      pace(m);
    }

    // Tells whoever typed a question elsewhere how it came up here, once it is drawn.
    const shown = (m, note, how) => o.shown && o.shown(m.id, note, how);

    // A question typed in the Zephyr window or on the phone during a call: over the line, at once.
    function typedElsewhere(m) {
      const at = ui.at;
      const last = Math.max(0, ...(m.notes || []).filter((n) => n.text.trim()).map((n) => n.id));
      const fresh = at.typed !== undefined && last > at.typed;
      at.typed = Math.max(at.typed || 0, last);
      if (!fresh) return;
      if (ui.open !== "card" && !(ui.open === "line" && ui.what === "now")) show("line", "now");
      queueMicrotask(() => { // once the rest of this reading is taken in
        render();
        shown(m, last, ui.hidden ? "hidden" : "line");
      });
    }

    // ---- the clock ----

    const spent = (m) => now() - (m.call_at || m.started);
    const left = (m) => m.minutes * 60 - spent(m);
    const minutes = (secs) => Math.max(1, Math.round(secs / 60)) + " min";
    const lateAt = (m) => (isCode(m) && m.minutes > 20 ? 600 : 300);

    function say(text) {
      ui.notice = { text, until: now() + NOTICE };
    }

    // What the clock says unasked, each once: late, an answer or a step too long, a break.
    function tick() {
      const m = ui.m;
      if (ui.notice && now() > ui.notice.until) ui.notice = null;
      if (m && isTalk(m)) talk.tick(m);
      else if (m) {
        const timed = !!m.minutes; // the daemon sends no length where the time may not show
        const rest = timed ? left(m) : 1;
        const once = (name, when, text) => {
          if (!when || ui.told[name]) return;
          ui.told[name] = true;
          const said = text();
          if (said) say(said);
        };
        once("over", timed && rest <= 0, () => "Time is up");
        once("late", timed && rest > 0 && rest <= lateAt(m), () => {
          const start = minutes(rest) + " left";
          if (timeOnly(m)) return null; // the pill shows it already
          if (isCode(m)) return start + (may(m, "place") ? " · test it" : ""); // advice is a part of "where I was"
          const ask = list(m).find((x, i) => x.must && !ui.at.seen.includes(i));
          ui.must = !!ask;
          return start + (ask ? " · ask " + cut(ask.name, 22).replace(/^ask /i, "") : "");
        });
        if (rest > 0 && !timeOnly(m)) {
          const item = here(m) || {};
          const on = now() - ui.at.since;
          const aids = isCode(m) && may(m, "place");
          once("plan", aids && item.stage === "Plan" && on >= PICK, () => "3 min up · pick one");
          once("step", aids && on >= LONG_STEP && item.stage !== "Test", () => minutes(on) + " on this" + (ladder(m) && ui.at.rung < 5 ? " · ⌥⇧/ helps" : ""));
          const n = Math.floor(spent(m) / BREAK);
          const rests = isCode(m) && may(m, "breaks");
          if (rests) once("break" + n, n > 0 && spent(m) % BREAK < 60, () => n * 20 + " min in · break?");
        }
      }
      if (ui.open && !ui.held && !ui.kept && !ui.field && now() - ui.since >= FOLD) close();
      render();
    }

    // ---- the keys ----

    function close() {
      ui.open = "";
      ui.what = "";
      ui.say = null;
      ui.field = false;
    }

    function show(shape, what, text) {
      ui.open = shape;
      ui.what = what;
      ui.say = text || null;
      ui.since = now();
      ui.notice = null;
    }

    const add = (set, i) => (set.includes(i) ? set : set.concat(i));

    function begin(m) {
      const at = ui.at;
      at.seen = add(at.seen, at.s);
      keep();
    }

    // The question typed is done with.
    function answered(m) {
      ui.at.answered = Math.max(0, ...(m.notes || []).map((n) => n.id));
      keep();
    }

    // A tap: the line for now; while it is up, the next one; past the last it folds.
    async function tap() {
      const m = ui.m;
      if (!m) return start();
      if (isTalk(m)) return talk.tap(m);
      if (timeOnly(m)) return;
      const at = ui.at;
      at.help = 0;
      if (ui.what === "req") return yes(m);
      const all = list(m);
      if (!all.length) return isCode(m) ? instead(m) : bare(m);
      const chat = !isCode(m);
      if (ui.kept && chat) {
        if (ui.open !== "card" || ui.what !== "now") return show("card", "now");
        if (!ui.moved) {
          if (at.seen.includes(at.s) && at.s < all.length - 1) go(m, at.s + 1);
          return begin(m);
        }
        ui.moved = false;
        return begin(m);
      }
      // The first tap after "5 min left" opens the one thing not asked yet.
      if (ui.must) {
        ui.must = false;
        const i = all.findIndex((x, k) => x.must && !at.seen.includes(k));
        if (i >= 0) {
          go(m, i);
          begin(m);
          return show("line", "now");
        }
      }
      const up = ui.open === "line" && ui.what === "now";
      if (!chat) {
        if (up) {
          if (at.s >= all.length - 1) return close();
          go(m, at.s + 1);
        }
        return show("line", "now");
      }
      const item = here(m);
      if (up) {
        if (at.b < item.beats.length - 1) at.b += 1;
        else if (at.s < all.length - 1) go(m, at.s + 1);
        else return close();
        at.seen = add(at.seen, at.s);
        keep();
      } else if (at.b === 0) begin(m);
      show("line", "now");
    }

    // A call with nothing written: the question typed is all there is to show, until the next tap.
    function bare(m) {
      if (!question(m)) return say("No lines · write some in Zephyr");
      if (!(ui.open === "line" && ui.what === "now")) return show("line", "now");
      answered(m);
      close();
    }

    // A test with no step to show: the list to check off, or a word on why nothing comes.
    function instead(m) {
      if (waits(m)) return;
      if (cardOf(m)) return show("card", "now");
      const empty = (m.show || []).filter((a) => !["breaks", "left"].includes(a)).map((a) => AID[a]);
      const breaks = may(m, "breaks");
      if (!empty.length) return say("Only breaks are on");
      say((breaks ? "Breaks on · empty: " : "Nothing written: ") + empty[0] + (empty.length > 1 ? " +" + (empty.length - 1) : ""));
    }

    // The lines before the start, in order: what it is for and what was left open last time, then
    // the first words of a chat; the first move of a test.
    function before(m) {
      const starts = m.plan_at > now() + 30 ? "Starts in " + minutes(m.plan_at - now()) : "Starts now";
      const tap = "Tap when it starts";
      if (m.kind === "chat") {
        const name = clean(m.person).split(" ")[0];
        const goal = clean(m.purpose).trim();
        const owed = (m.promised || []).concat((m.cards || []).filter((c) => c.todo).map((c) => c.text));
        return [
          ...(goal ? [["Your goal", split(goal)]] : []),
          ...(owed[0] ? [["You promised", split(owed[0])]] : []),
          ...(m.owed ? [["They promised", split(m.owed)]] : []),
          ["Say this first", { cue: "“Hi" + (name ? " " + name : "") + "”", rest: "thanks for making time" }],
        ].map(([top, l], i, all) => Object.assign({ top, starts }, l, i === all.length - 1 ? { foot: tap } : {}));
      }
      const what = (m.show || []).map((a) => AID[a]);
      if (may(m, "place")) return [{ top: "First move", cue: STAGES.Read[0], rest: STAGES.Read[1], foot: tap }];
      return [{ top: starts, cue: what.length ? "Will show: " + what[0] : waits(m) ? "Ask them first" : "Nothing will show", rest: what.slice(1).join(", "), foot: tap }];
    }

    // Before the call: a tap for each of those lines, and one more to start the clock. Once it is
    // time, the last of them comes first.
    async function start() {
      const m = ui.soon;
      if (ui.out) return o.core({ open: "signin" });
      if (!m) {
        // One may have begun since the last look: then this is its first tap.
        if (o.find) await o.find();
        return ui.m ? tap() : ui.soon ? start() : o.core({ open: "app" });
      }
      const all = isTalk(m) ? [null] : before(m);
      const up = ui.open === "line" && ui.what === "pre";
      if (!up) ui.pre = m.plan_at <= now() + 30 ? all.length - 1 : 0;
      if (!up || ui.pre < all.length) {
        show("line", "pre", all[ui.pre]);
        ui.pre += 1;
        return;
      }
      close();
      try {
        await rpc("zephyr.meeting_start", { id: m.id });
        take(await rpc("zephyr.meeting_set", { id: m.id, call_start: true }));
      } catch (_) {
        say("Could not start · open Zephyr");
      }
    }

    // Option+Shift+/: words to say when the mind goes blank, and with a model on the hints, one step
    // deeper each time. Only this key opens a hint, and only held does it open the answer.
    async function help(long) {
      const m = ui.m;
      if (!m) return start();
      if (isTalk(m)) return talk.help(m);
      if (timeOnly(m)) return;
      if (ui.what === "req") return notYet(m);
      if (!isCode(m)) {
        if (ui.open === "card" && ui.what === "now") return move(1); // in the list: the next one
        return words(m);
      }
      if (!ladder(m)) {
        if (may(m, "plan")) return say("Paste the problem in Zephyr first");
        if (practice(m)) return say("Hints are off");
        return list(m).length ? show("line", "now") : instead(m); // approved aids: where you were, never a hint
      }
      if (await syntax(m)) return;
      const at = ui.at;
      if (at.rung >= 4 && !long) return deeper(m, 4);
      return deeper(m, Math.min(5, at.rung + 1));
    }

    const aiTag = (got, of) => (got.ai ? "AI hint " : "Hint ") + got.rung + " of " + of;

    async function deeper(m, n) {
      const got = await rung(m, n);
      if (!got) return;
      const at = ui.at;
      at.rung = Math.max(at.rung, got.rung);
      if (got.rung === 3) go(m, first(m, "Code")); // the first step
      else if (got.rung < 3 && at.s < first(m, "Plan")) go(m, first(m, "Plan"));
      keep();
      const ai = aiTag(got, 5);
      if (got.rung === 1) return show("line", "say", Object.assign({ ai }, split([got.pre, got.kw, got.post].join(""))));
      if (got.rung === 2) return show("card", "rung", { ai, title: "Two ways", rows: got.methods.map((w, i) => ({ text: w.name, small: [w.cost, w.why].filter(Boolean).join(" · "), state: i ? "" : "on" })) });
      if (got.rung === 3) return show("line", "now");
      show("card", "rung", got.rung === 4 ? { ai, title: "Fill the blanks", code: got.code, foot: "Hold ⌥⇧/ to see the answer" } : { ai, title: "Answer", code: got.code });
    }

    // On a call: a sentence to say now, then what comes after it. Each press the next one.
    async function words(m) {
      const at = ui.at;
      const item = here(m);
      const asked = item ? null : question(m);
      const then = item ? "Then: " + item.beats[Math.min(at.b, item.beats.length - 1)].cue : asked ? "They asked: " + asked.join(" + ") : "";
      const own = tagged(m, "if_blank")[0];
      const think = own ? split(own.text, own.kw).cue : THINK;
      const said = [{ top: "Say this", cue: think, rest: then }, { top: "Say this", cue: AGAIN, rest: then }];
      // The words to end with are the first to come in the last minutes.
      const end = tagged(m, "close")[0];
      if (end) said.splice(left(m) <= 5 * 60 ? 0 : 2, 0, Object.assign({ top: "To end" }, split(end.text, end.kw)));
      const up = ui.open === "line" && ui.what === "say";
      const n = up ? (at.help || 0) + 1 : 1;
      at.help = n;
      show("line", "say", said[(n - 1) % said.length]);
    }

    // With a step of the code on the line, the first press is how that step is written, one line of
    // Python; only the next one goes deeper. Each step once.
    async function syntax(m) {
      const at = ui.at;
      const item = here(m);
      if (!o.rpc || ui.noai || !item || item.stage !== "Code" || !(ui.open === "line" && ui.what === "now") || (at.syntax || []).includes(at.s)) return false;
      at.syntax = add(at.syntax || [], at.s);
      keep();
      wait();
      const step = item.beats[0];
      try {
        const got = await rpc("zephyr.meeting_ask", { id: m.id, want: "syntax", text: hinted(m) ? textOf(ui.rungs[3].steps[item.i]) : step.cue });
        if (!ui.m || ui.m.id !== m.id) return true;
        show("line", "say", { ai: "AI · how to write it", cue: textOf(got), rest: step.cue, code: true });
        return true;
      } catch (error) {
        ui.notice = null;
        if (/not set up/.test(error.message)) ui.noai = true;
        return false;
      }
    }
    const textOf = (s) => [s.pre, s.kw, s.post].join("");

    // A model takes a second or more: the pill says it was heard.
    function wait() {
      say("One moment…");
      render();
    }

    // One rung of the ladder. The daemon refuses it where hints may not show, whatever is here.
    async function rung(m, n) {
      const key = isCode(m) ? n : m.cur + ":" + n;
      if (ui.rungs[key]) return ui.rungs[key];
      if (o.rpc && !ui.noai && !(isCode(m) && m.problem.id)) wait();
      try {
        const got = await rpc("zephyr.meeting_ladder", isCode(m) ? { id: m.id, rung: n } : { id: m.id, rung: n, q: m.cur });
        if (!ui.m || ui.m.id !== m.id) return null;
        ui.notice = null;
        return (ui.rungs[key] = got);
      } catch (error) {
        if (/not set up/.test(error.message)) say("No hints for your own problem");
        else say(error.message === "offline" ? "Not connected · try again" : "No hint came · press again");
        return null;
      }
    }

    // Option+Shift+M: a mark, for a thought to come back to. Held: two or three words of the question.
    async function mark(text) {
      const m = ui.m;
      if (!m || timeOnly(m)) return;
      if (isCode(m) && !may(m, "place")) return say("Marks are off");
      if (isTalk(m) && !(m.show || []).length) return;
      ui.field = false;
      try {
        // On a call the mark remembers what was on: the wrap-up names it.
        const item = isCode(m) || isTalk(m) ? null : here(m);
        const card = isTalk(m) ? (ui.at.step >= 0 ? ui.at.card : null) : item && item.card;
        const { note } = await rpc("zephyr.meeting_note", Object.assign({ id: m.id, text: text || "" }, card === undefined || card === null ? {} : { card }));
        m.notes = (m.notes || []).concat(note);
        if (text && m.kind === "chat") ui.at.typed = note.id; // typed here: it is here already
        if (!text) return say("Marked");
        if (isTalk(m)) {
          ui.at.heard = Math.max(ui.at.heard, note.id);
          await talk.asked(m, text);
        }
      } catch (_) {
        say("Not saved · not connected");
      }
    }

    const canType = () => o.types && !!ui.m && !isCode(ui.m) && (!isTalk(ui.m) || talk.canType(ui.m));
    function ask() {
      if (!canType()) return;
      if (isTalk(ui.m)) return talk.type();
      if (ui.open !== "line") show("line", "now");
      ui.field = true;
    }

    // Option+Shift+G: on a call the list stays open; in a test the requirements come one at a time.
    function pin() {
      const m = ui.m;
      if (m && isTalk(m)) return talk.fold(m);
      if (!m || timeOnly(m) || waits(m)) return;
      ui.moved = false;
      if (ui.kept || ui.what === "req") {
        ui.kept = false;
        return close();
      }
      if (!isCode(m)) {
        if (!list(m).length) return;
        ui.kept = true;
        return show("card", "now");
      }
      ui.skipped = [];
      const { all, next } = unchecked(m);
      if (!next) return say(all.length ? "All checked" : may(m, "reqs") ? "No requirements yet" : "Nothing to check");
      ui.kept = true;
      show("line", "req");
    }

    async function yes(m) {
      const { next } = unchecked(m);
      if (next) await tickOff(m, next, true);
      onward(ui.m || m); // as the daemon has it now
    }
    function notYet(m) {
      const { next } = unchecked(m);
      if (next) ui.skipped.push(next.key);
      onward(m);
    }
    function onward(m) {
      const { all, next } = unchecked(m);
      if (next) return show("line", "req");
      const open = all.filter((x) => !x.done);
      ui.kept = false;
      close();
      say(open.length ? "Not yet: " + cut(open[0].text, 22) + (open.length > 1 ? " +" + (open.length - 1) : "") : "All checked");
    }

    async function tickOff(m, x, on) {
      if (x.check) {
        ui.at.checks = (ui.at.checks || []).filter((i) => i !== x.i).concat(on ? [x.i] : []);
        return keep();
      }
      try {
        const got = await rpc("zephyr.meeting_set", { id: m.id, req: { index: x.i, on } });
        if (ui.m && ui.m.id === m.id) take(got);
      } catch (_) {
        say("Not saved · not connected");
      }
    }

    // In the list: one down, one up, or straight to a number. Letting go of the key (or a tap in a
    // list kept open) starts that one.
    function move(d) {
      const m = ui.m;
      if (!m || isCode(m) || ui.open !== "card" || ui.what !== "now") return;
      const n = list(m).length;
      go(m, (ui.at.s + d + n) % n);
      ui.since = now();
      ui.moved = !ui.kept;
    }
    async function choose(n) {
      const m = ui.m;
      if (m && isTalk(m)) return talk.choose(m, n);
      if (m && waits(m) && !ui.open) return answer(m, n);
      if (!m || ui.open !== "card" || ui.what !== "now") return;
      if (isCode(m)) {
        const rows = (cardOf(m) || {}).ticks || [];
        if (rows[n - 1]) await tickOff(m, rows[n - 1], !rows[n - 1].done);
        return;
      }
      if (n > list(m).length) return;
      go(m, n - 1);
      ui.moved = true;
      begin(m);
    }

    // What the supervisor of a real test said to the question on the HUD.
    async function answer(m, n) {
      if (n > 2) return;
      const none = (m.aids || []).filter((a) => !window.ZephyrFeatures.tell(m.kind).includes(a));
      try {
        take(await rpc("zephyr.meeting_set", n === 1 ? { id: m.id, told: "yes" } : { id: m.id, aids: none }));
      } catch (_) {
        say("Not saved · nothing is on yet");
      }
    }

    // What the desktop app hears, without a sound or a word: whether it listens, why not, and that
    // the owner has talked for two minutes without a break.
    const WHY = { speakers: "Mic off · it needs earphones", denied: "Mic off · allow it in System Settings", none: "Mic off · no microphone", camera: "Camera off · allow it in System Settings", model: "Filler words need their download" };
    function voice({ on, why, long, note, gone, turn, facts }) {
      const m = ui.m;
      if (facts) return brought(facts);
      if (m && turn && isTalk(m)) talk.turned();
      if (m && note && isTalk(m)) talk.note(m, note);
      if (m && isTalk(m) && (gone || on === false)) talk.gone(m, gone || "nothing");
      if (on !== undefined) ui.mic = !!on; // as the app says, so the label is on for as long as it listens
      if (m && why && WHY[why]) say(WHY[why]);
      if (m && m.mic && ui.mic && long) say("You've talked 2 min" + (isCode(m) ? "" : " · ask one back"));
      render();
    }

    // The interview is over and its words are numbers now: the daemon keeps those, once.
    async function brought(facts, again = 3) {
      if (!ui.listened) return;
      if (!ui.texts) delete facts.texts; // the switch was off at the end
      try {
        await rpc("zephyr.meeting_coach", Object.assign({ id: ui.listened }, facts));
      } catch (error) {
        if (error.message === "offline" && again) setTimeout(() => brought(facts, again - 1), 3000);
      }
    }

    let timer = null;
    let down = false;

    function hold() {
      if (ui.held) return;
      if (ui.m && isTalk(ui.m)) {
        if (!talk.items(ui.m).length || ui.at.view === "list") return;
        ui.held = { talk: true };
        talk.list();
        return render();
      }
      if (ui.m ? waits(ui.m) && !list(ui.m).length : false) return;
      if (ui.m ? timeOnly(ui.m) || (ui.kept && !isCode(ui.m)) : !ui.soon) return;
      if (ui.m && !list(ui.m).length && !unchecked(ui.m).all.length && !question(ui.m)) return;
      ui.held = { open: ui.open, what: ui.what, say: ui.say, since: ui.since, kept: ui.kept };
      ui.kept = false;
      show("card", "now");
      render();
    }

    function release() {
      const back = ui.held;
      ui.held = null;
      if (back.talk) {
        if (ui.m && ui.at.view === "list") talk.resume();
        return;
      }
      if (ui.moved && ui.m) {
        ui.moved = false;
        begin(ui.m);
        return show("line", "now");
      }
      if (back.open === "card") return close();
      Object.assign(ui, back);
    }

    let marking = null;
    let helping = 0;

    // The keys as the desktop app sends them, `{key, down}`.
    let eaten = "";
    async function key(name, pressed) {
      // Asked whether the interview is over: any other key says no, and does nothing else.
      if (ui.ending && name !== "finish" && pressed) {
        ui.ending = false;
        eaten = name;
        return render();
      }
      if (eaten === name) {
        if (!pressed) eaten = "";
        return;
      }
      if (name === "space") {
        if (pressed) {
          if (down) return; // the system repeats a held key
          down = true;
          ui.hidden = false;
          clearTimeout(timer);
          timer = setTimeout(hold, HOLD_MS);
          return;
        }
        if (!down) return;
        down = false;
        clearTimeout(timer);
        if (ui.held) release();
        else await tap();
      } else if (name === "help") {
        if (pressed) {
          helping = helping || performance.now();
          return;
        }
        const long = helping > 0 && performance.now() - helping >= LONG_MS;
        helping = 0;
        await help(long);
      } else if (name === "mark") {
        if (pressed) {
          if (marking) return;
          marking = { asked: false };
          marking.timer = setTimeout(() => {
            if (!canType()) return;
            marking.asked = true;
            ask();
            render();
          }, HOLD_MS);
          return;
        }
        const was = marking;
        marking = null;
        if (!was) return;
        clearTimeout(was.timer);
        if (!was.asked) await mark();
      } else if (!pressed) return;
      else if (name === "pin") pin();
      else if (name === "hide") ui.hidden = !ui.hidden;
      else if (name === "coach" && ui.m && isTalk(ui.m)) talk.mute(ui.m);
      else if (name === "back" && ui.m) back(ui.m);
      else if (name === "finish" && ui.m) await finish(ui.m);
      else if (name === "end" && ui.m) await end();
      else if (/^[1-9]$/.test(name)) await choose(+name);
      render();
    }

    function back(m) {
      if (isTalk(m)) return talk.back(m);
      if (timeOnly(m) || !list(m).length) return;
      if (ui.open === "line" && ui.what === "now") go(m, ui.at.s - 1);
      show("line", "now");
    }

    // The key that ends it asks first; the same key again is the answer.
    let asked = 0;
    async function finish(m) {
      if (isTalk(m)) {
        ui.hidden = false;
        if (!ui.ending) return (ui.ending = true);
        return end();
      }
      if (now() - asked < NOTICE) return end();
      asked = now();
      say("⌥⇧0 again ends it");
    }

    async function end() {
      try {
        take(await rpc("zephyr.meeting_end", { id: ui.m.id }));
      } catch (_) {
        say("Not ended · not connected");
      }
    }

    // ---- drawing ----

    const clockText = (m) => {
      const r = left(m);
      return r <= 0 ? "+" + Math.floor(-r / 60) + " min" : minutes(r);
    };

    function mode(m) {
      const ai = isCode(m) && may(m, "plan");
      const name = ui.offline ? "Offline" : waits(m) ? "Ask them first" : practice(m) ? (ai ? "Practice · AI on" : "Practice") : ai ? "AI on · they know" : isCode(m) ? "Approved aids" : "Notes";
      return name + (ui.mic ? " · Mic on" : "");
    }

    function pillOf() {
      if (ui.out) return { cue: "Sign in to Zephyr" };
      const m = ui.m;
      if (!m) {
        if (ui.notice) return { cue: ui.notice.text, say: true };
        return ui.soon ? { cue: before(ui.soon)[0].starts || startsIn(ui.soon) } : null;
      }
      const only = timeOnly(m);
      const timed = !!m.minutes && may(m, "left");
      if (only && !timed) return null; // nothing is on: nothing shows
      const r = timed ? left(m) : Infinity;
      const bar = timed ? Math.max(0, Math.min(100, Math.round((r / (m.minutes * 60)) * 100))) : undefined;
      const min = timed ? clockText(m) : "";
      if (only) return { only, min, bar, say: r <= lateAt(m), mode: ui.offline ? "Offline" : "" };
      const item = here(m);
      const cue = ui.notice ? ui.notice.text : item ? cut(item.name, 17) : question(m) ? cut(upper(question(m)[0]), 17) : "";
      return { mode: mode(m), ai: isCode(m) && may(m, "plan"), wide: isCode(m), mic: ui.mic, cue, say: !!ui.notice, min: ui.notice && /min left|talked/.test(cue) ? "" : min, bar };
    }
    const startsIn = (m) => (m.plan_at > now() + 30 ? "Starts in " + minutes(m.plan_at - now()) : "Starts now");

    function lineOf(m) {
      if (m && waits(m) && !ui.open) return { top: "Ask the test supervisor", cue: "Say this first", rest: "“" + window.ZephyrFeatures.sentence(m.kind, m.aids) + "”", foot: "⌥⇧1: they said yes · ⌥⇧2: no" };
      if (ui.what === "req") {
        const { all, next } = unchecked(m);
        if (!next) return null;
        const l = split(next.text);
        return { top: "Did you do this? " + (all.indexOf(next) + 1) + " of " + all.length, cue: l.cue, rest: l.rest, foot: "⌥⇧Space: yes · ⌥⇧/: not yet" };
      }
      if (ui.what !== "now") return ui.say;
      const item = m && here(m);
      const at = ui.at;
      const asked = m && question(m);
      if (!item && asked) return { top: "They asked", cue: upper(asked[0]), rest: asked.slice(1).join(" + ") };
      if (!item) return m && ui.field ? { top: "They ask", cue: "Type two or three words", rest: "" } : null;
      const n = item.beats.length;
      const b = Math.min(at.b, n - 1);
      const beat = item.beats[b];
      const all = list(m);
      let top;
      let ai = null;
      if (isCode(m)) {
        top = item.top || item.name;
        if (item.stage === "Code" && hinted(m)) {
          const got = ui.rungs[3];
          ai = aiTag(got, 5) + " · step " + (item.i + 1) + " of " + got.steps.length;
        }
      } else if (asked) top = "They asked: " + asked.join(" + ");
      else if (item.top) top = item.top;
      else top = at.s + 1 + " of " + all.filter((x) => !x.aside).length;
      return { top, ai, cue: beat.cue, rest: beat.rest };
    }

    const G = "⌥⇧G";
    // The card for now: where you are in the call, the stories, the requirements while reading, the
    // steps while writing. `rows`: [{text, state, n, small, fits, sub}].
    function cardOf(m) {
      if (ui.what === "rung" && ui.say) return ui.say;
      if (!m) return ui.soon ? beforeCard(ui.soon) : null;
      const at = ui.at;
      const all = list(m);
      const item = here(m);
      if (!isCode(m)) {
        if (!item) return question(m) && { title: "They asked", rows: question(m).map((text) => ({ text: upper(text), state: "on" })) };
        const marks = (m.notes || []).filter((n) => !n.text.trim()).length;
        const state = (i) => (i === at.s ? "on" : at.seen.includes(i) ? "seen" : "");
        const asked = question(m);
        const title = asked ? "They asked: " + asked.join(" + ") : null;
        // A few rows at a time, the one on now in view, opened to the whole sentence.
        const from = Math.max(0, Math.min(all.length - o.rows, at.s - 2));
        const rows = all.slice(from, from + o.rows).map((x, k) => ({ n: from + k + 1, text: x.name, state: state(from + k), small: from + k === at.s ? x.beats[0].rest || (x.beats[0].cue === x.name ? "" : x.beats[0].cue) : "" }));
        return { title, rows, foot: (marks ? "Marked " + marks + " · " : "") + (ui.kept ? G + " closes" : "⌥⇧/ moves down · " + G + " keeps this open") };
      }
      const st = item ? item.stage : "Read";
      const ex = example(m);
      if (st === "Example" && ex) return { title: "Example", rows: [{ state: "on", text: ex[0] + " → " + ex[1] }] };
      const reqs = unchecked(m).all.filter((x) => !x.check);
      const own = steps(m);
      const byNumber = o.numbers ? "Its number checks it off" : G + " goes through them one by one";
      const ticked = (list) => list.map((x, i) => ({ n: x.done ? "✓" : o.numbers ? i + 1 : "○", text: x.text, state: x.done ? "seen" : "" }));
      if (st === "Test" && may(m, "checks") && checksOf(m).length) {
        const checks = unchecked(m).all.filter((x) => x.check);
        return Object.assign({ title: "Before you hand in", rows: ticked(checks), ticks: checks, foot: byNumber }, openReqs(reqs));
      }
      if (st === "Code" && own.length) {
        const rows = own.map((s, i) => ({ n: i + 1, text: s.cue + (s.rest ? " " + s.rest.replace(/^… /, "") : ""), state: i === item.i ? "on" : i < item.i ? "seen" : "" }));
        return Object.assign({ ai: hinted(m) ? aiTag(ui.rungs[3], 5) : null, title: hinted(m) ? "All the steps" : "My steps", rows }, openReqs(reqs));
      }
      if (!reqs.length) return own.length ? { title: "My steps", rows: own.map((s, i) => ({ n: i + 1, text: s.cue, state: "" })) } : null;
      return { title: "Requirements " + reqs.filter((x) => x.done).length + " of " + reqs.length, rows: ticked(reqs), ticks: reqs, foot: byNumber, underTitle: "My steps", under: own.length ? own.map((s) => ({ n: "·", text: s.cue, state: "" })) : null };
    }

    // The requirements not checked off yet, by name: two at most, then how many more.
    function openReqs(reqs) {
      if (!reqs.length) return {};
      const open = reqs.filter((x) => !x.done);
      if (!open.length) return { more: "All " + reqs.length + " requirements checked" };
      return { under: open.slice(0, 2).map((x) => ({ n: "○", text: x.text, state: "" })), more: open.length > 2 ? "and " + (open.length - 2) + " more" : null };
    }

    // Before the start, held: who it is, what for, and what was promised last time or for today.
    function beforeCard(m) {
      const owed = (m.promised || []).concat((m.cards || []).filter((c) => c.todo).map((c) => c.text));
      const rows = [
        ...(m.purpose ? [["Your goal", m.purpose]] : []),
        ...[...new Set(owed)].slice(0, 3).map((t) => ["You promised", t]),
        ...(m.owed ? [["They promised", m.owed]] : []),
      ];
      return { title: (m.person || m.title) + " · " + startsIn(m).toLowerCase(), rows: rows.map(([small, text]) => ({ text, small, state: "" })) };
    }

    function drawPill(p, split) {
      if (!p) return [];
      const make = () => el("div", "zh-pill" + (p.wide ? " wide" : "") + (p.mic ? " mic" : "") + (p.only ? " only" : "") + (p.say ? " say" : "") + (p.min === undefined ? " plain" : ""));
      const one = make();
      const two = split ? make() : one;
      if (split) {
        one.classList.add("half");
        two.classList.add("half");
        one.style.right = "calc(100% - " + (split.left - 6) + "px)";
        two.style.left = split.left + split.width + 6 + "px";
      }
      if (p.mode) one.append(el("span", "mode" + (p.ai ? " ai" : ""), p.mode));
      if (p.cue) two.append(el("span", "cue", p.cue));
      if (p.min) two.append(el("span", "min", p.min));
      if (p.bar !== undefined) {
        const bar = el("i", "left");
        bar.style.width = p.bar + "%";
        two.append(bar);
      }
      return [one, two].filter((n, i) => n.childNodes.length && (i === 0 || split));
    }

    function drawLine(l, old, field) {
      if (!l) return [];
      const n = el("div", "zh-line" + (old ? " old" : ""));
      if (l.ai) n.append(el("span", "ai-tag", l.ai));
      else if (l.top) n.append(el("p", "top", l.top));
      n.append(el("p", "big" + (l.code ? " mono" : ""), l.cue));
      if (l.rest) n.append(el("p", "rest", l.rest));
      if (l.foot) n.append(el("p", "foot", l.foot));
      if (field) {
        const f = el("input", "zh-field");
        f.placeholder = "What did they ask? part 1 / part 2";
        f.setAttribute("aria-label", "What did they ask?");
        f.maxLength = 200;
        for (const [k, v] of [["autocomplete", "off"], ["autocorrect", "off"], ["autocapitalize", "off"], ["spellcheck", "false"]]) f.setAttribute(k, v);
        f.addEventListener("keydown", async (event) => {
          event.stopPropagation();
          if (event.isComposing) return;
          if (event.key === "Escape") ui.field = false;
          else if (event.key !== "Enter") return;
          else if (f.value.trim()) await mark(f.value.trim());
          else ui.field = false;
          render();
        });
        n.append(f);
        setTimeout(() => f.focus({ preventScroll: true }), 0);
      }
      return [n];
    }

    function rowOf(r) {
      const li = el("li", r.state || "");
      if (r.n !== undefined) li.append(el("span", "n", String(r.n)));
      const d = el("div");
      d.append(clean(r.text));
      if (r.small) d.append(el("small", "", r.small));
      li.append(d);
      return li;
    }

    function drawCard(c) {
      if (!c) return [];
      const n = el("div", "zh-card" + (ui.kept ? " kept" : "") + (c.code ? " mono" : ""));
      const rows = (items) => {
        const list = el("ol");
        list.append(...items.map(rowOf));
        n.append(list);
      };
      if (c.ai) n.append(el("span", "ai-tag", c.ai));
      if (c.title) n.append(el("h4", "", c.title));
      if (c.rows) rows(c.rows);
      if (c.code) {
        const pre = el("pre");
        c.code.replace(/\s+$/, "").split("____").forEach((part, i) => {
          if (i) pre.append(el("u", "", " ? "));
          pre.append(part);
        });
        n.append(pre);
      }
      if (c.foot) n.append(el("p", "foot", c.foot));
      if (c.under) {
        n.append(el("h4", "more", c.underTitle || "Not checked yet"));
        rows(c.under);
      }
      if (c.more) n.append(el("p", "foot", c.more));
      return [n];
    }

    // The screen as the desktop app sees it: the menu bar's height, and the notch in the page's
    // points. `menu`: whether the menu bar is on show. macOS does not tell where its icons are, so
    // the pill goes right below it, and to the very top (split around a notch) over a full-screen
    // window. In a preview the box says where (`--top`).
    let screen = null;
    const drawn = {};

    function render() {
      const m = ui.m;
      const on = !ui.hidden;
      const old = !!ui.open && !ui.held && !ui.kept && !ui.field && now() - ui.since >= DIM;
      const split = screen && screen.notch && !screen.menu ? screen.notch : null;
      box.classList.toggle("coding", !!(m || ui.soon) && isCode(m || ui.soon));
      const iv = !ui.out && !!(m || ui.soon) && isTalk(m || ui.soon);
      box.classList.toggle("iv", iv);
      if (iv) return renderTalk(m);
      if (screen) box.style.setProperty("--top", (screen.menu ? screen.bar + 2 : Math.max(1, Math.round((screen.bar - 32) / 2))) + "px");
      const pill = on ? pillOf() : null;
      const line = on && (ui.open === "line" || (m && waits(m) && !ui.open)) ? lineOf(m) : null;
      const card = on && ui.open === "card" ? cardOf(m) : null;
      put("pill", [pill, split], () => drawPill(pill, split));
      put("line", [line, old, ui.field], () => drawLine(line, old, ui.field));
      put("card", [card, ui.kept], () => drawCard(card));
      const live = !!m && !timeOnly(m);
      const told = { mic: live && !!m.mic, coach: {}, live, numbers: live && ((!!card && ui.what === "now") || (waits(m) && !ui.open)), type: ui.field && !!line, hidden: ui.hidden };
      tell(told);
      if (o.drawn) o.drawn({ pill, line, card });
    }

    // Drawn only when it changes: nothing flickers, a word being typed stays whole, and a screen
    // reader hears a line once.
    function put(slot, state, nodes) {
      const next = JSON.stringify(state);
      if (drawn[slot] === next) return;
      drawn[slot] = next;
      slots[slot].replaceChildren(...nodes());
    }
    function tell(told) {
      if (drawn.told === JSON.stringify(told)) return;
      drawn.told = JSON.stringify(told);
      o.core(told);
    }

    // An interview's three shapes: the band, the card for now and the rest of the answer.
    function renderTalk(m) {
      if (screen) box.style.setProperty("--top", (screen.menu || screen.notch ? screen.bar + 4 : 6) + "px");
      const [band, card, rest] = m ? [talk.band(m), talk.cardOf(m), talk.restOf(m)] : talk.soon(ui.soon, (ui.open === "line" && ui.what === "pre") || !!ui.held);
      const tied = card && band && band.steps && band.steps.length && card.tie !== undefined ? card.tie : -1;
      put("pill", ["iv", band, tied], () => talk.drawBand(band, tied));
      put("line", ["iv", card], () => talk.drawCard(card));
      put("card", ["iv", rest], () => talk.drawRest(rest));
      const live = !!m;
      const coach = live ? talk.wants(m) : {};
      if (coach.words) ui.listened = m.id;
      if (live) ui.texts = coach.texts;
      tell({ mic: live && (!!m.mic || (!coach.rest && (coach.words || talk.on(m, "loud")))), coach, live, numbers: live && !!card && !ui.ending && talk.numbers(m), type: ui.field && !!card, hidden: ui.hidden });
      if (o.drawn) o.drawn(talk.plain(m, band, card, rest));
    }

    const talk = window.ZephyrInterview({ ui, o, rpc, el, clean, cut, parts, upper, nameOf, now, left, clock: clockText, say, keep, rung, render, take, mark, starts: startsIn, shown });

    if (options.meeting) {
      ui.m = options.meeting;
      ui.at = place(ui.m);
      render();
    }
    return {
      ui, key, tick, take, leave, render, say, rung, voice,
      tap: async () => { await tap(); render(); },
      hold,
      release: () => { if (ui.held) release(); render(); },
      goto: (s) => { go(ui.m, s); render(); },
      // The cards of an interview its list of nine has no room for.
      leftOut: () => (ui.m && isTalk(ui.m) ? talk.leftOut(ui.m) : []),
      // For the preview of an interview: its story `i`, open at a step, or the list of them all.
      story: (i, step) => { Object.assign(ui.at, i === null ? { view: "list", step: -1 } : { view: "say", card: i, step, since: now(), took: [] }); render(); },
      screen: (told) => { screen = Object.assign({ bar: 24, notch: null, menu: true }, screen, told); render(); },
      needsSteps: () => ui.m && isCode(ui.m) && ladder(ui.m) && ui.at.rung >= 3,
    };
  }

  window.ZephyrHud = ZephyrHud;
  window.ZephyrHud.split = split;
  window.ZephyrHud.parts = parts;

  // ---- the desktop HUD's own page ----

  const page = document.getElementById("hud");
  if (!page) return;

  const net = { ws: null, next: 1, waiting: new Map(), wait: 1000, asked: false };
  // Tells the desktop app something: a navigation it cancels and reads (hud/src/page.js). In a plain
  // browser, as in the tests, there is no app, and every key is the page's own.
  const app = window.zephyrHud;
  const core = (message) => app && app.tell && app.tell(message);
  const shown = (id, note, how) => rpc("zephyr.meeting_shown", { id, note, how }).catch(() => null);
  const hud = ZephyrHud(page, { rpc, shown, core, find: read, keep: true, numbers: !app || !!app.types, types: !app || !!app.types });
  const { ui } = hud;

  function rpc(method, params) {
    return new Promise((resolve, reject) => {
      if (!net.ws || net.ws.readyState !== WebSocket.OPEN) return reject(new Error("offline"));
      const id = net.next++;
      net.waiting.set(id, { resolve, reject });
      net.ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params: params || {} }));
    });
  }

  async function connect() {
    const again = () => {
      setTimeout(connect, net.wait);
      net.wait = Math.min(net.wait * 2, 15000);
    };
    try {
      // A refused upgrade's status cannot be read, so the session is checked first.
      const res = await fetch("/api/push/key", { credentials: "same-origin" });
      ui.out = res.status === 401;
      if (ui.out) {
        // Once: closing that window means not now.
        if (!net.asked) core({ open: "signin" });
        net.asked = true;
        net.wait = 3000;
        hud.render();
        return again();
      }
    } catch (_) {
      return again();
    }
    const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/api/ws");
    net.ws = ws;
    ws.onopen = () => {
      net.wait = 1000;
      net.asked = false;
      ui.offline = false;
      rpc("zephyr.meeting_watch").catch(() => null); // an older server: every 10 seconds, as before
      read();
    };
    ws.onmessage = (frame) => {
      const got = JSON.parse(frame.data);
      if (got.method === "zephyr.meeting_changed") return changed(got.params);
      const one = net.waiting.get(got.id);
      if (!one) return;
      net.waiting.delete(got.id);
      if (got.error) one.reject(new Error(got.error.message));
      else one.resolve(got.result);
    };
    ws.onclose = () => {
      net.ws = null;
      ui.offline = true;
      for (const one of net.waiting.values()) one.reject(new Error("offline"));
      net.waiting.clear();
      hud.render();
      again();
    };
  }

  // Another page changed a meeting: read at once, and what follows within a second together; a question
  // never waits.
  let busy = null;
  function changed(what) {
    if (what.shown || (ui.m && what.id && what.id !== ui.m.id)) return;
    if (what.note) return void read();
    if (busy) return void (busy.again = true);
    const mine = (busy = { again: false });
    read();
    setTimeout(() => {
      busy = null;
      if (mine.again) changed({});
    }, 1000);
  }

  // Reads the live meeting, or finds one: the newest live one, else a prep about to start.
  async function read() {
    try {
      let id = ui.m && ui.m.id;
      if (!id) {
        const all = (await rpc("zephyr.meeting_list")).meetings;
        const live = all.find((m) => m.phase === "live");
        const soon = live ? null : all.filter((m) => m.phase === "prep" && m.plan_at && m.plan_at - now() < SOON && now() - m.plan_at < BREAK)
          .sort((a, b) => a.plan_at - b.plan_at)[0] || null;
        ui.soon = soon && (await rpc("zephyr.meeting_get", { id: soon.id, view: "hud" }));
        id = live && live.id;
      }
      if (id) hud.take(await rpc("zephyr.meeting_get", { id }));
      // After a start of the HUD: the steps opened before are read again.
      if (hud.needsSteps()) await hud.rung(ui.m, 3);
    } catch (error) {
      if (error.message === "no such meeting") hud.leave();
    }
    hud.render();
  }

  window.addEventListener("zephyr:key", (event) => hud.key(event.detail.key, event.detail.down));
  window.addEventListener("zephyr:voice", (event) => hud.voice(event.detail));
  hud.screen(window.zephyrScreen); // the app's, before the first pill is drawn
  window.addEventListener("zephyr:screen", (event) => hud.screen(event.detail));
  setInterval(hud.tick, 1000);
  setInterval(() => net.ws && read(), POLL * 1000);
  setInterval(() => core({ ready: true }), 60000); // a screen plugged in or out moves the HUD
  core({ ready: true });
  connect();
})();
