#!/usr/bin/env python3
"""Starts "Zephyr HUD.app" on a Mac and looks at the screen (CI, hud.yml): the pill is right below the
menu bar and covers none of it, what is under the HUD shows through, nothing is left when it is
hidden, and over a full-screen window the pill is at the very top. Then that the HUD can be typed into
over that window, that the keys 1 to 9 reach it, and that the window gets the keyboard back; and that the
page of the ordinary window runs on while it is covered (COVERED: for how many seconds). Usage: see-through.py APP OUT.
The app gets the real HUD page from a server here that says "sign in", so the pill needs no Zephyr.
Writes hud.json and the app's defaults, so it is for a machine nobody uses the HUD on."""
import http.server, json, os, pathlib, struct, subprocess, sys, threading, time, urllib.parse

APP, OUT = sys.argv[1], pathlib.Path(sys.argv[2])
WEB = pathlib.Path(__file__).resolve().parents[2] / "crates/zephyr/assets/web"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


# In place of the HUD's page for the last check: a field, and what reaches the page is told here.
TYPED = b"""<!doctype html><input id=f autocomplete=off autocorrect=off spellcheck=false><script>
const say = (what) => { new Image().src = "/said?" + encodeURIComponent(what); };
f.oninput = () => say("typed " + f.value);
addEventListener("zephyr:key", (e) => say("key " + e.detail.key + " " + e.detail.down));
let last = "";
setInterval(async () => {
  const mode = await (await fetch("/mode")).text();
  if (mode === last) return;
  last = mode;
  if (mode === "on") f.focus();
  zephyrHud.tell({ live: true, numbers: mode === "on", type: mode === "on" });
}, 500);
</script>"""
# In place of the ordinary window's page: it tells here whether it heard that the HUD is hidden.
WINDOW = b"""<!doctype html><title>Zephyr</title>Sign in<script>
addEventListener("zephyr:hud", (e) => { new Image().src = "/said?" + encodeURIComponent("hidden " + e.detail.hidden + " " + Math.random()); });
setInterval(() => { fetch("/alive?" + document.hidden); }, 1000);
</script>"""
# The overlay itself, on a call: the pill at its usual width; and in an interview: the band, the card
# for the first step and the rest of the answer.
WIDE = b"""<!doctype html><meta charset=utf-8><link rel=stylesheet href="/hud.css"><body class=over><div id=box></div><script src="/features.js"></script><script src="/interview.js"></script><script src="/hud.js"></script><script>
const step = (line) => ({ lines: [line], keys: "" });
const card = { id: 1, text: "Payment outage", kw: "", tag: null, name: "Payment outage", fits: "", steps: ["Double charges at checkout", "Stop it before the sale", "Rolled back in 20 min", "0 repeats in 3 months"].map(step) };
const meeting = { id: 1, kind: KIND, play: PLAY, aids: AIDS, show: AIDS, minutes: 45, started: Date.now() / 1000, call_at: null, person: "", purpose: "", cur: 0, cards: [card], notes: [], reqs_done: [] };
const hud = ZephyrHud(document.getElementById("box"), { meeting });
hud.screen(window.zephyrScreen);
if (KIND === "interview") hud.story(0, 0);
</script>"""
BAND = 689  # points, as interview.js draws it
PILLS = {360: (b'"chat"', b"null", b"[]"), BAND: (b'"interview"', b'"real"', b'["left", "order", "cards"]')}
mode, said, alive = None, [], []
COVERED = int(os.environ.get("COVERED", "20"))


def wide(points):
    kind, play, aids = PILLS[points]
    return WIDE.replace(b"KIND", kind).replace(b"PLAY", play).replace(b"AIDS", aids)


class Web(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?")[0].lstrip("/")
        page = WEB / name
        if name == "alive":
            alive.append((time.time(), self.path.endswith("true")))
        if name == "said":
            said.append(urllib.parse.unquote(self.path.split("?")[1]))
        if mode in PILLS and name == "hud.html":
            code, kind, body = 200, "text/html", wide(mode)
        elif mode in ("on", "off") and name in ("hud.html", "mode"):
            code, kind, body = 200, "text/html", TYPED if name == "hud.html" else mode.encode()
        elif name in ("hud.html", "hud.js", "interview.js", "features.js", "hud.css"):
            code, kind, body = 200, TYPES[page.suffix], page.read_bytes()
        elif name == "":
            code, kind, body = 200, "text/html", WINDOW
        else:
            code, kind, body = (401 if name == "api/push/key" else 404), "text/plain", b""
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def hide_or_show():
    """Option+Shift+H, as from the keyboard."""
    subprocess.run(["osascript", "-e", 'tell application "System Events" to key code 4 using {option down, shift down}'], check=True)
    time.sleep(3)


def look(name):
    """The screen as (width, height, a function from a pixel to its colour)."""
    png, bmp = OUT / f"{name}.png", OUT / f"{name}.bmp"
    subprocess.run(["screencapture", "-x", "-m", png], check=True)
    subprocess.run(["sips", "-s", "format", "bmp", png, "--out", bmp], check=True, stdout=subprocess.DEVNULL)
    data = bmp.read_bytes()
    bmp.unlink()
    start, (w, h), depth = struct.unpack_from("<I", data, 10)[0], struct.unpack_from("<ii", data, 18), struct.unpack_from("<H", data, 28)[0]
    step, row = depth // 8, (w * depth + 31) // 32 * 4

    def at(x, y):
        i = start + (y if h < 0 else h - 1 - y) * row + x * step
        return data[i : i + 3]

    return w, abs(h), at


def changed(a, b, x0, x1, y0, y1):
    """How much of a part of the screen is not as it was, 0 to 1. Sides are parts of the width; tops
    are points."""
    w, _, one = a
    _, _, two = b
    spots = [(x, y) for x in range(int(w * x0), int(w * x1), 3) for y in range(int(y0 * SCALE), int(y1 * SCALE), 3)]
    differ = sum(max(abs(p - q) for p, q in zip(one(x, y), two(x, y))) > 24 for x, y in spots)
    return differ / len(spots)


OUT.mkdir(parents=True, exist_ok=True)
server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Web)
threading.Thread(target=server.serve_forever, daemon=True).start()
config = pathlib.Path.home() / "Library/Application Support/dev.syloop.zephyr.hud"
config.mkdir(parents=True, exist_ok=True)
(config / "hud.json").write_text(json.dumps({"url": f"http://localhost:{server.server_port}/"}))

# A GitHub Mac paints no words or shapes of a web page with its virtual graphics card on macOS 27,
# in Safari neither: without the card it does.
for key in ("AcceleratedDrawingEnabled", "CanvasUsesAcceleratedDrawing", "AcceleratedCompositingEnabled"):
    for kind in ("WebKit", "WebKitDebug", "WebKitInternalDebug", "WebKitExperimental"):
        subprocess.run(["defaults", "write", "dev.syloop.zephyr.hud", kind + key, "-bool", "false"], check=True)

before = look("before")
ask = "ObjC.import('AppKit'); const s = $.NSScreen.screens.objectAtIndex(0), f = s.frame, v = s.visibleFrame; f.size.width + ' ' + (f.size.height - v.origin.y - v.size.height)"
points, bar = map(float, subprocess.run(["osascript", "-l", "JavaScript", "-e", ask], check=True, capture_output=True, text=True).stdout.split())
SCALE = before[0] / points
MIDDLE = 0.47, 0.53
app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
failures = []


def expect(ok, what):
    if not ok:
        failures.append(what)


try:
    # On a black desktop only the pill's words differ.
    for _ in range(30):
        time.sleep(2)
        shown = look("shown")
        pill = changed(before, shown, *MIDDLE, bar + 4, bar + 20)
        if pill > 0.1:
            break
    menu = changed(before, shown, 0.38, 0.72, 1, bar - 2)
    # Right of the ordinary window, which opens to sign in, and as far down as the HUD goes.
    over = changed(before, shown, 0.7, 0.97, 60, 560)
    print(f"screen {before[0]}x{before[1]} at {SCALE:g}, menu bar {bar:g}: pill {pill:.0%}, menu bar covered {menu:.1%}, the rest {over:.1%}")
    expect(pill > 0.1, "no pill below the menu bar")
    expect(menu < 0.01, "the HUD covers a part of the menu bar")
    expect(over < 0.02, "the HUD covers what is under it")

    # The ordinary window, open to sign in: 820 tall by default, more than this screen has.
    ask = 'tell application "System Events" to tell process "zephyr-hud" to get {position, size} of window "Zephyr"'
    x, y, w, h = map(int, subprocess.run(["osascript", "-e", ask], check=True, capture_output=True, text=True).stdout.split(","))
    tall = before[1] / SCALE
    print(f"window: {w}x{h} at {x},{y} on {points:g}x{tall:g}")
    expect(x >= 0 and x + w <= points and y >= bar and y + h <= tall, "a part of the Zephyr window is off the screen")
    # It hears that the HUD is hidden, and that it is back.
    heard = lambda: [what.split()[1] for what in said if what.startswith("hidden ")][-1:]
    hide_or_show()
    away = heard()
    hide_or_show()
    print(f"the window heard that the HUD is hidden: {away}, then {heard()}")
    expect(away == ["true"] and heard() == ["false"], "the window was not told that the HUD is hidden")
    # Closed, so that what is left where the pill was can only be the HUD's.
    subprocess.run(["osascript", "-e", 'tell application "System Events" to tell process "zephyr-hud" to click button 1 of window "Zephyr"'], check=True, stdout=subprocess.DEVNULL)
    time.sleep(2)

    hide_or_show()
    hidden = look("hidden")
    left = max(changed(before, hidden, *MIDDLE, bar + 4, bar + 20), changed(before, hidden, 0.7, 0.97, 60, 560))
    print(f"hidden: {left:.1%} left")
    expect(left < 0.02, "something of the HUD is left when it is hidden")

    # The pill and the interview's band: the first and last words are inside, and nothing past the ends.
    for mode in PILLS:
        app.terminate()
        app.wait()
        app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
        time.sleep(10)
        seen = look(f"pill-{mode}")
        middle, half = points / 2, mode / 2
        part = lambda x0, x1, y0=bar + 6, y1=bar + 32: changed(before, seen, (middle + x0) / points, (middle + x1) / points, y0, y1)
        inside = 34 if mode == BAND else 12
        first, final = part(-half + inside, -half + inside + 48), part(half - inside - 58, half - inside)
        past = max(part(-half - 60, -half - 26), part(half + 26, half + 60))
        # No further than the app's own icon in the menu bar, which was not there before.
        covered = part(-min(half, 200), min(half, 200), 1, bar - 2)
        print(f"pill {mode}: first words {first:.0%}, minutes {final:.0%}, past its ends {past:.1%}, menu bar covered {covered:.1%}")
        expect(first > 0.05 and final > 0.05, f"the {mode} wide pill is not whole")
        expect(past < 0.02 and covered < 0.01, f"the {mode} wide pill covers more than its place")
        if mode == BAND:
            steps, card, rest = part(-half + 34, half - 34, bar + 40, bar + 62), part(-230, 60, bar + 114, bar + 140), part(-240, 0, bar + 170, bar + 270)
            under = part(-240, 240, bar + 300, bar + 420)
            print(f"interview: steps {steps:.0%}, card {card:.0%}, the rest of the answer {rest:.0%}, below them {under:.1%}")
            expect(min(steps, card, rest) > 0.03, "a part of the interview's screen is missing")
            expect(under < 0.02, "the interview's screen reaches further down than it should")
    mode = None
    app.terminate()
    app.wait()
    app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
    time.sleep(10)
    hide_or_show()

    # A full-screen window has no menu bar, and an empty TextEdit is white.
    page = OUT / "full.txt"
    page.write_text("")
    subprocess.run(["open", "-a", "TextEdit", page], check=True)
    time.sleep(5)
    subprocess.run(["osascript", "-e", 'tell application "TextEdit" to activate', "-e", "delay 1",
                    "-e", 'tell application "System Events" to keystroke "f" using {control down, command down}'], check=True)
    time.sleep(6)
    alone = look("full-alone")
    hide_or_show()
    time.sleep(3)
    full = look("full")
    top, under = changed(alone, full, *MIDDLE, 3, 20), changed(alone, full, *MIDDLE, bar + 14, bar + 30)
    print(f"full screen: pill at the top {top:.0%}, below {under:.0%}")
    expect(top > 0.5 and under < 0.02, "the pill is not at the top of a full-screen window")
    expect(app.poll() is None, f"the app ended by itself ({app.returncode})")
    # The ordinary window is covered now.
    began = time.time()
    time.sleep(COVERED)
    ran = [t for t, hidden in alive if hidden and t >= began]
    gap = max(b - a for a, b in zip([began] + ran, ran + [time.time()]))
    print(f"covered for {COVERED} s: the window's page ran {len(ran)} times, the longest gap {gap:.0f} s")
    expect(len(ran) >= COVERED * 0.5 and gap < 5, "the covered window's page does not run")

    # Typing the question: into the HUD while it asks, into the window below it before and after.
    app.terminate()
    app.wait()
    mode = "on"
    app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
    time.sleep(10)
    keys = lambda what: subprocess.run(["osascript", "-e", f'tell application "System Events" to {what}'], check=True, capture_output=True, text=True).stdout.strip()
    text = lambda: keys('get value of text area 1 of scroll area 1 of window 1 of process "TextEdit"')
    keys('keystroke "hello"')
    keys("key code 18 using {option down, shift down}")
    time.sleep(2)
    front = keys("get name of first process whose frontmost is true")
    look("typing")
    below = text()
    mode = "off"
    time.sleep(3)
    keys('keystroke "back"')
    time.sleep(2)
    print(f"typing: the page heard {said}, below it {below!r} then {text()!r}, in front: {front}")
    expect("typed hello" in said and below == "", "the HUD was not typed into")
    expect("key 1 true" in said, "the key 1 did not reach the HUD")
    expect(front == "TextEdit", "typing brought the HUD's app to the front")
    expect(text() == "back" and "typed hellob" not in said, "the window below did not get the keyboard back")
finally:
    app.terminate()
    subprocess.run(["killall", "TextEdit"], stderr=subprocess.DEVNULL)
print("\n".join(failures) or "see-through: ok")
sys.exit(1 if failures else 0)
