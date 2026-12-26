"""Plays the owner on the check page with the known text of the made-up answers, and says how near the check's figure comes to the true one."""
import json, sys; from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent)); import kit, re
A = dict(re.findall(r'^A?=?\{?"(a\d)":"(.*?)"[,}]$', (Path(__file__).with_name("synth.py")).read_text(), re.M)); assert len(A) == 5, list(A)
T = {m: json.loads((kit.TXT / f"{m}.json").read_text()) for m in kit.REV}; D = json.loads((kit.TXT / "spots.json").read_text()); P = {}; K = json.loads((kit.REC / "truth.json").read_text()); true = {m: [0, 0] for m in kit.REV}
for a, t in A.items():
    ref = kit.norm(kit.plain(t))
    for m in kit.REV: h = [w for _, _, c in T[m][a] for w in kit.norm(" ".join(q[0] for q in c))]; true[m][0] += kit.errors(ref, h); true[m][1] += len(ref)
    base, off = [], []
    for _, _, c in T["v3"][a]: off.append(len(base)); base += kit.norm(" ".join(q[0] for q in c))
    al = kit.ops(base, ref)
    for s in D["spots"]:
        if s["file"] != a: continue
        if "um" in s: P[s["id"]] = "um" if any(abs(b - s["um"]) < (1.5 if s["cue"] else .7) for _, b, _ in K[a]["f"]) else ""; continue
        _, k, i = s["id"].split("-"); i = off[int(k)] + int(i); j = i + len(s["says"]["v3"].split()); P[s["id"]] = " ".join(ref[kit.at(al, i):kit.at(al, j, True)])
(kit.TXT / "answers.json").write_text(json.dumps(P)); print("by the check page:", kit.free()); print("true:", {m: round(100 * e / n, 1) for m, (e, n) in true.items()})
