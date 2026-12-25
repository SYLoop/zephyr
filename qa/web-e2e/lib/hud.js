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
  tell({ numbers: false, live: false });
  await new Promise((ok) => setTimeout(ok, 20));
  tell({ ready: true });
  await new Promise((ok) => setTimeout(ok, 300));
  const got = JSON.stringify(sent.map((to) => JSON.parse(decodeURIComponent(to.split("?")[1]))));
  const want = JSON.stringify([{ open: "wrap", id: 7, numbers: false, live: false }, { ready: true }]);
  return got === want ? [] : [`what the page says to the core: ${got}, want ${want}`];
}

async function hudPass(browser, server, out) {
  const failures = await pageSpeaks();
  const app = await newPage(browser, server);
  // The other device: makes the meetings and reads them back. The server closes a socket that asks
  // more than 60 times a minute, so this one is a new one every 50.
  await app.evaluate(() => {
    let ws = null;
    let asked = 0;
    let next = 5000;
    const open = async () => {
      if (ws) ws.close();
      ws = new WebSocket("wss://" + location.host + "/api/ws");
      asked = 0;
      await new Promise((ok, no) => {
        ws.onopen = ok;
        ws.onerror = () => no(new Error("the test's socket did not open"));
      });
    };
    window.rpc = async (method, params) => {
      if (!ws || ws.readyState !== WebSocket.OPEN || asked >= 50) await open();
      asked++;
      return new Promise((ok, no) => {
        const id = next++;
        const on = (frame) => {
          const got = JSON.parse(frame.data);
          if (got.id !== id) return;
          ws.removeEventListener("message", on);
          clearTimeout(late);
          if (got.error) no(new Error(got.error.message));
          else ok(got.result);
        };
        const late = setTimeout(() => no(new Error("no answer to meeting_" + method)), 10000);
        ws.addEventListener("message", on);
        ws.send(JSON.stringify({ jsonrpc: "2.0", id, method: "zephyr.meeting_" + method, params }));
      });
    };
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
      const node = document.querySelector(".zh-" + id);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { text: node.innerText.replace(/\s+/g, " ").trim(), cls: node.className.replace(/zh-\w+ ?/, "").trim(), w: r.width, h: r.height, x: r.x, y: r.y };
    };
    const cue = document.querySelector(".zh-pill .cue");
    if (cue && document.fonts.status === "loaded" && document.fonts.check('600 20px "Pretendard Variable"') && cue.scrollWidth > cue.clientWidth + 1) window.clipped = cue.textContent;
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
  const long = async (key) => { await send(key, true); await page.clock.runFor(700); await send(key, false); await settle(); return look(); };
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
      window.zephyrHud = { types: true, tell: (message) => window.told.push(message) };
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
    await page.locator(".zh-pill").first().waitFor({ state: "visible", timeout: 10000 }).catch(() => failures.push(label + ": no pill"));
    // A page that never answers fails here, by name, not the whole job by its time limit.
    let bell;
    const late = new Promise((_, no) => { bell = setTimeout(() => no(new Error("it took over 90 s")), 90000); });
    try {
      const run = check(m);
      run.catch(() => null);
      await Promise.race([run, late]);
      const all = await look();
      for (const part of [all.pill, all.line, all.card]) if (part && HANGUL.test(part.text)) eq("no Korean", part.text, "English");
      eq("the pill's words are whole", await page.evaluate(() => window.clipped || null), null);
    } catch (e) {
      failures.push(`${label}: ${e.message.split("\n")[0]}`);
    } finally {
      clearTimeout(bell);
    }
    for (const e of errors) failures.push(`${label}: page error: ${e}`);
    // A page stuck in a loop does not close either: it goes with the browser.
    await Promise.race([page.close(), new Promise((ok) => setTimeout(ok, 5000))]);
    await rpc("delete", { id: m.id });
  }

  const DANA = [
    { text: "How is the new team going?", kw: "new team" }, { text: "I still owe you my portfolio link, I will send it to you today", kw: "portfolio link" },
    { text: "When does hiring open in January?", kw: "January" }, { text: "I'll send the link today. Thank you.", tag: "close" }];
  await on("chat", { kind: "chat", person: "Dana Kim · ex-teammate", purpose: "Ask for a referral", cards: DANA }, null, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "Notes New team 30 min");
    eq("nothing else is up", [v.line, v.card], [null, null]);
    eq("right below the menu bar, in the middle", [v.pill.y, v.pill.h, Math.round(v.pill.x + v.pill.w / 2)], [26, 32, 720]);
    eq("20 points", await page.locator(".zh-pill .cue").evaluate((n) => getComputedStyle(n).fontSize), "20px");
    await shot("pill");
    const screen = (detail) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("zephyr:screen", { detail: d })), detail);
    await screen({ bar: 37, notch: { left: 620, width: 200 }, menu: true });
    eq("below it with a notch too", [(await look()).pill.y, await page.locator(".zh-pill.half").count()], [39, 0]);
    // A full-screen call has no menu bar: at the very top, and with a notch in two halves around it.
    await screen({ bar: 37, notch: { left: 620, width: 200 }, menu: false });
    const halves = await page.locator(".zh-pill.half").evaluateAll((all) => all.map((n) => n.getBoundingClientRect()).map((r) => [r.left, r.right, r.top, r.bottom].map(Math.round)));
    eq("clear of the notch", [halves.length, halves[0][1] <= 620, halves[1][0] >= 820, halves.every((h) => h[2] >= 0 && h[3] <= 37)], [2, true, true, true]);
    await shot("notch");
    await screen({ bar: 24, notch: null, menu: false });
    eq("at the very top", (await look()).pill.y, 1);
    await shot("full");
    // What the app knows of the screen as the page opens counts from the first pill on.
    await page.addInitScript(() => (window.zephyrScreen = { bar: 31, notch: null, menu: true }));
    await page.reload();
    await page.locator(".zh-pill").waitFor({ state: "visible" });
    eq("in its place at once", (await look()).pill.y, 33);
    await screen({ bar: 24, notch: null, menu: true });
    v = await tap();
    eq("a tap", v.line.text, "1 of 5 New team How is the new team going?");
    eq("narrow", v.line.w <= 360 && v.line.h <= 130, true);
    await shot("line");
    v = await tap();
    eq("a tap again", v.line.text, "2 of 5 Portfolio link I still owe you my portfolio link, I will send it to you today");
    eq("the other device's card", (await rpc("get", { id: m.id })).cur, 1);
    v = await hold();
    eq("held", v.card.text, "1 New team 2 Portfolio link I still owe you my portfolio link, I will send it to you today 3 January 4 Ask for a referral 5 I'll send the link today. Thank you. ⌥⇧/ moves down · ⌥⇧G keeps this open");
    eq("only one shape", v.line, null);
    eq("the numbers work while it is up", v.told[v.told.length - 1].numbers, true);
    await shot("card");
    v = await release();
    eq("let go", [v.card, !!v.line, v.told[v.told.length - 1].numbers], [null, true, false]);
    v = await wait(21);
    eq("dim after 20 s", v.line.cls, "old");
    await shot("dim");
    v = await wait(90);
    eq("still there after a minute and 50 s", !!v.line, true);
    v = await wait(10);
    eq("folded after two minutes", v.line, null);
    v = await tap();
    eq("the same line comes back", v.line.text, /^2 of 5 Portfolio link/);
    v = await press("help");
    eq("lost the thread", v.line.text, "Say this “Let me think for a second.” Then: Portfolio link");
    v = await press("help");
    eq("ask again", v.line.text, "Say this “Could you say that last part again?” Then: Portfolio link");
    v = await press("help");
    eq("and how to end", v.line.text, "To end I'll send the link today. Thank you.");
    v = await press("mark");
    eq("marked", v.pill.text, "Notes Marked 28 min");
    eq("a mark is a note without words", (await rpc("get", { id: m.id })).notes.map((n) => [n.text, n.card]), [["", 1]]);
    // The clock alone speaks, in the pill, for 20 seconds.
    v = await wait(23 * 60);
    eq("late", v.pill.text, "Notes 5 min left · ask for a referral");
    eq("it stands out", v.pill.cls, "say");
    await shot("late");
    v = await wait(22);
    eq("and is quiet again", v.pill.text, /^Notes Portfolio link \d min$/);
    v = await tap();
    eq("the next tap opens what must be asked", v.line.text, "Your goal Ask for a referral");
    v = await press("help");
    eq("near the end, the ending first", v.line.text, /^To end/);
    v = await press("hide");
    eq("hidden", [v.pill, v.line], [null, null]);
    v = await press("hide");
    await rpc("set", { id: m.id, cur: 2 });
    v = await wait(11);
    eq("the card picked on the phone", v.pill.text, /^Notes January/);
    // In the list kept open.
    v = await press("pin");
    eq("kept open", [v.card.cls, /⌥⇧G closes$/.test(v.card.text)], ["kept", true]);
    v = await wait(150);
    eq("it does not fold", !!v.card, true);
    v = await press("pin");
    eq("closed", v.card, null);
    await rpc("end", { id: m.id });
    v = await wait(11);
    eq("over", v.pill, null);
    eq("the wrap-up opens in the ordinary window", v.told.some((t) => t.open === "wrap" && t.id === m.id), true);
  });

  // How long the owner has talked: the app listens, the page only says so.
  const voice = (detail) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("zephyr:voice", { detail: d })), detail);
  await on("mic", { kind: "interview", play: "practice", minutes: 45, cards: [{ text: "Two teams / I split it", name: "Disagreement with" }] }, { mic: true, assist: true }, async (m) => {
    let v = await look();
    eq("the app is asked to listen", v.told[v.told.length - 1].mic, true);
    eq("no label before it does", /Mic/.test(v.pill.text), false);
    await voice({ on: false, why: "speakers" });
    eq("why not", (await look()).pill.text, /^Practice · AI on Mic off · it needs earphones/);
    await voice({ on: true });
    await wait(21);
    eq("the label while it listens", (await look()).pill.text, "Practice · AI on · Mic on Disagreement with 45 min");
    await shot("on");
    await voice({ long: true });
    v = await look();
    eq("two minutes", v.pill.text, "Practice · AI on · Mic on You've talked 2 min · ask one back");
    await shot("long");
    v = await wait(21);
    eq("for 20 seconds", /talked/.test(v.pill.text), false);
    await rpc("set", { id: m.id, mic: false });
    v = await wait(11);
    eq("switched off elsewhere", v.told[v.told.length - 1].mic, false);
    await voice({ on: false });
    eq("and the label goes", /Mic/.test((await look()).pill.text), false);
  });
  await on("mic-off", { kind: "chat", cards: DANA }, null, async () => {
    eq("off unless it is turned on", (await look()).told.some((t) => t.mic), false);
  });

  // Opened while the call already runs, with no place of its own yet: at the line on now.
  const late = await rpc("save", { title: "late", kind: "chat", person: "Lee", minutes: 30, cards: DANA });
  await rpc("start", { id: late.id });
  await rpc("set", { id: late.id, cur: 2 });
  name = "late";
  page = await ctx.newPage();
  await page.goto(server.origin + "/hud.html");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator(".zh-pill .cue").waitFor();
  eq("the line on now", await page.locator(".zh-pill .cue").innerText(), "January");
  await page.close();
  await rpc("delete", { id: late.id });
  const code = await rpc("save", { title: "late", kind: "coding", play: "practice", problem_id: "pair", minutes: 45 });
  await rpc("start", { id: code.id });
  await rpc("set", { id: code.id, stage: "Test" });
  page = await ctx.newPage();
  await page.goto(server.origin + "/hud.html");
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator(".zh-pill .cue").waitFor();
  eq("the stage on now", await page.locator(".zh-pill .cue").innerText(), "Testing");
  await page.close();
  await rpc("delete", { id: code.id });
  // Started a moment ago, before the page looked again: the first tap finds it and shows its line.
  page = await ctx.newPage();
  await page.goto(server.origin + "/hud.html");
  await page.waitForTimeout(500);
  const quick = await rpc("save", { title: "quick", kind: "chat", person: "Lee", cards: [{ text: "Say hello" }] });
  await rpc("start", { id: quick.id });
  await page.evaluate(() => { for (const down of [true, false]) window.dispatchEvent(new CustomEvent("zephyr:key", { detail: { key: "space", down } })); });
  await page.locator(".zh-line .big").waitFor({ timeout: 3000 }).catch(() => failures.push("quick: the first tap showed no line"));
  await page.close();
  await rpc("delete", { id: quick.id });

  const IV = [
    { text: "Double charges at checkout / Rolled back in 20 min, then found the bug / 3 days, 0 repeats", name: "Payment outage", fits: "failure, pressure" },
    { text: "Two teams, one day / I split it in two, after asking both leads / Both shipped", name: "Release split", fits: "conflict, planning" },
    { text: "New hires took 10 days / One setup script / 10 days to 4", name: "Onboarding", fits: "improving things" },
    { text: "Why us? Payments at scale", tag: "they_ask" }, { text: "What are the first 90 days like?", kw: "first 90 days", tag: "my_q" }];
  await on("interview", { kind: "interview", play: "practice", person: "Northwind", minutes: 45, cards: IV }, null, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "Practice Payment outage 45 min");
    v = await tap();
    eq("the first part", v.line.text, "Payment outage · 1 of 3 Double charges at checkout");
    // The question, typed over the HUD: Option+Shift+M held.
    await send("mark", true);
    await page.clock.runFor(400);
    v = await look();
    eq("the app is asked for the keyboard", v.told[v.told.length - 1].type, true);
    await page.locator(".zh-field").fill("a failure / what I'd change");
    await shot("type");
    await page.locator(".zh-field").press("Enter");
    await send("mark", false);
    await settle();
    v = await look();
    eq("the question stays over the answer", [v.line.text, v.told[v.told.length - 1].type], ["They asked: a failure + what I'd change Double charges at checkout", false]);
    eq("it is kept, and no mark is", (await rpc("get", { id: m.id })).notes.map((n) => n.text), ["a failure / what I'd change"]);
    v = await tap();
    eq("the next part", v.line.text, "They asked: a failure + what I'd change Rolled back in 20 min then found the bug");
    await tap();
    v = await tap();
    eq("the second half of the question", v.line.text, "They also asked What I'd change Say this part, then stop");
    v = await tap();
    eq("done with it: the next story waits", [v.line, v.pill.text], [null, "Practice Release split 45 min"]);
    v = await hold();
    eq("every story and what it is good for", v.card.text, "1 Payment outage failure, pressure 2 Release split conflict, planning 3 Onboarding improving things 4 Why us? 5 First 90 days Press its number · ⌥⇧G keeps this open");
    await shot("list");
    v = await press("3");
    eq("its number opens it", v.card.text, /3 Onboarding New hires took 10 days One setup script 10 days to 4 .*Let go: back to your line$/);
    eq("numbers stand out", await page.locator(".zh-card .sub b").allInnerTexts(), ["10", "10", "4"]);
    v = await release();
    eq("letting go starts it", v.line.text, "Onboarding · 1 of 3 New hires took 10 days");
    eq("the phone follows", (await rpc("get", { id: m.id })).cur, 2);
    v = await hold();
    v = await press("help");
    eq("without a number: one down", /^.*4 Why us\?/.test(v.card.text) && (await page.locator(".zh-card li.on").innerText()).includes("Why us?"), true);
    v = await release();
    eq("the short answer", v.line.text, "If they ask Payments at scale");
    await wait(125);
    // Words typed on the phone before an answer: the story they fit is on.
    await rpc("note", { id: m.id, text: "conflict with a team" });
    await rpc("set", { id: m.id, cur: 1 });
    v = await wait(11);
    v = await tap();
    eq("the question from the phone", v.line.text, "They asked: conflict with a team Two teams, one day");
    v = await wait(92);
    eq("90 seconds into an answer", v.pill.text, "Practice 90 s on this 41 min");
    await shot("90s");
    v = await wait(36 * 60);
    eq("what to ask near the end", v.pill.text, /^Practice (5 min left · ask First 90 days|Release split \d+ min)$/);
    v = await press("help");
    eq("words, and no hint while they are off", v.line.text, /^Say this/);
    for (let i = 0; i < 3; i++) v = await press("help");
    eq("still none", v.line.text, /^Say this/);
  });

  // Started with no story written: the question still shows, from the window and from the HUD.
  await on("interview-bare", { kind: "interview", play: "practice", minutes: 45 }, null, async (m) => {
    let v = await tap();
    eq("nothing yet", v.pill.text, "Practice No lines · write some in Zephyr 45 min");
    const beside = await newPage(browser, server);
    await beside.goto(server.origin + "/#meeting/" + m.id);
    await beside.reload();
    await beside.locator('#meeting [data-k="asked"]').fill("a hard bug / how you found it");
    await beside.locator('#meeting [data-k="asked-go"]').click();
    await beside.locator("#zw-toast span").waitFor();
    await beside.context().close();
    await wait(11);
    v = await wait(11);
    eq("in the pill", v.pill.text, /^Practice A hard bug 4\d min$/);
    v = await tap();
    eq("on the line", v.line && v.line.text, "They asked A hard bug how you found it");
    await shot("line");
    v = await press("help");
    eq("under the words to say", v.line.text, "Say this “Let me think for a second.” They asked: a hard bug + how you found it");
    v = await hold();
    eq("held", v.card.text, "They asked A hard bug How you found it");
    await release();
    await tap();
    v = await tap();
    eq("done with it", [v.line, /hard bug/.test(v.pill.text)], [null, false]);
    await send("mark", true);
    await page.clock.runFor(400);
    await page.locator(".zh-field").fill("teamwork");
    await page.locator(".zh-field").press("Enter");
    await send("mark", false);
    await settle();
    v = await look();
    eq("typed over the HUD", v.line && v.line.text, "They asked Teamwork");
  });

  // A real one: what nobody approved never shows, on any key.
  await on("interview-real", { kind: "interview", play: "real", minutes: 45, cards: IV }, null, async (m) => {
    let v = await look();
    eq("pill", v.pill.text, "Notes Payment outage 45 min");
    v = await tap();
    eq("the story, and no count of its parts", v.line.text, "Payment outage Double charges at checkout");
    await rpc("note", { id: m.id, text: "a failure" });
    await wait(11);
    v = await tap();
    eq("no question over it", v.line.text, "Payment outage Rolled back in 20 min then found the bug");
    v = await long("mark");
    eq("nothing to type into", await page.locator(".zh-field").count(), 0);
    for (let i = 0; i < 5; i++) v = await press("help");
    eq("words to buy time and no hint", v.line.text, /^Say this/);
    v = await wait(20 * 60 - 40);
    eq("no break reminder", /break/.test(v.pill.text), false);
    v = await hold();
    eq("nothing greyed", await page.locator(".zh-card li.seen").count(), 0);
  });
  for (const [aid, want] of [["place", /^Payment outage · 1 of 3 Double/], ["question", /^They asked: a failure Double/], ["breaks", /^Payment outage Double/]]) {
    await on("interview-" + aid, { kind: "interview", play: "real", minutes: 45, cards: IV }, { aids: [aid] }, async (m) => {
      eq("pill", (await look()).pill.text, "Approved aids Payment outage 45 min");
      await tap();
      await rpc("note", { id: m.id, text: "a failure" });
      let v = await wait(11);
      eq("this aid and no other", v.line.text, want);
      v = await wait(20 * 60 - 5);
      eq("a break", /20 min in · break\?/.test(v.pill.text), aid === "breaks");
      if (aid === "breaks") await shot("break");
    });
  }

  await on("interview-hints", { kind: "interview", play: "practice", cards: [{ text: IV[1].text, name: "Release split", kw: "I split it in two" }, { text: "Give me a moment to pick a good example.", tag: "if_blank" }] }, { assist: true }, async () => {
    let v = await press("help");
    eq("my own words first", v.line.text, "Say this Give me a moment to pick a good example. Then: Two teams, one day");
    v = await press("help");
    eq("then a nudge", v.line.text, "Hint 1 of 3 Start with the result, in one sentence");
    eq("the label stays", v.pill.text, /^Practice · AI on/);
    await press("help");
    v = await press("help");
    eq("then the answer", v.line.text, /^Hint 3 of 3 Example answer/);
    v = await tap();
    eq("and back to the line", v.line.text, "Release split · 1 of 3 Two teams, one day");
  });

  await on("code-practice", { kind: "coding", play: "practice", problem_id: "pair", minutes: 45 }, { assist: true }, async (m) => {
    let v = await tap();
    eq("reading", v.line.text, "Reading · tip Say it back in one sentence, out loud");
    eq("beside the code", v.line.x + v.line.w, 1424);
    v = await hold();
    eq("requirements", v.card.text, /^Requirements 0 of 5 1 Take a list/);
    v = await press("1");
    eq("its number checks it off", [/^Requirements 1 of 5 ✓/.test(v.card.text), (await rpc("get", { id: m.id })).reqs_done], [true, [0]]);
    await release();
    await tap();
    v = await tap();
    eq("a sentence at a time", v.line.text, /^Read it aloud · 2 of \d/);
    eq("the usual key never opens a hint", (await rpc("get", { id: m.id })).rungs, 0);
    const want = [["line", /^Hint 1 of 5 /], ["card", /^Hint 2 of 5 Two ways Hash map One pass, O\(n\).*Two pointers/],
      ["line", /^Hint 3 of 5 · step 1 of \d Make an empty map called seen “I'm trying … because …”$/], ["card", /^Hint 4 of 5 Fill the blanks .*if \? in seen.*Hold ⌥⇧\/ to see the answer$/], ["card", /^Hint 4 of 5 /]];
    for (const [i, [shape, text]] of want.entries()) {
      v = await press("help");
      eq("press " + (i + 1), v[shape] && v[shape].text, text);
      if (shape === "card") eq("off the code's left", v.card.x > 900, true);
      await shot("rung-" + (i + 1));
    }
    eq("the answer is not opened by a tap", (await rpc("get", { id: m.id })).rungs, 4);
    v = await long("help");
    eq("held, it is", v.card.text, /^Hint 5 of 5 Answer .*if goal - x in seen/);
    await shot("answer");
    v = await tap();
    eq("the step is where it was", [v.line.text, v.pill.text], [/./.test(v.line.text) && v.line.text, "Practice · AI on Step 1 of " + v.pill.text.match(/of (\d)/)[1] + " 45 min"]);
    await tap();
    v = await tap();
    eq("step by step", v.line.text, /step 3 of \d If goal − x is in seen return both places/);
    v = await hold();
    eq("all the steps, and what is still open", v.card.text, /^Hint 3 of 5 All the steps 1 Make an empty map called seen .* 3 If goal − x .*Not checked yet ○ .* ○ .* and 2 more$/);
    await shot("steps");
    await release();
    v = await wait(12 * 60 + 5);
    eq("too long on one step", v.pill.text, /12 min on this( · ⌥⇧\/ helps)? \d+ min$/);
    // Started again, with the steps slower than the first look at the meeting.
    await page.evaluate(() => sessionStorage.setItem("late", "1"));
    await page.reload();
    for (let i = 0; i < 200 && !(await page.evaluate(() => !!window.late)); i++) await page.waitForTimeout(25);
    await page.clock.runFor(1500);
    await page.evaluate(() => { sessionStorage.clear(); window.late(); });
    await settle();
    v = await tap();
    eq("a restart keeps the place", v.line.text, /step 3 of \d If goal − x is in seen return both places/);
  });

  for (const problem_id of ["brackets", "window", "rooms"]) {
    await on("code-" + problem_id, { kind: "coding", play: "practice", problem_id }, { assist: true }, async () => {
      for (let i = 1; i <= 5; i++) {
        const v = i < 5 ? await press("help") : await long("help");
        const cut = await page.evaluate(() => [...document.querySelectorAll(".zh-card pre, .zh-card, .zh-line")].some((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().bottom > innerHeight));
        eq("hint " + i + " is whole", cut, false);
        if (v.line) eq("hint " + i + " is a glance", v.line.h <= 150, true);
      }
      await shot("answer");
    });
  }

  // The requirements one at a time, by keys alone; then the checks before handing in.
  const REQS = ["Take a list", "Return a count", "The list may be empty"];
  await on("code-check", { kind: "coding", play: "practice", reqs_custom: REQS, cards: [{ text: "Write the loop first" }, { text: "Two equal numbers", tag: "check" }] }, null, async (m) => {
    let v = await press("pin");
    eq("the first one", v.line.text, "Did you do this? 1 of 3 Take a list ⌥⇧Space: yes · ⌥⇧/: not yet");
    await shot("one");
    v = await tap();
    eq("yes, next", v.line.text, /^Did you do this\? 2 of 3 Return a count/);
    v = await press("help");
    eq("not yet, next", v.line.text, /^Did you do this\? 3 of 3 The list may be empty/);
    v = await tap();
    eq("what is left", [v.line, v.pill.text], [null, "Practice Not yet: Return a count 30 min"]);
    eq("kept", (await rpc("get", { id: m.id })).reqs_done, [0, 2]);
    v = await press("pin");
    eq("only the open one comes again", v.line.text, /^Did you do this\? 2 of 3/);
    v = await wait(150);
    eq("it waits for me", !!v.line, true);
    v = await press("pin");
    eq("closed", v.line, null);
    for (let i = 0; i < 8; i++) v = await tap();
    eq("testing", v.pill.text, /^Practice Testing/);
    v = await hold();
    eq("before handing in", v.card.text, /^Before you hand in 1 Two equal numbers Its number checks it off Not checked yet ○ Return a count$/);
    await shot("last");
    await release();
    await press("pin");
    v = await tap();
    eq("then my own check", v.line.text, /^Did you do this\? 4 of 4 Two equal numbers/);
    v = await tap();
    eq("all of them", v.pill.text, /^Practice All checked/);
    v = await press("help");
    eq("hints are off", v.pill.text, /^Practice Hints are off/);
  });

  // A real test, each aid by itself: what is not ticked never shows, on any key.
  const REAL = { kind: "coding", play: "real", reqs_custom: ["REQ a list", "REQ [1, 1], 1 -> 2"], cards: [{ text: "STEP the loop" }, { text: "SAY my words", tag: "say" }, { text: "LAST prints", tag: "check" }] };
  const every = async () => {
    const seen = [];
    const add = (v) => seen.push([v.pill, v.line, v.card].filter(Boolean).map((x) => x.text).join(" | "));
    add(await look());
    for (let i = 0; i < 9; i++) { add(await tap()); add(await hold()); await press("1"); add(await look()); add(await release()); }
    for (const key of ["help", "pin", "help", "mark", "pin"]) add(await press(key));
    add(await long("help"));
    add(await wait(20 * 60 - 5));
    return seen.join("\n");
  };
  await on("code-real", REAL, null, async () => {
    const all = await every();
    eq("the time and nothing else", all.split("\n").every((t) => /^\d+ min$/.test(t)), true);
    eq("its keys are not taken", (await look()).told.some((t) => t.live), false);
    await shot("pill");
  });
  // Advice of the app's own belongs to "where I was": before the start and near the end too.
  const ADVICE = /Say it back|test it|First move|by hand|Pick one/;
  for (const aids of [["breaks", "reqs"], ["place"]]) {
    const has = aids.includes("place");
    await on("code-real-before-" + aids[0], Object.assign({}, REAL, { minutes: 45, plan_at: Math.floor(Date.now() / 1000) + 600 }), { aids }, async () => {
      let v = await tap();
      eq("before the start", ADVICE.test(v.line.text), has);
      if (!has) eq("what will show", v.line.text, "Starts in 10 min Will show: the time left breaks, requirements Tap when it starts");
      v = await tap();
      eq("it started", v.pill.text, /^Approved aids/);
      v = await wait(35 * 60 + 5);
      eq("ten minutes left", v.pill.text, has ? "Approved aids 10 min left · test it" : "Approved aids 10 min left");
    }, false);
  }
  // An aid with nothing written for it is named, not another.
  for (const [aids, want] of [[["breaks"], "Only breaks are on"], [["steps"], "Nothing written: my steps"], [["breaks", "reqs", "checks"], "Breaks on · empty: requirements +1"]]) {
    await on("code-real-empty-" + aids.join("-"), { kind: "coding", play: "real", minutes: 45 }, { aids }, async () => {
      const v = await tap();
      eq("what is on", v.pill.text, "Approved aids " + want + " 45 min");
    });
  }
  const MARKS = { place: /Say it back|Pick one|Testing|by hand/, steps: /STEP|SAY/, reqs: /Requirements|Did you do this\?.*REQ/, reading: /Read it aloud|\[1, 1\] → 2/, checks: /LAST/, breaks: /break\?/ };
  for (const aid of Object.keys(MARKS)) {
    await on("code-real-" + aid, REAL, { aids: [aid] }, async () => {
      const all = await every();
      for (const [other, mark] of Object.entries(MARKS)) eq(`${other} with only ${aid} approved`, mark.test(all), other === aid);
      eq("no hint", /hint/i.test(all), false);
      eq("the label", (await look()).pill.text, /^Approved aids/);
      const v = await tap();
      eq("a tap always answers", !!(v.line || v.card || /Only breaks are on|Nothing written|empty:/.test(v.pill.text)), true);
      await shot("after");
    });
  }

  const later = Math.floor(Date.now() / 1000) + 600;
  // An earlier talk with the same person left a promise on each side.
  const old = await rpc("save", { title: "Earlier", kind: "chat", person: "Dana Kim", cards: [{ text: "Send the portfolio link", todo: true }] });
  await rpc("start", { id: old.id });
  await rpc("end", { id: old.id });
  await rpc("wrap", { id: old.id, theirs: "introduce me to Priya", done: true });
  await on("before-chat", { kind: "chat", person: "Dana Kim · ex-teammate", purpose: "Ask for a referral", plan_at: later, cards: [{ text: "Say hello" }] }, null, async (m) => {
    let v = await look();
    eq("the start signal", v.pill.text, "Starts in 10 min");
    v = await hold();
    eq("who and what was promised", v.card.text, "Dana Kim · ex-teammate · starts in 10 min Ask for a referral Your goal Send the portfolio link You promised introduce me to Priya They promised");
    await shot("card");
    await release();
    for (const want of ["Your goal Ask for a referral", "You promised Send the portfolio link", "They promised introduce me to Priya", "Say this first “Hi Dana” thanks for making time Tap when it starts"]) {
      v = await tap();
      eq("before it", v.line.text, want);
    }
    await shot("line");
    eq("nothing started yet", (await rpc("get", { id: m.id })).phase, "prep");
    v = await tap();
    const got = await rpc("get", { id: m.id });
    eq("then the clock", [got.phase, !!got.call_at, v.pill.text], ["live", true, "Notes Say hello 30 min"]);
  }, false);
  await on("before-late", { kind: "chat", person: "Lee", purpose: "catch up", plan_at: Math.floor(Date.now() / 1000) + 5, cards: [{ text: "Say hello" }] }, null, async () => {
    const v = await tap();
    eq("when it is time, the words to say come first", v.line.text, "Say this first “Hi Lee” thanks for making time Tap when it starts");
  }, false);
  await rpc("delete", { id: old.id });
  await on("before-interview", { kind: "interview", play: "real", plan_at: later, cards: IV }, null, async () => {
    let v = await tap();
    eq("the stories by name", v.line.text, "Your stories Payment outage · Release split · Onboarding");
    v = await tap();
    eq("and the plan for a blank mind", v.line.text, "If you go blank “Let me think for a second.” Tap when it starts");
  }, false);

  await on("code-read", { kind: "coding", play: "practice", problem_id: "pair", minutes: 45, cards: [{ text: "First I check the types, because …", tag: "say" }] }, null, async (m) => {
    let v = null;
    for (let i = 0; i < 9 && !(v && /Example/.test(v.pill.text)); i++) v = await tap();
    eq("the example", v.line.text, "Example · tip One example by hand before any code");
    v = await hold();
    eq("held in sight", v.card.text, "Example [2, 7, 11], goal 9 → [0, 1]");
    await release();
    v = await tap();
    eq("three minutes to choose", [v.pill.text, v.line.text], ["Practice Plan 45 min", "Plan · tip Pick one way in 3 minutes, then type"]);
    v = await wait(3 * 60 + 5);
    eq("and up", v.pill.text, /^Practice 3 min up · pick one/);
    await tap();
    v = await tap();
    eq("my own sentence under the code", v.line.text, "Code · tip Smallest version First I check the types, because …");
    v = await tap();
    eq("testing", v.line.text, "Testing · tip Run the sample then one edge case");
    // Told again by the next read, if the socket was away just then.
    for (let i = 0; i < 3; i++) await wait(11);
    const got = await rpc("get", { id: m.id });
    eq("the stages gone through", got.stages.map((s) => s.stage), ["Read", "Example", "Plan", "Code", "Test"]);
    // The app's menu ends the call.
    v = await press("end");
    eq("ended from the menu", [(await rpc("get", { id: m.id })).phase, v.pill], ["wrap", null]);
  });

  // ---- hints from a model: a stand-in answers (crates/zephyr/tests/web.rs, model_says) ----

  fs.writeFileSync(path.join(server.dir, "want-hints"), "");
  for (let i = 0; i < 100 && !fs.existsSync(path.join(server.dir, "hints")); i++) await new Promise((ok) => setTimeout(ok, 100));
  await on("ai-interview", { kind: "interview", play: "practice", cards: [{ text: "Two teams wanted one day / I split the release in two", kw: "one day" }] }, { assist: true }, async () => {
    await press("help");
    const v = await press("help");
    eq("from the card, and it says who made it", v.line.text, "AI hint 1 of 3 Two teams → split the release");
    await shot("hint");
  });
  await on("ai-code", { kind: "coding", play: "practice", reqs_custom: ["Count the ones"] }, { assist: true }, async (m) => {
    let v = await press("help");
    eq("a nudge for my own problem", v.line.text, "AI hint 1 of 5 Count a short list by hand");
    v = await press("help");
    eq("two methods", v.card.text, /^AI hint 2 of 5 Two ways One pass O\(n\).*any order Sort first/);
    v = await press("help");
    eq("its steps", v.line.text, "AI hint 3 of 5 · step 1 of 2 Start a count at 0 “I'm trying … because …”");
    v = await press("help");
    eq("how the step is written, before anything deeper", v.line.text, "AI · how to write it for i, x in enumerate(nums): Start a count at 0");
    await shot("syntax");
    v = await tap();
    eq("back to the step", v.line.text, /step 1 of 2 Start a count at 0/);
    v = await press("help");
    eq("then the skeleton", v.card.text, /^AI hint 4 of 5 Fill the blanks .*n \+= \?/);
    // An error pasted in the Zephyr window comes up here.
    const beside = await newPage(browser, server);
    await beside.goto(server.origin + "/#meeting/" + m.id);
    await beside.reload();
    await beside.locator('#meeting [data-k="error"]').fill("IndexError: list index out of range");
    await beside.locator('#meeting [data-k="error-go"]').click();
    await beside.getByText("the loop goes one too far").first().waitFor({ timeout: 5000 }).catch(() => failures.push(name + ": the window did not show the error's words"));
    eq("no page error beside", beside.errors, []);
    if (out) await beside.screenshot({ path: path.join(out, "hud-ai-code-window.png") });
    await beside.context().close();
    v = await wait(11);
    eq("the error in plain words", v.line && v.line.text, "AI · your error IndexError: the loop goes one too far");
    await shot("error");
  });
  await on("ai-never-real", { kind: "interview", play: "real", cards: [{ text: "Two teams / I split the release" }] }, null, async () => {
    let v = null;
    for (let i = 0; i < 4; i++) v = await press("help");
    eq("words to buy time and no more", v.line.text, /^Say this/);
  });

  // ---- after: the ordinary window ----

  name = "after";
  const past = await newPage(browser, server);
  const openPast = async (id) => {
    await past.goto(server.origin + "/#meeting/" + id);
    await past.reload();
    await past.locator('#meeting [data-k="later"]').waitFor();
  };
  const key = (k) => past.locator(`#meeting [data-k="${k}"]`);
  const chat = await rpc("save", { title: "After", kind: "chat", person: "Dana Kim", cards: DANA });
  await rpc("start", { id: chat.id });
  await rpc("note", { id: chat.id, text: "", card: 1 });
  await rpc("end", { id: chat.id });
  await openPast(chat.id);
  eq("the question", await past.locator("#meeting h1").innerText(), "What did you promise Dana Kim?");
  eq("what was marked", await past.locator("#meeting .sub").first().innerText(), "You marked “portfolio link”, 0 min in.");
  await key("promise-1").fill("Send Dana my resume");
  await key("due1-Tomorrow").click();
  await key("theirs").fill("introduce me to Priya");
  await past.waitForTimeout(1200);
  let got = await rpc("get", { id: chat.id });
  eq("kept", [got.wrap.actions.map((a) => [a.text, a.due]), got.wrap.theirs], [[["Send Dana my resume", "Tomorrow"]], "introduce me to Priya"]);
  await key("next").click();
  eq("the thank-you, said to them", await key("body").inputValue(), "Hi Dana,\n\nThank you for talking with me today. Thank you also for offering to introduce me to Priya. I will send you my resume tomorrow.\n\nBest,\n");
  await key("send").click();
  eq("no address, nothing sent", await past.locator("#zw-toast").innerText(), "Type their email address first.");
  if (out) await past.screenshot({ path: path.join(out, "hud-after-chat.png") });
  await key("later").click();
  await key("finish-" + chat.id).waitFor();
  const talk = await rpc("save", { title: "After", kind: "interview", play: "practice", cards: IV });
  await rpc("start", { id: talk.id });
  await rpc("note", { id: talk.id, text: "", card: 1 });
  await rpc("end", { id: talk.id });
  await openPast(talk.id);
  eq("the story marked, and no other", await past.locator('[data-k^="again-"]').allInnerTexts(), ["Release split"]);
  await key("again-0").click();
  await key("save").click();
  await key("open-" + talk.id).waitFor();
  got = await rpc("get", { id: talk.id });
  eq("one to practice again", [got.wrap.actions.map((a) => a.text), got.wrap.done], [["Practice the Release split story again"], true]);
  eq("no page error", past.errors, []);
  await past.context().close();
  for (const m of [chat, talk]) await rpc("delete", { id: m.id });

  await ctx.close();
  await app.context().close();
  return failures;
}

module.exports = { hudPass };
