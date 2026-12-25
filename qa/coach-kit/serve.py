"""The kit's pages, for this Mac only (127.0.0.1): read aloud, check the places where the models differ, watch the camera."""
import http.server, json, os, re, subprocess, sys, threading, time, wave
from pathlib import Path

PORT = 8766
HERE = Path(__file__).resolve().parent


def main(what, kit):
    seen, stop = dict(cam=[], page=[]), threading.Event()

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *a): pass
        def ours(self): return self.headers.get("Host") == f"127.0.0.1:{PORT}" and self.headers.get("Origin", f"http://127.0.0.1:{PORT}") == f"http://127.0.0.1:{PORT}"

        def send(self, code, body=b"", kind="application/json"):
            self.send_response(code); self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(body))); self.send_header("Cache-Control", "no-store"); self.end_headers(); self.wfile.write(body)

        def do_GET(self):
            if not self.ours(): return self.send(403)
            p = self.path
            if p == "/": return self.send(200, (HERE / "pages" / f"{what}.html").read_bytes(), "text/html; charset=utf-8")
            if p == "/script": return self.send(200, json.dumps(dict(kit.S, done=sorted(f.stem for f in kit.REC.glob("*.wav")))).encode())
            if p == "/spots" and (kit.TXT / "spots.json").exists():
                a = kit.TXT / "answers.json"; return self.send(200, json.dumps(dict(json.loads((kit.TXT / "spots.json").read_text()), answers=json.loads(a.read_text()) if a.exists() else {})).encode())
            if m := re.fullmatch(r"/rec/([as]\d+)\.wav", p):
                if (f := kit.REC / f"{m[1]}.wav").exists(): return self.send(200, f.read_bytes(), "audio/wav")
            self.send(404)

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            if not self.ours() or n > 20_000_000: return self.send(403)
            b, p = self.rfile.read(n), self.path
            if (m := re.fullmatch(r"/rec/([as]\d+)", p)) and m[1] in ids:
                t = kit.REC / f"{m[1]}.part"
                with wave.open(str(t), "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes(b)
                t.replace(kit.REC / f"{m[1]}.wav")
            elif p == "/mic": (kit.OUT / "mic.json").write_bytes(json.dumps(json.loads(b)).encode())
            elif p == "/answers": (kit.TXT / "answers.json").write_text(json.dumps(json.loads(b)))
            elif p in ("/cam", "/page"): seen[p[1:]].append(json.loads(b))
            elif p == "/done": stop.set()
            else: return self.send(404)
            self.send(200, b"{}")

    ids = {x["id"] for x in kit.S["sentences"] + kit.S["answers"]}; url = f"http://127.0.0.1:{PORT}/"
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", PORT), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
    if kit.MAC: subprocess.run(["open", "-a", "Google Chrome", url])
    print("Open in Chrome:", url, flush=True)
    if what == "camera" and kit.MAC:
        # Through Terminal, so that macOS asks the owner for the camera in Terminal's name.
        c = kit.WORK / "camera.command"; c.write_text(f'#!/bin/bash\n"{kit.WORK}/venv/bin/python" -I "{HERE}/cam.py" {PORT}\n'); c.chmod(0o755)
        while not seen["page"] and not stop.wait(1): pass
        subprocess.run(["open", "-a", "Terminal", str(c)])
    try:
        while not stop.wait(1): pass
    except KeyboardInterrupt: pass
    srv.shutdown()
    if what == "camera": judge(seen, kit)
    elif what == "read":
        k = [i for i in sorted(ids) if (kit.REC / f"{i}.wav").exists()]; print(f"{len(k)} of {len(ids)} recorded." + (" Next: ./kit.sh speed, then ./kit.sh score" if len(k) == len(ids) else " Not finished: ./kit.sh read goes on where it stopped."))
    else: print("CHECKED. Next: ./kit.sh meet")


def judge(seen, kit):
    """The page saw the camera as Meet does; cam.py says when it had the camera open too. Both use this Mac's clock."""
    P, C = seen["page"], seen["cam"]; opens = [c["t"] for c in C if c["what"] == "open"]; closes = [c["t"] for c in C if c["what"] == "close"]
    on = lambda t: any(a <= t <= b + 1 for a, b in zip(opens, closes)); (kit.OUT / "camera-log.json").write_text(json.dumps(seen))
    if not opens or not closes: print("STOP: the second program never had the camera:", [c for c in C if c["what"] == "why"] or "nothing was said. Did the owner press Allow for Terminal?"); return
    alone = sorted(p["fps"] for p in P if p["t"] < opens[0] and p["n"] > 3); both = sorted(p["fps"] for p in P if on(p["t"])); size = {(p["w"], p["h"]) for p in P if p["n"] > 3}
    if not alone or not both: print("STOP: too few frames were seen."); return
    a, b, gap = alone[len(alone) // 2], both[len(both) // 2], max(p["gap"] for p in P if on(p["t"]))
    r = dict(opens=len(opens), fps_before=a, fps_during=b, same_size=len(size) == 1, sizes=sorted(size), longest_gap=round(gap, 2), frames_for_us=[c["frames"] for c in C if c["what"] == "close"], face=[c.get("face") for c in C if c["what"] == "close"], face_ms=[c.get("ms") for c in C if c["what"] == "close"])
    r["ok"] = r["same_size"] and b >= kit.PASS["camera_fps"] * a and gap <= kit.PASS["camera_gap"] and all(r["frames_for_us"]); (kit.OUT / "camera.json").write_text(json.dumps(r)); print(json.dumps(r)); print("CAMERA DONE. Ask the owner: did the owner's picture on the phone freeze or change size? ./kit.sh note camera yes|no")
