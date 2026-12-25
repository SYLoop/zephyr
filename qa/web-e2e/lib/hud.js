// The desktop HUD's page (/hud.html) against the real server: the three shapes, the keys as the
// HUD's core sends them, the clock's notices, and the rules of a real session. A stand-in for the
// core keeps what the page tells it. Screens of each state go to `out` when it is given.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { newPage } = require("./browser");

const HANGUL = /[\uAC00-\uD7A3]/;

// The real way from the page to the core (hud/src/page.js), which `window.told` below stands in for:
// a navigation replaces one that has not left, so nothing said in the same go may be lost.
async function pageSpeaks() {
  const sent = [];
  let next = null; // the navigation that leaves once the script is done
  const location = { origin: "https://z", set href(to) { if (!next) setTimeout(() => { sent.push(next); next = null; }, 0); next = to; } };
  const window = { location };
  window.top = window;
  const script = fs.readFileSync(path.join(__dirname, "../../../hud/src/page.js"), "utf8").replace("__ORIGIN__", "https://z");
  vm.runInNewContext(script, { window, location, navigator: {}, setTimeout });
  const { tell } = window.zephyrHud;
  tell({ open: "wrap", id: 7 });
  tell({ clicks: null, live: false });
  await new Promise((ok) => setTimeout(ok, 20));
  tell({ ready: true });
  await new Promise((ok) => setTimeout(ok, 300));
  const got = JSON.stringify(sent.map((to) => JSON.parse(decodeURIComponent(to.split("?")[1]))));
  const want = JSON.stringify([{ open: "wrap", id: 7, clicks: null, live: false }, { ready: true }]);
  return got === want ? [] : [`what the page says to the core: ${got}, want ${want}`];
}

async function hudPass(browser, server, out) {
  const failures = await pageSpeaks();
  const app = await newPage(browser, server);
  // The other device: makes the meetings and reads them back.
  await app.evaluate(async () => {
    const ws = new WebSocket("wss://" + location.host + "/api/ws");
    await new Promise((ok) => (ws.onopen = ok));
    let next = 5000;
    window.rpc = (method, params) => new Promise((ok, no) => {
      const id = next++;
      const on = (frame) => {
        const got = JSON.parse(frame.data);
        if (got.id !== id) return;
        ws.removeEventListener("message", on);
        if (got.error) no(new Error(got.error.message));
        else ok(got.result);
      };
      ws.addEventListener("message", on);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "zephyr.meeting_" + method, params }));
    });
  });
  const rpc = (method, params) => app.evaluate(([m, p]) => window.rpc(m, p), [method, params]);

  const ctx = await browser.newContext({ viewport: { width: 1440, height: 640 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true, serviceWorkers: "block", locale: "en-US" });
  const value = server.cookie.replace(/^__Host-zephyr=/, "");
  await ctx.addCookies([{ name: "__Host-zephyr", value, url: server.origin + "/", secure: true, httpOnly: true, sameSite: "Strict" }]);

  let name = "";
  let page = null;
  const eq = (what, got, want) => {
    const ok = want instanceof RegExp ? want.test(String(got)) : JSON.stringify(got) === JSON.stringify(want);
    if (!ok) failures.push(`${name}: ${what}: ${JSON.stringify(got)}, want ${want instanceof RegExp ? want : JSON.stringify(want)}`);
  };
  const look = () => page.evaluate(() => {
    const seen = (id) => {
      const node = document.getElementById(id);
      if (node.hidden) return null;
      const r = node.getBoundingClientRect();
      return { text: node.innerText.replace(/\s+/g, " ").trim(), cls: node.className, w: r.width, h: r.height, x: r.x, y: r.y };
    };
    return { pill: seen("pill"), line: seen("line"), card: seen("card"), told: window.told };
  });
  const send = (key, down) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent("zephyr:key", { detail })), { key, down });
  // Every request the page made is answered, and what the answers led to is too.
  const settle = async () => {
    for (let quiet = 0, i = 0; quiet < 3; i++) {
      if (i > 400) throw new Error("a request was never answered");
      await page.waitForTimeout(25);
      quiet = (await page.evaluate(() => window.unanswered.size)) ? 0 : quiet + 1;
    }
  };
  const tap = async () => { await send("space", true); await page.clock.runFor(60); await send("space", false); await settle(); return look(); };
  const press = async (key) => { await send(key, true); await send(key, false); await settle(); return look(); };
  const hold = async () => { await send("space", true); await page.clock.runFor(400); return look(); };
  const release = async () => { await send("space", false); await settle(); return look(); };
  const wait = async (secs) => { await page.clock.runFor(secs * 1000); await settle(); return look(); };
  const shot = async (label) => {
    if (!out) return;
    // Over something like a call, as it will be seen.
    await page.evaluate(() => (document.documentElement.style.background = "#6f827d"));
    await page.screenshot({ path: path.join(out, `hud-${name}-${label}.png`) });
    await page.evaluate(() => (document.documentElement.style.background = ""));
  };

  // A meeting of its own on a page of its own; it ends (and its page closes) with the check.
  async function on(label, save, set, check, start = true) {
    name = label;
    const m = await rpc("save", Object.assign({ title: "HUD " + label, minutes: 30 }, save));
    if (set) await rpc("set", Object.assign({ id: m.id }, set));
    if (start) {
      await rpc("start", { id: m.id });
      await rpc("set", { id: m.id, call_start: true });
    }
    page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (c) => c.type() === "error" && errors.push(c.text()));
    await page.clock.install({ time: Date.now() });
    await page.addInitScript(() => {
      window.told = [];
      window.zephyrHud = { tell: (message) => window.told.push(message) };
      window.unanswered = new Set();
      window.WebSocket = class extends WebSocket {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", (frame) => window.unanswered.delete(JSON.parse(frame.data).id));
          this.addEventListener("close", () => window.unanswered.clear());
        }
        send(text) {
          // A slow answer: the ladder is asked when the check says so.
          if (sessionStorage.getItem("late") && text.includes("meeting_ladder")) return void (window.late = () => this.send(text));
          window.unanswered.add(JSON.parse(text).id);
          super.send(text);
        }
      };
    });
    await page.goto(server.origin + "/hud.html");
    await page.locator("#pill").waitFor({ state: "visible", timeout: 10000 }).catch(() => failures.push(label + ": no pill"));
    try {
      await check(m);
      const all = await look();
      for (const part of [all.pill, all.line, all.card]) if (part && HANGUL.test(part.text)) eq("no Korean", part.text, "English");
    } catch (e) {
      failures.push(`${label}: ${e.message.split("\n")[0]}`);
    }
    for (const e of errors) failures.push(`${label}: page error: ${e}`);
    await page.close();
    await rpc("delete", { id: m.id });
  }

  await on("chat", { kind: "chat", person: "Dana", cards: [
    { text: "Ask how the new team is going", kw: "new team" }, { text: "Send the portfolio link you promised", kw: "portfolio link" },
    { text: "Ask for a referral to her team", kw: "referral", tag: "my_q" }, { text: "When does hiring open in January?", kw: "January" }] }, null, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "○ Notes only 1/4 new team");
    eq("nothing else is up", [v.line, v.card], [null, null]);
    eq("the pill is right below the menu bar", [v.pill.y, v.pill.h, Math.round(v.pill.x + v.pill.w / 2)], [26, 22, 720]);
    await shot("pill");
    const screen = (detail) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("zephyr:screen", { detail: d })), detail);
    await screen({ bar: 37, notch: { left: 620, width: 200 }, menu: true });
    eq("below it with a notch too", [(await look()).pill.y, await page.locator("#pill.split").count()], [39, 0]);
    // A full-screen call has no menu bar: at the very top, and with a notch in two halves around it.
    await screen({ bar: 37, notch: { left: 620, width: 200 }, menu: false });
    const halves = await page.locator("#pill .half").evaluateAll((all) => all.map((n) => n.getBoundingClientRect()).map((r) => [r.left, r.right, r.top, r.bottom].map(Math.round)));
    eq("clear of the notch", [halves.length, halves[0][1] <= 620, halves[1][0] >= 820, halves.every((h) => h[2] >= 0 && h[3] <= 37)], [2, true, true, true]);
    await shot("notch");
    await screen({ bar: 24, notch: null, menu: false });
    eq("at the very top", (await look()).pill.y, 1);
    await shot("full");
    // What the core knows of the screen as the page opens counts from the first pill on.
    await page.addInitScript(() => (window.zephyrScreen = { bar: 31, notch: null, menu: true }));
    await page.reload();
    await page.locator("#pill").waitFor({ state: "visible" });
    eq("in its place at once", (await look()).pill.y, 33);
    await screen({ bar: 24, notch: null, menu: true });
    v = await tap();
    eq("a tap", v.line.text, "Your cue card Ask how the new team is going");
    eq("two lines, narrow", v.line.w <= 380 && v.line.h <= 130, true);
    await shot("line");
    v = await tap();
    eq("a tap again", v.line.text, "Your cue card Send the portfolio link you promised");
    eq("the other device's card", (await rpc("get", { id: m.id })).cur, 1);
    v = await hold();
    eq("held", v.card.text, /^Where you are ✓ new team ▸ portfolio link 3 referral 4 January$/);
    eq("the card is under the camera", v.card.cls, "top");
    eq("only one shape", v.line, null);
    await shot("card");
    v = await release();
    eq("let go", [v.card, !!v.line], [null, true]);
    v = await wait(21);
    eq("dim after 20 s", v.line.cls, "old");
    v = await wait(41);
    eq("folded after a minute", v.line, null);
    v = await tap();
    eq("the same line comes back", v.line.text, /portfolio link/);
    v = await press("help");
    eq("lost the thread", v.line.text, "Say this “Sorry, could you say that last part again?”");
    v = await press("mark");
    eq("parked", v.pill.text, /^○ Notes only Parked \d\d:\d\d$/);
    eq("a mark is a note without words", (await rpc("get", { id: m.id })).notes.map((n) => n.text), [""]);
    // The clock alone speaks, in the pill, for 20 seconds.
    v = await wait(24 * 60);
    eq("late", v.pill.text, /5 min left · not asked yet: referral/);
    eq("the bar stands out", v.pill.cls, "notes late");
    await shot("late");
    v = await wait(22);
    eq("and is quiet again", v.pill.text, "○ Notes only 2/4 portfolio link");
    v = await press("hide");
    eq("hidden", [v.pill, v.line], [null, null]);
    v = await press("hide");
    await rpc("set", { id: m.id, cur: 3 });
    v = await wait(11);
    eq("the card picked on the phone", v.pill.text, /4\/4 January/);
    await rpc("end", { id: m.id });
    v = await wait(11);
    eq("over", v.pill, null);
    eq("the wrap-up opens in the ordinary window", v.told.some((t) => t.open === "wrap" && t.id === m.id), true);
  });

  const story = "Two teams wanted the same day / Ship both without a freeze / I split the release in two / Both shipped, no rollback";
  await on("interview-real", { kind: "interview", play: "real", cards: [{ text: story }] }, null, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "Real · my notes Situation 1/4");
    await tap();
    await tap();
    await rpc("note", { id: m.id, text: "a conflict + what you'd change" });
    await wait(11);
    v = await tap();
    eq("the part to say, the question over it", v.line.text, "They asked: a conflict + what you'd change Action: I split the release in two");
    await shot("line");
    for (let i = 0; i < 5; i++) v = await press("help");
    eq("only words to buy time, however often", v.line.text, "Take one breath, then say “Let me think about that for a second.”");
  });

  await on("interview-practice", { kind: "interview", play: "practice", cards: [{ text: story, kw: "split the release" }] }, { assist: true }, async () => {
    let v = await press("help");
    eq("time first", v.line.text, /think about that/);
    v = await press("help");
    eq("then a nudge", v.line.text, "Practice hint 1 of 3 Start with the result, in one sentence");
    eq("the label stays", v.pill.text, /^Practice · hints on/);
    await press("help");
    v = await press("help");
    eq("then the answer", v.line.text, /^Practice hint 3 of 3 Example answer: /);
  });

  await on("code-practice", { kind: "coding", play: "practice", problem_id: "pair" }, { assist: true }, async (m) => {
    let v = await tap();
    eq("reading", v.line.text, "Read it once. Say it back in one sentence.");
    v = await hold();
    eq("requirements", v.card.text, /^Requirements 0\/5 ○ Take a list/);
    eq("beside the code", v.card.cls, "side");
    await release();
    v = await tap();
    v = await tap();
    eq("the usual key never opens a hint", (await rpc("get", { id: m.id })).rungs, 0);
    // The Zephyr window, open beside the HUD all the while.
    const beside = await newPage(browser, server, { clock: true });
    await beside.goto(server.origin + "/#meeting/" + m.id);
    await beside.reload();
    const step = beside.getByText(/step \d\/5/).first();
    await step.waitFor();
    eq("the window before a hint", (await step.innerText()).match(/\d\/5/)[0], "0/5");
    const want = [["line", /^Nudge Work out a four-number example by hand first$/], ["card", /^Which method\? Hash map One pass, O\(n\) .*Two pointers/],
      ["line", /^Make an empty map called seen$/], ["card", /^Skeleton · fill the blanks .*if \? in seen/], ["card", /^Answer .*if goal - x in seen/]];
    for (const [i, [shape, text]] of want.entries()) {
      v = await press("help");
      eq("rung " + (i + 1), v[shape] && v[shape].text, text);
      if (shape === "card") eq("off the code's left", v.card.x > 1000, true);
      await shot("rung-" + (i + 1));
    }
    v = await press("help");
    eq("no sixth", (await rpc("get", { id: m.id })).rungs, 5);
    await beside.clock.runFor(6000);
    await beside.getByText(/step 5\/5/).first().waitFor({ timeout: 3000 }).catch(() => failures.push(name + ": the window did not follow the HUD's hints"));
    await beside.context().close();
    v = await tap();
    eq("the step is where it was", [v.line.text, v.pill.text], ["Make an empty map called seen", "Practice · hints on Code 1/5"]);
    await tap();
    v = await tap();
    eq("step by step", v.line.text, "If goal − x is in seen, return both places");
    await wait(6 * 60);
    v = await hold();
    eq("all the steps", v.card.text, /^Steps ✓ Make an empty map called seen ✓ .* ▸ If goal − x .* 6 min on this step$/);
    await shot("steps");
    await release();
    v = await wait(6 * 60 + 5);
    eq("too long on one step", v.pill.text, /12 min on this step/);
    // Started again, with the steps slower than the first look at the meeting.
    await page.evaluate(() => sessionStorage.setItem("late", "1"));
    await page.reload();
    for (let i = 0; i < 200 && !(await page.evaluate(() => !!window.late)); i++) await page.waitForTimeout(25);
    await page.clock.runFor(1500);
    await page.evaluate(() => { sessionStorage.clear(); window.late(); });
    await settle();
    v = await tap();
    eq("a restart keeps the place", v.line.text, "If goal − x is in seen, return both places");
  });

  for (const problem_id of ["brackets", "window", "rooms"]) {
    await on("code-" + problem_id, { kind: "coding", play: "practice", problem_id }, { assist: true }, async () => {
      for (let i = 1; i <= 5; i++) {
        const v = await press("help");
        const cut = await page.evaluate(() => [...document.querySelectorAll("#card:not([hidden]) pre, #card:not([hidden]), #line:not([hidden])")].some((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().bottom > innerHeight));
        eq("rung " + i + " is whole", cut, false);
        if (v.line) eq("rung " + i + " is a glance", v.line.h <= 130, true);
      }
      await shot("answer");
    });
  }

  await on("code-aids", { kind: "coding", play: "real", reqs_custom: ["Take a list", "Return a count"], cards: [{ text: "Say the plan out loud" }, { text: "Write the loop first", kw: "loop" }] }, { accom: true }, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "Real · aids approved Read");
    v = await press("pin");
    eq("kept open", v.card.text, /^Requirements 0\/2/);
    eq("its place is told for clicks", v.told.some((t) => t.clicks && t.clicks.w === 300), true);
    await page.locator("#card li").nth(1).click();
    await settle();
    v = await look();
    eq("checked", [v.card.text.includes("Requirements 1/2"), (await rpc("get", { id: m.id })).reqs_done], [true, [1]]);
    await shot("requirements");
    v = await press("pin");
    eq("closed", v.card, null);
    eq("clicks go through again", v.told[v.told.length - 1].clicks, null);
    for (let i = 0; i < 5; i++) v = await tap();
    eq("my own steps", [v.pill.text, v.line.text], ["Real · aids approved Code 2/2", "Write the loop first"]);
    for (let i = 0; i < 3; i++) v = await press("help");
    eq("help is only where I was", v.card.text, /^Steps ✓ Say the plan out loud ▸ Write the loop first/);
    v = await wait(20 * 60);
    eq("wrap up", v.pill.text, /test what you have|min on this step|break/);
  });

  await on("code-real", { kind: "coding", play: "real", reqs_custom: ["Take a list"], cards: [{ text: "SECRET step" }] }, null, async () => {
    let v = await look();
    eq("the time and nothing else", v.pill.text, "Real 30 min left");
    await tap();
    v = await hold();
    eq("a hold", [v.line, v.card], [null, null]);
    await release();
    for (const key of ["help", "mark", "pin"]) v = await press(key);
    eq("no key does anything", [v.line, v.card, v.pill.text], [null, null, "Real 30 min left"]);
    eq("its keys are not taken", v.told.some((t) => t.live), false);
    await shot("pill");
  });

  await on("planned", { kind: "chat", person: "Dana Kim", plan_at: Math.floor(Date.now() / 1000) + 200, cards: [{ text: "Say hello" }] }, null, async (m) => {
    let v = await look();
    eq("the start signal", v.pill.text, "○ Starts in 3 min");
    v = await tap();
    eq("the first words", v.line.text, "Starts in 3 min “Hi Dana, thanks for making time.” Tap again when it begins");
    await shot("line");
    v = await tap();
    const now = await rpc("get", { id: m.id });
    eq("a second tap starts it", [now.phase, !!now.call_at, v.pill.text], ["live", true, "○ Notes only 1/1 Say hello"]);
  }, false);

  await ctx.close();
  await app.context().close();
  return failures;
}

module.exports = { hudPass };
