// What the helper can show in an interview and in a coding test, each by a switch of its own
// (DESIGN §4.27, docs/hud.md): the names, the groups, the templates, and what to say to the other
// side about the ones they are told of first. The windows (meeting.js) and the overlay (hud.js,
// interview.js) read the same table; the daemon has the same rule in `meeting.rs`.
"use strict";

window.ZephyrFeatures = (() => {
  const START = ["Situation", "Task", "Action", "Result", "Takeaway"];
  // How long each step is planned to take, in seconds: a minute and a half in all.
  const PLAN = [15, 10, 43, 12, 10];
  const LINES = 3; // short lines in a step,
  const LINE = 80; // and the length of one (`meeting.rs`)
  const TELL = "tell";
  const GROUPS = {
    interview: [
      ["time", "Time", [["left", "Time left"], ["notice", "Notice at 5 minutes"], ["talk", "Time on this answer"]]],
      ["notes", "My own notes", [["order", "Speaking order (START)"], ["cards", "Stories and keywords"], ["qs", "My questions"], ["blank", "Line for going blank"]]],
      ["coach", "Coach", [["um", "Filler words (um, uh)"], ["loud", "Too quiet or not heard"], ["face", "Face out of frame"]]],
      [TELL, "Tell them first", [["pick", "AI picks the story"], ["hints", "AI hints"], ["content", "AI checks my answer"]]],
    ],
    coding: [
      [TELL, "Ask the test supervisor first", [["left", "Time left"], ["breaks", "Break timer"], ["place", "Where I was"], ["steps", "My own steps"], ["reqs", "Requirements list"], ["reading", "Reading help"], ["checks", "Last checks"], ["plan", "AI plan and hints"]]],
    ],
  };
  // In the design, not built yet: named on the page so nobody looks for them, with no switch.
  const LATER = {
    interview: ["Tick what I said"],
    coding: ["AI feedback on my code"],
  };
  const TEMPLATES = {
    interview: [["interview", "Interview", ["left", "notice", "order", "cards", "qs", "blank"]], ["time", "Time only", ["left"]]],
    coding: [["coding", "Coding test", []], ["time", "Time only", ["left"]]],
  };
  // The coach: on in a practice, and off in a real call until the owner turns it on.
  const COACH = ["um", "loud", "face"];
  // A practice has nobody to ask, so it begins with what helps.
  const PRACTICE = { interview: TEMPLATES.interview[0][2].concat(COACH), coding: ["left", "breaks", "place", "steps", "reqs", "reading", "checks", "plan"] };
  const AI = ["pick", "hints", "content", "plan"];
  const SAY = { left: "the time left", breaks: "a break timer", place: "where I stopped", steps: "my own steps", reqs: "the requirements as a list", reading: "the problem one sentence at a time", checks: "a last checklist", plan: "an AI plan and hints", pick: "pick a story", hints: "give me hints", content: "check my answers" };

  const all = (kind) => (GROUPS[kind] || []).flatMap(([, , list]) => list);
  const tell = (kind) => ((GROUPS[kind] || []).find(([id]) => id === TELL) || [0, 0, []])[2].map(([id]) => id);
  const name = (kind, id) => (all(kind).find(([x]) => x === id) || [id, id])[1];
  // Those of `aids` the other side is told of first.
  const toTell = (kind, aids) => tell(kind).filter((id) => aids.includes(id));
  // What may show: the daemon's rule, for a preview, which has no daemon behind it.
  const shows = (m) => all(m.kind).map(([id]) => id).filter((id) => (m.aids || []).includes(id)).filter((id) => m.play !== "real" || m.told === "yes" || !tell(m.kind).includes(id));
  const list = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);
  // What the owner can say to them about it.
  function sentence(kind, aids) {
    const what = list(toTell(kind, aids).map((id) => SAY[id]));
    return kind === "coding" ? "May I keep a small on-screen tool open that shows " + what + "?" : "I use an on-screen assistant that shows my notes. It also uses AI to " + what + ". Is that okay with you?";
  }

  const empty = () => START.map(() => ({ lines: [], keys: "" }));
  // A story's five steps. One written before there were steps has its parts in one line, "a / b / c":
  // they go where their number says, and what was never written stays empty.
  const PARTS = { 1: [0], 2: [0, 2], 3: [0, 2, 3], 4: [0, 1, 2, 3], 5: [0, 1, 2, 3, 4] };
  // A part too long for one short line goes on in the next.
  function wrap(text) {
    const out = [""];
    for (const w of text.split(/\s+/)) {
      const last = out.length - 1;
      if (out[last] && out[last].length + 1 + w.length > LINE && out.length < LINES) out.push(w);
      else out[last] = (out[last] ? out[last] + " " : "") + w;
    }
    return out.map((l) => l.slice(0, LINE));
  }
  function steps(card, parts) {
    const own = card.steps || [];
    const out = empty();
    if (own.length) {
      own.slice(0, START.length).forEach((s, i) => { out[i] = { lines: (s.lines || []).slice(), keys: s.keys || "" }; });
      return out;
    }
    const said = parts(card.text || "");
    if (said.length > 5) said.splice(4, said.length, said.slice(4).join(" "));
    (PARTS[said.length] || []).forEach((to, i) => { out[to].lines = wrap(said[i]); });
    return out;
  }
  const isEmpty = (step) => !step.lines.some((l) => l.trim()) && !step.keys.trim();
  const keys = (step) => step.keys.split(/\s*[,·]\s*/).map((k) => k.trim()).filter(Boolean);

  return { START, PLAN, LINES, LINE, TELL, GROUPS, LATER, TEMPLATES, PRACTICE, COACH, AI, all, tell, name, toTell, shows, list, sentence, steps, isEmpty, keys };
})();
