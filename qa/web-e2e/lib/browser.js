// Chromium as the owner's: zephyr.test resolves to the proxy, and the session's cookie is set.
// The Chromium is the one of the Playwright this package pins (the runner image's
// /opt/pw-browsers on zephyr-local, PLAYWRIGHT_BROWSERS_PATH).
const { chromium } = require("playwright");

const VIEWPORTS = {
  desktop: { viewport: { width: 1280, height: 860 } },
  phone: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 },
};

function launch(server) {
  return chromium.launch({ args: [`--host-resolver-rules=MAP ${server.host}:443 127.0.0.1:${server.port}`] });
}

// A signed-in page on the app, its console errors collected in `page.errors`. `clock`: install
// Playwright's fake clock (at the real time) before the app loads, so a test moves time itself.
async function newPage(browser, server, opts = {}) {
  const ctx = await browser.newContext({ ...VIEWPORTS[opts.view || "desktop"], ...opts.context, ignoreHTTPSErrors: true, serviceWorkers: "block", locale: "en-US" });
  const value = server.cookie.replace(/^__Host-zephyr=/, "");
  await ctx.addCookies([{ name: "__Host-zephyr", value, url: server.origin + "/", secure: true, httpOnly: true, sameSite: "Strict" }]);
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") page.errors.push("console: " + m.text()); });
  if (opts.clock) await page.clock.install({ time: Date.now() });
  await page.goto(server.origin + "/", { waitUntil: "load" });
  await page.locator("#app").waitFor({ state: "visible", timeout: 20000 });
  return page;
}

module.exports = { launch, newPage, VIEWPORTS };
