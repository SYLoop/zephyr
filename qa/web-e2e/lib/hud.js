// The desktop HUD's page (/hud.html) against the real server: the three shapes, the keys as the
// HUD's core sends them, the clock's notices, and that nothing switched off ever shows. A stand-in for the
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

// The desktop app's window stays connected while another window covers it, and connects again there
// when the connection drops; in a browser the hidden page lets go, so that replies come as a push.
async function covered(browser, server) {
  const failures = [];
  for (const mac of [true, false]) {
    const page = await newPage(browser, server);
    await page.addInitScript((inApp) => {
      if (inApp) window.zephyrHud = { tell() {} };
      window.sockets = [];
      window.WebSocket = new Proxy(window.WebSocket, { construct(Of, args) { const ws = new Of(...args); window.sockets.push(ws); return ws; } });
      Object.defineProperty(document, "hidden", { get: () => !!window.isCovered });
    }, mac);
    await page.reload();
    const open = (n, timeout = 6000) => page.waitForFunction((want) => window.sockets.filter((ws) => ws.readyState === 1).length === want, n, { timeout }).then(() => true, () => false);
    const cover = (on) => page.evaluate((is) => { window.isCovered = is; document.dispatchEvent(new Event("visibilitychange")); }, on);
    const expect = (ok, what) => { if (!ok) failures.push(`covered, ${mac ? "the desktop app" : "a browser"}: ${what}`); };
    expect(await open(1), "not connected at first");
    await cover(true);
    await page.waitForTimeout(300);
    expect(await open(mac ? 1 : 0), mac ? "it let go of the connection" : "it kept the connection");
    if (mac) {
      await page.evaluate(() => window.sockets[window.sockets.length - 1].close());
      expect(await open(0), "the test did not cut the connection");
      expect(await open(1), "it did not connect again while covered");
    }
    await cover(false);
    expect(await open(1), "not connected once it is seen");
    expect(await page.locator("#offline").isHidden(), "it says that it is not connected");
    await page.context().close();
  }
  return failures;
}

async function hudPass(browser, server, out) {
  const failures = (await pageSpeaks()).concat(await covered(browser, server));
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
    // An interview's own shapes (interview.js): the band's words are drawn, so they are read one by one.
    const part = (sel) => { const n = document.querySelector(sel); return n && n.innerText.replace(/\s+/g, " ").trim(); };
    const band = document.querySelector(".zi-band") && [...document.querySelectorAll(".zi-band text")].map((n) => n.textContent).join(" ");
    const notice = !!document.querySelector(".zi-band .plate.say"); // the band is the notice
    const now = document.querySelector(".zi-band .step.now");
    return { pill: seen("pill"), line: seen("line"), card: seen("card"), told: window.told, band: notice ? null : band, chip: notice ? band : part(".zi-chip"), on: now && now.textContent, now: part(".zi-card"), rest: part(".zi-rest") };
  });
  const send = (key, down) => page.evaluate((detail) => window.dispatchEvent(new CustomEvent("zephyr:key", { detail })), { key, down });
  // Every request the page made is answered, and what the answers led to is too.
  let fast = false; // many keys in a row: one quiet look is enough
  const settle = async () => {
    for (let quiet = 0, i = 0; quiet < (fast ? 1 : 3); i++) {
      if (i > 800) throw new Error("a request was never answered");
      await page.waitForTimeout(fast ? 5 : 25);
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
  async function on(label, save, set, check, start = true, shows = true) {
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
    if (shows) await page.locator(".zh-pill, .zi-band").first().waitFor({ state: "visible", timeout: 10000 }).catch(() => failures.push(label + ": no pill"));
    else await page.waitForTimeout(1500);
    // A page that never answers fails here, by name, not the whole job by its time limit.
    let bell;
    const late = new Promise((_, no) => { bell = setTimeout(() => no(new Error("it took over 90 s")), 90000); });
    try {
      const run = check(m);
      run.catch(() => null);
      await Promise.race([run, late]);
      const all = await look();
      for (const part of [all.pill, all.line, all.card]) if (part && HANGUL.test(part.text)) eq("no Korean", part.text, "English");
      for (const text of [all.band, all.chip, all.now, all.rest]) if (HANGUL.test(text || "")) eq("no Korean", text, "English");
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

  // Hidden in one call, the next is in sight; so is the first one after a start of the app, whatever
  // was pressed before it. The app is told, so that its window can say so.
  await on("hidden", { kind: "interview", play: "practice", minutes: 45, cards: [{ text: "a / b / c", name: "Payment outage" }] }, null, async (m) => {
    const last = (v) => v.told.filter((t) => t.hidden !== undefined).pop().hidden;
    let v = await press("hide");
    eq("hidden, and the app knows", [v.band, last(v)], ["45 min left", true]);
    v = await wait(60);
    eq("it stays hidden in its own call", [v.band, last(v)], ["44 min left", true]);
    await rpc("end", { id: m.id });
    v = await wait(11);
    eq("over", v.band, null);
    const begin = async (what) => {
      const n = await rpc("save", { title: "next", kind: "interview", play: "practice", minutes: 45, cards: [{ text: "a / b / c", name: "Payment outage" }] });
      await rpc("start", { id: n.id });
      v = await wait(11);
      eq(what, [/Situation/.test(v.band || ""), last(v)], [true, false]);
      await rpc("end", { id: n.id });
      await rpc("delete", { id: n.id });
    };
    await begin("the next one is in sight");
    await page.reload();
    await page.waitForTimeout(500);
    await settle();
    await press("hide");
    await begin("the first after a start too");
  });

  // How long the owner has talked: the app listens, the page only says so.
  const voice = (detail) => page.evaluate((d) => window.dispatchEvent(new CustomEvent("zephyr:voice", { detail: d })), detail);
  await on("mic", { kind: "interview", play: "practice", minutes: 45, cards: [{ text: "Two teams / I split it", name: "Disagreement with" }] }, { mic: true, aids: ["left", "order", "cards", "hints"] }, async (m) => {
    let v = await look();
    eq("the app is asked to listen", v.told[v.told.length - 1].mic, true);
    eq("no label before it does", /Mic/.test(v.band), false);
    await voice({ on: false, why: "speakers" });
    eq("why not", (await look()).chip, "Mic off · it needs earphones");
    await voice({ on: true });
    await wait(21);
    eq("the label while it listens", (await look()).band, /^Practice · AI on · Mic on 45 min left/);
    await shot("on");
    await voice({ long: true });
    v = await look();
    eq("two minutes", v.chip, "You've talked 2 min · ask one back");
    await shot("long");
    v = await wait(21);
    eq("for 20 seconds", v.chip, null);
    await rpc("set", { id: m.id, mic: false });
    v = await wait(11);
    eq("switched off elsewhere", v.told[v.told.length - 1].mic, false);
    await voice({ on: false });
    eq("and the label goes", /Mic/.test((await look()).band), false);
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

  // An interview (interview.js). Every card here is made up.
  const START = "Situation Task Action Result Takeaway";
  const step = (keys, ...lines) => ({ lines, keys });
  const IV = [
    { text: "Payment outage", name: "Payment outage", fits: "failure, pressure", steps: [step("double charges", "Double charges at checkout", "900 orders in one hour"), step("", "Stop it before the weekend sale"), step("rolled back, order id", "Rolled back in 20 min", "Added a check on the order id"), step("0 repeats", "3 days, 0 repeats")] },
    { text: "Two teams, one day / I split it in two, after asking both leads / Both shipped", name: "Release split", fits: "conflict, planning" },
    { text: "Why us? Payments at scale / I like short cycles", tag: "they_ask" },
    { text: "What are the first 90 days like?", tag: "my_q" }, { text: "Let me pick a good example.", tag: "if_blank" }];
  const IVS = { kind: "interview", play: "real", person: "Northwind", minutes: 45, cards: IV };
  const ALL = ["left", "notice", "talk", "order", "cards", "qs", "blank"];

  // With no model and no microphone: the owner's keys do it all.
  await on("interview", IVS, null, async (m) => {
    let v = await look();
    eq("the band alone", [v.band, v.now, v.rest, v.on], ["My cards 45 min left " + START, null, null, null]);
    const box = await page.locator(".zi-band").boundingBox();
    eq("under the camera, and narrow", [Math.round(box.x + box.width / 2), box.width < 860, box.y, box.height < 90], [720, true, 28, true]);
    v = await tap();
    eq("the list", v.now, "Press ⌥⇧ and its number 1 Payment outage failure, pressure 2 Release split conflict, planning 3 Why us? short 4 What are the first 90 days like? ask them");
    eq("its numbers work", v.told[v.told.length - 1].numbers, true);
    await shot("list");
    v = await press("1");
    eq("the first step", [v.on, v.now], ["Situation", "Double charges at checkout 900 orders in one hour"]);
    eq("the rest, a line each; what is not written says so", v.rest, "Task Stop it before the weekend sale Action rolled back · order id Result 0 repeats Takeaway not written yet");
    eq("the numbers are the call's again", v.told[v.told.length - 1].numbers, false);
    eq("the keywords stand out", await page.locator(".zi-card .say b").allInnerTexts(), ["Double charges"]);
    eq("near the camera", await page.locator(".zi-rest").evaluate((n) => { const r = n.getBoundingClientRect(); return r.bottom < 345 && r.width <= 560; }), true);
    await shot("situation");
    v = await tap();
    eq("one on", [v.on, v.now], ["Task", "Stop it before the weekend sale"]);
    v = await tap();
    eq("and on", [v.on, v.now, v.rest], ["Action", "Rolled back in 20 min Added a check on the order id", "Result 0 repeats Takeaway not written yet"]);
    await shot("action");
    v = await press("back");
    eq("a key goes back", v.on, "Task");
    v = await press("pin");
    eq("a key folds the rest", [v.rest, v.on], [null, "Task"]);
    v = await tap();
    eq("it stays folded", [v.rest, v.on], [null, "Action"]);
    v = await press("pin");
    eq("and unfolds", v.rest, /^Result/);
    v = await wait(150);
    eq("nothing moves, dims or folds by itself", [v.on, v.now, v.rest, v.chip], ["Action", "Rolled back in 20 min Added a check on the order id", "Result 0 repeats Takeaway not written yet", null]);
    v = await press("help");
    eq("a blank mind", [v.now, v.on], ["Let me pick a good example.", "Action"]);
    await shot("blank");
    for (let i = 0; i < 4; i++) v = await press("help");
    eq("and never a hint", /hint|AI/i.test(v.band + v.now), false);
    v = await tap();
    eq("back where it was", [v.on, v.now], ["Action", "Rolled back in 20 min Added a check on the order id"]);
    v = await hold();
    eq("held: the list", v.now, /^Press .* 1 Payment outage/);
    v = await release();
    eq("let go: back", [v.on, v.now], ["Action", "Rolled back in 20 min Added a check on the order id"]);
    v = await press("mark");
    eq("marked", v.chip, "Marked");
    eq("a mark is a note without words, on its story", (await rpc("get", { id: m.id })).notes.map((n) => [n.text, n.card]), [["", 0]]);
    await tap();
    v = await tap();
    eq("an empty step is not made up", [v.on, v.now, v.rest], ["Takeaway", "Takeaway: not written yet Then stop", null]);
    await shot("empty");
    v = await tap();
    eq("done", [v.on, v.now, await page.locator(".zi-band .dot.done").count()], [null, null, 5]);
    v = await press("back");
    eq("even from there", v.on, "Takeaway");
    await tap();
    v = await tap();
    eq("told ones are grey, the next one waits", await page.locator(".zi-card li").evaluateAll((all) => all.map((n) => n.className.trim())), ["seen", "on", "", ""]);
    v = await tap();
    eq("a story from before there were steps", [v.now, v.rest], ["Two teams, one day", "Task not written yet Action I split it in two, after asking both leads Result Both shipped Takeaway not written yet"]);
    eq("the phone follows", (await rpc("get", { id: m.id })).cur, 1);
    await hold();
    v = await press("3");
    await release();
    v = await look();
    eq("a short answer", [v.band, v.now, v.rest], ["My cards 42 min left Answer Reason", "Payments at scale Short question: 20 s, then stop", "Reason I like short cycles"]);
    // Opened on the phone, it is open here.
    await rpc("set", { id: m.id, cur: 0 });
    v = await wait(11);
    eq("the story picked on the phone", v.now, "Double charges at checkout 900 orders in one hour");
    // The page starts again in the middle of a story.
    await tap();
    await page.reload();
    await page.locator(".zi-card").waitFor({ timeout: 5000 });
    await settle();
    eq("a restart keeps the place", (await look()).on, "Task");
    v = await press("hide");
    eq("hidden: the time stays", [v.band, v.now, v.rest], [v.band.match(/^\d+ min left$/) && v.band, null, null]);
    v = await press("hide");
    eq("and back", v.on, "Task");
    v = await wait(35 * 60);
    for (let i = 0; i < 40 && !v.chip; i++) v = await wait(10);
    eq("the notice near the end", v.chip, "5 min left · ask them yours");
    await shot("late");
    v = await tap();
    eq("the next tap is my question", v.now, "Ask them What are the first 90 days like?");
    v = await press("finish");
    eq("asked before it ends", v.now, "End the interview? ⌥⇧0 again ends it · any other key: no");
    v = await tap();
    eq("any other key goes back, and does no more", [v.now, (await rpc("get", { id: m.id })).phase], ["Ask them What are the first 90 days like?", "live"]);
    await press("finish");
    v = await press("finish");
    eq("twice ends it", [(await rpc("get", { id: m.id })).phase, v.band, v.now], ["wrap", null, null]);
    eq("the wrap-up opens in the ordinary window", v.told.some((t) => t.open === "wrap" && t.id === m.id), true);
  });

  // The question, typed over the HUD: Option+Shift+M held. Nothing listens and no model ranks them.
  const typed = async (text, enter = true) => {
    await send("mark", true);
    await page.clock.runFor(400);
    await page.locator(".zi-field").fill(text);
    if (enter) await page.locator(".zi-field").press("Enter");
    await send("mark", false);
    await settle();
    return look();
  };
  await on("interview-asked", IVS, null, async (m) => {
    let v = await typed("a conflict", false);
    eq("found while it is typed", [v.now, v.told[v.told.length - 1].type], ["What did they ask? 1 Release split conflict, planning", true]);
    await shot("type");
    v = await press("1");
    eq("its number opens it", [v.on, v.now, v.told[v.told.length - 1].type], ["Situation", "Two teams, one day", false]);
    v = await typed("under pressure");
    eq("what fits", v.now, "They asked: under pressure Payment outage Tap to start it");
    eq("the question is kept", (await rpc("get", { id: m.id })).notes.map((n) => n.text), ["under pressure"]);
    await shot("found");
    v = await tap();
    eq("a tap starts it", v.now, "Double charges at checkout 900 orders in one hour");
    v = await typed("favourite colour");
    eq("nothing fits, and nothing is made up", v.now, "No card fits Let me pick a good example.");
    v = await tap();
    eq("and back", v.now, "Double charges at checkout 900 orders in one hour");
    // Typed in the Zephyr window beside it.
    const beside = await newPage(browser, server);
    await beside.goto(server.origin + "/#meeting/" + m.id);
    await beside.reload();
    await beside.locator('#meeting [data-k="asked"]').fill("a conflict");
    await beside.locator('#meeting [data-k="asked-go"]').click();
    await beside.locator("#zw-toast span").waitFor();
    await beside.context().close();
    v = await wait(11);
    eq("typed in the window", v.now, "They asked: a conflict Release split Tap to start it");
  });

  // A question typed in the window beside it is on the HUD at once, whatever is up there, and the window
  // says so only then.
  await on("window-question", IVS, null, async (m) => {
    const beside = await newPage(browser, server);
    await beside.goto(server.origin + "/#meeting/" + m.id);
    await beside.reload();
    const field = beside.locator('#meeting [data-k="asked"]');
    await field.waitFor();
    const said = [];
    const ask = async (text, card, toast) => {
      const from = Date.now();
      await field.fill(text);
      await beside.locator('#meeting [data-k="asked-go"]').click();
      await page.locator(".zi-card", { hasText: card }).waitFor({ timeout: 3000 }).catch(() => null);
      const took = Date.now() - from;
      const v = await look();
      await beside.locator("#zw-toast span", { hasText: toast }).waitFor({ timeout: 3000 }).catch(() => null);
      said.push(took);
      return [v.now, (await beside.locator("#zw-toast").innerText()).trim()];
    };
    const conflict = () => ask("a conflict", "They asked: a conflict", "It is on the HUD now.");
    const pressure = () => ask("under pressure", "They asked: under pressure", "It is on the HUD now.");
    const PRESSURE = ["They asked: under pressure Payment outage Tap to start it", "It is on the HUD now."];
    const FOUND = ["They asked: a conflict Release split Tap to start it", "It is on the HUD now."];
    const up = { nothing: [], "the list": ["space"], "a step": ["space", "1"], "a later step": ["space", "1", "space", "space"], "the last step": ["space", "1", "space", "space", "space", "space"], "after an answer": ["space", "1", "space", "space", "space", "space", "space"], "a question to ask": ["space", "4"], "the line for a blank mind": ["space", "1", "help"], "the end asked about": ["space", "1", "finish"] };
    for (const [what, keys] of Object.entries(up)) {
      for (const key of keys) { if (key === "space") await tap(); else await press(key); }
      eq("over " + what, await conflict(), FOUND);
      // Back to nothing, for the next.
      await wait(2);
      await page.evaluate(() => localStorage.clear());
      await page.reload();
      await page.locator(".zi-band").waitFor();
      await settle();
    }
    eq("one after another", [await conflict(), await pressure()], [FOUND, PRESSURE]);
    eq("nothing fits", (await ask("favourite colour", "No card fits", "no card fits"))[1], "The HUD has it, but no card fits.");
    eq("over “No card fits”", await conflict(), FOUND);
    await press("hide");
    eq("hidden: it says that", (await ask("under pressure", "never", "HUD is hidden"))[1], "Saved, but the HUD is hidden. Press ⌥⇧H to see it.");
    eq("each within a second", said.slice(0, -1).filter((t) => t > 1000), []);
    const times = said.slice(0, -1).sort((x, y) => x - y);
    console.log(`  a question from the window on the HUD: ${times[times.length >> 1]} ms, the slowest of ${times.length} ${times[times.length - 1]} ms`);
    if (out) await beside.screenshot({ path: path.join(out, "hud-window-question.png") });
    // With no HUD there, the window does not claim one.
    await page.goto("about:blank");
    await field.fill("a conflict");
    await beside.locator('#meeting [data-k="asked-go"]').click();
    await beside.locator("#zw-toast span", { hasText: "the HUD has not shown it" }).waitFor({ timeout: 9000 }).catch(() => failures.push("window-question: it claims a HUD that is not there"));
    eq("no page error beside", beside.errors, []);
    await beside.context().close();
    await page.goto(server.origin + "/hud.html");
  });
  await on("window-question-chat", { kind: "chat", person: "Dana", cards: DANA }, null, async (m) => {
    const other = await newPage(browser, server);
    await other.goto(server.origin + "/#meeting/" + m.id);
    await other.reload();
    await other.locator('#meeting [data-k="asked"]').fill("your team");
    await other.locator('#meeting [data-k="asked-go"]').click();
    await page.locator(".zh-line .top", { hasText: "They asked: your team" }).waitFor({ timeout: 3000 }).catch(() => failures.push("window-question-chat: not over the line at once"));
    await other.locator("#zw-toast span", { hasText: "It is over your answer now." }).waitFor({ timeout: 3000 }).catch(() => failures.push("window-question-chat: the window does not say so"));
    await other.context().close();
  });

  // Common words name no story: a wrong one is worse than none.
  const LIKE = [
    { text: "x", name: "Payment outage", fits: "failure, pressure", steps: [step("", "The team lost checkout for an hour"), step(""), step("", "We rolled it back"), step("", "Nothing since")] },
    { text: "x", name: "Release split", fits: "conflict", steps: [step("", "Two teams wanted the same day"), step(""), step("", "I moved one to Tuesday, with the team"), step("", "Both shipped")] },
    { text: "Why us? A small team that ships every week", tag: "they_ask" }];
  await on("interview-match", Object.assign({}, IVS, { cards: LIKE }), null, async () => {
    for (const text of ["team", "a time you led a team", "tell me about your work with a team", "what do people say", "every day"]) {
      const v = await typed(text);
      eq(`"${text}"`, v.now, /^No card fits/);
      await tap();
    }
    for (const [text, want] of [["a conflict in your team", "Release split"], ["pressure", "Payment outage"], ["under pressure with a team", "Payment outage"], ["checkout", "Payment outage"], ["the split release", "Release split"], ["conflicts", "Release split"]]) {
      const v = await typed(text);
      eq(`"${text}"`, v.now, "They asked: " + text + " " + want + " Tap to start it");
      await press("back");
    }
  });

  // Another form of a word finds what the word itself does; a word that only looks alike does not.
  const FORMS = [
    { text: "x", name: "Payment outage", fits: "failure, mistake", steps: [step("", "Checkout crashed twice"), step(""), step("", "We migrated the queue"), step("", "Nothing since")] },
    { text: "x", name: "Release split", fits: "conflict, leadership", steps: [step("", "Two teams wanted one day"), step(""), step("", "I persuaded both to plan it"), step("", "The team delivered")] },
    { text: "x", name: "Search rewrite", fits: "decision, disagreement", steps: [step("", "Results came slowly"), step(""), step("", "I chose a smaller index"), step("", "It scales")] }];
  const FOUND = {
    "Payment outage": ["fail", "failed", "failing", "failures", "a time you failed", "mistakes", "mistaken", "crash", "crashes", "migration", "migrate", "payments", "outages"],
    "Release split": ["lead", "led", "leader", "leading", "leadership", "a time you led a team", "conflicts", "conflicting", "persuasion", "persuade", "planning", "planned", "delivery", "delivering"],
    "Search rewrite": ["decide", "decided", "deciding", "decisions", "disagree", "disagreed", "choose", "choice", "scale", "scaling", "scaled"],
  };
  await on("interview-forms", Object.assign({}, IVS, { cards: FORMS }), null, async () => {
    for (const [want, all] of Object.entries(FOUND)) for (const text of all) {
      const v = await typed(text);
      eq(`"${text}"`, v.now, "They asked: " + text + " " + want + " Tap to start it");
      await press("back");
    }
    for (const text of ["team", "teams", "teamwork", "your teams", "working with people", "problems", "day", "time", "nothing special", "failsafe", "plane", "scalp", "decibel", "ledger"]) {
      const v = await typed(text);
      eq(`"${text}"`, v.now, /^No card fits/);
      await tap();
    }
  });

  // More cards than there are keys: the questions to ask keep their places.
  const MANY = [...["Payment outage", "Release split", "Onboarding", "Search rewrite", "Data loss"].map((name) => ({ text: "x", name, fits: name === "Data loss" ? "a mistake" : "" })), ...["Why us? One", "Why now? Two", "Why you? Three"].map((text) => ({ text, tag: "they_ask" })), ...["First 90 days?", "How do you release?", "What is hard here?"].map((text) => ({ text, tag: "my_q" }))];
  await on("interview-many", Object.assign({}, IVS, { cards: MANY }), null, async () => {
    let v = await tap();
    eq("nine, with every question", v.now, "Press ⌥⇧ and its number 1 Payment outage 2 Release split 3 Onboarding 4 Search rewrite 5 Data loss a mistake 6 Why us? short 7 First 90 days? ask them 8 How do you release? ask them 9 What is hard here? ask them");
    v = await press("9");
    eq("the last question", v.now, "Ask them What is hard here?");
    v = await typed("why now");
    eq("one with no key is found by what was asked", v.now, /^They asked: why now Why now\?/);
    v = await tap();
    eq("and opens", v.now, /^Two/);
  });

  // The time on this answer, next to its plan.
  await on("interview-talk", IVS, { aids: ALL }, async () => {
    await tap();
    await press("1");
    let v = await wait(14);
    eq("within its plan nothing is said", v.now, "Double charges at checkout 900 orders in one hour");
    v = await wait(12);
    eq("over it, the next step's words", [v.on, v.now, v.rest], ["Situation", "Go on to Task Stop it before the weekend sale 25 s here, planned 15", "Action rolled back · order id Result 0 repeats Takeaway not written yet"]);
    await shot("over");
    for (const secs of [10, 40, 12, 10]) { await tap(); await wait(secs); }
    v = await tap();
    eq("after it, how long each step took", v.now, /^Situation ran 2\d s, planned 15 .*Next time: go to Task by 15 s$/);
    await shot("bars");
  });

  await on("interview-bare", { kind: "interview", play: "real", minutes: 45 }, null, async () => {
    let v = await tap();
    eq("nothing written: the order alone", [v.on, v.now, v.rest], ["Situation", null, null]);
    v = await typed("teamwork");
    eq("no card to find", v.now, "No card fits “Let me think of a specific example.”");
  });

  // Each switch by itself, in a practice and in a real one: what is off never shows, on any key.
  const everyKey = async () => {
    const seen = [];
    const add = (v) => seen.push([v.band && "band: " + v.band, v.chip && "chip: " + v.chip, v.now, v.rest].filter(Boolean).join(" | "));
    const all = async () => {
      for (let i = 0; i < 8; i++) add(await tap());
      for (const key of ["back", "back", "help", "help", "help", "pin", "pin", "hide", "hide", "finish", "help"]) add(await press(key));
      add(await hold());
      for (const n of ["1", "2", "4"]) add(await press(n));
      add(await release());
      await send("mark", true);
      await page.clock.runFor(400);
      if (await page.locator(".zi-field").count()) { await page.locator(".zi-field").fill("a conflict"); await page.locator(".zi-field").press("Enter"); }
      await send("mark", false);
      await settle();
      add(await look());
      for (const note of ["um", "quiet", "face"]) { await press("space"); await voice({ note }); add(await look()); await wait(21); }
    };
    add(await look());
    fast = true;
    try {
      await all();
      for (let i = 0; i < 9; i++) add(await wait(15)); // past the notice at five minutes
      await all();
    } finally {
      fast = false;
    }
    return seen.join("\n");
  };
  const SHOWS = { left: /band: [^|\n]*\d min/, notice: /chip: (\d min left|Time is up)/, talk: /planned|Go on to/, order: /Situation|Takeaway/, cards: /Payment outage|Double charges|Two teams|Why us/, qs: /90 days/, blank: /Let me/, pick: /AI picked/, hints: /[Hh]int \d of 3/, um: /“um”/, loud: /Too quiet/, face: /Out of frame/ };
  for (const play of ["practice", "real"]) {
    for (const aid of ["", ...ALL, "um", "loud", "face", "pick", "hints", "content"]) {
      const first = ["pick", "hints", "content"].includes(aid);
      const set = Object.assign({ aids: aid ? [aid] : [] }, play === "real" && first ? { told: "yes" } : {});
      await on(`only-${aid || "nothing"}-${play}`, Object.assign({}, IVS, { play, minutes: 7 }), set, async () => {
        const all = await everyKey();
        for (const [other, mark] of Object.entries(SHOWS)) {
          // The time over its plan, a story picked and a hint need a story, which is another switch.
          if (["talk", "pick", "hints"].includes(other) || other !== aid) eq(`${other} with only ${aid || "nothing"} on`, (all.match(mark) || [null])[0], null);
          else eq(`${other} is on`, mark.test(all), true);
        }
        if (aid === "content") eq("its label", /AI on/.test(all), true);
        if (!aid) eq("nothing at all", all.replace(/band: Practice|[\n|]/g, ""), "");
      }, true, play === "practice" || !["", "notice", "talk", "um", "loud", "face"].includes(aid));
    }
  }

  // What they are told of first: off until they said yes, whatever is pressed, and off again after a no.
  const HINTS = { aids: [...ALL, "pick", "hints"] };
  await on("told-not", IVS, HINTS, async (m) => {
    eq("not asked yet: my cards alone", (await look()).band, /^My cards/);
    const all = await everyKey();
    eq("no hint, no pick", /\bAI\b|hint \d/i.test(all), false);
    eq("and none was asked for", (await rpc("get", { id: m.id })).rungs, 0);
  });
  await on("told-ask", IVS, Object.assign({ told: "ask" }, HINTS), async (m) => {
    let v = await look();
    eq("it waits", v.band, /^AI waits 45 min left/);
    eq("what to say", v.now, "Say this first “I use an on-screen assistant that shows my notes. It also uses AI to pick a story and give me hints. Is that okay with you?” 1 They said yes 2 No, turn AI off AI stays off until you press ⌥⇧1");
    await shot("gate");
    await tap();
    await press("1");
    for (let i = 0; i < 4; i++) v = await press("help");
    eq("my cards work meanwhile, and no hint comes", [/hint/i.test(v.now), (await rpc("get", { id: m.id })).rungs], [false, 0]);
    await tap();
    for (let i = 0; i < 5; i++) await tap();
    v = await tap();
    eq("it asks again when nothing else is up", v.now, /^(Say this first|Press)/);
  });
  await on("told-no", IVS, Object.assign({ told: "ask" }, HINTS), async (m) => {
    const v = await press("2");
    eq("no: AI is off, my cards stay", [v.band, v.now], [/./.test(v.band) && "My cards 45 min left " + START, null]);
    eq("the switches too", (await rpc("get", { id: m.id })).aids, ALL);
  });
  await on("told-yes", IVS, Object.assign({ told: "ask" }, HINTS), async () => {
    let v = await press("1");
    eq("yes: the label stays from here on", [v.band, v.now], ["AI on · they know 45 min left " + START, null]);
    await tap();
    v = await press("1");
    eq("in a story too", v.band, /^AI on · they know/);
    v = await press("help");
    eq("my own words first", v.now, "Let me pick a good example.");
    v = await press("help");
    eq("then a hint, and it says so", v.now, /^Hint 1 of 3 /);
    await press("help");
    v = await press("help");
    eq("then the answer", v.now, /^Hint 3 of 3 /);
    await shot("hint");
    v = await tap();
    eq("and back to the step", v.now, "Double charges at checkout 900 orders in one hour");
  });
  await on("told-off", IVS, Object.assign({ told: "yes" }, HINTS), async (m) => {
    await tap();
    await press("1");
    await press("help");
    let v = await press("help");
    eq("a hint is up", v.now, /^Hint 1/);
    await rpc("set", { id: m.id, aids: ALL });
    v = await wait(11);
    eq("switched off elsewhere, it goes", [/hint/i.test(v.now || ""), v.band], [false, /^My cards/.test(v.band) && v.band]);
  });

  const CODE = ["left", "breaks", "place", "steps", "reqs", "reading", "checks", "plan"];
  // The coach: what the app noticed, in a word or two for three seconds; at the end its numbers.
  const COACH = ["um", "loud", "face"];
  const noted = async (note) => { await voice({ note }); return (await look()).chip; };
  // Whether a note comes within `most` seconds.
  const until = async (text, most) => { for (let i = 0; i < most; i++) if ((await wait(1)).chip === text) return true; return false; };
  const wants = (v) => { const t = v.told.filter((x) => x.coach).pop(); return Object.assign({ mic: t.mic }, t.coach); };
  await on("coach", Object.assign({}, IVS, { play: "practice" }), { aids: [...ALL, ...COACH] }, async (m) => {
    let v = await look();
    eq("what the app is to hear", wants(v), { mic: true, um: true, words: true, texts: false, face: true, rest: false, alone: true, names: ["Northwind", "Payment outage", "Release split"] });
    eq("an um", await noted("um"), "“um”");
    eq("whose word it is, for the checks", await page.locator('[data-coach="filler"]').count(), 1);
    await shot("um");
    v = await wait(4);
    eq("gone after three seconds", v.chip, null);
    eq("not another one right away", await noted("quiet"), null);
    await wait(20);
    eq("a while later", await noted("quiet"), "Too quiet");
    await wait(25);
    eq("the camera", await noted("face"), "Out of frame");
    await wait(25);
    // Never over a hint of the owner's search for a story, and never after they turned it off.
    v = await typed("a conflict");
    eq("a story is being chosen", await noted("um"), null);
    await tap();
    v = await press("coach");
    eq("one key turns them off", v.chip, "Coach off");
    await wait(25);
    eq("off", await noted("um"), null);
    v = await press("coach");
    eq("and on", v.chip, "Coach on");
    await wait(25);
    eq("again", await noted("um"), "“um”");
    // The end: the app is told to stop, and brings what it counted.
    await rpc("end", { id: m.id });
    v = await wait(11);
    eq("nobody listens any more", wants(v), { mic: false });
    await voice({ on: false });
    await voice({ facts: { words: 970, fillers: 30, talk: 420, answers: 4, longest: 160 } });
    await settle();
    const got = (await rpc("get", { id: m.id })).coach.view;
    eq("kept as numbers", [got.facts.map((f) => f.what), got.facts[0].now], [["fillers", "longest", "pace"], 3]);
  });
  await on("coach-real", IVS, { aids: [...ALL, ...COACH] }, async () => {
    eq("earphones, and the call's own camera", wants(await look()).alone, false);
    const all = [];
    for (let i = 0; i < 6; i++) {
      await tap();
      await press("1");
      all.push(await noted("um"));
      await wait(25);
      all.push(await noted("um"));
      await wait(25);
      for (let k = 0; k < 6; k++) await tap();
    }
    // (Not being heard is told whichever answer it is: the check of its limits is in qa/coach.)
    eq("one an answer, three a call", all, ["“um”", null, "“um”", null, "“um”", null, null, null, null, null, null, null]);
  });
  await on("coach-turns", IVS, { aids: [...ALL, ...COACH] }, async () => {
    const all = [await noted("um")];
    await wait(25);
    all.push(await noted("um"));
    await voice({ turn: true });
    all.push(await noted("um"));
    await wait(25);
    all.push(await noted("um"), await noted("nothing"));
    eq("an answer ends with the owner's pause; not being heard does not wait for it", all, ["“um”", null, "“um”", null, "Not heard"]);
  });
  await on("coach-hint", Object.assign({}, IVS, { play: "practice" }), { aids: [...ALL, ...COACH, "hints"] }, async () => {
    await tap();
    await press("1");
    eq("a note", await noted("um"), "“um”");
    await press("help");
    const v = await press("help");
    eq("a hint takes its place", [/int 1 of 3/.test(v.now), v.chip, await page.locator("[data-hint]").count()], [true, null, 1]);
    await wait(25);
    eq("and none comes while it is up", await noted("um"), null);
    eq("nor that nothing is heard", await noted("nothing"), null);
    await press("back");
    eq("until it is gone", await until("Not heard", 3), true);
  });
  // Not heard and out of the picture last: they wait for their turn, and only for as long as they are so.
  await on("coach-waits", Object.assign({}, IVS, { play: "practice" }), { aids: [...ALL, ...COACH] }, async () => {
    eq("a note", await noted("um"), "“um”");
    eq("not over another one", await noted("nothing"), "“um”");
    eq("not heard comes as soon as it is gone", await until("Not heard", 5), true);
    await wait(5);
    eq("the face waits for the rest between two", await noted("face"), null);
    eq("and comes then", await until("Out of frame", 20), true);
    await wait(5);
    await noted("face");
    await voice({ gone: "face" });
    eq("not when the owner is back", await until("Out of frame", 25), false);
  });
  await on("coach-deaf", IVS, { aids: [...ALL, ...COACH] }, async () => {
    for (let i = 0; i < 3; i++) {
      eq("um " + (i + 1), await noted("um"), "“um”");
      await wait(25);
      await voice({ turn: true });
    }
    eq("three a call", await noted("um"), null);
    eq("not being heard is none of them", await noted("nothing"), "Not heard");
    await wait(25);
    eq("said once", await noted("nothing"), null);
  });
  // The key closes the microphone and the camera, and what was counted waits for the end.
  await on("coach-key", IVS, { aids: [...ALL, ...COACH, "content"], told: "yes" }, async (m) => {
    const hears = (v) => { const w = wants(v); return [w.mic, w.face, w.rest, w.words]; };
    eq("on", hears(await look()), [true, true, false, true]);
    let v = await press("coach");
    eq("off", [v.chip, hears(v)], ["Coach off", [false, false, true, true]]);
    eq("on again", hears(await press("coach")), [true, true, false, true]);
    await press("coach");
    await rpc("set", { id: m.id, mic: true });
    eq("the two minutes have their own switch", hears(await wait(11)), [true, false, true, true]);
  });
  // A practice in preparation, used for the real call: the coach is off in it.
  await on("coach-use", IVS, null, async () => {
    const m = await rpc("save", Object.assign({ title: "Prep" }, IVS, { play: "practice" }));
    eq("on in a practice", COACH.every((a) => m.aids.includes(a)), true);
    const own = await newPage(browser, server);
    await own.goto(server.origin + "/#meeting/" + m.id);
    await own.reload();
    await own.locator('#meeting [data-k="setup"]').click();
    await own.locator('#meeting [data-k="use"]').click();
    await own.locator(".su .ok").waitFor({ timeout: 5000 }).catch(() => failures.push("coach-use: not saved"));
    const got = await rpc("get", { id: m.id });
    eq("off in a real call", [got.play, COACH.filter((a) => got.aids.includes(a))], ["real", []]);
    await own.context().close();
    await rpc("delete", { id: m.id });
  });
  // Turned off before the end, no word of an answer leaves the Mac, not even to the server.
  const sent = () => page.evaluate(() => window.sentOut.filter((t) => t.includes("meeting_coach")).map((t) => JSON.parse(t).params.texts || null));
  for (const [name, aids, want] of [["coach-words-off", COACH, [null]], ["coach-words-on", [...COACH, "content"], [["ONE", "TWO"]]]]) await on(name, Object.assign({}, IVS, { play: "practice" }), { aids: [...ALL, ...COACH, "content"] }, async (m) => {
    await page.evaluate(() => { window.sentOut = []; const send = WebSocket.prototype.send; WebSocket.prototype.send = function (t) { window.sentOut.push(String(t)); return send.call(this, t); }; });
    await rpc("set", { id: m.id, aids: [...ALL, ...aids] });
    eq("the app is told", wants(await wait(11)).texts, aids.includes("content"));
    await rpc("end", { id: m.id });
    await wait(11);
    await voice({ facts: { words: 970, fillers: 30, talk: 420, answers: 2, longest: 160, texts: ["ONE", "TWO"] } });
    await settle();
    eq("what is sent", await sent(), want);
  });
  await on("coach-off", IVS, null, async () => {
    const w = wants(await look());
    eq("off in a real call until it is switched on", [w.mic, w.words, w.face], [false, false, false]);
    for (const note of ["um", "quiet", "nothing", "face"]) { eq(note + " says nothing", await noted(note), null); await wait(21); }
  });
  await on("coach-content", IVS, { aids: [...ALL, "content"] }, async (m) => {
    let w = wants(await look());
    eq("not before their yes", [w.mic, w.words, w.texts], [false, false, false]);
    await rpc("set", { id: m.id, told: "yes" });
    w = wants(await wait(11));
    eq("with it", [w.mic, w.words, w.texts, w.um], [true, true, true, false]);
  });

  await on("code-practice", { kind: "coding", play: "practice", problem_id: "pair", minutes: 45 }, { aids: CODE }, async (m) => {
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
    await on("code-" + problem_id, { kind: "coding", play: "practice", problem_id }, { aids: CODE }, async () => {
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
    eq("nothing at all", (await every()).replace(/\n/g, ""), "");
    eq("its keys are not taken", (await look()).told.some((t) => t.live), false);
  }, true, false);
  await on("code-real-left", REAL, { aids: ["left"], told: "yes" }, async () => {
    const all = await every();
    eq("the time and nothing else", all.split("\n").every((t) => /^\d+ min$/.test(t)), true);
    eq("its keys are not taken", (await look()).told.some((t) => t.live), false);
    await shot("pill");
  });
  // On, but nobody said yes: nothing. And asked on the HUD itself.
  await on("code-real-not-asked", REAL, { aids: CODE }, async () => {
    eq("nothing at all", (await every()).replace(/\n/g, ""), "");
  }, true, false);
  await on("code-real-ask", REAL, { aids: ["left", "steps"], told: "ask" }, async (m) => {
    let v = await look();
    eq("what to ask", v.line.text, "Ask the test supervisor Say this first “May I keep a small on-screen tool open that shows the time left and my own steps?” ⌥⇧1: they said yes · ⌥⇧2: no");
    eq("no time and no step yet", v.pill.text, "Ask them first");
    await shot("gate");
    for (const key of ["help", "pin", "back"]) v = await press(key);
    v = await tap();
    eq("no key opens a step", /STEP/.test(JSON.stringify([v.pill, v.line, v.card])), false);
    v = await press("1");
    eq("yes", v.pill.text, "Approved aids Step 1 of 1 30 min");
    eq("kept", (await rpc("get", { id: m.id })).told, "yes");
  });
  await on("code-real-refused", REAL, { aids: ["left", "steps"], told: "ask" }, async (m) => {
    const v = await press("2");
    eq("no: all of it is off", [v.pill, v.line, (await rpc("get", { id: m.id })).aids], [null, null, []]);
  });
  await on("code-real-plan", Object.assign({}, REAL, { cards: [] }), { aids: ["left", "plan"], told: "yes" }, async () => {
    const v = await press("help");
    eq("the AI label in a real one", v.pill.text, /^AI on · they know/);
  });
  // Advice of the app's own belongs to "where I was": before the start and near the end too.
  const ADVICE = /Say it back|test it|First move|by hand|Pick one/;
  for (const aids of [["breaks", "reqs"], ["place"]]) {
    const has = aids.includes("place");
    await on("code-real-before-" + aids[0], Object.assign({}, REAL, { minutes: 45, plan_at: Math.floor(Date.now() / 1000) + 600 }), { aids: ["left", ...aids], told: "yes" }, async () => {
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
    await on("code-real-empty-" + aids.join("-"), { kind: "coding", play: "real", minutes: 45 }, { aids: ["left", ...aids], told: "yes" }, async () => {
      const v = await tap();
      eq("what is on", v.pill.text, "Approved aids " + want + " 45 min");
    });
  }
  const MARKS = { place: /Say it back|Pick one|Testing|by hand/, steps: /STEP|SAY/, reqs: /Requirements|Did you do this\?.*REQ/, reading: /Read it aloud|\[1, 1\] → 2/, checks: /LAST/, breaks: /break\?/ };
  for (const aid of Object.keys(MARKS)) {
    await on("code-real-" + aid, REAL, { aids: [aid], told: "yes" }, async () => {
      const all = await every();
      for (const [other, mark] of Object.entries(MARKS)) eq(`${other} with only ${aid} approved`, mark.test(all), other === aid);
      eq("no hint", /hint/i.test(all), false);
      eq("no time", /\d min\b(?! (in|up|on))/.test(all), false);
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
  await on("before-interview", { kind: "interview", play: "real", plan_at: later, cards: IV }, null, async (m) => {
    let v = await look();
    eq("the start signal", v.band, "Starts in 10 min");
    v = await tap();
    eq("what is ready", v.now, "Ready Payment outage failure, pressure Release split conflict, planning Why us? short What are the first 90 days like? ask them Tap again when it starts");
    eq("not started yet", (await rpc("get", { id: m.id })).phase, "prep");
    await shot("ready");
    v = await tap();
    eq("then the clock", [v.band, (await rpc("get", { id: m.id })).phase], ["My cards 30 min left " + START, "live"]);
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
  await on("ai-interview", Object.assign({}, IVS, { play: "practice" }), HINTS, async () => {
    let v = await typed("something about teams");
    eq("the story it picked, and it says who did", v.now, /^AI picked it They asked: something about teams Release split/);
    eq("in a practice too", v.band, /^Practice · AI on/);
    await shot("pick");
    await tap();
    await press("help");
    v = await press("help");
    eq("from the card, and it says who made it", v.now, /^AI hint 1 of 3 /);
    await shot("hint");
  });
  await on("ai-code", { kind: "coding", play: "practice", reqs_custom: ["Count the ones"] }, { aids: CODE }, async (m) => {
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
  await on("ai-never-untold", IVS, HINTS, async () => {
    const all = await everyKey();
    eq("nothing of a model's before their yes", /\bAI\b|hint \d/i.test(all), false);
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
  await key("new-chat").waitFor();
  await key("open-" + talk.id).or(key("all")).first().waitFor();
  if (await key("all").count()) await key("all").click(); // the list shows the newest few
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
