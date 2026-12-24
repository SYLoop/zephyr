// Plays a scenario (qa/scenarios, schema in qa/README.md) through the real app: the prep through
// its screens, then the timeline on Playwright's fake clock (no real waits): the call's start,
// Stuck presses, marks, notes, card moves, clock checks, the end and the wrap-up. Each Stuck's
// `expect` is judged against what is on screen (the help ratio); the rules are asserted after
// every step (a failure). Also: a phone pass and the press-to-hint latency.
const path = require("path");
const { secs } = require("./scenarios");

const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힯]/;
const CAT_ORDER = ["main", "they_ask", "my_q", "promise"];
const BREAK_SECS = 20 * 60;
const T = {
  labelAssist: "Practice mode · hints on · shows if you share your screen",
  labelAccom: "Accommodation mode · approved by proctor · no hints or answers",
  breakToast: "20 minutes in. Take a short break.",
  restLabel: "Accommodation · break reminder",
  calmLabel: "Steady",
  clockSet: "Clock started from 0.",
  saved: "Saved · nothing was sent.",
};

const catOf = (c) => (c.todo ? "promise" : c.tag || "main");
const squash = (t) => String(t || "").replace(/\s+/g, " ").trim();
const firstClause = (t) => t.split(/[,，]/)[0].trim();
const k = (key) => `#meeting [data-k="${key}"]`;

// The cards in the order the app stores them (its prep sorts them by section), with their keys.
function storedCards(s) {
  return (s.prep.cards || []).map((c, i) => [c, i])
    .sort((a, b) => CAT_ORDER.indexOf(catOf(a[0])) - CAT_ORDER.indexOf(catOf(b[0])) || a[1] - b[1])
    .map((x) => x[0]);
}

// What the meeting screen shows now, read in the page.
function look(page) {
  return page.evaluate((HANGUL_SRC) => {
    const hangul = new RegExp(HANGUL_SRC);
    const root = document.getElementById("meeting");
    const vis = (n) => {
      if (!n) return false;
      const r = n.getBoundingClientRect();
      const st = getComputedStyle(n);
      return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
    };
    const inView = (n) => {
      if (!vis(n)) return false;
      const r = n.getBoundingClientRect();
      return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5;
    };
    const block = root.querySelector('[aria-live="polite"] > div');
    const hint = block && vis(block) ? {
      label: (block.querySelector(".mz-hintlabel") || {}).innerText || "",
      text: block.innerText,
      faded: block.classList.contains("faded"),
      ladder: !!block.querySelector(".mz-dots"),
      inView: inView(block),
    } : null;
    // Every surface of the meeting: the text, the attributes a reader hears, and the fields.
    const surfaces = [root.innerText, (document.getElementById("mz-toast") || {}).innerText || "",
      (document.getElementById("mz-live") || {}).innerText || ""];
    for (const n of root.querySelectorAll("[aria-label], [placeholder], [title]")) {
      surfaces.push(n.getAttribute("aria-label") || "", n.getAttribute("placeholder") || "", n.getAttribute("title") || "");
    }
    for (const n of root.querySelectorAll("input, textarea")) surfaces.push(n.value || "");
    const korean = surfaces.filter((t) => hangul.test(t)).map((t) => t.slice(0, 120));
    const pills = Array.from(root.querySelectorAll(".mz-pill")).filter(vis).map((p) => ({ cls: p.className, text: p.innerText.replace(/\s+/g, " ").trim() }));
    const time = root.querySelector(".mz-time");
    const stuck = root.querySelector('[data-k="stuck"]');
    const promise = root.querySelector(".mz-promise");
    const current = root.querySelector('[aria-current="step"]');
    return {
      live: !!root.querySelector(".mz-island, .mz-ptop"),
      wrap: !!root.querySelector('[data-k="wrap-close"]'),
      hint, korean, pills,
      time: time ? { text: time.innerText.trim(), cls: time.className.replace("mz-time", "").trim() } : null,
      stuck: stuck ? { visible: vis(stuck), inView: inView(stuck) } : null,
      promise: promise && vis(promise) ? { text: promise.innerText, inView: inView(promise) } : null,
      toast: ((document.getElementById("mz-toast") || {}).innerText || "").trim(),
      aiTag: /\[AI\]/.test(root.innerText),
      assistSwitch: !!root.querySelector('[data-k="assist"], [data-k="assist-prep"], [data-k="chip-enable"]'),
      ladderWords: /Practice \d\/3|Next step · (hint|answer)/.test(root.innerText),
      current: current ? current.innerText.replace(/\s+/g, " ").trim() : "",
      oneCard: ((root.querySelector(".mz-one .mz-navhead") || {}).innerText || "").trim(),
      island: ((root.querySelector(".mz-now, .mz-pnow") || {}).innerText || "").trim(),
    };
  }, HANGUL.source);
}

async function click(page, key, timeout = 10000) {
  await page.locator(k(key)).first().click({ timeout });
}

// ---- prep, through the app's own screens ----

async function openMeetings(page) {
  await page.locator("#menu").click();
  await page.locator('#screens [data-screen="meeting"]').click();
  await page.locator(k("new")).waitFor({ timeout: 15000 });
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
  await click(page, "new");
  await page.locator(k("lang-en")).waitFor();
  const failures = [];
  if (!(await page.evaluate(() => window.releaseList()))) failures.push("the list was not asked for");
  if (!(await page.locator(k("lang-en")).count())) failures.push("the list, arriving late, closed the new prep");
  return failures;
}

// Prepares and starts the scenario's meeting as the owner would; leaves it live, before the call.
async function prepMeeting(page, s) {
  await openMeetings(page);
  await click(page, "new");
  await click(page, "lang-en");
  await click(page, "kind-" + s.kind);
  const p = s.prep;
  if (s.kind === "coding") {
    await page.locator(k("prob-own")).waitFor({ timeout: 15000 });
    if (p.problem_id) await click(page, "prob-" + p.problem_id);
    else {
      await click(page, "prob-own");
      await page.locator(k("reqs-text")).fill((p.reqs_custom || []).join("\n"));
    }
  } else {
    await page.locator(k("person")).fill(p.person || "");
    await page.locator(k("purpose")).fill(p.purpose || "");
  }
  await click(page, "next");
  await page.locator(k("min-30")).waitFor();
  if ([15, 30, 40, 45, 60, 90].includes(s.minutes)) await click(page, "min-" + s.minutes);
  else await page.locator(k("minutes")).fill(String(s.minutes));
  await click(page, "next");
  await page.locator(k("cadd-main")).waitFor();
  let firstMain = true;
  for (const c of p.cards || []) {
    const cat = catOf(c);
    let key;
    if (cat === "main" && firstMain) key = "card-0";
    else {
      await click(page, "cadd-" + cat);
      key = await page.evaluate(() => document.activeElement && document.activeElement.dataset.k);
    }
    if (cat === "main") firstMain = false;
    await page.locator(k(key)).fill(c.text);
    if (c.kw) await page.locator(k(key.replace("card-", "kw-"))).fill(c.kw);
  }
  await click(page, "next");
  await page.locator(k("title")).waitFor();
  if (s.kind !== "chat") {
    await click(page, "play-" + s.play);
    await page.locator(k("play-" + s.play) + '[aria-pressed="true"]').waitFor();
    if (s.assist) {
      await click(page, "assist-prep");
      await page.locator(k("assist-prep") + '[aria-checked="true"]').waitFor();
    }
    if (s.accom) {
      await click(page, "accom-prep");
      await page.locator(k("accom-prep") + '[aria-checked="true"]').waitFor();
    }
  }
  await page.locator(k("title")).fill(p.title);
  await click(page, "next");
  await page.locator(k("call-start")).waitFor({ timeout: 15000 });
}

// ---- judging a Stuck moment ----

function judge(s, expect, view, typed) {
  const h = view.hint;
  const text = squash(h && h.text);
  const has = (t) => !!t && text.includes(squash(t));
  if (expect.none) return !h;
  if (expect.calm) return !!h && [T.calmLabel, T.restLabel].includes(squash(h.label));
  if (expect.rung) return !!h && squash(h.label).startsWith(`Practice ${expect.rung}/${s.kind === "coding" ? 5 : 3}`);
  if (expect.text) return has(expect.text);
  if (expect.own_notes) {
    // The owner's own lines in the hint itself: not a ladder rung, not a picker of one section.
    const picker = !!h && / · pick one$/.test(squash(h.label));
    return !!h && !h.ladder && !picker && ((s.prep.cards || []).some((c) => has(c.text)) || typed.some(has));
  }
  const c = s.prep.cards.find((x) => x.key === expect.card);
  if (h && (has(c.text) || (c.kw && has(c.kw)) || has(firstClause(c.text)))) return true;
  // A promise is pinned above the cards: in sight, it is the help.
  return !!(c.todo && view.promise && view.promise.inView && squash(view.promise.text).includes(squash(c.text)));
}

// ---- the timeline ----

// Plays `s` on `page` (signed in, fake clock installed: browser.newPage with {clock: true}).
// opts.out: where failure screenshots go. Returns {id, stucks, help, failures, checks, notes}.
async function playScenario(page, s, opts = {}) {
  const out = opts.out;
  const res = { id: s.id, kind: s.kind, play: s.play, stucks: [], help: null, failures: [], checks: [] };
  const cards = storedCards(s);
  const idx = Object.fromEntries(cards.map((c, i) => [c.key, i]));
  const nav = cards.map((c, i) => (catOf(c) === "promise" ? -1 : i)).filter((i) => i >= 0);
  const typed = [];
  const rules = new Set([...s.rules, "english_only", "label_visible_while_assist", "label_visible_while_accom", "no_ladder_in_real"]);
  let cur = 0;
  let t0 = null;
  let shots = 0;
  let step = "prep";

  const fail = async (what) => {
    res.failures.push(`${step}: ${what}`);
    if (out && shots < 12) {
      shots += 1;
      const file = path.join(out, `${s.id}-${shots}.png`);
      await page.screenshot({ path: file, fullPage: true }).catch(() => null);
    }
  };
  const ok = (name, pass, detail) => {
    res.checks.push({ step, name, pass, detail });
    return pass ? null : fail(`${name}: ${detail}`);
  };

  // The rules, against what is on screen now.
  async function rulesNow(view) {
    view = view || (await look(page));
    if (rules.has("english_only") && view.korean.length) await fail("Korean on an English meeting: " + JSON.stringify(view.korean.slice(0, 3)));
    if (!view.live) return view;
    const pill = (cls, text) => view.pills.some((p) => p.cls.includes(cls) && p.text === text);
    if (s.assist && !pill("assist", T.labelAssist)) await fail("the hints-on label is not on screen");
    if (s.accom && !pill("accom", T.labelAccom)) await fail("the accommodation label is not on screen");
    if (!s.assist && view.pills.some((p) => p.cls.includes("assist"))) await fail("a hints-on label with hints off");
    if (s.play === "real") {
      if (view.assistSwitch || view.ladderWords || (view.hint && view.hint.ladder)) await fail("a hint ladder in a real session");
      if (rules.has("no_ai_hint_in_real") && view.aiTag) await fail("an [AI] line in a real session");
    }
    if (rules.has("timer_only")) {
      if (view.stuck || view.hint) await fail("timer only, yet Stuck or a hint shows");
      if (view.island !== "Hints off · time only") await fail("timer only, yet the island says " + view.island);
    }
    if (rules.has("promise_pinned")) {
      for (const c of cards.filter((x) => x.todo)) {
        if (!view.promise || !squash(view.promise.text).includes(squash(c.text))) await fail("the promise is not pinned: " + c.text);
      }
    }
    return view;
  }

  const fakeNow = () => page.evaluate(() => Date.now());

  // Moves the fake clock to `at` seconds into the call, stopping just past each 20-minute mark to
  // see whether a break reminder came (only with accommodation, and never past the planned end).
  async function advance(at, ended) {
    const now = await fakeNow();
    let from = Math.floor((now - t0) / 1000);
    if (at <= from) return;
    for (let b = (Math.floor(from / BREAK_SECS) + 1) * BREAK_SECS; b + 6 <= at; b += BREAK_SECS) {
      await page.clock.fastForward(t0 + (b + 6) * 1000 - (await fakeNow()));
      const view = await look(page);
      const came = view.toast.includes(T.breakToast);
      const due = s.accom && !ended && b < s.minutes * 60;
      const name = due ? "break reminder at " + b / 60 + " min" : `no break reminder at ${b / 60} min (${ended ? "after the end" : b >= s.minutes * 60 ? "past the planned end" : "no accommodation"})`;
      await ok(name, due ? came && !!view.hint && squash(view.hint.label) === T.restLabel : !came, `toast "${view.toast}"`);
      from = b + 6;
    }
    const left = t0 + at * 1000 - (await fakeNow());
    if (left > 0) await page.clock.fastForward(left);
  }

  // Waits for the card on now to be `i` (the list's current item, or the one-card heading).
  async function onCard(i) {
    cur = i;
    const n = cards.length;
    await page.waitForFunction(([i, n]) => {
      const root = document.getElementById("meeting");
      const item = root.querySelector(`[data-k="go-${i}"]`);
      if (item) return item.getAttribute("aria-current") === "step";
      const head = root.querySelector(".mz-one .mz-navhead");
      if (head) return head.innerText.trim() === `Your note ${i + 1}/${n}`;
      return true;
    }, [i, n], { timeout: 5000 }).catch(() => fail(`the card on now did not become ${i + 1}`));
  }

  // Until the hint stops changing (a ladder rung comes over the socket).
  async function settle(before) {
    for (let i = 0; i < 20; i++) {
      const view = await look(page);
      if (JSON.stringify(view.hint) !== JSON.stringify(before)) return view;
      await page.waitForTimeout(50);
    }
    return look(page);
  }

  async function pressStuck() {
    const before = (await look(page)).hint;
    if (opts.view === "phone") await page.locator(k("stuck")).tap();
    else {
      await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
      await page.keyboard.press("Space");
    }
    return settle(before);
  }

  try {
    await prepMeeting(page, s);
    await rulesNow();
    for (const e of s.timeline) {
      step = `${e.at} ${e.type}`;
      const at = secs(e.at);
      if (e.type === "call_start") {
        await click(page, "call-start");
        t0 = Math.floor((await fakeNow()) / 1000) * 1000;
        await page.locator(k("call-reset")).waitFor({ timeout: 5000 });
        const view = await look(page);
        await ok("Call started", view.toast.includes(T.clockSet), `toast "${view.toast}"`);
        const want = s.kind === "coding" ? `${s.minutes} min left` : `0 / ${s.minutes} min`;
        await ok("the clock starts from 0", view.time && view.time.text === want, `"${view.time && view.time.text}", want "${want}"`);
        await rulesNow(view);
        continue;
      }
      if (t0 === null) continue; // what is said before the call
      await advance(at, false);
      if (e.type === "say" || e.type === "silence") continue;
      if (e.type === "stuck") {
        const one = { at: e.at, expect: e.expect, taps: e.taps || [], hit: false };
        if (rules.has("timer_only")) {
          const view = await look(page);
          one.saw = view.hint ? squash(view.hint.text) : null;
          one.hit = judge(s, e.expect, view, typed);
          one.note = "timer only: no Stuck button";
        } else {
          let view;
          for (let n = 0; n < (e.presses || 1); n++) view = await pressStuck();
          for (const tap of e.taps || []) {
            const [kind, what] = tap.split(":");
            const key = kind === "chip" ? "chip-" + what : "pick-" + idx[what];
            const there = await page.locator(k(key)).count();
            if (!there) {
              one.note = (one.note ? one.note + "; " : "") + `no ${tap} on screen`;
              continue;
            }
            const before = (await look(page)).hint;
            await click(page, key);
            if (kind === "pick" || what === "nextnote") await onCard(kind === "pick" ? idx[what] : (nav.find((i) => i > cur) ?? cur));
            view = await settle(before);
          }
          one.saw = view.hint ? `${squash(view.hint.label)} | ${squash(view.hint.text).slice(0, 160)}` : null;
          one.hit = judge(s, e.expect, view, typed);
          await rulesNow(view);
        }
        res.stucks.push(one);
        continue;
      }
      if (e.type === "next") {
        const to = nav.find((i) => i > cur);
        if (to === undefined) await fail("no next card");
        else {
          await click(page, "next-item");
          await onCard(to);
        }
      } else if (e.type === "go") {
        await click(page, "go-" + idx[e.card]);
        await onCard(idx[e.card]);
      } else if (e.type === "mark") {
        await click(page, "mark");
        await page.locator("#mz-toast").getByText("Marked at").waitFor({ timeout: 5000 });
        if (e.label) {
          const word = e.label === "missed" ? "Missed question" : "Follow up";
          await page.locator("#mz-toast button", { hasText: word }).click();
          await page.locator("#mz-toast").getByText(word).waitFor({ timeout: 5000 });
          typed.push(word);
        }
      } else if (e.type === "note") {
        await click(page, opts.view === "phone" ? "memo-open" : "widgets");
        await page.locator(k("memo-text")).fill(e.text);
        await page.locator(k("memo-text")).press("Enter");
        await page.locator("#mz-toast").getByText("Note saved").waitFor({ timeout: 5000 });
        typed.push(e.text);
        await rulesNow();
        await click(page, "w-close");
      } else if (e.type === "clock") {
        const view = await look(page);
        await ok(`clock reads "${e.expect}"`, !!view.time && view.time.text === e.expect && view.time.cls === (e.tone || ""),
          `"${view.time && view.time.text}" (${view.time && view.time.cls})`);
      } else if (e.type === "end") {
        const key = (await page.locator(k("end2")).count()) ? "end2" : "end";
        await click(page, key);
        await click(page, key + "-yes");
        await page.locator(k("wrap-close")).waitFor({ timeout: 10000 });
        await rulesNow();
        // Nothing of the live screen goes on after the end: no break reminder, however long.
        await advance(at + 25 * 60, true);
      } else if (e.type === "wrap") {
        if (s.kind === "chat") {
          await click(page, "to2");
          await click(page, "to3");
          const subject = await page.locator(k("subject")).inputValue();
          const body = await page.locator(k("body")).inputValue();
          await ok("an English draft is ready", !!subject && !!body && !HANGUL.test(subject + body), `subject "${subject}"`);
          await rulesNow();
          await click(page, "later");
        } else {
          await page.locator(k("next-one")).fill("Lead with the result, then the numbers");
          await rulesNow();
          await click(page, "save-review");
        }
        await page.locator(k("new")).waitFor({ timeout: 10000 });
        const view = await look(page);
        await ok("saved to the list", view.toast.includes(T.saved), `toast "${view.toast}"`);
        await rulesNow(view);
      }
      if (e.type !== "end" && e.type !== "wrap") await rulesNow();
    }
  } catch (error) {
    await fail("stopped: " + String(error.message || error).split("\n")[0]);
  }
  const n = res.stucks.length;
  res.help = n ? res.stucks.filter((x) => x.hit).length / n : null;
  res.errors = (page.errors || []).slice(0, 10);
  for (const err of res.errors) res.failures.push("page error: " + err);
  return res;
}

// ---- the phone, and the latency of a press ----

// Starts the scenario's meeting on a phone and checks that Stuck, and the hint it opens, are in
// the viewport without scrolling. Ends the meeting.
async function phonePass(page, s) {
  const res = { id: s.id, failures: [] };
  try {
    await prepMeeting(page, s);
    await click(page, "call-start");
    await page.locator(k("call-reset")).waitFor({ timeout: 5000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    let view = await look(page);
    if (s.rules.includes("timer_only")) {
      if (view.stuck) res.failures.push("timer only, yet Stuck shows on the phone");
    } else {
      if (!view.stuck || !view.stuck.inView) res.failures.push("Stuck is not within the phone's viewport");
      await page.locator(k("stuck")).tap();
      await page.waitForFunction(() => !!document.querySelector('#meeting [aria-live="polite"] > div'), null, { timeout: 5000 }).catch(() => null);
      view = await look(page);
      if (!view.hint || !view.hint.inView) res.failures.push("the hint is not within the phone's viewport");
      if (!view.stuck || !view.stuck.inView) res.failures.push("Stuck left the viewport once the hint opened");
    }
    if (view.korean.length) res.failures.push("Korean on the phone: " + view.korean[0]);
    await click(page, "end");
    await click(page, "end-yes");
    await page.locator(k("wrap-close")).waitFor({ timeout: 10000 });
  } catch (error) {
    res.failures.push("stopped: " + String(error.message || error).split("\n")[0]);
  }
  return res;
}

// Arms a one-shot measure in the page: from the input event's own timestamp (the Space key or the
// tap) to the first frame after the hint is in the page and has a size.
const ARM = () => {
  window.__lat = null;
  const on = (ev) => {
    if (ev.type === "keydown" && ev.key !== " ") return;
    document.removeEventListener("keydown", on, true);
    document.removeEventListener("pointerdown", on, true);
    const t0 = ev.timeStamp;
    const look = () => {
      const b = document.querySelector('#meeting [aria-live="polite"] > div');
      if (b && b.getBoundingClientRect().height > 0 && b.innerText.trim()) requestAnimationFrame(() => { window.__lat = performance.now() - t0; });
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  };
  document.addEventListener("keydown", on, true);
  document.addEventListener("pointerdown", on, true);
};

// `n` presses on a live meeting of `s` (real clock), each from a closed hint. Gives the samples
// in ms; ends the meeting.
async function latencyPass(page, s, n, view) {
  const samples = [];
  await prepMeeting(page, s);
  await click(page, "call-start");
  await page.locator(k("call-reset")).waitFor({ timeout: 5000 });
  for (let i = 0; i < n; i++) {
    if (await page.locator(k("hint-close")).count()) await click(page, "hint-close");
    await page.waitForFunction(() => !document.querySelector('#meeting [aria-live="polite"] > div'));
    await page.evaluate(ARM);
    if (view === "phone") await page.locator(k("stuck")).tap();
    else {
      await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
      await page.keyboard.press("Space");
    }
    await page.waitForFunction(() => window.__lat !== null, null, { timeout: 5000 });
    samples.push(await page.evaluate(() => window.__lat));
  }
  const key = (await page.locator(k("end2")).count()) ? "end2" : "end";
  await click(page, key);
  await click(page, key + "-yes");
  await page.locator(k("wrap-close")).waitFor({ timeout: 10000 });
  return samples;
}

function percentile(xs, p) {
  const a = [...xs].sort((x, y) => x - y);
  if (!a.length) return null;
  return a[Math.min(a.length - 1, Math.ceil((p / 100) * a.length) - 1)];
}

module.exports = { slowListPass, playScenario, prepMeeting, phonePass, latencyPass, percentile, look, storedCards };
