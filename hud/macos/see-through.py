#!/usr/bin/env python3
"""Starts "Zephyr HUD.app" on a Mac and looks at the screen (CI, hud.yml): the pill is there, what is
under the HUD shows through it, and nothing is left when it is hidden. Usage:
see-through.py APP OUT. The app gets the real HUD page from a server here that says "sign in", so the
pill needs no Zephyr. Writes hud.json, so it is for a machine nobody uses the HUD on."""
import http.server, json, os, pathlib, struct, subprocess, sys, threading, time

APP, OUT = sys.argv[1], pathlib.Path(sys.argv[2])
WEB = pathlib.Path(__file__).resolve().parents[2] / "crates/zephyr/assets/web"
TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css"}


class Web(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        name = self.path.split("?")[0].lstrip("/")
        page = WEB / name
        if name in ("hud.html", "hud.js", "hud.css"):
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

before = look("before")
points = subprocess.run(["osascript", "-l", "JavaScript", "-e", "ObjC.import('AppKit'); $.NSScreen.screens.objectAtIndex(0).frame.size.width"],
                        check=True, capture_output=True, text=True).stdout
SCALE = before[0] / float(points)
app = subprocess.Popen([os.path.join(APP, "Contents/MacOS/zephyr-hud")])
failures = []
try:
    pill = 0
    for _ in range(20):
        time.sleep(2)
        shown = look("shown")
        pill = changed(before, shown, 0.47, 0.53, 4, 20)
        if pill > 0.3:
            break
    if pill <= 0.3:
        failures.append(f"no pill in the middle of the menu bar ({pill:.0%} of it changed)")
    # Right of the ordinary window, which opens to sign in, and as far down as the HUD goes.
    over = changed(before, shown, 0.7, 0.97, 60, 560)
    print(f"screen {before[0]}x{before[1]} at {SCALE:g}: pill {pill:.0%}, over the rest {over:.1%}")
    if over > 0.02:
        failures.append(f"the HUD covers what is under it ({over:.0%} of it changed)")
    # Option+Shift+H, as from the keyboard: the screen is as it was.
    subprocess.run(["osascript", "-e", 'tell application "System Events" to key code 4 using {option down, shift down}'], check=True)
    time.sleep(3)
    hidden = look("hidden")
    left = changed(before, hidden, 0.47, 0.53, 4, 20), changed(before, hidden, 0.7, 0.97, 60, 560)
    print(f"hidden: pill {left[0]:.0%}, over the rest {left[1]:.1%}")
    if max(left) > 0.02:
        failures.append("something of the HUD is left when it is hidden")
    if app.poll() is not None:
        failures.append(f"the app ended by itself ({app.returncode})")
finally:
    app.terminate()
print("\n".join(failures) or "see-through: ok")
sys.exit(1 if failures else 0)
