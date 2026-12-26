// Plays a scenario (qa/scenarios, schema in qa/README.md) through the real app on a phone: the prep
// through its two screens, then the timeline on Playwright's fake clock (no real waits) with the
// remote's own buttons, the end and the wrap-up. The remote runs the overlay's code (hud.js), so what
// it shows is what the desktop HUD shows. Each Stuck's `expect` is judged against what is on screen
// (the help ratio); the rules are asserted after every step (a failure). Also: the windows in light
// and dark, a list that loads late, and the press-to-line latency.
const path = require("path");
const { secs, AIDS, AI } = require("./scenarios");

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/;
const BREAK_SECS = 20 * 60;

const squash = (t) => String(t || "").replace(/\s+/g, " ").trim();
const k = (key) => `#meeting [data-k="${key}"]`;

// A scenario's story as the prep's fields: its name before the colon, then its parts.
function storyOf(card) {
  const [, name, rest] = card.text.match(/^([^:]{2,60}): (.+)$/) || [null, "", card.text];
  const all = rest.split(/,\s+/);
  return { name, parts: all.length > 3 ? [all[0], all[1], all.slice(2).join(", ")] : all };
}

// The words that say a card is on screen: its name, a part of it, or its first six words.
function wordsOf(s, card) {
  if (s.kind === "interview" && !card.tag && !card.todo) {
    const { name, parts } = storyOf(card);
    return [name, ...parts].filter((t) => t.length > 3);
  }
  return [card.text, card.text.split(/[,:?]/)[0], card.text.split(" ").slice(0, 6).join(" ")];
}

// What the meeting's window shows now, read in the page.
function look(page) {
  return page.evaluate((HANGUL_SRC) => {
    const hangul = new RegExp(HANGUL_SRC);
    const root = document.getElementById("meeting");
    const text = (sel) => { const n = root.querySelector(sel); return n ? n.innerText.replace(/\s+/g, " ").trim() : ""; };
    const surfaces = [root.innerText, (document.getElementById("zw-toast") || {}).innerText || "", (document.getElementById("mz-live") || {}).innerText || ""];
    for (const n of root.querySelectorAll("[aria-label], [placeholder], [title]")) {
      surfaces.push(n.getAttribute("aria-label") || "", n.getAttribute("placeholder") || "", n.getAttribute("title") || "");
    }
    for (const n of root.querySelectorAll("input, textarea")) surfaces.push(n.value || "");
    const whole = [...root.querySelectorAll(".buttons-big button, .big")].every((n) => { const r = n.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 0.5; });
    return {
      live: !!root.querySelector(".zp"),
      mode: text(".zp .min span:first-child"),
      min: text(".zp .min span:last-child"),
      clock: text(".zp .clock"),
      said: text(".zp .said"),
      ai: text(".zp .said .ai"),
      buttons: [...root.querySelectorAll(".buttons-big button")].map((b) => b.innerText.trim()),
      whole,
      h1: text("h1"),
      korean: surfaces.filter((t) => hangul.test(t)).map((t) => t.slice(0, 120)),
      toast: ((document.getElementById("zw-toast") || {}).innerText || "").trim(),
    };
  }, HANGUL.source);
}

const click = (page, key, timeout = 10000) => page.locator(k(key)).first().click({ timeout });

// ---- prep, through the app's own screens ----

async function openMeetings(page) {
  await page.locator("#menu").click();
  await page.locator('#screens [data-screen="meeting"]').click();
  await page.locator(k("new-chat")).waitFor({ timeout: 15000 });
}

// A new prep started while the list is still loading stays open when the list arrives.
async function slowListPass(page) {
  await page.evaluate(() => {
    const send = WebSocket.prototype.send;
    const held = [];
    WebSocket.prototype.send = function (m) {
      if (String(m).includes('"zephyr.meeting_list"')) held.push([this, m]);
      else send.call(this, m);
    };
    window.releaseList = () => Promise.all(held.splice(0).map(([ws, m]) => new Promise((done) => {
      const id = JSON.parse(m).id;
      ws.addEventListener("message", function got(event) {
        if (JSON.parse(event.data).id !== id) return;
        ws.removeEventListener("message", got);
        setTimeout(done, 100); // after the app has drawn it
      });
      send.call(ws, m);
    }))).then((all) => all.length);
  });
  await openMeetings(page);
  await click(page, "new-chat");
  await page.locator(k("person")).fill("Dana");
  const failures = [];
  if (!(await page.evaluate(() => window.releaseList()))) failures.push("no list was asked for");
  const v = await page.locator(k("person")).inputValue().catch(() => null);
  if (v !== "Dana") failures.push("the new prep did not stay open when the list arrived: " + v);
  return failures.concat(page.errors);
}

async function prepMeeting(page, s) {
  await openMeetings(page);
  await click(page, "new-" + s.kind);
  const p = s.prep;
  const cards = p.cards || [];
  if (s.kind !== "coding") await page.locator(k("person")).fill(p.person || "");
  if (s.kind === "chat") await page.locator(k("goal")).fill(p.purpose || "");
  if (s.kind === "coding") {
    await page.locator(k("problem") + " option").nth(1).waitFor({ state: "attached" });
    if (s.play === "practice") await page.locator(k("problem")).selectOption(p.problem_id || "");
  }
  if (s.kind === "coding" && s.play === "real") await click(page, "play-real");
  await page.locator(k("minutes")).fill(String(s.minutes));
  await click(page, "next");
  const of = (tag) => cards.filter((c) => (tag === "promise" ? c.todo : c.tag === tag && !c.todo)).map((c) => c.text).join("\n");
  const extra = async (tag, text) => {
    if (!text) return;
    if (!(await page.locator(k("x-" + tag)).isVisible())) await click(page, "more-lines");
    await page.locator(k("x-" + tag)).fill(text);
  };
  if (s.kind === "chat") {
    const lines = cards.filter((c) => !c.todo && c.tag !== "they_ask");
    for (const [i, c] of lines.entries()) {
      if (i > 2) await click(page, "more");
      await page.locator(k("line-" + (i + 1))).fill(c.text);
    }
    await extra("they_ask", of("they_ask"));
    await extra("promise", of("promise"));
  } else if (s.kind === "interview") {
    for (const [i, c] of cards.filter((x) => !x.tag).entries()) {
      if (i > 0) await click(page, "more");
      const { name, parts } = storyOf(c);
      await page.locator(k(`story-${i + 1}-name`)).fill(name);
      for (const [n, t] of parts.entries()) await page.locator(k(`story-${i + 1}-${[1, 3, 4][n]}`)).fill(t);
    }
    await extra("my_q", of("my_q"));
    await extra("they_ask", of("they_ask"));
  } else {
    if (p.reqs_custom && p.reqs_custom.length) await page.locator(k("reqs")).fill(p.reqs_custom.join("\n"));
    if (cards.length) await page.locator(k("steps")).fill(cards.map((c) => c.text).join("\n"));
  }
  if (s.kind !== "chat") {
    // What will show: each switch as the scenario has it, then what they said to it.
    await click(page, "setup");
    for (const aid of AIDS[s.kind]) {
      const on = (await page.locator(k("sw-" + aid)).getAttribute("aria-checked")) === "true";
      if (on !== s.aids.includes(aid)) await click(page, "sw-" + aid);
    }
    if (s.play === "real") {
      await click(page, "use");
      if (s.kind === "coding" ? s.aids.length : s.aids.some((a) => AI.includes(a))) await click(page, "told-yes");
    } else if (s.kind === "interview") await click(page, "practice");
  }
  if (!(s.kind === "interview" && s.play === "practice")) await click(page, "start");
  await page.locator("#meeting .zp").waitFor({ timeout: 10000 });
}

// ---- the timeline ----

async function playScenario(page, s, opts = {}) {
  const steps = [];
  const failures = [];
  const helps = [];
  let shots = 0;
  const cards = new Map((s.prep.cards || []).map((c) => [c.key, c]));
  const only = s.kind === "coding" && s.play === "real" && s.aids.every((a) => a === "left");
  const ai = s.aids.some((a) => AI.includes(a));
  let at = "prep";
  const fail = async (why) => {
    failures.push(`${s.id} ${at}: ${why}`);
    if (opts.out && shots < 12) await page.screenshot({ path: path.join(opts.out, `${s.id}-${String(++shots).padStart(2, "0")}.png`) }).catch(() => null);
  };
  const has = (v, texts) => texts.some((t) => squash(v.said + " " + v.clock).toLowerCase().includes(squash(t).toLowerCase()));

  // What must be true on every live screen, whatever the scenario's rules list says.
  const rules = async (v) => {
    if (v.korean.length) await fail("Korean on screen: " + v.korean[0]);
    if (!v.live) return;
    if (!v.whole) await fail("something of the remote is cut off");
    if (ai && v.mode !== (s.play === "real" ? "AI on · they know" : "Practice · AI on")) await fail(`the AI label is not on screen: "${v.mode}"`);
    if (s.kind === "coding" && s.play === "real" && !ai && !only && v.mode !== "Approved aids") await fail(`the aids label is not on screen: "${v.mode}"`);
    if (!ai && v.ai) await fail("a hint with every AI switch off: " + v.ai);
    if (only && (v.buttons.length || !/^\+?\d+ min left$/.test(v.said))) await fail(`a real test with nothing approved shows more than the time: ${JSON.stringify([v.said, v.buttons])}`);
    if (!s.aids.includes("breaks") && /break\?/.test(v.clock)) await fail("a break reminder nobody approved");
  };

  const errors = () => page.errors.splice(0).forEach((e) => failures.push(`${s.id} ${at}: ${e}`));
  // Minutes played in a second read the meeting more often than the server allows in a minute, so it
  // closes the socket now and then: the owner's next press comes once the page is connected again.
  const linked = async () => {
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(100);
      if (await page.locator("#offline").isHidden()) return;
      await page.clock.runFor(1000);
    }
    await fail("the page did not connect again");
  };
  let clock = 0;
  const to = async (t) => {
    const jump = t > clock;
    // In steps of a minute, with the break reminders looked at on the way: a white line, 20 seconds.
    while (clock < t) {
      const next = Math.min(t, (Math.floor(clock / 60) + 1) * 60);
      await page.clock.runFor((next - clock) * 1000);
      clock = next;
      if (clock % BREAK_SECS === 0 && !only) {
        await page.clock.runFor(3000);
        clock += 3;
        const v = await look(page);
        const due = clock < s.minutes * 60 && s.aids.includes("breaks");
        if (v.live && due !== /break\?/.test(v.clock)) await fail(`${due ? "no" : "a"} break reminder at ${Math.floor(clock / 60)} min: "${v.clock}"`);
      }
    }
    if (jump) await linked();
  };

  try {
    await prepMeeting(page, s);
    for (const e of s.timeline) {
      at = e.at + " " + e.type;
      if (["say", "silence", "call_start"].includes(e.type)) continue;
      if (e.type !== "wrap") await to(secs(e.at));
      if (e.type === "next") await click(page, "tap");
      else if (e.type === "mark") {
        await click(page, "mark");
        await page.waitForTimeout(100);
        const v = await look(page);
        if (v.clock !== "Marked") await fail(`the mark was not said: "${v.clock}"`);
      } else if (e.type === "note") {
        await click(page, "mark");
      } else if (e.type === "clock") {
        const v = await look(page);
        if (!squash([v.min, v.clock, v.said].join(" ")).includes(e.expect)) await fail(`the clock says "${v.min}" "${v.clock}", want "${e.expect}"`);
      } else if (e.type === "stuck") {
        const x = e.expect;
        const own = [...cards.values()].flatMap((c) => wordsOf(s, c));
        const seen = [];
        let ok = false;
        if (x.none) {
          const v = await look(page);
          seen.push(v.said);
          ok = !v.buttons.length;
        } else {
          // One press for help; then, for a line of one's own, the whole list.
          await click(page, "help");
          await page.waitForTimeout(150);
          let v = await look(page);
          const rung = new RegExp(`int ${x.rung} of \\d`);
          for (let i = 0; x.rung && !rung.test(v.ai) && i < 20; i++) { // the server's answer, on a busy machine
            await page.waitForTimeout(100);
            v = await look(page);
          }
          await rules(v);
          seen.push(v.said);
          if (x.rung) ok = rung.test(v.ai);
          else if (x.calm) ok = !!v.said && (s.kind === "coding" || /^Say this|^To end|Let me|Could you|hint/i.test(v.said));
          else {
            const want = x.card ? wordsOf(s, cards.get(x.card)) : x.own_notes ? own : [x.text];
            ok = has(v, want);
            if (!ok) {
              await click(page, "hold");
              v = await look(page);
              await rules(v);
              seen.push(v.said);
              ok = has(v, want);
              if ((await look(page)).buttons[0] === "Close") await click(page, "tap");
            }
          }
        }
        helps.push({ at: e.at, expect: x, ok, seen });
      } else if (e.type === "end") {
        await click(page, "end");
        await click(page, "end-yes");
        // An hour played in seconds asks the server more than a minute's worth: the socket may be
        // closed just now. The window says so, and the same button works once it is back.
        for (let i = 0; i < 6 && !(await page.locator(k("later")).waitFor({ timeout: 4000 }).then(() => true, () => false)); i++) {
          await page.clock.runFor(20000);
          if (await page.locator(k("end-yes")).count()) await click(page, "end-yes");
        }
        await page.locator(k("later")).waitFor({ timeout: 4000 });
      } else if (e.type === "wrap") await wrapUp(page, s, fail);
      await page.waitForTimeout(30);
      await rules(await look(page));
      errors();
      steps.push(at);
    }
  } catch (error) {
    await fail(String(error.message).split("\n")[0]);
  }
  errors();
  const help = helps.length ? helps.filter((h) => h.ok).length / helps.length : null;
  return { id: s.id, steps, helps, help, failures };
}

// What is left to do after it: a chat's promises and a thank-you that is not sent, a test's one line.
async function wrapUp(page, s, fail) {
  if (s.kind === "chat") {
    await page.locator(k("promise-1")).fill("Send my portfolio link");
    await page.locator(k("theirs")).fill("introduce me to the lead");
    await click(page, "next");
    const body = await page.locator(k("body")).inputValue();
    if (!/^Hi \w+,\n\nThank you for talking with me today\. Thank you also for offering to introduce me to the lead\. I will send my portfolio link/.test(body)) await fail("the thank-you: " + body);
    await click(page, "later");
  } else {
    await page.locator(k("next-one")).fill("Say the result first");
    await click(page, "save");
  }
  await page.locator(k("new-chat")).waitFor({ timeout: 10000 });
  // The list as it is read again.
  const want = s.kind === "chat" ? "thank-you needs an email address" : "Finished";
  await page.locator("#meeting .item", { hasText: want }).first().waitFor({ timeout: 5000 }).catch(() => fail(`the list does not say "${want}"`));
}

// ---- every window, light and dark ----

// The windows of docs/hud.md one after the other, at the desktop app's smallest and usual widths:
// nothing wider than its window, no page error, no Korean. The pictures stay in `out`.
async function windowPass(newPage, out) {
  const failures = [];
  for (const [scheme, width] of [["light", 400], ["dark", 860]]) {
    const page = await newPage({ width, height: 700 }, scheme);
    let n = 0;
    const shot = async (name) => {
      await page.waitForTimeout(150);
      const v = await page.evaluate(() => { const m = document.getElementById("meeting"); return [m.scrollWidth - m.clientWidth, m.innerText]; });
      if (v[0] > 1) failures.push(`${scheme} ${name}: ${v[0]} px wider than the window`);
      if (HANGUL.test(v[1])) failures.push(`${scheme} ${name}: Korean on screen`);
      if (out) await page.screenshot({ path: path.join(out, `window-${scheme}-${String(++n).padStart(2, "0")}-${name}.png`) });
    };
    const fill = (key, text) => page.locator(k(key)).fill(text);
    try {
      await openMeetings(page);
      await click(page, "new-chat");
      await fill("person", "Dana");
      await fill("goal", "Ask for a referral");
      await shot("who");
      await click(page, "next");
      await fill("line-1", "How is the new team going?");
      await page.locator(k("line-1")).press("Enter");
      if (!(await page.locator(k("line-2")).evaluate((n) => n === document.activeElement))) failures.push(`${scheme}: Enter did not go to the next line`);
      await fill("line-2", "I still owe you my portfolio link, I will send it today");
      const big = await page.locator(".preview .zh-line .big").innerText();
      if (big !== "I still owe you my portfolio link") failures.push(`${scheme}: the preview shows "${big}"`);
      await shot("lines");
      await click(page, "choose");
      await click(page, "word-5");
      await click(page, "word-6");
      const chosen = await page.locator(".preview .zh-line .big").innerText();
      if (chosen !== "Portfolio link") failures.push(`${scheme}: the words chosen show "${chosen}"`);
      await shot("words");
      await click(page, "try");
      await page.locator(k("key-space")).click();
      await shot("try");
      await click(page, "back");
      await click(page, "later");
      await click(page, "new-interview");
      await fill("person", "Northwind");
      await shot("which-interview");
      await click(page, "next");
      await fill("story-1-name", "Payment outage");
      await fill("story-1-1", "Double charges at checkout\n900 orders in one hour");
      await fill("story-1-1-keys", "double charges");
      await fill("story-1-2", "Stop it before the weekend sale");
      // All three lines of a step are in sight, long ones too.
      for (const three of ["One\nTwo\nThree", Array(3).fill("Rolled the change back in twenty minutes with the team").join("\n")]) {
        await fill("story-1-3", three);
        const cut = await page.locator(k("story-1-3")).evaluate((n) => n.scrollHeight - n.clientHeight);
        if (cut > 1) failures.push(`${scheme}: ${cut} px of a step's three lines are out of sight`);
      }
      await fill("story-1-3", "Rolled back in 20 min");
      const said = await page.locator(".preview .zi-card").innerText();
      if (said.trim() !== "Rolled back in 20 min") failures.push(`${scheme}: the preview shows "${said}", not the step being written`);
      await shot("stories");
      await click(page, "more");
      await fill("story-2-name", "Release split");
      await shot("two-stories");
      await click(page, "setup");
      // What will show: the preview and its words follow the switches; nothing starts by itself.
      const state = () => page.locator(".su .state").innerText();
      const expect = async (what, got, want) => { if (JSON.stringify(got) !== JSON.stringify(want)) failures.push(`${scheme}: ${what}: ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };
      const FIRST = "Time left, Notice at 5 minutes, Speaking order, Stories and keywords, My questions and Line for going blank.";
      await expect("a real interview begins with the owner's own notes", await state(), FIRST);
      await expect("what is not written is said", (await page.locator(".su aside > p.hole").innerText()).trim(), "“Payment outage” has no Result yet. Write it");
      await shot("setup");
      await click(page, "tpl-time");
      await expect("a template", [await state(), await page.locator(".preview .zi-card").count(), (await page.locator(".preview .zi-band text").allTextContents()).join(" ")], ["Time left.", 0, "45 min left"]);
      await click(page, "tpl-interview");
      // Switching moves nothing under the pointer: the next click lands where it was aimed.
      const place = async () => { const b = await page.locator(k("sw-hints")).boundingBox(); return Math.round(b.y - (await page.locator(k("sw-pick")).boundingBox()).y); };
      const before = await place();
      await click(page, "sw-pick");
      if ((await place()) !== before) failures.push(`${scheme}: the list moved under the pointer`);
      await click(page, "sw-hints");
      await expect("what waits for their yes", await state(), FIRST + " Waits for their yes: AI picks the story and AI hints.");
      await click(page, "use");
      const asks = () => page.locator(".su .ask h2").evaluate((n) => { const b = n.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && document.elementFromPoint(b.left + 5, b.top + 5) === n; });
      await expect("its question is in sight", await asks(), true);
      await expect("it asks before it is used", await page.locator(".su .ask h2").innerText(), "Did they say yes to these?");
      await expect("what to say", await page.locator(k("words")).inputValue(), "I use an on-screen assistant that shows my notes. It also uses AI to pick a story and give me hints. Is that okay with you?");
      await shot("ask");
      await click(page, "told-ask");
      await page.locator(".su .ok").waitFor();
      await expect("still waiting", / Waits for their yes/.test(await state()), true);
      await shot("ask-at-start");
      await click(page, "ask");
      await expect("its question is in sight again", await asks(), true);
      await click(page, "told-no");
      await expect("a no turns them off", await state(), FIRST);
      // More cards than the HUD has keys for: which are left out is said here, by name.
      await expect("all of them fit", await page.locator(".su .out").count(), 0);
      await click(page, "back");
      await fill("x-my_q", ["One?", "Two?", "Three?", "Four?", "Five?", "Six?", "Seven?", "Eight?"].join("\n"));
      await click(page, "setup");
      await expect("one does not", (await page.locator(".su .out").innerText()).trim(), "The HUD’s list has room for 9 cards, your questions first. Not in it: “Release split”. Typing what they asked still finds a story. Change them");
      await shot("too-many");
      await click(page, "fewer");
      await fill("x-my_q", "");
      await click(page, "setup");
      await expect("they fit again", await page.locator(".su .out").count(), 0);
      await click(page, "sw-hints");
      await click(page, "use");
      await click(page, "told-yes");
      await page.locator(".su .ok").waitFor();
      await expect("a yes", (await state()).includes("AI hints.") && !/Waits/.test(await state()), true);
      await click(page, "sw-pick");
      await expect("one more asks again", / Waits for their yes: AI picks the story and AI hints/.test(await state()), true);
      await click(page, "usual");
      await click(page, "tpl-usual");
      await expect("my usual never brings the AI back", await state(), FIRST);
      await click(page, "sw-um");
      await click(page, "sw-face");
      await click(page, "usual");
      await click(page, "tpl-usual");
      await expect("nor the coach", await state(), FIRST);
      await click(page, "try");
      await page.locator(k("key-space")).click();
      await shot("try-interview");
      await click(page, "back");
      // A practice is a copy: the real one stays as it was prepared.
      await click(page, "sw-um");
      const speech = (detail) => page.evaluate((d) => { window.zephyrHud = { tell: (what) => (window.said = what) }; window.dispatchEvent(new CustomEvent("zephyr:speech", { detail: d })); }, detail);
      await speech({ state: "missing", percent: 0, mb: 488 });
      await expect("the model comes only when it is asked for", [/needs a model: 488 MB, once/.test(await page.locator(".su .model").innerText()), await page.evaluate(() => window.said || null)], [true, null]);
      await shot("model");
      await click(page, "model");
      await expect("one press", await page.evaluate(() => window.said), { speech: "get" });
      await speech({ state: "loading", percent: 41, mb: 488 });
      await expect("how far it is", await page.locator(".su .model").innerText(), "Downloading what hears the words: 41%");
      await speech({ state: "ready", percent: 0, mb: 488 });
      await expect("ready", await page.locator(".su .model").count(), 0);
      await click(page, "sw-um");
      await click(page, "practice");
      await page.locator(k("end")).waitFor();
      await shot("practice");
      // The desktop app says that the HUD is hidden: the window does not say it is over the call.
      const hud = (hidden) => page.evaluate((h) => window.dispatchEvent(new CustomEvent("zephyr:hud", { detail: { hidden: h } })), hidden);
      const line = () => page.locator("#meeting .where").innerText();
      await fill("asked", "a con");
      await hud(true);
      await expect("hidden is said, with the way back", [/^The HUD is hidden\. Press ⌥⇧H/.test(await line()), await page.locator(k("asked")).inputValue()], [true, "a con"]);
      await shot("hidden");
      await click(page, "asked-go");
      await page.locator("#zw-toast span", { hasText: "Saved, but the HUD is hidden" }).waitFor({ timeout: 5000 });
      await hud(false);
      await expect("in sight again", /^Your lines are on the HUD/.test(await line()), true);
      await click(page, "end");
      await click(page, "end-yes");
      // The coach is on in a practice: its numbers come from the HUD a moment later.
      await page.locator(".coach", { hasText: "adding it up" }).waitFor({ timeout: 5000 });
      const id = await page.evaluate(() => Number(location.hash.split("/")[1]));
      await page.evaluate((id) => new Promise((ok, no) => {
        const ws = new WebSocket("wss://" + location.host + "/api/ws");
        ws.onmessage = (f) => { const got = JSON.parse(f.data); if (got.id === 7) (got.error ? no(new Error(got.error.message)) : ok()); };
        ws.onopen = () => ws.send(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "zephyr.meeting_coach", params: { id, words: 970, fillers: 30, talk: 420, answers: 4, longest: 160 } }));
      }), id);
      await page.locator(".coach", { hasText: "Filler words" }).waitFor({ timeout: 8000 });
      const seen = (await page.locator(".coach").innerText()).replace(/\s+/g, " ");
      if (!/about 3 in 100 words/.test(seen) || !/2 min 40 s/.test(seen) || !/One thing to practise Stop after the result/.test(seen) || /score|grade [A-F]|\/ ?100/i.test(seen)) failures.push(`${scheme}: the coach says "${seen}"`);
      await shot("coach");
      await click(page, "save");
      await page.locator("#meeting h1", { hasText: "Northwind" }).waitFor();
      await click(page, "new-interview");
      await click(page, "next");
      await click(page, "bring");
      await page.waitForFunction(() => document.querySelector('[data-k="story-1-name"]').value === "Payment outage");
      await shot("brought");
      await click(page, "later");
      await click(page, "new-coding");
      await click(page, "play-real");
      await shot("which-test");
      await click(page, "next");
      await fill("steps", "Read it twice");
      await click(page, "setup");
      await expect("a real test opens with everything off", [await state(), await page.locator('.su .sw[aria-checked="true"]').count()], ["Nothing yet.", 0]);
      if (await page.locator(k("sw-mic")).count()) failures.push(`${scheme}: a real test offers the microphone`);
      if (await page.locator(".preview .zh-pill, .preview .zh-line, .preview .zh-card").count()) failures.push(`${scheme}: the preview shows what nobody approved`);
      await shot("test-setup");
      await click(page, "sw-steps");
      await click(page, "use");
      await click(page, "told-yes");
      await page.locator(".su .ok").waitFor();
      await shot("test-ready");
      await click(page, "start");
      await page.locator(k("end")).waitFor();
      await shot("live");
      await click(page, "end");
      await click(page, "end-yes");
      await shot("one-line");
      await click(page, "save");
      await page.locator(k("new-chat")).waitFor();
      await shot("home");
    } catch (error) {
      failures.push(`${scheme} (window ${n}): ${String(error.message).split("\n")[0]}`);
    }
    failures.push(...page.errors.map((e) => `${scheme}: ${e}`));
    await page.context().close();
  }
  return failures;
}

// ---- latency: from the press to the line on screen, on the real clock ----

async function latencyPass(page, s, n) {
  await prepMeeting(page, s);
  const out = await page.evaluate(async (n) => {
    const root = document.getElementById("meeting");
    const all = [];
    for (let i = 0; i < n; i++) {
      const b = root.querySelector('.buttons-big [data-k="tap"]');
      const box = root.querySelector(".zp .said");
      const from = performance.now();
      const drawn = new Promise((ok) => { const o = new MutationObserver(() => { o.disconnect(); requestAnimationFrame(() => ok(performance.now())); }); o.observe(box, { childList: true, subtree: true, characterData: true }); setTimeout(() => ok(from + 5000), 5000); });
      b.click();
      all.push((await drawn) - from);
      await new Promise((ok) => setTimeout(ok, 60));
    }
    return all;
  }, n);
  await click(page, "end");
  await click(page, "end-yes");
  return out;
}

function percentile(all, p) {
  if (!all.length) return null;
  const sorted = [...all].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

module.exports = { playScenario, prepMeeting, windowPass, slowListPass, latencyPass, look, percentile };
