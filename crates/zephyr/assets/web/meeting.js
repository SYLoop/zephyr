// The meeting helper's ordinary windows (DESIGN §4.27, docs/hud.md): the list, two screens to
// prepare and one with a switch for everything that may show, trying the keys, a small page while a call runs, and what is left to do after it. The
// call itself belongs to the overlay (hud.js): on a Mac over the call, on a phone here as a remote.
// `ZephyrMeetings(shell)` is started by app.js, which owns the sign-in, the socket and the other
// screens. The rules are the daemon's; this only offers what they allow. It speaks English.
"use strict";

window.ZephyrMeetings = (shell) => {
  const { rpc, clean } = shell;
  const { split, parts } = window.ZephyrHud;
  const F = window.ZephyrFeatures;
  const root = document.getElementById("meeting");
  const RESUME_SECS = 30 * 60;
  const MAX_LINES = 5;
  const MAX_STORIES = 7; // with the short answers and questions, what the keys 1 to 9 reach
  const MAX_REQS = 12;
  const KIND = { chat: "Coffee chat", interview: "Interview", coding: "Coding test" };
  const NEXT = { Read: "Read it aloud, a sentence at a time", Example: "Work one small example by hand", Plan: "Pick a method within 3 minutes", Code: "Write the steps before the code", Test: "Run it earlier" };

  const meet = {
    screen: "home", // home | who | lines | setup | try | live | after | mail
    list: null,
    m: null, // the open meeting, as the daemon last returned it
    d: null, // the prep being written
    problems: {},
    want: null, // a meeting id from the address (#meeting/12), opened once connected
    home: false, // the address asked for the meetings: opened once connected
    row: 0, // the line shown in the preview
    hud: null, // the overlay drawn on this screen (preview, keys, remote)
    shown: null, // what the remote shows
    saveT: null,
    saved: "",
    sending: null,
    made: "", // the thank-you as last written here: rewritten only while it is untouched
    telling: false, // the setup asks what the other side said
    speech: null, // {state, percent, mb}: the desktop app's speech model, for the coach
    unseen: false, // the desktop app says the HUD is hidden
    ready: false, // the setup is saved for the call
    ask: null, // a small question asked in place: "delete" | "end"
    reqs: null, // the requirement lines while they are typed during a test
    error: "",
    asking: false,
    all: false,
    phone: matchMedia("(pointer: coarse)").matches,
    live: null, // a live meeting's row, for the banner on the other screens
  };

  const now = () => Math.floor(Date.now() / 1000);
  const lines = (text) => String(text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean).map((s) => s.slice(0, 200));

  function h(tag, p, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(p || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (k === "class") n.className = v;
      else if (k === "value") n.value = v;
      else if (k === "checked") n.checked = v;
      else if (k === "k") n.dataset.k = v;
      else n.setAttribute(k, v === true ? "" : v);
    }
    const flat = kids.flat(2).filter((x) => x !== null && x !== undefined && x !== false);
    n.append(...flat.map((x) => (typeof x === "string" ? clean(x) : x)));
    return n;
  }
  const btn = (text, k, onclick, cls, more) => h("button", Object.assign({ type: "button", k, onclick, class: cls }, more), text);

  // A short line at the bottom of the window.
  let toastT = null;
  const toastBox = h("div", { id: "zw-toast", role: "status" });
  document.body.append(toastBox);
  function toast(text) {
    clearTimeout(toastT);
    toastBox.replaceChildren(h("span", {}, text));
    toastT = setTimeout(() => toastBox.replaceChildren(), 4000);
  }
  function failed(error, text) {
    toast(shell.online() ? text : "Not connected. Try again in a moment.");
    return error;
  }

  // ---- a meeting as it is written: the draft ----

  const HOW = " · "; // "Dana Kim · ex-teammate": the name, then how the owner knows them
  const EXTRA = ["close", "they_ask", "my_q", "if_blank", "say", "check", "promise"];

  const story = () => ({ name: "", fits: "", steps: F.steps({}, () => []) });
  function fresh(kind) {
    return { id: null, kind, play: { chat: null, interview: "real", coding: "practice" }[kind], aids: kind === "coding" ? F.PRACTICE.coding.slice() : kind === "interview" ? F.TEMPLATES.interview[0][2].slice() : [], told: null, mic: false, person: "", role: "", goal: "", title: "", lang: "en", minutes: kind === "chat" ? 30 : 45, planAt: 0,
      lines: [{ text: "" }, { text: "" }, { text: "" }], stories: [story()], extra: {}, steps: "", reqs: "", problem: null, timed: false, old: [] };
  }

  function draftOf(m) {
    const d = fresh(m.kind);
    const [name, ...how] = (m.person || "").split(HOW);
    Object.assign(d, { id: m.id, play: m.play, aids: m.aids || [], told: m.told || null, mic: !!m.mic, person: name, role: how.join(HOW), goal: m.purpose || "", lang: m.lang || "en", minutes: m.minutes, planAt: m.plan_at || 0, timed: true, old: m.cards || [],
      problem: m.problem && m.problem.id ? m.problem.id : "", reqs: (m.reqs_custom || []).join("\n") });
    if (m.title && m.title !== autoTitle(d)) d.title = m.title;
    const of = (tag) => (m.cards || []).filter((c) => (tag === "promise" ? c.todo : c.tag === tag && !c.todo)).map((c) => c.text).join("\n");
    for (const tag of EXTRA) d.extra[tag] = of(tag);
    const main = (m.cards || []).filter((c) => !c.todo && !c.tag);
    if (m.kind === "chat") {
      d.extra.my_q = "";
      d.lines = (m.cards || []).filter((c) => !c.todo && (!c.tag || c.tag === "my_q")).map((c) => ({ id: c.id, text: c.text, kw: c.kw, tag: c.tag }));
      while (d.lines.length < 3) d.lines.push({ text: "" });
    } else if (m.kind === "interview") {
      d.stories = main.map((c) => ({ id: c.id, name: c.name || c.kw || "", fits: c.fits || "", steps: F.steps(c, parts) }));
      if (!d.stories.length) d.stories = [story()];
    } else d.steps = main.map((c) => c.text).join("\n");
    return d;
  }

  // The draft as the daemon's cards. A line kept word for word is the same card.
  function cardsOf(d) {
    const left = d.old.slice();
    const card = (text, more) => {
      const c = Object.assign({ text: clean(text).trim(), who: "me" }, more);
      if (c.id === undefined) {
        const at = left.findIndex((o) => o.text === c.text && (o.tag || null) === (c.tag || null) && !!o.todo === !!c.todo);
        if (at >= 0) {
          const [o] = left.splice(at, 1);
          c.id = o.id;
          if (o.kw && !c.kw) c.kw = o.kw;
        }
      }
      if (c.id === undefined) delete c.id;
      if (!c.kw || !c.text.includes(c.kw)) c.kw = "";
      return c;
    };
    const extra = (tag) => lines(d.extra[tag]).map((t) => card(t, tag === "promise" ? { todo: true, tag: null } : { tag }));
    if (d.kind === "chat") {
      return [...d.lines.filter((l) => l.text.trim()).map((l) => card(l.text, { id: l.id, kw: l.kw, tag: l.tag || null })), ...extra("they_ask"), ...extra("close"), ...extra("promise")];
    }
    if (d.kind === "interview") {
      const told = d.stories.map((s) => {
        const steps = s.steps.map((x) => ({ lines: x.lines.map((l) => clean(l).trim()).filter(Boolean).slice(0, F.LINES).map((l) => l.slice(0, F.LINE)), keys: clean(x.keys).trim() }));
        // The text is the story in one line, for where there is room for no more.
        const text = steps.flatMap((x) => x.lines.slice(0, 1)).join(" / ").slice(0, 200).trim() || s.name.trim();
        return text && card(text, { id: s.id, name: s.name.trim(), fits: s.fits.trim(), kw: "", tag: null, steps });
      }).filter(Boolean);
      return [...told, ...extra("they_ask"), ...extra("my_q"), ...extra("if_blank").slice(0, 1)];
    }
    return [...lines(d.steps).map((t) => card(t, { tag: null })), ...extra("say").slice(0, 1), ...extra("check")];
  }

  const problemsOf = (d) => meet.problems[d.lang === "ko" ? "ko" : "en"];
  const problemOf = (d) => (d.play === "practice" && d.problem && (problemsOf(d) || []).find((p) => p.id === d.problem)) || null;
  const personOf = (d) => [d.person.trim(), d.kind === "chat" ? d.role.trim() : ""].filter(Boolean).join(HOW).slice(0, 80);

  // The title made when none is typed.
  function autoTitle(d) {
    const p = problemOf(d);
    const who = d.person.trim();
    return ((d.kind === "coding" && p ? p.title + " · " : who ? who + " · " : "") + KIND[d.kind]).slice(0, 80);
  }

  // The draft as the overlay reads it, for the preview.
  function preview(d) {
    const cards = cardsOf(d).map((c, i) => Object.assign({ id: i + 1, done: false, todo: false, name: "", fits: "" }, c));
    const p = problemOf(d);
    const reqs = lines(d.reqs);
    const problem = p ? { id: p.id, text: p.text, reqs: p.reqs } : reqs.length ? { id: null, reqs } : null;
    if (d.kind === "chat" && !cards.some((c) => !c.tag) && !d.goal.trim()) cards.unshift({ id: 0, text: "Your line shows here", kw: "", tag: null });
    if (d.kind === "interview" && !cards.some((c) => !c.tag)) cards.unshift({ id: 0, text: "Your story shows here", kw: "", name: "Your story", fits: "", tag: null, steps: [{ lines: ["What happened"], keys: "" }, { lines: ["What you had to do"], keys: "" }, { lines: ["What you did"], keys: "" }] });
    const show = F.shows(d);
    return { id: 0, kind: d.kind, play: d.play, aids: d.aids, told: d.play === "real" ? d.told : null, show, minutes: d.minutes, person: personOf(d), purpose: d.goal, phase: "live", started: Date.now() / 1000, call_at: null, cur: 0, cards, notes: [], reqs_done: [], rungs: 0, problem };
  }

  // Saves the draft: a new row the first time, then the same one. The switches go after it, by the
  // daemon's own rules: first which are on, then what the other side said to them.
  async function save() {
    const d = meet.d;
    const p = { title: d.title.trim().slice(0, 80) || autoTitle(d), kind: d.kind, person: personOf(d), purpose: d.goal.trim(), lang: d.lang, minutes: d.minutes, plan_at: d.planAt || 0, cards: cardsOf(d) };
    if (d.id) p.id = d.id;
    if (d.play) p.play = d.play;
    if (d.kind === "coding") {
      p.problem_id = d.play === "practice" && d.problem ? d.problem : "";
      p.reqs_custom = lines(d.reqs).slice(0, MAX_REQS);
    }
    let m = await rpc("zephyr.meeting_save", p);
    const mic = d.mic && micOffered(d);
    const set = async (more) => { m = await rpc("zephyr.meeting_set", Object.assign({ id: m.id }, more)); };
    if (d.play && JSON.stringify(m.aids.slice().sort()) !== JSON.stringify(d.aids.slice().sort())) await set({ aids: d.aids });
    const told = d.play === "real" && F.toTell(d.kind, d.aids).length ? d.told : null;
    if (d.play && (m.told || null) !== told) await set({ told: told || "" });
    if (m.mic !== mic) await set({ mic });
        meet.m = m;
    meet.d = Object.assign(draftOf(m), { title: d.title, timed: d.timed });
    return m;
  }

  // Whether anything was written: an empty prep leaves no row behind.
  const written = (d) => !!(d.id || d.person.trim() || d.goal.trim() || d.title.trim() || cardsOf(d).length || lines(d.reqs).length);

  async function leave(to, force) {
    if (force || written(meet.d)) {
      try {
        await save();
      } catch (error) {
        return failed(error, "Not saved: " + shell.said(error));
      }
    }
    go(to);
  }

  async function start(id) {
    try {
      if (!id) id = (await save()).id;
      const m = await rpc("zephyr.meeting_start", { id });
      enter(m);
    } catch (error) {
      failed(error, "It did not start: " + shell.said(error));
    }
  }

  // ---- moving between screens ----

  function go(screen) {
    meet.screen = screen;
    meet.ask = null;
    meet.telling = false;
    meet.ready = false;
    meet.saved = "";
    if (screen === "home") {
      meet.m = null;
      meet.d = null;
      load();
      return;
    }
    draw(true);
  }

  // Shows a meeting where it is: being prepared, running, or over.
  function enter(m) {
    meet.m = m;
    meet.reqs = null;
    meet.error = "";
    meet.made = "";
    track(m);
    meet.d = m.phase === "prep" ? draftOf(m) : null;
    if (m.phase === "prep" && m.kind === "coding") problems(meet.d);
    if (m.phase === "wrap") wrapOf(m);
    go(m.phase === "prep" ? "lines" : m.phase === "live" ? "live" : m.kind === "chat" && m.wrap.step > 1 ? "mail" : "after");
  }

  async function open(id) {
    try {
      enter(await rpc("zephyr.meeting_get", { id }));
    } catch (error) {
      failed(error, "It could not be opened.");
      go("home");
    }
  }

  async function load() {
    if (meet.m && meet.screen !== "home") {
      try {
        const m = await rpc("zephyr.meeting_get", { id: meet.m.id });
        // A prep or a wrap-up on screen has newer words than the daemon.
        if (m.phase !== meet.m.phase) enter(m);
        else if (m.phase === "live") {
          meet.m = m;
          track(m);
          draw();
        }
      } catch (error) {
        if (error && error.code === -32000) go("home");
      }
      return;
    }
    if (meet.d) return draw();
    draw(true);
    try {
      meet.list = (await rpc("zephyr.meeting_list", {})).meetings || [];
      noteLive(meet.list);
    } catch (error) {
      failed(error, "The list did not load.");
      meet.list = meet.list || [];
    }
    if (meet.screen === "home" && !meet.d) draw();
  }

  async function problems(d) {
    const lang = d.lang === "ko" ? "ko" : "en";
    if (meet.problems[lang]) return;
    try {
      meet.problems[lang] = (await rpc("zephyr.meeting_problems", { lang })).problems || [];
    } catch (error) {
      return failed(error, "The practice problems did not load.");
    }
    if (meet.d === d && d.problem === null) pick(d, meet.problems[lang][0]);
    if (meet.d === d) draw();
  }
  function pick(d, p) {
    d.problem = p ? p.id : "";
    if (p && !d.timed) d.minutes = p.minutes;
  }

  // ---- parts of a screen ----

  const page = (...kids) => h("div", { class: "page" }, ...kids);
  const foot = (left, right) => h("div", { class: "foot" }, h("div", { class: "row" }, left), h("div", { class: "row" }, right));
  function field(label, get, set, p = {}) {
    return h("label", {}, label, p.sub ? h("span", { class: "sub" }, p.sub) : null,
      h(p.area ? "textarea" : "input", { type: p.area ? undefined : p.type || "text", rows: p.area, value: get, placeholder: p.ph, maxlength: p.max || 200, k: p.k, autocomplete: "off", min: p.min, max: p.top, oninput: (e) => { set(e.target.value); if (p.then) p.then(); } }));
  }
  const seg = (now, all, name, k, set) => h("div", { class: "seg", role: "group", "aria-label": name }, all.map(([v, t]) => btn(t, k + "-" + v, () => { set(v); draw(); }, null, { "aria-pressed": String(now === v) })));
  const check = (on, k, label, sub, set) => h("label", { class: "check" }, h("input", { type: "checkbox", checked: on, k, onchange: (e) => { set(e.target.checked); draw(); } }), h("span", {}, label, sub ? h("span", { class: "sub" }, " · " + sub) : null));
  const more = (label, k, ...kids) => h("details", { class: "more", open: meet.opened === k, ontoggle: (e) => { if (e.target.open) meet.opened = k; else if (meet.opened === k) meet.opened = null; } }, h("summary", { k: "more-" + k }, label), h("div", { class: "in" }, ...kids));

  function drop() {
    if (meet.ask !== "delete") return btn("Delete this", "del", () => { meet.ask = "delete"; draw(); }, "del");
    return h("div", { class: "row", role: "group", "aria-label": "Confirm delete" }, h("span", {}, "Delete it, with its notes? This can't be undone."), btn("Keep it", "del-no", () => { meet.ask = null; draw(); }), btn("Delete", "del-yes", remove, "danger"));
  }
  async function remove() {
    try {
      const id = meet.m.id;
      clearTimeout(meet.saveT);
      await rpc("zephyr.meeting_delete", { id });
      if (meet.live && meet.live.id === id) meet.live = null;
      go("home");
      toast("Deleted.");
    } catch (error) {
      failed(error, "It was not deleted.");
    }
  }

  // Never in a real coding test (the daemon refuses it there too).
  const micOffered = (d) => d.kind !== "coding" || d.play !== "real";
  const micCheck = (on, set) => check(on, "mic", "Tell me when I talk for 2 minutes", "the Mac listens to how loud you are, only with earphones. No sound or words are kept", set);

  // The overlay in a box of this page, on the meeting as it is written now.
  function look(m, more) {
    const box = h("div", {});
    box.style.setProperty("--top", "14px");
    box.style.setProperty("--codetop", "54px");
    meet.hud = window.ZephyrHud(box, Object.assign({ meeting: m }, more));
    return box;
  }

  const localTime = (unix) => {
    if (!unix) return "";
    const t = new Date(unix * 1000);
    const two = (n) => String(n).padStart(2, "0");
    return t.getFullYear() + "-" + two(t.getMonth() + 1) + "-" + two(t.getDate()) + "T" + two(t.getHours()) + ":" + two(t.getMinutes());
  };
  function whenText(unix) {
    const t = new Date(unix * 1000);
    const day = (d) => new Date(d).toDateString();
    const time = t.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    if (day(t) === day(Date.now())) return "today " + time;
    if (day(t) === day(Date.now() + 86400000)) return "tomorrow " + time;
    return t.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) + ", " + time;
  }

  // ---- the screens ----

  const nameOf = (it) => (it.kind === "coding" ? it.title.replace(/ · Coding test$/, "") : (it.person || "").split(HOW)[0] || it.title);
  function ready(it) {
    const one = { chat: ["line", "lines"], interview: ["story", "stories"], coding: ["step", "steps"] }[it.kind];
    if (it.n_cards) return it.n_cards + " " + one[it.n_cards === 1 ? 0 : 1] + " ready";
    return it.purpose ? "Your goal is ready" : it.kind === "coding" && it.problem ? "Problem picked" : "Nothing written yet";
  }
  function leftOf(it) {
    const w = it.wrap || {};
    if (it.kind !== "chat") return "One line to keep";
    const n = w.promises || 0;
    return (n ? n + (n === 1 ? " promise" : " promises") + " saved · " : "") + (w.written ? (w.to ? "thank-you not sent" : "thank-you needs an email address") : "thank-you not written");
  }

  const S = {
    home() {
      const all = meet.list || [];
      const live = all.find((it) => it.phase === "live");
      const soon = (it) => (it.plan_at && it.plan_at > now() - 3600 ? it.plan_at : Infinity);
      const prep = all.filter((it) => it.phase === "prep").sort((a, b) => soon(a) - soon(b) || b.created - a.created);
      const over = all.filter((it) => it.phase === "wrap");
      const undone = (it) => !(it.wrap && (it.wrap.done || it.wrap.sent)) && now() - it.ended < 7 * 86400;
      const todo = over.filter(undone);
      const others = prep.slice(1).concat(over.filter((it) => !undone(it)));
      const n = prep[0];
      const item = (it, sub, text, k) => h("div", { class: "item" }, h("div", {}, h("b", {}, nameOf(it)), h("div", { class: "sub" }, sub)), btn(text, k + "-" + it.id, () => open(it.id), null, { "aria-label": text + " " + nameOf(it) }));
      return page(
        live ? h("section", { class: "box" }, h("div", {}, h("p", { class: "sub" }, "On now"), h("h1", {}, nameOf(live)), h("p", { class: "sub" }, KIND[live.kind] + " · " + live.minutes + " min")), h("div", { class: "row" }, btn("Open", "live", () => open(live.id), "go big"))) : null,
        n && !live ? h("section", { class: "box" }, h("div", {}, h("p", { class: "sub" }, n.plan_at && soon(n) < Infinity ? "Next, " + whenText(n.plan_at) : "Next"), h("h1", {}, nameOf(n)), h("p", { class: "sub" }, [KIND[n.kind], n.minutes + " min", ready(n)].join(" · "))), h("div", { class: "row" }, btn("Start", "start", () => start(n.id), "go big"), btn("Edit", "edit", () => open(n.id), "big"))) : null,
        !n && !live ? h("h1", {}, "Get ready for a call") : null,
        todo.length ? h("section", { class: "list", "aria-label": "Not finished" }, todo.map((it) => item(it, leftOf(it), "Finish", "finish"))) : null,
        h("section", {}, n || live ? h("h2", {}, "New") : null, h("div", { class: "row kinds" }, Object.entries(KIND).map(([kind, t]) => btn(t, "new-" + kind, () => { meet.d = fresh(kind); meet.m = null; meet.row = 0; if (kind === "coding") { problems(meet.d); if (problemsOf(meet.d)) pick(meet.d, problemsOf(meet.d)[0]); } go("who"); }, n || live ? "" : "big")))),
        others.length ? h("section", { class: "list", "aria-label": "Others" }, others.slice(0, meet.all ? 50 : 6).map((it) => item(it, KIND[it.kind] + " · " + (it.phase === "wrap" ? "Finished" : ready(it)), "Open", "open"))) : null,
        others.length > 6 && !meet.all ? h("div", {}, btn("Show all " + others.length, "all", () => { meet.all = true; draw(); }, "link")) : null,
        meet.list === null ? h("p", { class: "sub", role: "status" }, "Loading…") : null,
        shell.mac ? h("div", { class: "rest" }, btn("Chat, settings and devices", "chrome", () => shell.showScreen("chat"), "link")) : null);
    },

    who() {
      const d = meet.d;
      const c = d.kind;
      const real = d.play === "real";
      const built = problemsOf(d);
      return page(h("h1", {}, c === "chat" ? "Who is it, and what do you want?" : c === "interview" ? "Which interview?" : "Which test?"),
        h("div", { class: "box" },
          c === "coding" ? null : field(c === "chat" ? "Name" : "Company", d.person, (v) => { d.person = v; }, { ph: c === "chat" ? "e.g. Dana" : "e.g. Northwind", k: "person", max: 50 }),
          c === "chat" ? field("How you know them", d.role, (v) => { d.role = v; }, { ph: "e.g. ex-teammate", sub: "Optional", k: "role", max: 28 }) : null,
          c === "coding" ? h("div", { class: "lab" }, h("span", {}, "Practice or real"), seg(d.play, [["practice", "Practice"], ["real", "Real"]], "Practice or real", "play", (v) => { d.play = v; d.told = null; d.aids = v === "practice" ? F.PRACTICE.coding.slice() : []; if (!d.timed) d.minutes = (v === "practice" && (problemOf(d) || {}).minutes) || 45; })) : null,
          c === "chat" ? micCheck(d.mic, (on) => { d.mic = on; }) : null,
          c === "coding" && !real ? h("label", {}, "Problem", h("select", { k: "problem", onchange: (e) => { pick(d, (built || []).find((p) => p.id === e.target.value)); draw(); } },
            built ? null : h("option", { value: "" }, "Loading…"),
            (built || []).map((p) => h("option", { value: p.id, selected: p.id === d.problem }, p.title)), h("option", { value: "", selected: d.problem === "" }, "My own problem"))) : null,
          c === "chat" ? field("What do you want from this call?", d.goal, (v) => { d.goal = v; }, { ph: "e.g. Ask for a referral", sub: "Shown to you once more when 5 minutes are left", k: "goal" }) : null),
        h("div", { class: "box" },
          h("div", { class: "lab" }, h("label", { for: "zw-min" }, "How long, in minutes"), h("div", { class: "row" },
            h("input", { id: "zw-min", type: "number", min: 5, max: 240, inputmode: "numeric", value: d.minutes, k: "minutes", oninput: (e) => { d.timed = true; d.minutes = Math.max(5, Math.min(240, Math.round(+e.target.value) || 30)); } }),
            seg(d.minutes, [[15, "15"], [30, "30"], [45, "45"], [60, "60"]], "Usual lengths", "min", (v) => { d.timed = true; d.minutes = v; }))),
          h("label", {}, "When", h("span", { class: "sub" }, "Optional. The HUD says so 15 minutes before."), h("input", { type: "datetime-local", value: localTime(d.planAt), k: "plan-at", oninput: (e) => { d.planAt = e.target.value ? Math.floor(new Date(e.target.value).getTime() / 1000) || 0 : 0; } }))),
        more("More", "who",
          field("Title", d.title, (v) => { d.title = v; }, { ph: autoTitle(d), k: "title", max: 80, sub: "Only for your list" }),
          c === "interview" ? field("Your goal", d.goal, (v) => { d.goal = v; }, { ph: "e.g. Get to the next round", k: "goal" }) : null,
          h("div", { class: "lab" }, h("span", {}, "Language of the call"), seg(d.lang, [["en", "English"], ["ko", "Korean"], ["mix", "Both"]], "Language of the call", "lang", (v) => { d.lang = v; if (c === "coding") problems(d); })),
          d.id ? drop() : null),
        foot([btn("Back", "back", () => leave("home"))], [c === "chat" ? btn("Start now", "start", () => start()) : btn("Choose what shows", "setup", () => leave("setup", true)), btn(c === "chat" ? "Write my lines" : c === "interview" ? "Add my stories" : "Add my steps", "next", () => leave("lines"), "go")]));
    },

    lines() {
      const d = meet.d;
      const c = d.kind;
      const pv = h("div", { class: "preview", "aria-hidden": "true" });
      const show = () => {
        const m = preview(d);
        pv.replaceChildren(look(m));
        if (c === "chat") meet.hud.goto(Math.min(d.lines.slice(0, meet.row).filter((l) => l.text.trim()).length, Math.max(0, d.lines.filter((l) => l.text.trim()).length - 1)));
        if (c === "interview") return peek(m, d);
        meet.hud.tap();
        if (c === "coding" && m.play === "practice") meet.hud.goto(1 + (m.problem && m.problem.text ? (m.problem.text.match(/[^.!?]+[.!?]*/g) || []).length : lines(d.reqs).filter((l) => !/→|->/.test(l)).length) + 2);
      };
      const body = h("div", { class: "box" });
      const extra = (tag, label, p) => field(label, d.extra[tag], (v) => { d.extra[tag] = v; }, Object.assign({ k: "x-" + tag, max: 1200, then: show }, p));
      let rest;
      if (c === "chat") {
        body.append(h("p", { class: "sub" }, "One line for each thing you want to say. Or paste your whole slip into the first line: it is cut into lines for you."));
        // The words of the line being written are chosen below them all, so no line moves while typing.
        const chips = h("div", { class: "row words" });
        d.lines.forEach((l, i) => body.append(lineRow(d, l, i, show, chips)));
        words(d.lines[meet.row] || d.lines[0], chips, show);
        if (d.lines.length < MAX_LINES) body.append(h("div", {}, btn("Add a line", "more", () => { d.lines.push({ text: "" }); draw(); focus("line-" + d.lines.length); })));
        body.append(chips);
        if (d.goal.trim()) body.append(h("p", { class: "sub" }, "Your goal comes after these: “" + d.goal.trim() + "”"));
        rest = more("More to have ready", "lines",
          extra("close", "How I will end", { ph: "e.g. I will send the link today. Thank you.", sub: "Comes last, and first when you ask for words in the last 5 minutes" }),
          extra("they_ask", "If they ask", { area: 2, ph: "e.g. Why are you leaving? I want to build again", sub: "One on each line, with your short answer" }),
          extra("promise", "What I promised them before", { area: 2, ph: "e.g. Send the portfolio link", sub: "One on each line. Shown before the call, and a to-do after it" }));
      } else if (c === "interview") {
        body.append(h("p", { class: "sub" }, "Short lines, not sentences to read: 2 or 3 for each step. A step you leave empty says so on the HUD. Zephyr fills in nothing."));
        const from = (meet.list || []).filter((it) => it.kind === "interview" && it.id !== d.id && it.n_cards).sort((a, b) => b.created - a.created)[0];
        if (from && !d.stories.some(storyWritten)) body.append(h("div", {}, btn("Bring my cards from " + nameOf(from), "bring", () => bring(d, from.id))));
        d.stories.forEach((s, i) => body.append(storyRow(s, i, show)));
        if (d.stories.length < MAX_STORIES) body.append(h("div", {}, btn("Add a story", "more", () => { d.stories.push(story()); meet.row = d.stories.length - 1; draw(); focus("story-" + d.stories.length + "-name"); })));
        body.append(extra("my_q", "Questions I will ask them", { area: 2, ph: "e.g. What are the first 90 days like?", sub: "One on each line. The first one comes up when 5 minutes are left." }));
        rest = more("More to have ready", "lines",
          extra("if_blank", "If I go blank, I say", { ph: "e.g. Let me think for a second." }),
          extra("they_ask", "If they ask", { area: 2, ph: "e.g. Why us? The team ships every week", sub: "One on each line, with your short answer. Up to three parts with / between them: the answer, the reason, what is next" }));
      } else {
        if (d.play === "real" || !d.problem) body.append(field(d.play === "real" ? "Requirements" : "The problem", d.reqs, (v) => { d.reqs = v; }, { area: 4, ph: "Paste the lines you must meet, one on each line", sub: d.play !== "real" ? "The hints are made from these lines" : "They show only with “Requirements list” or “Reading help” on, in the next step", k: "reqs", max: MAX_REQS * 202, then: show }));
        body.append(field("My steps", d.steps, (v) => { d.steps = v; }, { area: 4, ph: "e.g. Read it twice\nOne example by hand\nWrite the loop first", sub: d.play === "real" ? "One on each line, in order. They show only with “My own steps” on, in the next step" : "One on each line, in order", k: "steps", max: 2400, then: show }));
        rest = more("More to have ready", "lines",
          extra("say", "What I say while I code", { ph: "e.g. I'm trying … because …" }),
          extra("check", "Before I hand in", { area: 3, ph: "e.g. Sample run\nEmpty input\nPrints removed", sub: "One on each line" }));
      }
      setTimeout(() => { if (pv.isConnected) show(); }, 0);
      return page(h("h1", {}, c === "chat" ? "What will you say?" : c === "interview" ? "Your stories" : "Your steps"), pv, body, rest,
        foot([btn("Back", "back", () => leave("who"))], [btn("Save for later", "later", () => leave("home", true)), c === "chat" ? btn("Try the keys", "try", () => leave("try", true)) : null, c === "chat" ? btn("Start", "start", () => start(), "go") : btn("Next: what will show", "setup", () => leave("setup", true), "go")]));
    },

    setup() {
      const d = meet.d;
      const test = d.kind === "coding";
      const real = d.play === "real";
      const waiting = real ? F.toTell(d.kind, d.aids) : [];
      const change = (aids) => {
        // One more of them asks again: what they said was about the others.
        if (F.toTell(d.kind, aids).some((a) => !d.aids.includes(a)) || !F.toTell(d.kind, aids).length) d.told = null;
        d.aids = aids;
        meet.ready = false;
        draw();
      };
      const usual = usualOf(d);
      const same = (a) => a.length === d.aids.length && a.every((x) => d.aids.includes(x));
      const templates = [...F.TEMPLATES[d.kind], ...(usual ? [["usual", "My usual", usual]] : [])];
      const m = preview(d);
      const pv = h("div", { class: "preview tall", "aria-hidden": "true" }, look(m));
      if (!test) peek(m, d);
      else if (m.show.length) meet.hud.tap();
      const what = F.shows(d).map((id) => F.name(d.kind, id).replace(/ \(.*/, ""));
      const later = waiting.filter((id) => !F.shows(d).includes(id)).map((id) => F.name(d.kind, id));
      const hole = d.aids.includes("cards") && !test ? holeOf(d) : null;
      const out = test ? [] : meet.hud.leftOut();
      const use = async () => {
        // A practice, used for a call: the coach is off in it until the owner turns it on there.
        if (!real && !test) Object.assign(d, { play: "real", told: null, aids: d.aids.filter((a) => !F.COACH.includes(a)) });
        if (F.toTell(d.kind, d.aids).length && !d.told) {
          return tellThem();
        }
        try {
          await save();
          meet.ready = true;
        } catch (error) {
          failed(error, "Not saved: " + shell.said(error));
        }
        draw();
      };
      const say = (told) => { d.told = told; meet.telling = false; use(); };
      const tell = h("section", { class: "ask" }, h("h2", {}, "Did they say yes to these?"), h("ul", {}, waiting.map((id) => h("li", {}, F.name(d.kind, id)))),
        h("label", {}, "You could say", h("textarea", { rows: 4, k: "words", readonly: true }, F.sentence(d.kind, d.aids))),
        h("p", {}, "Zephyr sends nothing. You say it or write it yourself."),
        h("div", { class: "bt" }, btn("Yes, they said yes", "told-yes", () => say("yes")), btn(test ? "Not yet, I’ll ask before the test" : "Not yet, I’ll ask when the call starts", "told-ask", () => say("ask"))),
        h("div", { class: "bt" }, btn("They said no: turn these off", "told-no", () => { meet.telling = false; change(d.aids.filter((a) => !F.tell(d.kind).includes(a))); }, "lnk"), btn("Back", "told-back", () => { meet.telling = false; draw(); }, "lnk")));
      const call = test ? "test" : "call";
      return h("div", { class: "page su" + (test ? " t" : "") },
        h("div", { class: "head" }, h("h1", {}, d.title.trim() || nameOf({ kind: d.kind, title: autoTitle(d), person: d.person })), h("span", {}, [d.planAt ? whenText(d.planAt) : "", d.minutes + " min", test && !real ? "Practice" : ""].filter(Boolean).join(" · "))),
        h("nav", { "aria-label": "Templates" }, templates.map(([id, name, aids]) => btn(name, "tpl-" + id, () => change(aids.slice()), null, { "aria-pressed": String(same(aids)) }))),
        h("main", {}, meet.telling ? tell : switches(d, change, { ask: tellThem, mic: (on) => { d.mic = on; draw(); } }),
          h("aside", {}, h("h2", {}, "What will show"), pv,
            h("p", { role: "status", class: "state" }, what.length ? F.list(what) + "." : "Nothing yet.", later.length ? h("b", {}, " Waits for their yes: " + F.list(later) + ".") : null),
            hole ? h("p", { class: "hole" }, "“" + hole.name + "” has no " + hole.step + " yet. ", btn("Write it", "write", () => { meet.row = hole.i; leave("lines", true).then(() => focus(hole.k)); }, "lnk")) : null,
            out.length ? h("p", { class: "out" }, "The HUD’s list has room for 9 cards, your questions first. Not in it: " + F.list(out.map((n) => "“" + n + "”")) + ". Typing what they asked still finds a story. ", btn("Change them", "fewer", () => leave("lines", true), "lnk")) : null,
            meet.telling ? null : [
              meet.ready ? h("p", { class: "ok", role: "status" }, "Saved for the " + call + ". " + (d.planAt ? "Your key starts it when it is time." : "Start it here when they join.")) : null,
              test && !real ? btn("Start the practice", "start", () => start(), "pri") : meet.ready ? btn("Start the " + call + " now", "start", () => start(), "pri") : btn("Use these for the " + call, "use", use, "pri"),
              test && !real ? null : btn("Try these in practice", "practice", practise),
            ],
            same(usual || []) ? null : btn("Keep these as my usual", "usual", () => { localStorage.setItem("zephyr-usual-" + d.kind, JSON.stringify(d.aids.filter((a) => d.kind === "coding" || !(F.tell(d.kind).includes(a) || F.COACH.includes(a))))); const left = test ? [] : [F.toTell(d.kind, d.aids).length ? "the AI ones" : "", d.aids.some((a) => F.COACH.includes(a)) ? "the coach" : ""].filter(Boolean); toast("Kept on this device" + (left.length ? ", without " + left.join(" and ") + ": off at the start of every real call." : ".")); draw(); }, "lnk"),
            h("p", { class: "kn" }, h("b", {}, "⌥⇧H"), d.aids.includes("left") ? " hides all but the time." : " hides it all.", " They see it if you share your screen."))),
        foot([btn("Back", "back", () => leave("lines", true))], [btn("Save for later", "later", () => leave("home", true)), btn("Try the keys", "try", () => leave("try", true))]));
    },

    try() {
      const d = meet.d;
      const pv = h("div", { class: "preview tall" }, look(preview(d), { numbers: false }));
      const hud = meet.hud;
      const key = (label, name, sub) => {
        const up = () => hud.key(name, false);
        return h("div", { class: "row" }, h("button", { type: "button", k: "key-" + name, onpointerdown: (e) => { e.preventDefault(); hud.key(name, true); }, onpointerup: up, onpointerleave: up,
          onkeydown: (e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); hud.key(name, true); } }, onkeyup: (e) => { if (e.key === " " || e.key === "Enter") up(); } }, label), h("span", { class: "sub" }, sub));
      };
      // Of a real test only the keys that do something with what was approved.
      const code = d.kind === "coding";
      const real = code;
      const shows = F.shows(d);
      const may = (...ids) => !code || ids.some((id) => shows.includes(id));
      if (d.kind === "interview") {
        const cards = shows.includes("cards");
        return page(h("h1", {}, "Try it for 20 seconds"), pv,
          h("div", { class: "box" }, !shows.length ? h("p", { class: "warn" }, "Nothing is on, so no key shows anything.") : null,
            key("⌥⇧ Space", "space", cards ? "Tap: your stories, then one step on. Hold: the stories." : "Tap: one step on."),
            key("⌥⇧ B", "back", "One back."),
            shows.includes("blank") || shows.includes("hints") ? key("⌥⇧ /", "help", "Blank? One tap gives you words to say.") : null,
            more("The other keys", "keys",
              key("⌥⇧ G", "pin", "Folds the steps still to come, or shows them again."),
              key("⌥⇧ M", "mark", "Marks this moment. Hold: type what they asked."),
              key("⌥⇧ H", "hide", "Hides all but the time, or shows it again."),
              key("⌥⇧ 0", "finish", "Asks whether the interview is over."))),
          foot([btn("Back", "back", () => go("setup"))], []));
      }
      const along = may("place", "steps", "reading");
      const list = may("reqs", "checks");
      return page(h("h1", {}, "Try it for 20 seconds"), pv,
        h("div", { class: "box" }, !shows.some((a) => a !== "left") ? h("p", { class: "warn" }, "No key shows anything in this test" + (shows.length ? ": only the time left." : ".")) : null,
          along || list ? key("⌥⇧ Space", "space", along ? "Tap: your next line. Hold: everything." : "Shows your list.") : null,
          along ? key("⌥⇧ /", "help", code ? (shows.includes("plan") ? "Stuck? One tap, one hint." : "Lost? One tap shows where you were.") : "Blank? One tap gives you words to say.") : null,
          real && list ? key("⌥⇧ G", "pin", "Asks you each one: did you do this?") : null,
          more("The other keys", "keys",
            real ? null : code ? key("⌥⇧ G", "pin", "Goes through the requirements, one at a time.") : key("⌥⇧ G", "pin", "Keeps the whole list open."),
            !may("place") ? null : key("⌥⇧ M", "mark", code ? "Marks this moment." : "Marks this moment. Hold: type what they asked."),
            key("⌥⇧ H", "hide", "Hides everything, or shows it again."))),
        foot([btn("Back", "back", () => go(code ? "setup" : "lines"))], [btn("Start", "start", () => start(), "go")]));
    },

    // While the call runs. The Mac shows the lines over the call, so this window has only what needs
    // typing; the phone is a remote with the same lines.
    live() {
      const m = meet.m;
      const code = m.kind === "coding";
      const shows = m.show || [];
      const only = m.kind !== "chat" && !shows.some((a) => a !== "left");
      const reqs = (m.problem && m.problem.reqs) || [];
      const done = m.reqs_done || [];
      const set = async (p, why) => {
        try {
          meet.m = await rpc("zephyr.meeting_set", Object.assign({ id: m.id }, p));
          draw();
        } catch (error) {
          failed(error, why);
        }
      };
      const tools = [
        m.kind === "chat" || shows.includes("cards") ? h("div", { class: "box" }, h("form", { onsubmit: (e) => { e.preventDefault(); note(e.target.elements.asked); } }, h("label", {}, "What did they ask?", h("span", { class: "sub" }, m.kind === "chat" ? "Two or three words. They stay over your answer." : "Two or three words. The story that fits comes up on the HUD."), h("div", { class: "row" }, h("input", { name: "asked", type: "text", class: "grow", k: "asked", maxlength: 200, placeholder: m.kind === "chat" ? "part 1 / part 2" : "e.g. a conflict", autocomplete: "off" }), h("button", { type: "submit", k: "asked-go" }, "Show it"))))) : null,
        code && !(m.problem && m.problem.id) && (shows.includes("reqs") || shows.includes("reading")) ? h("div", { class: "box" }, field("Requirements", meet.reqs === null ? (m.reqs_custom || []).join("\n") : meet.reqs, (v) => { meet.reqs = v; }, { area: 4, ph: "Paste the lines you must meet, one on each line", k: "reqs", max: MAX_REQS * 202 }), h("div", {}, btn("Save them", "reqs-save", saveReqs))) : null,
        code && reqs.length && shows.includes("reqs") ? h("div", { class: "box" }, h("h2", {}, "Done so far: " + done.length + " of " + reqs.length), reqs.map((r, i) => check(done.includes(i), "req-" + i, r, "", (on) => set({ req: { index: i, on } }, "Not saved.")))) : null,
        code && shows.includes("plan") ? h("div", { class: "box" }, field("Paste an error", meet.error, (v) => { meet.error = v; }, { area: 3, ph: "e.g. IndexError: list index out of range", sub: "AI says it in plain words, here and on the HUD", k: "error", max: 4000 }),
          m.error ? h("p", { role: "status" }, h("span", { class: "ai" }, "AI"), " " + m.error.pre + m.error.kw + m.error.post) : null, h("div", {}, btn(meet.asking ? "One moment…" : "Say it in plain words", "error-go", askError, null, { disabled: meet.asking }))) : null,
        more(m.kind === "chat" ? "The microphone and the clock" : "What shows, and the clock", "live",
          m.kind === "chat" ? micCheck(m.mic, (on) => set({ mic: on }, "Not changed.")) : h("div", { class: "su in-live" }, switches(m, (aids) => set({ aids }, "Not changed."), { mic: (on) => set({ mic: on }, "Not changed."), told: (told) => set({ told }, "Not changed.") })),
          h("div", {}, btn("Start the clock again from 0", "clock", () => set({ call_start: true }, "The clock did not change.").then(() => toast("The clock starts now."))))),
      ];
      const end = meet.ask === "end" ? h("div", { class: "row", role: "group", "aria-label": "Confirm the end" }, h("span", {}, code ? "Is the test over?" : "Is the call over?"), btn("Not yet", "end-no", () => { meet.ask = null; draw(); }), btn("Yes, it ended", "end-yes", finish, "go")) : btn(code ? "End the test" : "End the call", "end", () => { meet.ask = "end"; draw(); });
      if (meet.phone) return remote(m, only, tools, end);
      return page(h("div", {}, h("p", { class: "sub" }, "On now"), h("h1", {}, nameOf(m))), h("p", { class: "sub where", role: "status" }, where(m)), only ? null : tools.slice(0, 4), tools[4], foot([], [end]));
    },

    after() {
      const m = meet.m;
      const w = m.wrap;
      const marks = (m.notes || []).filter((n) => !n.text.trim());
      if (m.kind === "chat") {
        const who = (m.person || "").split(HOW)[0].trim();
        if (!w.actions.length) w.actions.push({ text: "", due: "", on: true });
        const late = [0, 4, 5, 6].includes(new Date().getDay()) ? "Monday" : "Friday";
        const said = marks.slice(0, 3).map((n) => { const c = m.cards[n.card]; const min = Math.max(0, Math.floor((n.at - (m.call_at || m.started)) / 60)); return (c ? "“" + (c.name || c.kw || split(c.text).cue) + "”" : "a moment") + ", " + min + " min in"; });
        return page(h("h1", {}, "What did you promise" + (who ? " " + who : "") + "?"), said.length ? h("p", { class: "sub" }, "You marked " + said.join(" and ") + ".") : null,
          h("div", { class: "box" }, w.actions.map((a, i) => h("div", { class: "row promise" },
            h("input", { type: "text", class: "grow", value: a.text, placeholder: i ? "Anything else" : "e.g. Send my portfolio link", "aria-label": "Promise " + (i + 1), k: "promise-" + (i + 1), maxlength: 500, autocomplete: "off", oninput: (e) => { a.text = e.target.value; soon(); } }),
            seg(a.due, [["Today", "Today"], ["Tomorrow", "Tomorrow"], [late, late]], "When, promise " + (i + 1), "due" + (i + 1), (v) => { a.due = a.due === v ? "" : v; soon(); }))),
          w.actions.length < 3 ? h("div", {}, btn("Add another", "more", () => { w.actions.push({ text: "", due: "", on: true }); draw(); focus("promise-" + w.actions.length); })) : null),
          h("div", { class: "box" }, field((who || "They") + " promised me", w.theirs, (v) => { w.theirs = v; soon(); }, { ph: "e.g. An introduction to someone", sub: "Optional. You will see it before your next call with them.", k: "theirs", max: 500 })),
          notesOf(m, w), saved(),
          foot([btn("Finish later", "later", () => later(false))], [btn("Next: a short thank-you", "next", toMail, "go")]));
      }
      const iv = m.kind === "interview";
      if (!w.actions.length) w.actions.push({ text: "", due: "", on: true });
      const next = w.actions[0];
      const used = Math.floor(((m.ended || now()) - (m.call_at || m.started)) / 60);
      const slow = longest(m);
      const facts = [["Time", used + " of " + m.minutes + " min"]];
      if (slow) facts.push(["Longest step", slow.stage + ", " + slow.min + " min"]);
      if ((m.rungs || (m.aids || []).some((a) => F.AI.includes(a)))) facts.push([iv ? "Deepest AI hint" : "AI hints opened", (m.rungs || 0) + " of " + (iv ? 3 : 5)]);
      if (m.kind === "coding" && m.problem && m.problem.n_reqs) facts.push(["Requirements checked", (m.reqs_done || []).length + " of " + m.problem.n_reqs]);
      if (marks.length) facts.push(["Marked", String(marks.length)]);
      const chips = iv ? again(m).map((c) => [c.name || c.kw || split(c.text).cue, "Practice the " + (c.name || c.kw || split(c.text).cue) + " story again"]) : slow ? [[NEXT[slow.stage], NEXT[slow.stage]]] : [];
      return page(h("h1", {}, "Done. One line, then stop."),
        h("div", { class: "box" }, field("One thing to try next time", next.text, (v) => { next.text = v; soon(); }, { ph: iv ? "e.g. Tell the outage story in half the time" : "e.g. Test the empty input first", k: "next-one", max: 500 }),
          chips.length ? h("div", { class: "row" }, chips.map(([label, text], i) => btn(label, "again-" + i, () => { next.text = text; soon(); draw(); }, null, { "aria-pressed": String(next.text === text) }))) : null),
        iv ? coach(m) : null,
        h("div", { class: "list" }, facts.map(([k, v]) => h("div", { class: "item fact" }, h("div", { class: "sub" }, k), h("b", {}, v)))),
        notesOf(m, w), saved(),
        foot([btn("Finish later", "later", () => later(false))], [btn("Save", "save", () => later(true), "go")]));
    },

    mail() {
      const m = meet.m;
      const w = m.wrap;
      const d = w.draft;
      const who = (m.person || "").split(HOW)[0].trim();
      const mail = w.mail;
      if (mail && mail.state === "sent") return page(h("h1", {}, "Sent to " + (who || mail.to)), h("p", { class: "sub" }, "Your promises stay on this call."), more("What was sent", "sent", h("p", { class: "sub" }, "To " + mail.to), h("p", { class: "text" }, d.body)), h("div", {}, btn("Done", "done", () => later(true), "go")));
      const busy = meet.sending === m.id;
      const to = field("To", d.to, (v) => { d.to = v; soon(); }, { type: "email", ph: "Email address", k: "to" });
      const body = field("Message", d.body, (v) => { d.body = v; soon(); }, { area: 8, k: "body", max: 16000 });
      for (const n of [to, body]) n.lastChild.readOnly = busy;
      return page(h("h1", {}, "A short thank-you"), h("div", { class: "box" }, to, body, h("p", { class: "sub" }, "Subject: " + d.subject)),
        mail && mail.state === "unsure" ? h("p", { class: "warn" }, "The last send did not finish, so it may have gone. Look in your sent mail before you send it again.") : null,
        h("p", { class: "sub" }, busy ? "Sending…" : shell.mac ? "Nothing goes out until you press Send and confirm with Touch ID." : "Nothing goes out until you press Send and confirm with your passkey."),
        saved(),
        foot([btn("Back", "back", () => { w.step = 1; store(); go("after"); }), btn("Finish later", "later", () => later(false))], [btn("Copy", "copy", copy), btn("Send", "send", () => send(m, to.lastChild), "go", { disabled: busy })]),
        more("Other ways", "mail", field("Subject", d.subject, (v) => { d.subject = v; soon(); }, { k: "subject" }), h("div", {}, h("a", { href: mailto(d), k: "mailto", onclick: (e) => { e.target.href = mailto(d); store(); } }, "Open it in my mail app")), h("div", {}, btn("I sent it myself", "done", () => later(true))), drop()));
    },
  };

  function lineRow(d, l, i, show, chips) {
    return h("input", { type: "text", value: l.text, "aria-label": "Line " + (i + 1), k: "line-" + (i + 1), maxlength: 200, autocomplete: "off",
      placeholder: ["e.g. How is the new team going?", "e.g. I have five years in payments", "e.g. Who else should I talk to?"][i] || "Another line",
      onfocus: () => { meet.row = i; words(l, chips, show); show(); },
      onkeydown: (e) => {
        // Enter is the next line, and a new one after the last.
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        if (i === d.lines.length - 1 && l.text.trim() && d.lines.length < MAX_LINES) {
          d.lines.push({ text: "" });
          draw();
        }
        focus("line-" + (i + 2));
      },
      onpaste: (e) => {
        const got = cutUp((e.clipboardData && e.clipboardData.getData("text")) || "");
        if (got.length < 2) return;
        e.preventDefault();
        const room = MAX_LINES - i;
        d.lines.splice(i, d.lines.length - i, ...got.slice(0, room).map((text) => ({ text: text.slice(0, 200) })));
        if (got.length > room) toast("Only the first " + room + " lines fit. Fewer lines are easier to find.");
        draw();
      },
      oninput: (e) => { l.text = e.target.value; meet.row = i; words(l, chips, show); show(); } });
  }

  // A long line's big words: the first ones, unless others are tapped. They stay next to each other,
  // so what shows big is always a piece of the line.
  function words(l, box, show) {
    const all = l.text.trim().split(/\s+/).filter(Boolean);
    box.replaceChildren();
    if (all.length < 10) {
      l.choose = false;
      return;
    }
    if (!l.choose) {
      box.append(h("span", { class: "sub" }, l.kw && l.text.includes(l.kw) ? "“" + l.kw + "” shows big, the whole line small." : "The first words of this line show big, the rest small."), btn("Choose other words", "choose", () => { l.choose = true; words(l, box, show); }, "link"));
      return;
    }
    const text = l.text.trim().replace(/\s+/g, " ");
    const at = l.kw && text.includes(l.kw) ? text.slice(0, text.indexOf(l.kw)).split(" ").length - 1 : -1;
    const n = at >= 0 ? l.kw.split(" ").length : 0;
    const tap = (i) => {
      const from = n === 1 ? Math.min(at, i) : i;
      const to = n === 1 ? Math.max(at, i) : i;
      l.text = text;
      l.kw = n === 1 && at === i ? "" : all.slice(from, to + 1).join(" ");
      words(l, box, show);
      show();
    };
    box.append(h("span", { class: "sub whole" }, n === 1 ? "Now tap the last word to show big." : "Tap the first word to show big, then the last."), ...all.map((t, i) => btn(t, "word-" + i, () => tap(i), "word", { "aria-pressed": String(i >= at && i < at + n && n > 0) })));
  }

  // A pasted slip, cut at line ends, slashes and bullets.
  const cutUp = (t) => t.split(/\n+|\s+\/\s+|\s*[•·]\s*/).map((x) => x.replace(/^[-*\d.)\s]+(?=\D)/, "").trim()).filter(Boolean);

  const storyWritten = (s) => !!(s.name.trim() || s.steps.some((x) => !F.isEmpty(x)));
  const storyName = (s, i) => s.name.trim() || "Story " + (i + 1);

  // The preview of an interview: the story being written, at its step; what they are asked first, if
  // that is what the call begins with.
  function peek(m, d) {
    if (m.told === "ask") return;
    const n = d.stories.slice(0, meet.row).filter(storyWritten).length;
    const all = m.cards.filter((c) => !c.tag && !c.todo);
    if (m.show.includes("cards")) meet.hud.story(m.cards.indexOf(all[Math.min(n, all.length - 1)]), meet.step || 0);
    else if (m.show.includes("order")) meet.hud.story(null, 0);
  }

  // The first step with nothing in it, of the stories that were begun.
  function holeOf(d) {
    for (const [i, s] of d.stories.entries()) {
      const k = storyWritten(s) ? s.steps.findIndex(F.isEmpty) : -1;
      if (k >= 0) return { i, name: storyName(s, i), step: F.START[k], k: "story-" + (i + 1) + "-" + (k + 1) };
    }
    return null;
  }

  // The stories, answers and questions of an earlier interview, as new ones of this.
  async function bring(d, id) {
    try {
      const from = draftOf(await rpc("zephyr.meeting_get", { id }));
      d.stories = from.stories.map((s) => ({ name: s.name, fits: s.fits, steps: s.steps }));
      for (const tag of ["they_ask", "my_q", "if_blank"]) if (!(d.extra[tag] || "").trim()) d.extra[tag] = from.extra[tag];
      meet.row = 0;
      draw();
      toast("Check each one: they are yours to change here.");
    } catch (error) {
      failed(error, "They did not load.");
    }
  }

  // One story is open to write at a time; of the others the name and what is still empty.
  function storyRow(s, i, show) {
    const n = i + 1;
    const at = (step) => () => { meet.row = i; meet.step = step; show(); };
    const set = (k) => (e) => { s[k] = e.target.value; at(0)(); };
    const holes = s.steps.map((x, k) => (F.isEmpty(x) ? F.START[k] : "")).filter(Boolean);
    if (meet.row !== i && meet.d.stories.length > 1) {
      return h("div", { class: "story row" }, h("div", { class: "grow" }, h("b", {}, storyName(s, i)), h("div", { class: "sub" }, !storyWritten(s) ? "Nothing written yet" : holes.length ? "Not written yet: " + F.list(holes) : "All five steps are written")), btn("Edit", "story-" + n + "-edit", () => { meet.row = i; meet.step = 0; draw(); focus("story-" + n + "-name"); }, null, { "aria-label": "Edit " + storyName(s, i) }));
    }
    const ph = [["e.g. Double charges at checkout", "e.g. double charges"], ["e.g. Stop it before the weekend sale", "e.g. weekend sale"], ["e.g. Rolled back in 20 min\nAdded a check on the order id", "e.g. rolled back, order id"], ["e.g. 0 repeats in 3 months", "e.g. 0 repeats"], ["e.g. I test what fails, not only what works", "e.g. what fails"]];
    return h("div", { class: "story" },
      h("div", { class: "row two" }, h("label", { class: "grow" }, "Story " + n, h("input", { type: "text", value: s.name, placeholder: "e.g. Payment outage", k: "story-" + n + "-name", maxlength: 60, autocomplete: "off", onfocus: at(0), oninput: set("name") })),
        h("label", { class: "grow" }, "Good for questions about", h("input", { type: "text", value: s.fits, placeholder: "e.g. failure, pressure", k: "story-" + n + "-fits", maxlength: 80, autocomplete: "off", oninput: set("fits") }))),
      s.steps.map((x, k) => {
        const note = h("span", { class: "sub warn" });
        const fit = () => { note.textContent = x.lines.length > F.LINES ? "Only the first " + F.LINES + " lines are kept" : x.lines.some((l) => l.length > F.LINE) ? "A line is cut at " + F.LINE + " letters" : ""; };
        fit();
        return h("div", { class: "row two step" },
          h("label", { class: "grow" }, h("span", {}, F.START[k], h("span", { class: "sub" }, " · " + F.PLAN[k] + " s")), h("textarea", { rows: F.LINES, value: x.lines.join("\n"), placeholder: ph[k][0], k: "story-" + n + "-" + (k + 1), maxlength: 400, onfocus: at(k), oninput: (e) => { x.lines = e.target.value.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); fit(); at(k)(); } }), note),
          h("label", { class: "keys" }, "Keywords", h("input", { type: "text", value: x.keys, placeholder: ph[k][1], k: "story-" + n + "-" + (k + 1) + "-keys", maxlength: 100, autocomplete: "off", onfocus: at(k), oninput: (e) => { x.keys = e.target.value; at(k)(); } })));
      }));
  }

  // ---- what may show: a switch for each, the same in the setup and while it runs ----

  const flip = (on, k, label, set) => h("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(on), k, onclick: () => set(!on) }, h("span", {}, label), h("i", {}));

  // The owner's own set. It never turns the coach on in a real call; in a practice it is on anyway.
  function usualOf({ kind, play }) {
    try {
      const got = JSON.parse(localStorage.getItem("zephyr-usual-" + kind));
      if (!Array.isArray(got)) return null;
      const own = got.filter((a) => F.all(kind).some(([id]) => id === a) && !F.COACH.includes(a));
      return kind === "interview" && play === "practice" ? own.concat(F.COACH) : own;
    } catch (_) {
      return null;
    }
  }

  // `d`: the draft or the live meeting. `act.ask`: what to say to them, on a page of its own;
  // `act.told`: their answer, given right here while it runs.
  function switches(d, change, act) {
    const real = d.play === "real";
    const n = F.toTell(d.kind, d.aids).length;
    const state = !n ? "none on" : d.told === "yes" ? "they said yes" : d.told === "ask" ? "I’ll ask at the start" : n + " on, not asked yet";
    const group = ([id, name, all]) => {
      const tell = id === F.TELL;
      const own = tell && !real;
      return h("section", { class: tell && real ? "tell" : "", "aria-label": own ? "What a real one asks about first" : name },
        h("h2", {}, own ? (d.kind === "coding" ? "In a real test, ask first" : "In a real call, tell them first") : name, tell && real ? h("em", {}, state) : null),
        all.map(([aid, label]) => flip(d.aids.includes(aid), "sw-" + aid, label, (on) => change(d.aids.filter((a) => a !== aid).concat(on ? [aid] : [])))),
        id === "time" && micOffered(d) ? [flip(!!d.mic, "sw-mic", "Tell me when I talk for 2 minutes", act.mic), h("p", {}, "It listens to how loud I am, only with earphones. No sound or words are kept.")] : null,
        id === "coach" ? [h("p", {}, "On in practice. Off in a real call until I switch it on. It hears only my voice and checks that my face is in the picture. No sound, picture or words are kept, only the numbers after it."), model(d)] : null,
        tell && real && n && act.ask ? btn("What to say", "ask", act.ask, "lnk") : null,
        tell && real && n && act.told && d.told !== "yes" ? h("div", { class: "bt" }, btn("They said yes", "told-yes", () => act.told("yes")), d.told === "ask" ? null : btn("Show me what to say", "told-ask", () => act.told("ask"))) : null);
    };
    const mic = d.kind === "coding" && micOffered(d) ? h("section", { "aria-label": "Microphone" }, flip(!!d.mic, "sw-mic", "Tell me when I talk for 2 minutes", act.mic)) : null;
    const [a, b, c, t] = F.GROUPS[d.kind];
    const later = act.ask ? h("p", { class: "later" }, "Not built yet: " + F.LATER[d.kind].join(", ") + ".") : null;
    return b ? [h("div", { class: "g" }, group(a), group(b)), h("div", { class: "g" }, group(c), group(t), later)] : [h("div", { class: "g" }, group(a), mic, later)];
  }

  // The words are read on the Mac itself, by a model that comes only when the owner wants it.
  function model(d) {
    const s = meet.speech;
    if (!s || s.state === "ready" || !["um", "content"].some((a) => d.aids.includes(a))) return null;
    if (s.state === "loading") return h("p", { role: "status", class: "model" }, "Downloading what hears the words: " + s.percent + "%");
    return h("div", { class: "model" }, h("p", {}, (s.state === "failed" ? "It did not come. " : "") + "To hear words, this Mac needs a model: " + s.mb + " MB, once. Nothing you say leaves the Mac for it."), btn(s.state === "failed" ? "Try again" : "Download it", "model", () => window.zephyrHud.tell({ speech: "get" }), "lnk"));
  }
  window.addEventListener("zephyr:speech", (event) => {
    const was = JSON.stringify(meet.speech);
    meet.speech = event.detail;
    if (was === JSON.stringify(meet.speech)) return;
    const n = root.querySelector(".model");
    if (n && meet.speech.state === "loading" && n.tagName === "P") n.textContent = "Downloading what hears the words: " + meet.speech.percent + "%";
    else if (meet.screen === "setup") draw();
  });

  // The same switches in a practice of their own: the real one stays as it was prepared.
  async function practise() {
    const d = meet.d;
    if (d.play === "practice") return start();
    try {
      await save();
      const cards = cardsOf(meet.d).map((c) => { const x = Object.assign({}, c); delete x.id; return x; });
      const m = await rpc("zephyr.meeting_save", { title: (d.title.trim() || autoTitle(d)).slice(0, 69) + " · Practice", kind: d.kind, play: "practice", person: personOf(d), purpose: d.goal.trim(), lang: d.lang, minutes: d.minutes, cards, reqs_custom: d.kind === "coding" ? lines(d.reqs).slice(0, MAX_REQS) : undefined });
      // The coach is on in it, whatever the real one has.
      const aids = d.kind === "interview" ? [...new Set(d.aids.concat(F.COACH))] : d.aids;
      await rpc("zephyr.meeting_set", { id: m.id, aids, mic: d.mic });
      await start(m.id);
    } catch (error) {
      failed(error, "It did not start: " + shell.said(error));
    }
  }

  // ---- while it runs ----

  async function note(input) {
    const text = input.value.trim();
    if (!text) return;
    try {
      const { note } = await rpc("zephyr.meeting_note", { id: meet.m.id, text });
      meet.m.notes = (meet.m.notes || []).concat(note);
      input.value = "";
      if (meet.hud) {
        // The phone shows it itself.
        meet.hud.take(meet.m);
        meet.hud.render();
      }
      asked(note.id);
    } catch (error) {
      failed(error, "Not saved.");
    }
  }

  // Said only once the HUD has it on screen: it answers in a moment (`changed`).
  const SHOWN = { found: "It is on the HUD now.", none: "The HUD has it, but no card fits.", line: "It is over your answer now.", hidden: "Saved, but the HUD is hidden. Press ⌥⇧H to see it." };
  function asked(id) {
    clearTimeout((meet.waits || {}).late);
    meet.waits = null;
    const how = meet.unseen ? "hidden" : meet.answers && meet.answers[id];
    if (how) return toast(SHOWN[how]);
    toast("Saved.");
    meet.waits = { id, late: setTimeout(() => {
      meet.waits = null;
      if (!meet.phone) toast("Saved, but the HUD has not shown it. Hold ⌥⇧M to type it there.");
    }, 6000) };
  }

  // Another page did something: the HUD showed a question typed here, or one was typed elsewhere.
  function changed(what) {
    if (what.shown) {
      meet.answers = { [what.shown]: what.how };
      if (!meet.waits || meet.waits.id !== what.shown || !SHOWN[what.how]) return;
      clearTimeout(meet.waits.late);
      meet.waits = null;
      return toast(SHOWN[what.how]);
    }
    // The phone is a HUD itself. The window keeps to its own pace: every key on the HUD is a change.
    if (meet.phone && what.note && meet.m && what.id === meet.m.id) follow();
  }

  async function saveReqs() {
    if (meet.reqs === null) return;
    try {
      meet.m = await rpc("zephyr.meeting_save", { id: meet.m.id, reqs_custom: lines(meet.reqs).slice(0, MAX_REQS) });
      meet.reqs = null;
      toast("Saved. ⌥⇧G goes through them one by one.");
      draw();
    } catch (error) {
      failed(error, "Not saved.");
    }
  }

  async function askError() {
    const m = meet.m;
    const text = meet.error.trim();
    if (!text || meet.asking) return;
    meet.asking = true;
    draw();
    try {
      await rpc("zephyr.meeting_ask", { id: m.id, want: "error", text });
      const got = await rpc("zephyr.meeting_get", { id: m.id });
      if (meet.m && meet.m.id === m.id) meet.m = got;
    } catch (error) {
      failed(error, /not set up/.test((error && error.message) || "") ? "No AI is set up on the server." : "No answer came. Try again.");
    } finally {
      meet.asking = false;
      draw();
    }
  }

  async function finish() {
    try {
      enter(await rpc("zephyr.meeting_end", { id: meet.m.id }));
    } catch (error) {
      failed(error, "It did not end. Try again.");
    }
  }

  // Where the lines are. Hidden, that comes first, with the way back.
  function where(m) {
    const shows = m.show || [];
    if (meet.unseen) return "The HUD is hidden. Press ⌥⇧H to show it again, or choose Show or hide the HUD from the Z in the menu bar.";
    if (m.kind === "chat" || shows.some((a) => a !== "left")) return "Your lines are on the HUD, over the call. You do not need this window until the end.";
    return shows.length ? "Your HUD shows the time left and nothing else." : "Your HUD shows nothing.";
  }
  // Only that sentence changes: nothing being typed is drawn again.
  window.addEventListener("zephyr:hud", (event) => {
    meet.unseen = !!event.detail.hidden;
    const n = root.querySelector(".where");
    if (n && meet.m) n.textContent = where(meet.m);
  });

  // The phone: the line on now, big, and two buttons that need no aim.
  function remote(m, only, tools, end) {
    const top = h("div", { class: "min" });
    const said = h("div", { class: "said", role: "status" });
    const buttons = h("div", { class: "buttons-big" });
    if (!meet.hud || meet.hud.ui.m === null || meet.hud.ui.m.id !== m.id || !meet.remote) {
      meet.hud = window.ZephyrHud(h("div", {}), { rpc, keep: true, types: false, rows: 20, drawn: (s) => { meet.shown = s; if (meet.paint) meet.paint(); } });
      meet.remote = true;
    }
    const hud = meet.hud;
    meet.paint = () => {
      const { pill, line, card } = meet.shown || {};
      if (!pill) return void [top, said, buttons].forEach((n) => n.replaceChildren()); // nothing is on
      top.replaceChildren(h("span", { class: pill.ai ? "ai-ink" : "" }, pill.mode || (only && m.kind === "coding" ? "Real test" : only ? "Time only" : "")), h("span", {}, pill.min || ""));
      const say = pill.say && !only ? h("p", { class: "clock" }, pill.cue) : null;
      const rows = (list) => h("ol", {}, list.map((r) => h("li", { class: r.state || (r.on ? "on" : r.seen ? "seen" : "") }, r.n !== undefined ? btn(String(r.n), "row-" + r.n, async () => { if (!/^\d$/.test(String(r.n))) return; await hud.key(String(r.n), true); if (m.kind !== "coding") hud.release(); }) : null, h("span", {}, r.text, r.small ? h("small", {}, r.small) : null))));
      said.replaceChildren(...[say, only && pill.min ? h("div", { class: "big" }, pill.min.replace(/ left$/, "") + " left") : null,
        line ? [line.ai ? h("span", { class: "ai" }, line.ai) : line.top ? h("p", { class: "top" }, line.top) : null, h("div", { class: "big" }, line.cue), line.rest ? h("p", { class: "rest" }, line.rest) : null] : null,
        card ? [card.ai ? h("span", { class: "ai" }, card.ai) : null, card.title ? h("p", { class: "top" }, card.title) : null, card.rows ? rows(card.rows) : null, card.code ? h("pre", {}, card.code) : null, card.under ? [h("p", { class: "top" }, card.underTitle || "Not checked yet"), rows(card.under)] : null, card.more ? h("p", { class: "top" }, card.more) : null] : null,
        !line && !card && !only ? h("div", { class: "big quiet" }, pill.cue) : null].flat(3).filter(Boolean));
      const req = hud.ui.what === "req";
      const held = !!hud.ui.held;
      const tap = async () => { if (hud.ui.held) hud.release(); else await hud.tap(); };
      const press = async (name) => { if (hud.ui.held) hud.release(); await hud.key(name, true); await hud.key(name, false); };
      const go = [btn(req ? "Yes, next" : held ? "Close" : m.kind !== "chat" ? "Next step" : "Next line", "tap", tap, "one"), btn(req ? "Not yet" : m.kind === "coding" ? ((m.show || []).includes("plan") ? "A hint" : "Where was I?") : "Words to say", "help", () => press("help"), "two"),
        h("div", { class: "row" }, m.kind === "interview" ? btn("Back", "one-back", () => press("back"), "three") : null, btn(m.kind === "interview" ? "Stories" : "Everything", "hold", () => hud.hold(), "three", { disabled: held }), m.kind === "coding" ? btn("Check off", "pin", () => press("pin"), "three") : null, btn("Mark", "mark", () => press("mark"), "three"))];
      const was = document.activeElement && buttons.contains(document.activeElement) ? document.activeElement.dataset.k : null;
      buttons.replaceChildren(...(only ? [] : go));
      if (was) focus(was);
    };
    hud.take(m);
    hud.render();
    meet.paint();
    return h("div", { class: "zp" }, top, said, h("div", { class: "sp" }), buttons, h("div", { class: "under" }, only || !tools.slice(0, 4).some(Boolean) ? null : h("details", { class: "more", open: meet.opened === "tools", ontoggle: (e) => { meet.opened = e.target.open ? "tools" : null; } }, h("summary", { k: "more-tools" }, "Type something"), h("div", { class: "in" }, tools.slice(0, 4))), tools[4], end));
  }

  // The meeting on screen is read again every few seconds: the HUD may have moved or ended it. Not
  // under someone's typing: a redraw would break a syllable being composed.
  async function follow() {
    const m = meet.m;
    if (!m || meet.screen !== "live" || root.hidden || document.hidden) return;
    const typing = () => /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || "") && root.contains(document.activeElement) && document.activeElement.type !== "checkbox";
    let got;
    try {
      got = await rpc("zephyr.meeting_get", { id: m.id });
    } catch (error) {
      if (error && error.code === -32000 && meet.m === m) go("home"); // deleted elsewhere
      return;
    }
    if (meet.m !== m) return;
    if (got.phase !== "live") return enter(got);
    const plain = (x) => JSON.stringify(Object.assign({}, x, { cur: 0, stages: 0, notes: 0, rungs: 0 }));
    const same = plain(got) === plain(m);
    meet.m = got;
    if (meet.phone && meet.hud) {
      meet.hud.take(got);
      meet.hud.render();
    }
    if (!same && !typing()) draw();
  }

  // ---- after it ----

  function wrapOf(m) {
    const w = m.wrap || {};
    m.wrap = Object.assign({ theirs: "", done: false }, w, { summary: w.summary || [], actions: (w.actions || []).filter((a) => a.on !== false), draft: w.draft || { to: "", subject: "", body: "" }, step: w.step || 1 });
    return m.wrap;
  }

  const saved = () => h("p", { class: "sub saved", role: "status" }, meet.saved);
  function setSaved(text) {
    meet.saved = text;
    const n = root.querySelector(".saved");
    if (n) n.textContent = text;
  }

  // Kept a moment after the last change.
  function soon() {
    clearTimeout(meet.saveT);
    meet.saveT = setTimeout(store, 800);
  }

  async function store(done) {
    clearTimeout(meet.saveT);
    const m = meet.m;
    if (!m || m.phase !== "wrap") return true;
    const w = m.wrap;
    try {
      await rpc("zephyr.meeting_wrap", { id: m.id, summary: w.summary, actions: w.actions.filter((a) => a.text.trim()), draft: w.draft, step: w.step, theirs: w.theirs, done: done === undefined ? w.done : done });
      setSaved("Saved");
      return true;
    } catch (error) {
      setSaved("Not saved yet");
      failed(error, "Not saved: " + shell.said(error));
      return false;
    }
  }

  async function later(done) {
    if (await store(done)) go("home");
  }

  // The notes of the call, one on each line, and what else can still be done with it.
  function notesOf(m, w) {
    const back = m.ended && now() - m.ended <= RESUME_SECS;
    return more(w.summary.length ? "My notes from it (" + w.summary.length + "), and more" : "More", "notes",
      field("My notes", w.summary.join("\n"), (v) => { w.summary = v.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).slice(0, 50); soon(); }, { area: Math.min(8, Math.max(2, w.summary.length + 1)), k: "notes", max: 20000, sub: "One on each line" }),
      back ? h("div", {}, btn("It is not over: go back to it", "resume", resume)) : null, drop());
  }

  async function resume() {
    try {
      await store();
      enter(await rpc("zephyr.meeting_resume", { id: meet.m.id }));
      toast(meet.m.play === "real" && meet.m.kind !== "chat" ? "Back in it. What needs their yes is off." : "Back in it.");
    } catch (error) {
      failed(error, "It could not go back: 30 minutes have passed.");
    }
  }

  // ---- the coach's look back ----

  const LEVEL = { up: "Better than usual", same: "As usual", down: "Below usual", faster: "Faster than usual", slower: "Slower than usual" };
  const clock = (s) => Math.floor(Math.round(s) / 60) + ":" + String(Math.round(s) % 60).padStart(2, "0");
  const FACT = {
    fillers: { name: "Filler words", less: true, one: (x) => String(Math.round(x)), now: (x) => (x > 0 && x < 0.5 ? "under 1" : "about " + Math.round(x)) + " in 100 words" },
    longest: { name: "Longest answer", less: true, one: clock, now: (x) => Math.floor(x / 60) + " min " + (Math.round(x) % 60) + " s" },
    results: { name: "Answers with a result", one: (x) => Math.round(x * 100) + "%", now: (x, v) => v.results + " of " + v.answers },
    pace: { name: "Pace", one: (x) => String(Math.round(x)), now: (x) => Math.round(x) + " words a minute" },
  };
  const GOOD = { fillers: "Few filler words", longest: "Your answers stayed short", results: "You said how things ended" };
  const NEXT_ONE = {
    fillers: ["Pause instead of “um”", () => "A second of silence is easier to listen to."],
    longest: ["Stop after the result", (v) => "Your longest answer took " + clock((v.facts.find((f) => f.what === "longest") || {}).now || 0) + "."],
    results: ["Say the result", (v) => v.answers - v.results + " of " + v.answers + " did not say how it ended." + (v.missing !== null && v.missing !== 3 ? " Most often missing: " + F.START[v.missing] + "." : "")],
  };

  // Where today is on the bar: what is usual in its lighter part, right is better.
  function bar(f) {
    if (f.low === null) return null;
    const wide = Math.max(f.high - f.low, 0.001);
    let x = 38 + ((f.now - f.low) / wide) * 28;
    if (FACT[f.what].less) x = 104 - x;
    const dot = h("u", { class: f.level });
    dot.style.left = Math.max(3, Math.min(97, x)) + "%";
    return h("div", { class: "bar", "aria-hidden": "true" }, h("i", {}), dot);
  }

  // Three facts next to the owner's own practices, one good thing and one to practise. No total.
  function coach(m) {
    if (!m.coach) return null;
    const v = m.coach.view;
    if (!v) {
      wait(m);
      return h("section", { class: "box coach" }, h("p", { class: "sub", role: "status" }, meet.waited > 20 ? (meet.speech && meet.speech.state !== "ready" ? "The coach counted nothing: this Mac does not have its model yet." : "The coach heard nothing it could count.") : "The coach is adding it up…"));
    }
    if (!v.facts.length) return h("section", { class: "box coach" }, h("p", { class: "sub" }, "Too little was said for the coach to count."));
    const n = Math.min(...v.facts.map((f) => f.n));
    const good = v.good && GOOD[v.good];
    const next = v.next && NEXT_ONE[v.next];
    return h("section", { class: "box coach", "aria-label": "Coach" },
      h("h2", {}, n >= v.needed ? "Next to your last " + n + " practices" : "What the coach heard"),
      v.facts.map((f) => h("div", { class: "fact2", "data-item": f.what, "data-grade": { up: "better", same: "usual", down: "below" }[f.level] || "none", "data-value": String(f.now) }, h("div", { class: "row" }, h("b", {}, FACT[f.what].name), f.what === "results" ? h("span", { class: "ai" }, "AI") : null, f.level ? h("em", { class: f.level }, LEVEL[f.level]) : null),
        h("span", {}, FACT[f.what].now(f.now, v) + (f.low === null ? "" : ", usually " + (FACT[f.what].one(f.low) === FACT[f.what].one(f.high) ? FACT[f.what].one(f.low) : FACT[f.what].one(f.low) + " to " + FACT[f.what].one(f.high)))), bar(f))),
      n < v.needed ? h("p", { class: "sub" }, "After " + v.needed + " practices each is shown next to your own usual. " + (n ? n + " so far." : "This is the first.")) : h("p", { class: "sub" }, "The lighter part is your usual, the dot is today."),
      good ? h("div", {}, h("h2", {}, "A good moment"), h("p", {}, good + ".")) : null,
      next ? h("div", {}, h("h2", {}, "One thing to practise"), h("p", {}, h("b", {}, next[0] + ". "), next[1](v))) : null,
      h("p", { class: "sub" }, "Only you see this. No sound and no words were kept."));
  }

  // The app brings its numbers a few seconds after the end.
  function wait(m) {
    if (meet.waiting === m.id) return;
    Object.assign(meet, { waiting: m.id, waited: 0 });
    const look = async () => {
      if (meet.m !== m || meet.screen !== "after") return (meet.waiting = null);
      meet.waited += 2;
      const got = await rpc("zephyr.meeting_get", { id: m.id }).catch(() => null);
      if (meet.m !== m) return;
      if (got && got.coach && got.coach.view) m.coach = got.coach;
      else if (meet.waited <= 20) return setTimeout(look, 2000);
      const old = root.querySelector(".coach");
      if (old) old.replaceWith(coach(m));
    };
    setTimeout(look, 2000);
  }

  // The stage of a coding test that took the longest, or null when none took 3 minutes.
  function longest(m) {
    const took = {};
    (m.stages || []).forEach((s, i) => {
      const end = m.stages[i + 1] ? m.stages[i + 1].at : m.ended || now();
      took[s.stage] = (took[s.stage] || 0) + Math.max(0, end - s.at);
    });
    const [stage, secs] = Object.entries(took).sort((a, b) => b[1] - a[1])[0] || [];
    return secs >= 180 ? { stage, min: Math.floor(secs / 60) } : null;
  }

  // The stories marked while they were told, else all of them: which one to go over again.
  function again(m) {
    const story = (c) => c && !c.tag && !c.todo;
    const marked = [...new Set((m.notes || []).filter((n) => !n.text.trim() && story(m.cards[n.card])).map((n) => n.card))].map((i) => m.cards[i]);
    return (marked.length ? marked : (m.cards || []).filter(story)).slice(0, 3);
  }

  // The thank-you, from what was written on the screen before: said to them, not about them.
  function thanks(m) {
    const w = m.wrap;
    const name = (m.person || "").split(HOW)[0].trim().split(" ")[0];
    const small = (t) => t.trim().replace(/\.$/, "").replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase());
    const plain = name.replace(/[^\p{L}]/gu, "");
    const you = (t) => (plain ? small(t).replace(new RegExp("(^|[^\\p{L}])" + plain + "('s)?(?![\\p{L}])", "giu"), (_, a, s) => a + (s ? "your" : "you")) : small(t));
    const due = { Today: " today", Tomorrow: " tomorrow", Friday: " by Friday", Monday: " by Monday" };
    const all = w.actions.filter((a) => a.text.trim()).map((a) => you(a.text) + (due[a.due] && !/\b(today|tomorrow|friday|monday)\b/i.test(a.text) ? due[a.due] : ""));
    const list = all.length > 2 ? all.slice(0, -1).join(", ") + ", and " + all[all.length - 1] : all.join(" and ");
    const t = you(w.theirs || "").replace(/^(to|will) /, "");
    const sign = localStorage.getItem("zephyr-sign") || "";
    return "Hi " + (name || "there") + ",\n\nThank you for talking with me today." + (t ? " Thank you also for offering " + (/^(introduce|send|share|ask|forward|connect|put|look|check|pass|tell|talk|help|review|refer)\b/.test(t) ? "to " : "") + t + "." : "") + (list ? " I will " + list + "." : "") + "\n\nBest,\n" + sign;
  }

  async function toMail() {
    const m = meet.m;
    const w = m.wrap;
    const d = w.draft;
    // Written here again only while the owner has not changed it. A Korean one is the daemon's.
    const made = !d.body.trim() || d.body === meet.made || /^Hi [^\n]*,?\n\nThank you for taking the time to talk with me today\.\n/.test(d.body);
    if (made && m.lang !== "ko") d.body = meet.made = thanks(m);
    w.step = 2;
    if (await store()) go("mail");
  }

  function mailto(d) {
    const q = [];
    if (d.subject) q.push("subject=" + encodeURIComponent(d.subject));
    if (d.body) q.push("body=" + encodeURIComponent(d.body));
    return "mailto:" + encodeURIComponent((d.to || "").trim()).replace(/%40/g, "@") + (q.length ? "?" + q.join("&") : "");
  }

  // The name under the last thank-you is there again in the next one, on this device.
  function rememberName(body) {
    const at = body.lastIndexOf("\nBest,\n");
    const sign = at < 0 ? "" : body.slice(at + 7).trim();
    if (sign && sign.length <= 60) localStorage.setItem("zephyr-sign", sign);
  }

  async function copy() {
    const d = meet.m.wrap.draft;
    try {
      await navigator.clipboard.writeText(d.body);
      rememberName(d.body);
      await store(true);
      toast("Copied. Paste it into your mail.");
    } catch (_) {
      const area = root.querySelector('[data-k="body"]');
      if (area) area.select();
      toast("Select all is done: press ⌘C to copy.");
    }
  }

  // Sends the thank-you: saved, read back as the daemon keeps it, signed with the passkey over
  // exactly that recipient, subject and text (`meeting::mail_digest`), then sent by the daemon.
  async function send(m, to) {
    const d = m.wrap.draft;
    if (!d.to.trim() || !to.checkValidity()) {
      to.focus();
      to.reportValidity();
      if (!d.to.trim()) toast("Type their email address first.");
      return;
    }
    const same = () => meet.m && meet.m.id === m.id;
    meet.sending = m.id;
    draw();
    let said = "";
    try {
      if (!(await store())) return;
      Object.assign(d, (await rpc("zephyr.meeting_get", { id: m.id })).wrap.draft);
      if (same()) draw();
      const hash = await shell.sha256hex([d.to, d.subject, d.body].join("\n"));
      const signed = await shell.sign({ op: "mail", id: m.id, mail_sha256: hash });
      const done = await rpc("zephyr.meeting_send", Object.assign({ id: m.id }, signed));
      if (same()) {
        meet.m = done.meeting;
        wrapOf(meet.m);
      }
      if (done.outcome === "sent") rememberName(d.body);
      else said = done.outcome === "unsure" ? "It did not finish, so it may have gone. Look in your sent mail." : "Not sent: " + done.why;
    } catch (error) {
      said = "Not sent: " + shell.said(error);
    } finally {
      meet.sending = null;
      if (same()) draw();
      if (said) toast(said);
    }
  }

  // ---- drawing ----

  function focus(k) {
    const n = root.querySelector('[data-k="' + CSS.escape(k) + '"]');
    if (n) n.focus({ preventScroll: true });
    return n;
  }

  // What to say to the other side, from its question on: it opens above the switch that was pressed.
  function tellThem() {
    meet.telling = true;
    draw();
    const title = root.querySelector(".su .ask h2");
    if (!title) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    title.scrollIntoView({ block: "start" });
  }

  function draw(top) {
    if (root.hidden) return;
    const active = document.activeElement;
    const k = !top && active && root.contains(active) ? active.dataset.k : null;
    if (meet.screen !== "live") meet.remote = false;
    meet.paint = null;
    root.classList.toggle("remote", meet.screen === "live" && meet.phone);
    root.classList.toggle("dusk", meet.screen === "setup");
    root.replaceChildren(S[meet.screen]());
    sync();
    if (k) focus(k);
    if (top) {
      root.scrollTop = 0;
      const h1 = root.querySelector("h1");
      if (h1 && active && active !== document.body) {
        h1.tabIndex = -1;
        h1.focus({ preventScroll: true });
      }
    }
    banner();
  }

  // The open meeting lives in the address (#meeting/12), so a reload comes back to it.
  function sync() {
    const want = !root.hidden && meet.screen !== "home" && meet.m ? "#meeting/" + meet.m.id : "";
    if (meet.want && !want) return; // still opening the one the address named
    if (location.hash !== want) history.replaceState(null, "", want || location.pathname + location.search);
  }

  // On the other screens: a call is running.
  function banner() {
    const bar = document.getElementById("mz-live");
    const it = meet.live;
    bar.hidden = !it || !root.hidden;
    if (!bar.hidden) bar.replaceChildren(btn("On now: " + nameOf(it) + " · Open", "banner", () => { shell.showScreen("meeting"); open(it.id); }));
  }
  function track(m) {
    if (m.phase === "live") meet.live = m;
    else if (meet.live && meet.live.id === m.id) meet.live = null;
  }
  function noteLive(list) {
    meet.live = (list || []).find((it) => it.phase === "live") || null;
    banner();
  }

  matchMedia("(pointer: coarse)").addEventListener("change", (event) => {
    meet.phone = event.matches;
    draw();
  });
  setInterval(follow, 5000);
  setInterval(() => { if (meet.hud && (meet.screen === "try" || meet.remote)) meet.hud.tick(); }, 1000);
  // The real keys work on the screen that lets the owner try them.
  window.addEventListener("zephyr:key", (event) => {
    if (meet.screen === "try" && meet.hud && !root.hidden) meet.hud.key(event.detail.key, event.detail.down);
  });

  return {
    changed,
    // The screen was opened.
    show() {
      if (!meet.want) load(); // else the one the address names is on its way
    },
    // Another screen was opened.
    hidden() {
      meet.want = null;
      sync();
      banner();
    },
    // Connected, again or for the first time.
    async online() {
      rpc("zephyr.meeting_watch", {}).catch(() => null);
      if (meet.home) {
        meet.home = false;
        return shell.showScreen("meeting");
      }
      if (meet.want) {
        const id = meet.want;
        shell.showScreen("meeting");
        await open(id);
        meet.want = null;
        return sync();
      }
      if (!root.hidden) return load();
      try {
        noteLive((await rpc("zephyr.meeting_list", {})).meetings);
      } catch (_) {
        // the banner waits for the next connect
      }
    },
    address(hash) {
      if (hash.startsWith("#meeting/")) meet.want = Number(hash.slice(9)) || null;
      else if (hash === "#meeting") meet.home = true;
    },
  };
};
