#!/usr/bin/env python3
"""Starts "Zephyr HUD.app" on a Mac and looks at the screen (CI, hud.yml): the pill is right below the
menu bar and covers none of it, what is under the HUD shows through, nothing is left when it is
hidden, and over a full-screen window the pill is at the very top. Then that the HUD can be typed into
over that window, that the keys 1 to 9 reach it, and that the window gets the keyboard back. Usage: see-through.py APP OUT.
The app gets the real HUD page from a server here that says "sign in", so the pill needs no Zephyr.
Writes hud.json and the app's defaults, so it is for a machine nobody uses the HUD on."""
import http.server, json, os, pathlib, struct, subprocess, sys, threading, time, urllib.parse

APP, OUT = sys.argv[1], pathlib.Path(sys.argv[2])
WEB = pathlib.Path(__file__).resolve().parents[2] / "crates/zephyr/assets/web"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


# In place of the HUD's page for the last check: a field, and what reaches the page is told here.
TYPED = b"""<!doctype html><input id=f><script>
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
mode, said = None, []


class Web(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?")[0].lstrip("/")
        page = WEB / name
        if name == "said":
            said.append(urllib.parse.unquote(self.path.split("?")[1]))
        if mode and name in ("hud.html", "mode"):
            code, kind, body = 200, "text/html", TYPED if name == "hud.html" else mode.encode()
        elif name in ("hud.html", "hud.js", "hud.css"):
            code, kind, body = 200, TYPES[page.suffix], page.read_bytes()
        elif name == "":
            code, kind, body = 200, "text/html", b"<!doctype html><title>Zephyr</title>Sign in"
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

    hide_or_show()
    hidden = look("hidden")
    left = max(changed(before, hidden, *MIDDLE, bar + 4, bar + 20), changed(before, hidden, 0.7, 0.97, 60, 560))
    print(f"hidden: {left:.1%} left")
    expect(left < 0.02, "something of the HUD is left when it is hidden")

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

    # Typing the question: into the HUD while it asks, into the window below it before and after.
    app.terminate()
    app.wait()
    mode = "on"
    app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
    time.sleep(10)
    keys = lambda what: subprocess.run(["osascript", "-e", f'tell application "System Events" to {what}'], check=True, capture_output=True, text=True).stdout.strip()
    text = lambda: subprocess.run(["osascript", "-e", 'tell application "TextEdit" to get text of document 1'], check=True, capture_output=True, text=True).stdout.strip()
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
