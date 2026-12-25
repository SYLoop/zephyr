"""The kit's own sums, on made-up input: the camera's verdict, the counting of wrong words, the places where models differ."""
import json, sys, tempfile; from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent)); import kit, serve
kit.OUT = Path(tempfile.mkdtemp())
def cam(fps=30, size=(1280, 720), gap=.04, frames=400, opens=True):
    P = [dict(t=t, fps=30, n=30, gap=.04, w=1280, h=720) for t in range(20)] + [dict(t=t, fps=fps, n=int(fps), gap=gap, w=size[0], h=size[1]) for t in range(21, 35)]
    (kit.OUT / "camera.json").unlink(missing_ok=True); serve.judge(dict(page=P, cam=[dict(what="open", t=20.5), dict(what="close", t=35, frames=frames)] if opens else [dict(what="why", why="no permission (2)")]), kit); f = kit.OUT / "camera.json"; return json.loads(f.read_text())["ok"] if f.exists() else None
assert cam() is True; assert cam(fps=20) is False; assert cam(size=(640, 480)) is False; assert cam(gap=1.2) is False; assert cam(frames=0) is False; assert cam(opens=False) is None
assert kit.errors("a b c d".split(), "a x c d e".split()) == 2 and kit.errors("a b".split(), []) == 2 and kit.errors([], ["a"]) == 1
assert kit.marked("We {um} go, now.") == ["we", "<f>", "go", "now"] and [kit.filler(w) for w in ("Um,", "uh", "umm", "umbrella", "a", "hum", "I'm")] == [True, True, True, False, False, False, False]
al = kit.ops("a b c d".split(), "a x y c d".split()); assert (kit.at(al, 1), kit.at(al, 2, True)) == (1, 3), (kit.at(al, 1), kit.at(al, 2, True))
print("the kit's sums are right")
