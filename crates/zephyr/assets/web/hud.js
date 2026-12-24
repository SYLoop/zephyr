// The desktop HUD's page (hud/, docs/hud.md): the live meeting as three shapes over the call or the
// editor. The pill always says the mode, where you are and the time; a tap of Option+Shift+Space
// shows two lines, the next thing to say or the step on now; holding it shows the whole card.
// The keys come from the HUD's core as `zephyr:key` events, and the window itself takes no clicks
// (but for a card kept open), so nothing here has a button. Logging in, prep and the wrap-up are
// the web app's, in an ordinary window.
//
// The rules are the web app's (DESIGN §4.27): hints and answers only in practice with hints on, and
// the pill says so all the while; a real test without the proctor's approval shows the time and
// nothing else. The HUD speaks English. Nothing moves, blinks or makes a sound, and only what the
// clock knows is said unasked, in the pill, for 20 seconds.
"use strict";

(() => {
  const HOLD_MS = 350;
  const DIM = 20; // seconds until a line nobody presses again goes dim,
  const FOLD = 60; // and until it folds back into the pill
  const NOTICE = 20;
  const LONG_STEP = 12 * 60;
  const BREAK = 20 * 60;
  const SOON = 15 * 60; // how long before a planned start the pill says so
  const POLL = 10; // seconds between reads of the meeting: another device may change it

  // Sentences to read out as they stand.
  const AGAIN = ["“Sorry, could you say ", "that last part", " again?”"];
  const THINK = ["“Let me ", "think about that", " for a second.”"];
  const STAGES = {
    Read: ["Read it once. Say it back in ", "one sentence", "."],
    Example: ["Work one example ", "by hand", "."],
    Plan: ["Pick ", "one way", " before you type."],
    Test: ["Run the sample, then ", "one edge case", "."],
  };
  const STAR = ["Situation", "Task", "Action", "Result"];

  const $ = (id) => document.getElementById(id);
  const now = () => Date.now() / 1000;
  const hhmm = (unix) => new Date(unix * 1000).toTimeString().slice(0, 5);
  // Control and direction marks never reach the screen (app.js).
  const clean = (text) => String(text || "").replace(/[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "");

  const net = { ws: null, next: 1, waiting: new Map(), wait: 1000, out: false, asked: false };
  const ui = {
    m: null, // the live meeting
    soon: null, // the prep whose start is near
    open: "", // "" | "line" | "card"
    what: "", // on the line: "now" | "say" | "rung" | "start"; on the card: "now" | "rung"
    say: null, // the sentence or rung on the line: {top, text}
    since: 0, // when the line or card was opened or pressed last
    held: null, // while the key is held: what was open before
    pinned: false,
    hidden: false,
    notice: null, // {text, until, late}
    told: {}, // clock notices given already, by name
    rungs: {}, // the ladder's answers read so far, by rung (and card)
    at: null, // this meeting's own place, kept on this Mac: see `place`
  };

  // ---- the socket (the attach protocol, as app.js speaks it) ----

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
      net.out = res.status === 401;
      if (net.out) {
        // Once: closing that window means not now.
        if (!net.asked) core({ open: "signin" });
        net.asked = true;
        net.wait = 3000;
        render();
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
      read();
    };
    ws.onmessage = (frame) => {
      const got = JSON.parse(frame.data);
      const one = net.waiting.get(got.id);
      if (!one) return;
      net.waiting.delete(got.id);
      if (got.error) one.reject(new Error(got.error.message));
      else one.resolve(got.result);
    };
    ws.onclose = () => {
      net.ws = null;
      for (const one of net.waiting.values()) one.reject(new Error("offline"));
      net.waiting.clear();
      render();
      again();
    };
  }

  // Tells the HUD's core something: a navigation it cancels and reads (hud/src/page.js). In a plain
  // browser, as in the tests, there is no core.
  const core = (message) => window.zephyrHud && window.zephyrHud.tell && window.zephyrHud.tell(message);

  // Reads the live meeting, or finds one: the newest live one, else a prep about to start.
  async function read() {
    try {
      let id = ui.m && ui.m.id;
      if (!id) {
        const list = (await rpc("zephyr.meeting_list")).meetings;
        const live = list.find((m) => m.phase === "live");
        ui.soon = live ? null : list.filter((m) => m.phase === "prep" && m.plan_at && m.plan_at - now() < SOON && now() - m.plan_at < BREAK)
          .sort((a, b) => a.plan_at - b.plan_at)[0] || null;
        if (ui.soon) ui.soon = await rpc("zephyr.meeting_get", { id: ui.soon.id });
        id = live && live.id;
      }
      if (id) take(await rpc("zephyr.meeting_get", { id }));
      // After a start of the HUD: the steps opened before are read again.
      if (ui.m && isCode(ui.m) && ladder(ui.m) && ui.at.rung >= 3) await rung(ui.m, 3);
    } catch (error) {
      if (error.message === "no such meeting") leave();
    }
    render();
  }

  function leave() {
    Object.assign(ui, { m: null, soon: null, open: "", what: "", say: null, held: null, pinned: false, notice: null, told: {}, rungs: {}, at: null });
  }

  function take(m) {
    if (m.phase !== "live") {
      if (ui.m) core({ open: "wrap", id: m.id }); // it ended: the wrap-up is the ordinary window's
      return leave();
    }
    if (!ui.m || ui.m.id !== m.id) {
      leave();
      ui.at = stored(m);
    }
    ui.m = m;
    // The card another device moved to is the one on now here too.
    if (m.kind !== "coding" && ui.at.cur !== m.cur) {
      ui.at.cur = m.cur;
      go(Math.max(0, items(m).findIndex((i) => i.card === m.cur)));
    }
  }

  // This meeting's place on this Mac: the item on now and since when, the highest rung opened here
  // and the last mark. The daemon keeps the card (`cur`); steps and stages are only the HUD's.
  function stored(m) {
    let at = null;
    try {
      at = JSON.parse(localStorage.getItem("zephyr-hud"));
    } catch (_) {
      // none, or not ours
    }
    return at && at.id === m.id ? at : { id: m.id, pos: 0, since: now(), rung: 0, cur: m.cur };
  }

  function keep() {
    try {
      localStorage.setItem("zephyr-hud", JSON.stringify(ui.at));
    } catch (_) {
      // a full or closed store: the place is only lost at the next start
    }
  }

  function go(pos) {
    if (pos !== ui.at.pos) {
      ui.at.pos = pos;
      ui.at.since = now();
      ui.at.help = 0;
      delete ui.told.step;
    }
    keep();
  }

  // ---- what the meeting is ----

  const isCode = (m) => m.kind === "coding";
  const practice = (m) => m.play === "practice";
  // A real test without the proctor's approval: the time, and no key does anything.
  const timeOnly = (m) => isCode(m) && !practice(m) && !m.accom;
  const ladder = (m) => practice(m) && m.assist && (!isCode(m) || !!(m.problem && m.problem.id));
  const tone = (m) => (m.kind === "chat" ? "notes" : practice(m) ? "prac" : m.accom ? "aid" : "real");

  function tag(m) {
    if (m.kind === "chat") return "○ Notes only";
    if (practice(m)) return m.assist ? "Practice · hints on" : "Practice";
    if (m.accom) return "Real · aids approved";
    return isCode(m) ? "Real" : "Real · my notes";
  }

  // `text` with its keyword bold; without one, what follows a colon, else all of it.
  function bold(text, kw) {
    const t = clean(text);
    const at = kw ? t.indexOf(kw) : -1;
    if (at >= 0) return [t.slice(0, at), kw, t.slice(at + kw.length)];
    const colon = t.indexOf(": ");
    if (colon > 0 && colon < t.length - 2) return [t.slice(0, colon + 2), t.slice(colon + 2), ""];
    return t.length <= 34 ? ["", t, ""] : [t, "", ""];
  }

  // A card in two or three words, for the pill and the card's list.
  function short(card) {
    const text = clean(card.kw || card.text.split(/[:.,;?!]/)[0]).trim();
    if (text.length <= 24) return text;
    const cut = text.slice(0, 24);
    return (cut.includes(" ") ? cut.slice(0, cut.lastIndexOf(" ")) : cut) + "…";
  }

  // A story card's parts: written with " / " or " → " between them, else its sentences.
  function parts(text) {
    const t = clean(text);
    const by = t.split(/\s+(?:\/|→)\s+/).map((s) => s.trim()).filter(Boolean);
    if (by.length > 1) return by;
    return (t.match(/[^.!?]+[.!?]*/g) || [t]).map((s) => s.trim()).filter(Boolean);
  }

  const steps = (m) => {
    const rung = ui.rungs[3];
    // The problem's own pseudocode once its rung is open, else the steps the owner wrote.
    if (rung && ladder(m) && ui.at.rung >= 3) return rung.steps.map((s) => ({ text: [s.pre, s.kw, s.post] }));
    return (m.cards || []).map((c) => ({ text: bold(c.text, c.kw) }));
  };

  // What taps go through, in order: a chat's cards, each story's parts, or a problem's stages with
  // the steps in the middle. Questions they may ask are no part of it: they come up when picked.
  function items(m) {
    const cards = m.cards || [];
    if (isCode(m)) {
      if (timeOnly(m)) return [];
      const stage = (name) => ({ st: name, stage: name, text: STAGES[name] });
      const own = steps(m);
      const code = own.map((s, i) => ({ st: "Code " + (i + 1) + "/" + own.length, stage: "Code", text: s.text, n: own.length, i }));
      return [stage("Read"), stage("Example"), stage("Plan"), ...(code.length ? code : [{ st: "Code", stage: "Code", text: ["Write the ", "smallest version", " that runs."] }]), stage("Test")];
    }
    const mine = cards.map((c, i) => [c, i]).filter(([c]) => c.tag !== "they_ask");
    const picked = cards[m.cur];
    const asked = picked && picked.tag === "they_ask" ? [{ st: "Answer", card: m.cur, text: bold(picked.text, picked.kw), top: "They asked" }] : [];
    if (m.kind === "chat") {
      const all = mine.map(([c, i], at) => ({ st: at + 1 + "/" + mine.length + " " + short(c), name: short(c), card: i, text: bold(c.text, c.kw), top: c.todo ? "You promised" : "Your cue card", n: mine.length, i: at }));
      return all.concat(asked);
    }
    return mine.flatMap(([c, i]) => {
      const all = parts(c.text);
      return all.map((text, at) => {
        const name = all.length === 4 ? STAR[at] : all.length > 1 ? "Part" : short(c);
        const text3 = bold(text, c.kw);
        return { st: all.length > 1 ? name + " " + (at + 1) + "/" + all.length : name, name: text, card: i, text: all.length === 4 ? [name + ": ", text3.join(""), ""] : text3, n: all.length, i: at };
      });
    }).concat(asked);
  }

  function here(m) {
    const all = items(m);
    // Only what is shown stops at the last: after a start the steps come later than the place.
    return all[Math.min(ui.at.pos, all.length - 1)];
  }

  // The question being answered: what the owner typed while it was asked (in the app or on the
  // phone), in their two or three words.
  function question(m) {
    const typed = (m.notes || []).filter((n) => n.text.trim() && n.at >= ui.at.since - 120).pop();
    return typed ? "They asked: " + clean(typed.text) : null;
  }

  // ---- the clock ----

  const spent = (m) => now() - (m.call_at || m.started);
  const left = (m) => m.minutes * 60 - spent(m);
  const minutes = (secs) => Math.max(1, Math.round(secs / 60)) + " min";

  // What is still to be brought up on a call.
  function pending(m) {
    const rest = items(m).filter((i) => i.top !== "They asked").slice(ui.at.pos + 1);
    const ask = rest.find((i) => m.cards[i.card].tag === "my_q") || rest[0];
    return ask ? ask.name : null;
  }

  function say(text, late) {
    ui.notice = { text, until: now() + NOTICE, late: !!late };
  }

  // What the clock says unasked, each once. Late as the clock runs out, a step too long, a break.
  function tick() {
    const m = ui.m;
    if (ui.notice && now() > ui.notice.until) ui.notice = null;
    if (m) {
      const rest = left(m);
      const mark = isCode(m) && m.minutes > 20 ? 10 : 5;
      const once = (name, when, text) => {
        if (!when || ui.told[name]) return;
        ui.told[name] = true;
        const said = text();
        if (said) say(said, true);
      };
      once("over", rest <= 0, () => "Time is up");
      once("late", rest > 0 && rest <= mark * 60, () => {
        const start = minutes(rest) + " left";
        if (timeOnly(m)) return null; // the pill shows it already
        if (isCode(m)) return start + " · test what you have";
        if (m.kind === "chat") return start + (pending(m) ? " · not asked yet: " + pending(m) : "");
        const ask = (m.cards || []).find((c) => c.tag === "my_q" && !c.done);
        return start + (ask ? " · ask: " + short(ask) : "");
      });
      const aids = isCode(m) && !timeOnly(m);
      once("step", aids && rest > 0 && now() - ui.at.since >= LONG_STEP && !["Test"].includes((here(m) || {}).stage), () => minutes(now() - ui.at.since) + " on this step");
      const breaks = Math.floor(spent(m) / BREAK);
      if ((aids || m.accom) && rest > 0) once("break" + breaks, breaks > 0 && spent(m) % BREAK < 60, () => breaks * 20 + " min in · 1 min break?");
    }
    if (ui.open && ui.held === null && !ui.pinned && now() - ui.since >= FOLD) close();
    render();
  }

  // ---- the keys ----

  function close() {
    ui.open = "";
    ui.what = "";
    ui.say = null;
  }

  function open(shape, what, text) {
    ui.open = shape;
    ui.what = what;
    ui.say = text || null;
    ui.since = now();
    ui.notice = null;
  }

  // A tap: the line for now; again while it is fresh, the next one; past the last it folds.
  async function tap() {
    if (!ui.m) return start();
    const m = ui.m;
    if (timeOnly(m)) return;
    const all = items(m);
    if (!all.length) return say("No cards · write some in Zephyr");
    const fresh = ui.open === "line" && ui.what === "now" && now() - ui.since < DIM;
    if (fresh) {
      if (ui.at.pos >= all.length - 1) return close();
      go(ui.at.pos + 1);
      const card = all[ui.at.pos].card;
      if (card !== undefined && card !== m.cur) {
        m.cur = ui.at.cur = card;
        keep();
        rpc("zephyr.meeting_set", { id: m.id, cur: card }).catch(() => null);
      }
    }
    open("line", "now");
  }

  // Before the call: the first words, then a second tap starts the clock.
  async function start() {
    const m = ui.soon;
    if (net.out) return core({ open: "signin" });
    if (!m) return core({ open: "app" });
    if (!(ui.open === "line" && ui.what === "start")) {
      const first = (m.cards || []).find((c) => !c.tag);
      const name = clean(m.person).split(" ")[0];
      const text = m.kind !== "chat" ? (first && !isCode(m) ? bold(first.text, first.kw) : STAGES.Read) : ["“Hi" + (name ? " " + name : "") + ", ", "thanks for making time", ".”"];
      return open("line", "start", { top: starts(m), text, foot: "Tap again when it begins" });
    }
    close();
    try {
      await rpc("zephyr.meeting_start", { id: m.id });
      take(await rpc("zephyr.meeting_set", { id: m.id, call_start: true }));
    } catch (_) {
      say("Could not start · open Zephyr");
    }
  }

  const starts = (m) => (m.plan_at > now() + 30 ? "Starts in " + minutes(m.plan_at - now()) : "Starts now");

  // Option+Shift+/: help, one step deeper each time. Only this key opens a deeper hint, so
  // pressing the other in a hurry never opens an answer.
  async function help() {
    const m = ui.m;
    if (!m || timeOnly(m)) return;
    if (m.kind === "chat") return open("line", "say", { top: "Say this", text: AGAIN });
    if (!isCode(m)) {
      ui.at.help = (ui.at.help || 0) + 1;
      // Words to buy time first; the hints after them, in practice.
      if (!ladder(m) || ui.at.help === 1) return open("line", "say", { top: "Take one breath, then say", text: THINK });
      const got = await rung(m, Math.min(3, ui.at.help - 1));
      if (got) open("line", "say", { top: "Practice hint " + got.rung + " of 3", text: [got.pre, got.kw, got.post] });
      return;
    }
    if (!ladder(m)) {
      if (practice(m)) return say(m.problem && m.problem.id ? "Hints are off · turn them on in Zephyr" : "No hints for your own problem");
      return open("card", "now"); // approved aids: where you were, never a hint
    }
    const got = await rung(m, Math.min(5, ui.at.rung + 1));
    if (!got) return;
    ui.at.rung = Math.max(ui.at.rung, got.rung);
    if (got.rung === 3) go(3); // the first step of the pseudocode
    else if (got.rung < 3 && ui.at.pos < 2) go(2);
    keep();
    if (got.rung === 1) return open("line", "say", { top: "Nudge", text: [got.pre, got.kw, got.post] });
    if (got.rung === 3) return open("line", "now");
    open("card", "rung", got);
  }

  // One rung of the ladder. The daemon refuses it outside practice with hints on, whatever is here.
  async function rung(m, n) {
    const key = isCode(m) ? n : m.cur + ":" + n;
    if (ui.rungs[key]) return ui.rungs[key];
    try {
      const got = await rpc("zephyr.meeting_ladder", isCode(m) ? { id: m.id, rung: n } : { id: m.id, rung: n, q: m.cur });
      if (!ui.m || ui.m.id !== m.id) return null;
      return (ui.rungs[key] = got);
    } catch (_) {
      say("Not connected · try again");
      return null;
    }
  }

  // Option+Shift+M: a mark, for a thought to come back to. The pill says when.
  async function mark() {
    const m = ui.m;
    if (!m || timeOnly(m)) return;
    try {
      const { note } = await rpc("zephyr.meeting_note", { id: m.id, text: "" });
      m.notes.push(note);
      say((isCode(m) ? "Marked " : "Parked ") + hhmm(note.at));
    } catch (_) {
      say("Not marked · not connected");
    }
  }

  function pin() {
    if (!ui.m || timeOnly(ui.m)) return;
    ui.pinned = !ui.pinned;
    if (ui.pinned && ui.open !== "card") open("card", "now");
    else if (!ui.pinned) close();
  }

  let timer = null;
  let down = false;

  function hold() {
    if (!ui.m || timeOnly(ui.m) || ui.pinned) return;
    ui.held = { open: ui.open, what: ui.what, say: ui.say, since: ui.since };
    const rungCard = ui.open === "card" && ui.what === "rung";
    if (!rungCard) open("card", "now");
    render();
  }

  async function key({ key: name, down: pressed }) {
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
      if (ui.held) {
        const back = ui.held;
        ui.held = null;
        Object.assign(ui, back.open === "card" ? { open: "", what: "", say: null } : back);
      } else await tap();
    } else if (pressed) {
      if (name === "help") await help();
      else if (name === "mark") await mark();
      else if (name === "pin") pin();
      else if (name === "hide") ui.hidden = !ui.hidden;
    }
    render();
  }

  // ---- drawing ----

  function el(name, cls, text) {
    const node = document.createElement(name);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = clean(text);
    return node;
  }

  function rich(node, [pre, kw, post]) {
    node.append(clean(pre), el("strong", "", kw), clean(post));
    return node;
  }

  function pillOf() {
    const m = ui.m;
    if (net.out) return { tone: "real", tag: "Zephyr", st: "Sign in" };
    if (!m) return ui.soon ? { tone: tone(ui.soon), tag: ui.soon.kind === "chat" ? "○" : tag(ui.soon), st: ui.notice ? ui.notice.text : starts(ui.soon) } : ui.notice && { tone: "real", tag: "Zephyr", st: ui.notice.text };
    const rest = left(m);
    const late = rest <= (isCode(m) && m.minutes > 20 ? 600 : 300);
    const at = here(m);
    let st = timeOnly(m) ? (rest > 0 ? minutes(rest) + " left" : "") : at ? at.st : "";
    if (rest <= -60) st = "+" + Math.floor(-rest / 60) + " min" + (st ? " · " + st : "");
    if (!net.ws) st = "Offline" + (st ? " · " + st : "");
    if (ui.notice) st = ui.notice.text;
    return { tone: tone(m), tag: tag(m), st, late, bar: Math.max(0, Math.min(1, rest / (m.minutes * 60))), left: rest > 0 ? minutes(rest) + " left" : "time is up" };
  }

  function lineOf() {
    if (ui.what !== "now") return ui.say;
    const m = ui.m;
    const at = m && here(m);
    if (!at) return null;
    let top = at.top || null;
    if (m.kind === "interview") top = at.top || question(m) || "Your story";
    return { top, text: at.text, n: at.n > 1 ? at.n : 0, i: at.i };
  }

  const since = (secs) => (secs >= 60 ? minutes(secs) + " on this step" : null);

  function marked(m) {
    const last = (m.notes || []).filter((n) => !n.text.trim()).pop();
    return last ? (isCode(m) ? "mark " : "Parked ") + hhmm(last.at) : null;
  }

  // The card for now: where you are in the call or the story, the requirements while reading, the
  // steps while writing.
  function cardOf() {
    const m = ui.m;
    if (!m) return null;
    if (ui.what === "rung" && ui.say) {
      const got = ui.say;
      const foot = "Practice only · " + got.rung + " of 5";
      if (got.rung === 2) return { at: "side wide", title: "Which method?", vs: got.methods, foot };
      return { at: "side code", title: got.rung === 5 ? "Answer" : "Skeleton · fill the blanks", code: got.code, foot };
    }
    const at = here(m);
    if (m.kind === "chat") {
      const all = items(m).filter((i) => i.top !== "They asked");
      return { at: "top", two: all.length > 3, title: "Where you are", list: all.map((i) => ({ text: i.name, state: i.i === (at && at.i) ? "on" : i.i < (at ? at.i : 0) ? "past" : "" })), foot: marked(m) };
    }
    if (m.kind === "interview") {
      if (!at) return null;
      const all = items(m);
      const story = all.filter((i) => i.card === at.card);
      return { at: "top", title: short(m.cards[at.card]), list: story.map((i) => ({ text: i.name, state: i.i === at.i ? "on" : i.i < at.i ? "past" : "" })), foot: [question(m), marked(m)].filter(Boolean).join(" · ") || "Your story card" };
    }
    const reqs = (m.problem && m.problem.reqs) || [];
    if (reqs.length && at.stage !== "Code") {
      const done = m.reqs_done || [];
      const first = reqs.findIndex((_, i) => !done.includes(i));
      return { at: "side", title: "Requirements " + done.length + "/" + reqs.length, checks: true, list: reqs.map((text, i) => ({ text, state: done.includes(i) ? "past" : i === first ? "on" : "", done: done.includes(i) })), foot: m.problem.id ? "Split from the problem text" : "Lines you pasted" };
    }
    const code = items(m).filter((i) => i.stage === "Code");
    return { at: "side", title: "Steps", list: code.map((i) => ({ text: i.text.join(""), state: i.i === at.i ? "on" : i.i < at.i ? "past" : "" })), foot: [since(now() - ui.at.since), marked(m)].filter(Boolean).join(" · ") || null };
  }

  function drawPill(p) {
    const box = $("pill");
    box.hidden = !p;
    if (!p) return;
    const split = screen.notch && !below();
    document.body.classList.toggle("below", below());
    box.className = p.tone + (p.late ? " late" : "") + (split ? " split" : "");
    const a = el("span", "half");
    a.append(el("span", "tag", p.tag));
    const b = el("span", "half");
    if (p.st) b.append(el("span", "st", p.st));
    if (p.bar !== undefined) {
      const bar = el("span", "bar");
      bar.setAttribute("role", "img");
      bar.setAttribute("aria-label", p.left);
      const fill = el("i");
      fill.style.width = Math.round(p.bar * 100) + "%";
      bar.append(fill);
      b.append(bar);
    }
    box.replaceChildren(a, ...(b.childNodes.length ? [b] : []));
    if (split) {
      a.style.right = "calc(100vw - " + (screen.notch.left - 6) + "px)";
      box.style.width = "100%";
      b.style.left = screen.notch.left + screen.notch.width + 6 + "px";
    } else box.style.width = "";
  }

  function drawLine(l, old) {
    const box = $("line");
    box.hidden = !l;
    if (!l) return;
    box.className = old ? "old" : "";
    const text = rich(el("p", l.text.join("").length > 90 ? "long" : ""), l.text);
    const all = [text];
    if (l.top) all.unshift(el("small", "", l.top));
    if (l.foot) all.push(el("small", "", l.foot));
    if (l.n) {
      const dots = el("div", "dots");
      dots.setAttribute("aria-hidden", "true");
      for (let i = 0; i < l.n; i++) dots.append(el("i", i < l.i ? "past" : i === l.i ? "on" : ""));
      all.push(dots);
    }
    box.replaceChildren(...all);
  }

  function drawCard(c, old) {
    const box = $("card");
    box.hidden = !c;
    if (!c) return;
    box.className = c.at + (old ? " old" : "") + (ui.pinned ? " pinned" : "");
    const all = [el("h2", "", c.title)];
    if (c.list) {
      const list = el("ol", c.two ? "two" : "");
      c.list.forEach((row, i) => {
        const li = el("li", row.state);
        const sign = c.checks ? (row.done ? "✓" : "○") : row.state === "past" ? "✓" : row.state === "on" ? "▸" : String(i + 1);
        li.append(el("span", "", sign), el("span", "", row.text));
        if (c.checks) {
          li.setAttribute("role", "checkbox");
          li.setAttribute("aria-checked", String(!!row.done));
          li.addEventListener("click", () => check(i, !row.done));
        }
        list.append(li);
      });
      all.push(list);
    }
    if (c.vs) {
      const vs = el("div", "vs");
      c.vs.forEach((w, i) => {
        const one = el("div", i === 0 ? "fits" : "");
        one.append(el("b", "", w.name), clean(w.cost), el("br"), clean(w.why));
        vs.append(one);
      });
      all.push(vs);
    }
    if (c.code) {
      const pre = el("pre");
      c.code.replace(/\s+$/, "").split("____").forEach((part, i) => {
        if (i) pre.append(el("u", "", " ? "));
        pre.append(part);
      });
      all.push(pre);
    }
    if (c.foot) all.push(el("small", "", c.foot));
    box.replaceChildren(...all);
  }

  async function check(index, on) {
    const m = ui.m;
    try {
      take(await rpc("zephyr.meeting_set", { id: m.id, req: { index, on } }));
    } catch (_) {
      say("Not saved · not connected");
    }
    render();
  }

  // The screen as the core sees it: the menu bar's height, and the notch in the page's points.
  // `icons`: where the menu bar's first icon starts, when that is known.
  const screen = { bar: 24, notch: null, icons: null };
  // What the pill may take right of the middle (right of a notch) at its longest. Where the icons
  // come nearer it goes right below the menu bar, whatever it says now, so it never jumps.
  const ROOM = 200;
  const ROOM_NOTCH = 270;
  const below = () => screen.icons !== null && screen.icons < (screen.notch ? screen.notch.left + screen.notch.width + ROOM_NOTCH : window.innerWidth / 2 + ROOM);
  let drawn = "";

  function render() {
    const show = !ui.hidden;
    const old = !!ui.open && ui.held === null && !ui.pinned && now() - ui.since >= DIM;
    const pill = show ? pillOf() || null : null;
    const line = show && ui.open === "line" ? lineOf() : null;
    const card = show && ui.open === "card" ? cardOf() : null;
    // Drawn only when it changes: nothing flickers, and a screen reader hears a line once.
    const live = !!ui.m && !timeOnly(ui.m);
    const next = JSON.stringify([pill, line, card, old, ui.pinned, screen, live]);
    if (next === drawn) return;
    drawn = next;
    drawPill(pill);
    drawLine(line, old);
    drawCard(card, old);
    const r = ui.pinned && card ? $("card").getBoundingClientRect() : null;
    core({ clicks: r && { x: r.x, y: r.y, w: r.width, h: r.height }, live });
  }

  window.addEventListener("zephyr:key", (event) => key(event.detail));
  window.addEventListener("zephyr:screen", (event) => {
    Object.assign(screen, event.detail);
    document.documentElement.style.setProperty("--bar", screen.bar + "px");
    render();
  });
  setInterval(tick, 1000);
  setInterval(() => net.ws && read(), POLL * 1000);
  setInterval(() => core({ ready: true }), 60000); // a screen plugged in or out moves the HUD
  core({ ready: true });
  connect();
})();
