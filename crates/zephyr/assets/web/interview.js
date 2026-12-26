// An interview on the overlay (docs/hud.md): a narrow band under the camera with the steps of the
// answer and the time left; under it what to say in the step that is on now, in two or three short
// lines; and one line for each step still to come. The owner's keys move it, one forward and one
// back. It needs no model and no microphone. hud.js owns the keys, the clock and the connection and
// hands an interview over to this; what may show is `m.show`, as the daemon said.
"use strict";

window.ZephyrInterview = (host) => {
  const F = window.ZephyrFeatures;
  const { ui, o, rpc, el, clean, cut, parts, upper, nameOf, now, left, clock, say, keep, rung } = host;
  const SHORT = ["Answer", "Reason", "Next"];
  const OVER = 1.5; // this much over its plan, a step says to go on
  const FEW = 1.15; // and in the look back this much is still as planned
  const THINK = "“Let me think of a specific example.”";
  const AGAIN = "“Could you say that last part again?”";
  const ROWS = 9;

  const on = (m, aid) => (m.show || []).includes(aid);
  const waits = (m) => m.play === "real" && m.told === "ask" && F.toTell(m.kind, m.aids || []).length > 0;
  const quiet = (m) => !(m.show || []).length && !waits(m);

  // ---- what there is to pick from: the stories, the short answers, the questions to ask ----

  function all(m) {
    // The daemon sends no card whose switch is off; a preview has them all.
    const by = (want) => (m.cards || []).filter((c) => !c.todo && want(c.tag || null) && on(m, c.tag === "my_q" ? "qs" : "cards"));
    const at = (c) => (c.i === undefined ? m.cards.indexOf(c) : c.i);
    const story = (c) => ({ i: at(c), story: true, name: upper(nameOf(c)), fits: clean(c.fits), names: F.START, plan: F.PLAN, steps: F.steps(c, parts), text: c.text });
    // "Why us? The team ships every week": the question is its name, the rest the answer.
    const short = (c) => {
      const [, q, a] = clean(c.text).match(/^(.{2,80}?\?)\s+(.+)$/) || [];
      const said = (q ? a : c.text).split(/\s+[/→]\s+/).slice(0, SHORT.length);
      return { i: at(c), name: q || c.name || cut(clean(c.text), 40), fits: "short", names: SHORT.slice(0, said.length), steps: said.map((l) => ({ lines: [l], keys: c.kw && l.includes(c.kw) ? c.kw : "" })), text: c.text };
    };
    const mine = (c) => ({ i: at(c), mine: true, name: clean(c.text), fits: "ask them", names: [], steps: [], text: c.text });
    return [...by((t) => !t).map(story), ...by((t) => t === "they_ask").map(short), ...by((t) => t === "my_q").map(mine)];
  }
  // The list has a key for nine. The questions to ask keep their places, as nobody asks for them; a
  // story past the ninth place is still found by what was asked, and the setup names it (`left`).
  function items(m) {
    const every = all(m);
    const mine = every.filter((x) => x.mine).slice(0, ROWS);
    return [...every.filter((x) => !x.mine).slice(0, ROWS - mine.length), ...mine];
  }
  const leftOut = (m) => { const shown = new Set(items(m).map((x) => x.i)); return all(m).filter((x) => !shown.has(x.i)).map((x) => x.name); };
  const PLAIN = { i: null, name: "", names: F.START, plan: F.PLAN, steps: [] }; // the order alone, with no story
  const here = (m) => (ui.at.card === null ? null : all(m).find((x) => x.i === ui.at.card) || null);
  const item = (m) => here(m) || PLAIN;

  // The place in this interview, kept on this device by hud.js.
  const place = (m) => ({ id: m.id, iv: true, view: "", back: "", card: null, step: -1, since: now(), took: [], used: [], asked: [], folded: false, help: 0, cur: m.cur, found: null, heard: heard(m), turn: 0, mute: false, notes: [] });
  const heard = (m) => Math.max(0, ...(m.notes || []).map((n) => n.id));

  // ---- moving ----

  function go(view) {
    if (["found", "none", "type"].includes(view)) ui.coach = null;
    ui.at.view = view;
    ui.at.help = 0;
    ui.field = false;
    ui.notice = null;
    keep();
  }

  // The seconds of the step on now are counted, however often it is come back to.
  function bank() {
    const at = ui.at;
    if (at.view === "say" && at.step >= 0) at.took[at.step] = (at.took[at.step] || 0) + now() - at.since;
    at.since = now();
  }
  const spent = () => (ui.at.took[ui.at.step] || 0) + now() - ui.at.since;

  function open(m, x) {
    const at = ui.at;
    if (x.mine) {
      at.card = x.i;
      at.step = -1;
      at.asked = at.asked.filter((i) => i !== x.i).concat(x.i);
      ui.must = false;
      return go("ask");
    }
    Object.assign(at, { card: x.i, step: 0, took: [], since: now(), turn: at.turn + 1 });
    if (x.i !== null && x.i !== m.cur) {
      m.cur = at.cur = x.i;
      rpc("zephyr.meeting_set", { id: m.id, cur: x.i }).catch(() => null);
    }
    go("say");
  }

  function step(m, d) {
    const at = ui.at;
    const n = item(m).names.length;
    bank();
    at.step += d;
    if (at.step < 0) return items(m).length ? list() : go("");
    if (at.step < n) return go("say");
    at.step = n;
    if (at.card !== null) at.used = at.used.filter((i) => i !== at.card).concat(at.card);
    go(on(m, "talk") ? "done" : "");
  }

  function list() {
    const at = ui.at;
    if (at.view === "say") bank();
    at.back = at.view === "say" ? "say" : "";
    if (at.back !== "say") at.step = -1;
    go("list");
  }

  const next = (m) => {
    const rows = items(m);
    return rows.find((x) => !x.mine && !ui.at.used.includes(x.i)) || rows.find((x) => x.mine && !ui.at.asked.includes(x.i)) || rows[0];
  };

  function tap(m) {
    const at = ui.at;
    if (quiet(m)) return;
    if (ui.must) {
      const q = unasked(m);
      if (at.view === "say") bank();
      if (q) return open(m, q);
    }
    if (["blank", "none"].includes(at.view)) return resume();
    if (at.view === "list") return open(m, next(m));
    if (at.view === "found") return open(m, at.found.items[0]);
    if (at.view === "say") return step(m, 1);
    if (["ask", "done"].includes(at.view)) at.step = -1;
    if (items(m).length) return list();
    if (on(m, "order")) return open(m, PLAIN);
    go("");
  }

  // Back to what was under the line for going blank: the same step, and its clock goes on.
  function resume() {
    const at = ui.at;
    at.since = now();
    go(at.back === "say" && at.step >= 0 ? "say" : "");
  }

  function back(m) {
    const at = ui.at;
    if (quiet(m)) return;
    if (["blank", "none", "list", "found"].includes(at.view)) return resume();
    if (at.view === "ask") return list();
    if (at.step > 0) {
      if (at.view === "say") return step(m, -1);
      at.step -= 1;
      at.since = now();
      return go("say");
    }
    if (at.view === "say") return step(m, -1);
  }

  // A sentence for a blank mind, then, where hints may show, what a model has to say of this story.
  async function help(m) {
    const at = ui.at;
    const story = at.step >= 0 && (at.view === "say" || at.back === "say") && (here(m) || {}).story;
    const hints = on(m, "hints") && story ? 3 : 0;
    const own = (m.cards || []).find((c) => c.tag === "if_blank");
    const lines = on(m, "blank") ? (hints ? [own ? clean(own.text) : THINK] : [own ? clean(own.text) : THINK, AGAIN]) : [];
    const n = lines.length + hints;
    if (!n) return;
    const k = at.view === "blank" ? (at.help + 1) % n : 0;
    let got = null;
    if (k >= lines.length) {
      m.cur = at.card;
      got = await rung(m, k - lines.length + 1);
      if (!got || ui.m !== m) return;
    }
    if (at.view !== "blank") {
      if (at.view === "say") bank();
      at.back = at.view === "say" ? "say" : "";
    }
    go("blank");
    at.help = k;
    if (got) ui.coach = null; // never the two together
    ui.say = got ? { ai: (got.ai ? "AI hint " : "Hint ") + got.rung + " of 3", cue: got.kw || got.pre + got.post, rest: got.kw && (got.pre + got.post).trim() ? got.pre + got.kw + got.post : "" } : { cue: lines[k] };
    keep();
  }

  const fold = (m) => {
    if (quiet(m)) return;
    ui.at.folded = !ui.at.folded;
    keep();
  };

  // ---- what they asked: typed by the owner, never heard ----

  // Words of the asking itself, and those every story has: they say nothing of which one is meant.
  const ASKING = new Set("about after again also always been before best came come could describe does doing done during each else ever every example from gave give given goes going good great have here into just keep kept kind know known last like little long look looked made make making many maybe more most much never next often once only other over really said same show showed some soon such sure take taken talk tell than that their them then there they thing things this through time times told took under used using very want wanted well anything everyone everything nobody nothing someone something went were what when where which while will with would your you've".split(" "));

  // The word all its forms share: "fail" of failed and failure, "lead" of led and leadership. Not
  // always a word itself ("migr" of migrate and migration), which nobody sees. FAMILY has what no rule
  // finds, OWN the words a rule would take for another ("order" is not of "ordinary").
  const FAMILY = "lead led leader leadership|break broke broken|build built|catch caught|choose chose chosen choice|decide decision|deal dealt|drive drove driven|fall fell fallen|fight fought|find found|grow grew grown growth|hold held|lose lost loss|mistake mistook mistaken|resolve resolution|run ran|sell sold|send sent|solve solution|speak spoke spoken|spend spent|succeed success|teach taught|win won|write wrote written|analyse analyze analysis|persuade persuasion|depend dependent|critic critical criticism criticize|risk risky|pressure pressures pressured|prioritize prioritise priority".split("|").map((f) => f.split(" "));
  const OWN = new Set("customer customers founder founders general generally meeting meetings number numbers order orders paste pasted pasting plane planes pressure server servers".split(" "));
  const DROPS = ["ibility", "ability", "ement", "ments", "ment", "ure", "ity", "ance", "ence", "ency", "ship", "ion", "ive", "able", "ible", "ful", "less", "ness", "ous", "ally", "ly", "al", "ic", "er", "or", "ate", "at", "e"];
  function base(word) {
    let w = word;
    const cut = (end, put = "", least = 3) => {
      const rest = w.slice(0, -end.length);
      if (!w.endsWith(end) || rest.length < least || !/[aeiouy]/.test(rest)) return false;
      w = rest + put;
      return true;
    };
    if (!/^[a-z]+$/.test(w)) return w;
    if (!/(ss|us|is)$/.test(w)) cut("ies", "y", 2) || (/(ss|x|z|ch|sh)es$/.test(w) && cut("es")) || cut("s");
    if (OWN.has(w)) return w;
    cut("ied", "y", 2) || ((!w.endsWith("eed") || /.greed$/.test(w)) && cut("ed")) || cut("ing") || (w.endsWith("ery") && cut("y"));
    if (OWN.has(w)) return w;
    for (let i = 0; i < 4 && DROPS.some((end) => cut(end, "", 4)); i++);
    return w.replace(/([^aeiou])\1$/, "$1");
  }
  const ROOT = new Map(FAMILY.flatMap((f) => f.flatMap((w) => [[w, f[0]], [base(w), f[0]]])));
  const stem = (w) => ROOT.get(w) || ROOT.get(base(w)) || base(w);
  const same = (v, w) => v === w || stem(v) === stem(w);
  const COMMON = new Set("answer better company customer different experience first handle help important interview issue learn manager need part people person problem project result role situation story system task team user week work year".split(" ").map(stem));
  const wordsOf = (text) => clean(text).toLowerCase().match(/[\p{L}\d]+/gu) || [];

  // The stories that fit what was typed, best first; one not told yet before one told. A word of the
  // name or of what the owner said it is good for is enough. One in the story itself is a sign only
  // when it is no common word and no other story has it, or together with another: a wrong story is
  // worse than none.
  function match(m, text) {
    const typed = [...new Map(wordsOf(text).map((w) => [stem(w), w])).values()].filter((w) => ((w.length > 3 || ROOT.has(w)) && !ASKING.has(w)) || /^(ai|ml|ci|qa|sre|aws|sql)$/.test(w) || /\d/.test(w));
    const used = (x) => ui.at.used.includes(x.i);
    const every = all(m).filter((x) => !x.mine).map((x) => ({ x, named: wordsOf(x.name + " " + (x.story ? x.fits : "")), told: wordsOf([x.text, ...x.steps.flatMap((s) => [...s.lines, s.keys])].join(" ")) }));
    const has = (list, w) => list.some((v) => same(v, w));
    const phrase = " " + wordsOf(text).join(" ") + " "; // "why now" has no long word, and says it all
    const score = ({ named, told }) => (phrase.trim().includes(" ") && (" " + named.join(" ") + " ").includes(phrase) ? 3 : 0) + typed.reduce((sum, w) => {
      if (has(named, w)) return sum + 3;
      if (COMMON.has(stem(w)) || !has(told, w)) return sum;
      return sum + (every.filter((o) => has(o.told, w)).length === 1 ? 2 : 1);
    }, 0);
    return every.map((o) => [o.x, score(o)]).filter(([, s]) => s > 1)
      .sort((a, b) => b[1] - a[1] || used(a[0]) - used(b[0]) || a[0].i - b[0].i).slice(0, 3).map(([x]) => x);
  }

  async function asked(m, text) {
    const at = ui.at;
    if (!on(m, "cards")) return;
    if (at.view === "say") bank();
    if (at.view !== "type") at.back = at.view === "say" ? "say" : "";
    let found = { q: clean(text), items: match(m, text) };
    if (on(m, "pick")) {
      say("One moment…");
      host.render();
      try {
        const got = await rpc("zephyr.meeting_ask", { id: m.id, want: "pick", text });
        const every = all(ui.m || m);
        const picked = (got.picks || []).map((i) => every.find((x) => x.i === i)).filter(Boolean);
        if (picked.length) found = { q: found.q, ai: !!got.ai, items: picked };
      } catch (_) {
        // the owner's own words found what they found
      }
      if (!ui.m || ui.m.id !== m.id || !on(ui.m, "cards")) return;
    }
    at.found = found;
    go(found.items.length ? "found" : "none");
  }

  // A question typed in the Zephyr window or on the phone comes up here too.
  function heardMore(m) {
    const at = ui.at;
    const got = (m.notes || []).filter((n) => n.id > at.heard && n.text.trim()).pop();
    at.heard = Math.max(at.heard, heard(m));
    if (!got) return;
    ui.ending = false; // typing it is an answer to "End the interview?" as well
    asked(m, got.text).then(() => {
      host.render();
      const how = ui.hidden ? "hidden" : ["found", "none"].includes(at.view) ? at.view : "";
      if (how && ui.at === at) host.shown(m, got.id, how);
    });
  }

  // Told for a story the daemon no longer sends, or a switch that went off: nothing of it stays.
  function take(m) {
    const at = ui.at;
    if (at.found) at.found.items = at.found.items.map((x) => all(m).find((y) => y.i === x.i)).filter(Boolean);
    const gone = at.card !== null && !here(m);
    if (gone) Object.assign(at, { card: null, step: -1 });
    const dark = { say: gone || (at.card === null && !on(m, "order")), ask: gone, list: !items(m).length, found: !at.found || !at.found.items.length, none: !on(m, "cards"), type: !on(m, "cards"), done: !on(m, "talk"), blank: !on(m, "blank") && !on(m, "hints") }[at.view];
    if (dark) go("");
    if (at.view === "blank" && ui.say && ui.say.ai && !on(m, "hints")) go("");
    if (at.view === "blank" && ui.say && !ui.say.ai && !on(m, "blank")) go("");
    // The story another device opened is the one on now here too.
    if (at.cur !== m.cur) {
      at.cur = m.cur;
      const x = all(m).find((y) => y.i === m.cur);
      if (x && !x.mine && x.i !== at.card) open(m, x);
    }
    heardMore(m);
  }

  async function choose(m, n) {
    const at = ui.at;
    if (gated(m)) {
      if (n > 2) return;
      const mine = (m.aids || []).filter((a) => !F.tell(m.kind).includes(a));
      try {
        host.take(await rpc("zephyr.meeting_set", n === 1 ? { id: m.id, told: "yes" } : { id: m.id, aids: mine }));
      } catch (_) {
        say("Not saved · AI stays off");
      }
      return;
    }
    const rows = at.view === "list" ? items(m) : at.view === "found" ? at.found.items : at.view === "type" ? match(m, ui.typed || "") : [];
    if (rows[n - 1]) open(m, rows[n - 1]);
  }
  const gated = (m) => waits(m) && ui.at.view === "";
  const numbers = (m) => gated(m) || ["list", "found", "type"].includes(ui.at.view);

  // ---- the coach: one or two words, now and then ----

  const NOTES = { um: ["um", "“um”"], quiet: ["loud", "Too quiet"], nothing: ["loud", "Not heard"], face: ["face", "Out of frame"] };
  const NOTE = 3; // seconds in sight
  const REST = 20; // and between two of them
  const CALL = 3; // the most in a real call, and one an answer
  const coached = (m) => [...F.COACH, "content"].some((a) => on(m, a)); // what listens or looks

  // These two last: one that may not be shown yet waits until it may, for as long as it is still so.
  const LAST = ["nothing", "face"];
  const due = (m) => (ui.due && ui.due.id === m.id ? ui.due : (ui.due = { id: m.id }));
  const gone = (m, what) => { delete due(m)[what]; };

  function note(m, what) {
    if (LAST.includes(what)) due(m)[what] = true;
    else gone(m, "nothing"); // a word was heard
    noted(m, what);
  }
  const waiting = (m) => LAST.some((what) => due(m)[what] && noted(m, what)); // one at a time

  // What the app noticed. It is shown only where it is in nobody's way: never with a hint or while
  // the owner looks for a story, and not after they turned the notes off.
  function noted(m, what) {
    const [aid, text] = NOTES[what] || [];
    const at = ui.at;
    const deaf = what === "nothing";
    if (!aid || !on(m, aid) || at.mute || ui.hidden || ui.notice || ui.ending || gated(m)) return;
    if (["found", "none", "type"].includes(at.view) || (at.view === "blank" && ui.say && ui.say.ai)) return;
    // Not being heard waits for no rest and counts as none of them, as nothing else said now is of
    // use; it is said once a call, since some microphones send nothing between words.
    if (deaf ? at.deaf || (ui.coach && now() < ui.coach.until) : at.notes.length && now() - at.notes[at.notes.length - 1].at < REST) return;
    // Too quiet matters whichever answer it is; an "um" can wait for the next.
    const counted = at.notes.filter((n) => !n.deaf);
    const last = counted[counted.length - 1];
    if (m.play === "real" && !deaf && (counted.length >= CALL || (aid !== "loud" && last && last.turn === at.turn))) return;
    at.notes = at.notes.concat({ at: now(), turn: at.turn, deaf }).slice(-CALL - 1);
    if (deaf) at.deaf = true;
    gone(m, what);
    ui.coach = { text, kind: { um: "filler", face: "face" }[what] || "quiet", until: now() + NOTE };
    setTimeout(host.render, NOTE * 1000 + 50);
    keep();
    return true;
  }

  // The owner has paused for the other side: what comes next is another answer.
  function turned() {
    ui.at.turn += 1;
    keep();
  }

  function mute(m) {
    if (!coached(m)) return;
    ui.at.mute = !ui.at.mute;
    ui.coach = null;
    ui.due = null;
    say(ui.at.mute ? "Coach off" : "Coach on");
    keep();
  }

  // What the app is to listen and look for, and the names it may hear. The key closes the microphone
  // and the camera (`rest`); what was counted before it stays.
  function wants(m) {
    const names = [m.person, ...items(m).filter((x) => x.story).map((x) => x.name)].flatMap((n) => clean(n).split(/[,·]/)).map((n) => n.trim()).filter((n) => n.length > 4);
    const words = on(m, "um") || on(m, "content");
    const rest = !!ui.at.mute;
    return { um: on(m, "um"), words, texts: on(m, "content"), face: on(m, "face") && !rest, rest, alone: m.play !== "real", names: words ? [...new Set(names)].slice(0, 20) : [] };
  }

  const unasked = (m) => items(m).find((x) => x.mine && !ui.at.asked.includes(x.i));

  // What the clock says unasked, each once.
  function tick(m) {
    waiting(m);
    if (!on(m, "notice") || !m.minutes) return;
    const rest = left(m);
    const once = (name, when, text) => {
      if (!when || ui.told[name]) return;
      ui.told[name] = true;
      say(text());
    };
    once("over", rest <= 0, () => "Time is up");
    once("late", rest > 0 && rest <= 300, () => {
      const q = unasked(m);
      ui.must = !!q;
      return Math.max(1, Math.round(rest / 60)) + " min left" + (q ? " · ask them yours" : "");
    });
  }

  // ---- drawing: shapes as plain data first, so that what did not change is not drawn again ----

  function label(m) {
    const ai = on(m, "pick") || on(m, "hints") || on(m, "content");
    const [text, ink] = ui.offline ? ["Offline", "warn"] : waits(m) ? ["AI waits", "warn"] : m.play === "practice" ? [ai ? "Practice · AI on" : "Practice", ai ? "ai" : ""] : ai ? ["AI on · they know", "ai"] : ["cards", "order", "qs", "blank"].some((a) => on(m, a)) ? ["My cards", ""] : ["", ""];
    return { text: [text, ui.mic ? "Mic on" : ""].filter(Boolean).join(" · "), ink, ai };
  }

  const time = (m) => (on(m, "left") && m.minutes ? clock(m) + (left(m) > 0 ? " left" : "") : "");

  function band(m) {
    if (ui.hidden) return time(m) ? { only: time(m) } : null;
    const chip = ui.notice ? ui.notice.text : ui.coach && now() < ui.coach.until ? ui.coach.text : "";
    const coach = chip && !ui.notice ? ui.coach.kind : undefined; // for the checks: whose word it is
    const l = label(m);
    if (quiet(m) && !l.text) return chip ? { only: chip, say: true, coach } : null;
    if (!l.text) return chip ? { only: chip, say: true, coach } : time(m) ? { only: time(m) } : null;
    const at = ui.at;
    const x = item(m);
    const names = on(m, "order") && x.names.length ? x.names : [];
    const plan = on(m, "talk") && x.plan && at.view !== "list" ? x.plan : null;
    const hole = (i) => on(m, "cards") && here(m) && (!x.steps[i] || F.isEmpty(x.steps[i]));
    const steps = names.map((name, i) => ({ name, is: i < at.step ? "done" : i === at.step ? "now" : hole(i) ? "hole" : "next" }));
    const fill = plan && at.view === "say" && at.step >= 0 && at.step < names.length - 1 ? Math.min(1, Math.round((spent() / plan[at.step]) * 20) / 20) : 0;
    return { left: l.text, ink: l.ink, ai: l.ai, right: time(m), steps, fill, chip, coach };
  }

  const NOT = "not written yet";
  // A line in pieces: the keywords in it stand out.
  function pieces(line, keys) {
    const text = clean(line);
    const low = text.toLowerCase();
    const hit = keys.map((k) => [low.indexOf(k.toLowerCase()), k.length]).filter(([a]) => a >= 0).sort((a, b) => a[0] - b[0]);
    const out = [];
    let at = 0;
    for (const [a, n] of hit) {
      if (a < at) continue;
      if (a > at) out.push({ t: text.slice(at, a) });
      out.push({ t: text.slice(a, a + n), key: true });
      at = a + n;
    }
    if (at < text.length) out.push({ t: text.slice(at) });
    return out;
  }
  // The lines of a step; with only keywords written, those.
  function linesOf(s) {
    const keys = F.keys(s);
    const lines = s.lines.filter((l) => l.trim());
    return lines.length ? lines.map((l) => pieces(l, keys)) : keys.length ? [keys.flatMap((k, i) => [...(i ? [{ t: " · " }] : []), { t: k, key: true }])] : [];
  }
  const row = (x, n) => ({ n, text: x.name, small: x.fits });

  function cardOf(m) {
    if (ui.hidden || quiet(m)) return null;
    const at = ui.at;
    if (ui.ending) return { w: 400, big: "End the interview?", foot: "⌥⇧0 again ends it · any other key: no" };
    if (gated(m)) return { w: 600, top: "Say this first", big: "“" + F.sentence(m.kind, m.aids) + "”", rows: [{ n: 1, text: "They said yes" }, { n: 2, text: "No, turn AI off" }], foot: "AI stays off until you press ⌥⇧1" };
    if (at.view === "list") return { w: 470, top: "Press ⌥⇧ and its number", rows: items(m).map((x, i) => Object.assign(row(x, i + 1), { seen: at.used.includes(x.i) || at.asked.includes(x.i), on: x.i === next(m).i })) };
    if (at.view === "type") return { w: 470, type: true };
    if (at.view === "found") {
      const [one, ...more] = at.found.items;
      return { w: 520, top: "They asked: " + at.found.q, ai: at.found.ai ? "AI picked it" : "", big: one.name, foot: more.length ? "" : "Tap to start it", also: more.map((x, i) => row(x, i + 2)) };
    }
    const own = on(m, "blank") ? (m.cards || []).find((c) => c.tag === "if_blank") : null;
    if (at.view === "none") return { w: 520, top: "No card fits", big: on(m, "blank") ? (own ? clean(own.text) : THINK) : "" };
    if (at.view === "ask") return { w: 520, top: "Ask them", big: (here(m) || {}).name };
    if (at.view === "blank") return ui.say ? { w: 520, ai: ui.say.ai || "", big: ui.say.cue, foot: ui.say.rest || "" } : null;
    const x = item(m);
    if (at.view === "done") return done(x);
    if (at.view !== "say" || !here(m)) return null;
    const s = x.steps[at.step];
    const last = at.step === x.names.length - 1;
    const long = on(m, "talk") && x.plan && !last && spent() >= x.plan[at.step] * OVER;
    if (long) {
      const to = x.steps[at.step + 1];
      return { w: 520, tie: at.step, big: "Go on to " + x.names[at.step + 1], lines: linesOf(to), foot: Math.floor(spent() / 5) * 5 + " s here, planned " + x.plan[at.step] };
    }
    const lines = s ? linesOf(s) : [];
    const foot = !x.story ? "Short question: 20 s, then stop" : last ? "Then stop" : "";
    // The names of the steps are the speaking order's: with that off, only the lines.
    return Object.assign({ w: 520, tie: at.step, foot, now: true }, lines.length ? { lines } : { empty: on(m, "order") ? x.names[at.step] + ": " + NOT : upper(NOT) });
  }

  // How long each step took, next to the plan. Only for the owner, only after the answer.
  function done(x) {
    if (!x.plan) return null;
    const took = x.names.map((_, i) => Math.round(ui.at.took[i] || 0));
    const over = took.map((t, i) => [t / x.plan[i], i]).sort((a, b) => b[0] - a[0])[0];
    const i = over[1];
    const big = over[0] > FEW ? x.names[i] + " ran " + took[i] + " s, planned " + x.plan[i] : "Every step was within its plan";
    const foot = over[0] > FEW && x.names[i + 1] ? "Next time: go to " + x.names[i + 1] + " by " + x.plan.slice(0, i + 1).reduce((a, b) => a + b, 0) + " s" : "";
    return { w: 550, big, bars: { plan: x.plan, took, names: x.names }, foot };
  }

  // The rest of the answer, a line for each step still to come.
  function restOf(m) {
    const at = ui.at;
    const x = here(m);
    if (ui.hidden || ui.ending || at.folded || !x || at.view !== "say" || !on(m, "order") || !on(m, "cards")) return null;
    const plan = on(m, "talk") && x.plan && at.step < x.names.length - 1 && spent() >= x.plan[at.step] * OVER ? 2 : 1;
    const rows = x.names.map((name, i) => {
      const s = x.steps[i];
      const keys = s ? F.keys(s) : [];
      return { name, text: !s || F.isEmpty(s) ? NOT : keys.length ? keys.join(" · ") : clean(s.lines.find((l) => l.trim())), hole: !s || F.isEmpty(s) };
    }).slice(at.step + plan);
    return rows.length ? { w: 520, rows } : null;
  }

  // Before it starts: how long, and on a tap the stories that are ready.
  function soon(m, opened) {
    const names = items(m);
    const starts = host.starts(m);
    if (ui.hidden) return [null, null, null];
    return [ui.notice ? { only: ui.notice.text, say: true } : { only: starts }, opened ? { w: 470, top: names.length ? "Ready" : "No story written yet", rows: names.map((x) => ({ text: x.name, small: x.fits })), foot: "Tap again when it starts" } : null, null];
  }

  // ---- the shapes ----

  const NS = "http://www.w3.org/2000/svg";
  let uid = 0;
  function svg(tag, attrs, ...kids) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) if (v !== undefined && v !== null) n.setAttribute(k, v);
    n.append(...kids.flat().filter((x) => x !== null && x !== undefined));
    return n;
  }
  // The widths of the step names at 18 px, so that nothing waits for a font to be measured.
  const WIDE = { Situation: 80, Task: 39, Action: 56, Result: 54, Takeaway: 86, Answer: 64, Reason: 64, Next: 42 };
  const PAD = 34;
  const M = 16; // room around the band for its ends and its shadow

  // A ribbon that hangs a little in the middle.
  function ribbon(x0, x1, y, h, s, r) {
    const cx = (x0 + x1) / 2;
    return `M${x0 + r} ${y}Q${cx} ${y + 2 * s} ${x1 - r} ${y}Q${x1} ${y} ${x1 + 5} ${y + r}L${x1 + 9} ${y + h - r}Q${x1 + 11} ${y + h} ${x1 - r + 8} ${y + h}Q${cx} ${y + h + 2 * s} ${x0 + r - 8} ${y + h}Q${x0 - 11} ${y + h} ${x0 - 9} ${y + h - r}L${x0 - 5} ${y + r}Q${x0} ${y} ${x0 + r} ${y}Z`;
  }

  function mark(x, y, is) {
    const r = is === "now" ? 10.5 : 9;
    const dot = svg("circle", { cx: x, cy: y, r, class: "dot " + is });
    if (is === "done") return [dot, svg("path", { d: `M${x - r * 0.42} ${y + r * 0.02}l${r * 0.3} ${r * 0.34} ${r * 0.52} ${-r * 0.62}`, class: "tick" })];
    if (is !== "now") return [dot];
    const star = Array.from({ length: 10 }, (_, i) => {
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      const q = (i % 2 ? 0.3 : 0.64) * r;
      return (x + q * Math.cos(a)).toFixed(1) + "," + (y + q * Math.sin(a)).toFixed(1);
    }).join(" ");
    return [dot, svg("polygon", { points: star, class: "star" })];
  }

  function drawBand(b, tied) {
    if (!b) return [];
    const id = "zi" + ++uid;
    const only = b.only !== undefined;
    const cols = (b.steps || []).map((s, i, all) => 28 + (WIDE[s.name] || s.name.length * 9.4) + (i < all.length - 1 ? 40 : 6));
    const long = only ? 0 : b.left.length * 8.8 + (b.right ? b.right.length * 9.6 : 0) + (b.chip ? b.chip.length * 9.4 + 60 : 40);
    const w = Math.max(only ? b.only.length * 9.6 + 56 : 380, long + PAD * 2, cols.reduce((a, c) => a + c, 0) + PAD * 2);
    const h = only ? 33 : b.steps.length ? 69 : 38;
    const s = only ? 3 : 8 * Math.min(1, w / 690);
    const W = w + M * 2;
    const x0 = M;
    const x1 = W - M;
    const cx = W / 2;
    const H = h + s + 12;
    const hang = (x) => { const t = (x - x0) / w; return 4 * s * t * (1 - t); };
    const d = ribbon(x0, x1, 0.8, h, s, 13);
    const text = (x, y, t, cls, anchor) => svg("text", { x, y: y + hang(x), class: cls, "text-anchor": anchor || "start" }, t);
    const line = (a, z, y, cls) => svg("path", { d: `M${a} ${y + hang(a)}L${z} ${y + hang(z)}`, class: "way " + cls });
    const stop = (offset, color, op) => svg("stop", { offset, "stop-color": color, "stop-opacity": op });
    const out = [
      svg("defs", {}, svg("linearGradient", { id, x1: 0, y1: 0, x2: 0, y2: 1 }, stop(0, "#bfe6f7", 0.19), stop(0.22, "#7fa9c0", 0.09), stop(0.8, "#6f97ad", 0.08), stop(1, "#bfe6f7", 0.14))),
      svg("path", { d, class: "plate" + (b.say ? " say" : "") }), b.say ? null : svg("path", { d, fill: "url(#" + id + ")" }), svg("path", { d, class: "edge" }),
    ];
    if (only) out.push(text(cx, 22, b.only, "word only" + (b.say ? " said" : ""), "middle"));
    else {
      out.push(text(x0 + PAD, 24, b.left, "word left" + (b.ink ? " ink-" + b.ink : "")));
      if (b.right) out.push(text(x1 - PAD, 24, b.right, "word right", "end"));
    }
    const y = 48;
    // The steps are spread over the band when its words need more room than they do.
    const spread = cols.length > 1 ? (w - PAD * 2 - cols.reduce((a, c) => a + c, 0)) / (cols.length - 1) : 0;
    let x = x0 + PAD;
    let tie = null;
    (b.steps || []).forEach((step, i) => {
      const wide = cols[i] + (i < cols.length - 1 ? spread : 0);
      const from = x + 28 + (WIDE[step.name] || step.name.length * 9.4) + 9;
      const to = x + wide - 6;
      if (i < cols.length - 1) {
        out.push(line(from, to, y, step.is));
        if (step.is === "now" && b.fill > 0) out.push(line(from, from + (to - from) * b.fill, y, "fill"));
      }
      out.push(...mark(x + 10, y + hang(x + 10), step.is), text(x + 28, y + 6, step.name, "step " + step.is));
      if (i === tied) tie = x + 10;
      x += wide;
    });
    // The step on now is tied to its card, when it is right above it.
    if (tie !== null && Math.abs(tie - cx) < 245) out.push(svg("path", { d: `M${tie} ${h + hang(tie)}V${H + 6}`, class: "tie" }));
    const box = el("div", "zi-band" + (only ? " only" : ""));
    if (only && b.coach) box.dataset.coach = b.coach;
    const pic = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": only ? b.only : [b.left, b.right, b.steps.map((s) => s.name + (s.is === "now" ? " now" : s.is === "done" ? " done" : "")).join(", ")].filter(Boolean).join(". ") }, out);
    box.append(pic);
    if (b.chip) {
      const chip = el("span", "zi-chip", b.chip);
      if (b.coach) chip.dataset.coach = b.coach;
      box.append(chip);
    }
    return [box];
  }

  function rowsOf(rows) {
    const ol = el("ol");
    for (const r of rows) {
      const li = el("li", (r.on ? "on " : "") + (r.seen ? "seen" : ""));
      if (r.n !== undefined) li.append(el("b", "n", String(r.n)));
      li.append(el("span", "t", r.text));
      if (r.small) li.append(el("span", "s", r.small));
      ol.append(li);
    }
    return ol;
  }

  function drawBars({ plan, took, names }) {
    const most = Math.max(...[plan, took].map((a) => a.reduce((x, y) => x + y, 0)), 1);
    const g = svg("svg", { viewBox: "0 0 510 68", width: 510, height: 68, class: "bars", "aria-hidden": "true" });
    [[plan, 9, "Plan"], [took, 33, "You"]].forEach(([all, y, who]) => {
      let x = 52;
      g.append(svg("text", { x: 0, y: y + 9 }, who));
      all.forEach((v, i) => {
        const w = (v / most) * 432;
        const over = who === "You" && v > plan[i] * OVER;
        if (w > 4) g.append(svg("rect", { x, y, width: w - 4, height: 8, rx: 4, class: over ? "over" : who === "You" ? "you" : "plan" }));
        if (who === "You" && (over || w > names[i].length * 9)) g.append(svg("text", { x, y: y + 28, class: over ? "over" : "name" }, names[i]));
        x += w;
      });
    });
    return g;
  }

  function drawType(n) {
    const f = el("input", "zh-field zi-field");
    f.placeholder = "Two or three words";
    f.setAttribute("aria-label", "What did they ask?");
    f.maxLength = 200;
    for (const [k, v] of [["autocomplete", "off"], ["autocorrect", "off"], ["autocapitalize", "off"], ["spellcheck", "false"]]) f.setAttribute(k, v);
    const found = el("div");
    f.addEventListener("input", () => {
      ui.typed = f.value;
      found.replaceChildren(rowsOf(match(ui.m, f.value).map((x, i) => row(x, i + 1))));
    });
    f.addEventListener("keydown", async (event) => {
      event.stopPropagation();
      if (event.isComposing || !["Enter", "Escape"].includes(event.key)) return;
      const text = f.value.trim();
      if (event.key === "Enter" && text) await host.mark(text);
      else resume();
      host.render();
    });
    n.append(el("p", "top", "What did they ask?"), f, found);
    setTimeout(() => f.focus({ preventScroll: true }), 0);
  }

  function drawCard(c) {
    if (!c) return [];
    const n = el("div", "zi-card w" + c.w);
    n.append(...["a", "b", "c", "d"].map((k) => el("i", "corner " + k)));
    if (c.type) {
      drawType(n);
      return [n];
    }
    if (c.ai) {
      n.append(el("span", "ai", c.ai));
      n.dataset.hint = "";
    }
    if (c.top) n.append(el("p", "top", c.top));
    if (c.big) n.append(el("p", "big" + (c.big.length > 60 ? " long" : ""), c.big));
    if (c.empty) n.append(el("p", "big", c.empty));
    (c.lines || []).forEach((line, i) => {
      const p = el("p", "say" + (c.now && !i ? " first" : ""));
      line.forEach((x) => p.append(x.key ? el("b", "", x.t) : x.t));
      n.append(p);
    });
    if (c.bars) n.append(drawBars(c.bars));
    if (c.rows && c.rows.length) n.append(rowsOf(c.rows));
    if (c.also && c.also.length) n.append(el("p", "top", "Also fits"), rowsOf(c.also));
    if (c.foot) n.append(el("p", "foot", c.foot));
    return [n];
  }

  function drawRest(r) {
    if (!r) return [];
    const n = el("div", "zi-rest");
    for (const x of r.rows) {
      const p = el("p", x.hole ? "hole" : "");
      p.append(el("span", "name", x.name), el("span", "t", x.text));
      n.append(p);
    }
    return [n];
  }

  // The same for a screen that draws it itself: the phone (meeting.js, `remote`).
  function plain(m, b, c, r) {
    const words = (line) => line.map((x) => x.t).join("");
    const l = m ? label(m) : { text: "" };
    const pill = { mode: l.text, ai: l.ai, min: m ? time(m) : "", say: !!(b && (b.chip || b.say)), cue: b && b.chip ? b.chip : b && b.say ? b.only : m && ui.at.step >= item(m).names.length ? "That answer is done" : "Ready" };
    if (!c) return { pill, line: null, card: null };
    // Its numbers are buttons, not keys.
    c = Object.assign({}, c, { top: (c.top || "").replace("Press ⌥⇧ and its number", "Pick one"), foot: (c.foot || "").replace("⌥⇧", "") });
    const lines = (c.lines || []).map(words);
    const line = c.rows && !c.big ? null : { top: c.top || (c.tie !== undefined && m && on(m, "order") ? item(m).names[c.tie] : ""), ai: c.ai, cue: c.big || c.empty || lines[0] || "", rest: [...(c.big ? lines : lines.slice(1)), c.foot].filter(Boolean).join(" · ") };
    const rows = c.rows || c.also || (r ? r.rows.map((x) => ({ text: x.name, small: x.text })) : null);
    return { pill, line, card: rows && rows.length ? { title: line ? "" : c.top, rows } : null };
  }

  return { stem, note, gone, turned, mute, wants, coached, on, items, leftOut, place, tap, back, help, fold, asked, take, choose, numbers, tick, waits, quiet, list, resume, go, band, cardOf, restOf, soon, drawBand, drawCard, drawRest, plain, unasked, canType: (m) => o.types && on(m, "cards"),
    type: () => { const at = ui.at; if (at.view === "say") bank(); at.back = at.view === "say" ? "say" : ""; go("type"); ui.typed = ""; ui.field = true; } };
};
