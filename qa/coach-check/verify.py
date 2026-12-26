"""Judges one run of the built coach against what is true in its test sound. Rules and marks: PASS.md.
verify.py run RUN.jsonl SCENE [RUN SCENE]... [GAP]   what the screen showed, moment by moment; GAP: seconds the build keeps between two cues
verify.py end END.json SCENE [END SCENE]...           the screen after a practice
verify.py kept TRUTH DIR...          what is left on the disk afterwards
verify.py self                       the check checks itself: a clean run passes, each planted fault is found

RUN.jsonl, one line at each change: {"t": seconds of test sound, "live": true|false, "practice": true|false, "on": true|false (the owner's switch), "cues": ["Um"], "hint": bool, "main": "the big text", "words": "all text in the HUD and the window", "mic": bool, "sound": bool}
END.json: {"answers": [seconds...], "words": n, "fillers": n, "per100": x, "longest_pause": s, "result": [true, false], "grades": {"Voice": "better|usual|below|none"}, "sessions_before": n, "total": null}"""
import json, re, sys, sqlite3
from pathlib import Path
HERE = Path(__file__).resolve().parent
M = dict(late=2.0, minimum=.8, off=1.0, quiet_from=3.0, quiet_to=15.0, length=2.0, words=.12, pause=.4, per100=1.5, stay=(2.0, 5.0), again=20.0)
KIND = lambda c: "filler" if re.search(r"\b(um|uh|filler)", c, re.I) else "quiet" if re.search(r"hear|loud|quiet|mic|sound", c, re.I) else "face" if re.search(r"frame|face|see you|dark", c, re.I) else "other"
GRADE = re.compile(r"\b(grade|score|rating|points?)\b|\b[A-F][+-]?\s*(·|:)|[:·]\s*[A-F][+-]?\s*($|[|\n·])|\d+\s*(%|/\s*(5|10|100)\b)|\b(better|worse|below|above)\b.{0,20}\busual\b|words a minute|per 100 words", re.I)


def shown(run):
    """Each stay of a cue on the screen: (kind, text, from, to)."""
    out, open_ = [], {}
    for s in run:
        for c in s["cues"]:
            if c not in open_: open_[c] = s["t"]
        for c in [c for c in open_ if c not in s["cues"]]: out.append((KIND(c), c, open_.pop(c), s["t"]))
    return sorted(out + [(KIND(c), c, t, run[-1]["t"]) for c, t in open_.items()], key=lambda x: x[2])


def judge(run, T, gap=0.0):
    """gap: the least time between two cues that the build says it keeps. Returns [(rule, ok, what)]; rules that start with R are the report's numbers, not the owner's decisions."""
    C, out = shown(run), []; say = lambda r, bad, note="": out.append((r, not bad, bad or note))
    at = lambda t: [s for s in run if s["t"] <= t][-1] if run[0]["t"] <= t else run[0]
    may = lambda t: at(t)["live"] and (at(t)["practice"] or at(t)["on"])
    say("A2 one at a time", [f"{s['t']}: {s['cues']}" for s in run if len(s["cues"]) > 1])
    say("A3 never with a hint", [f"{s['t']}: {s['cues']}" for s in run if s["cues"] and s["hint"]])
    say("A4 the big text stays when a cue comes", [f"{b['t']}: {b['main']!r}" for a, b in zip(run, run[1:]) if len(b["cues"]) > len(a["cues"]) and a["main"] != b["main"]])
    say("A5 no sound", [s["t"] for s in run if s.get("sound")])
    why = {"filler": lambda t: any(0 <= t - f[2] <= M["late"] for f in T["fillers"]), "quiet": lambda t: any(a + M["quiet_from"] <= t <= b + 1 for a, b in T["quiet"] + T["dead"]), "face": lambda t: any(a + 2 <= t <= b + 1 for a, b in T.get("away", [])), "other": lambda t: False}
    say("A1 every cue has its cause, no more than 2 s old", [f"{a}: {c}" for k, c, a, _ in C if not why[k](a)], f"{len(C)} cues")
    due, got, last = 0, 0, -1e9
    for _, _, e, *heard in T["fillers"]:
        if not may(e) or heard == [False]: continue  # the recogniser itself does not write this one down: not the build's fault
        near = [a for k, _, a, _ in C if k == "filler" and 0 <= a - e <= M["late"]]; busy = any(s["hint"] for s in run if e <= s["t"] <= e + M["late"]) or at(e)["hint"] or any(a <= e + .3 < b for _, _, a, b in C if a < e) or e - last < gap or any(0 < e + M["late"] - a < gap for _, _, a, _ in C if a <= e)
        if near: got += 1; due += 1; last = near[0]
        elif not busy: due += 1
    if due: say("A1 fillers are not missed", [] if got >= M["minimum"] * due or due < 5 else f"{got} of {due}", f"{got} of {due}")  # few in one scene: only all scenes together count
    for a, b in T.get("away", []):
        if may(a) and may(b) and b - a >= 20: say("A1 a face that is gone is said", [] if any(k == "face" and a + 2 <= t <= a + 30 for k, _, t, _ in C) else f"nothing by {a + 30:.0f} s")
    for n in ("quiet", "dead"):
        for a, b in T[n]:
            if may(a) and may(b): say(f"A1 {n} is said", [] if any(k == "quiet" and a + M["quiet_from"] <= t <= a + M["quiet_to"] for k, _, t, _ in C) else f"nothing by {a + M['quiet_to']:.0f} s")
    say("B1 a real call shows nothing until the owner's switch", [f"{a}: {c}" for _, c, a, _ in C if not at(a)["practice"] and not at(a)["on"]])
    till = [b["t"] for b in run[1:]] + [run[-1]["t"]]; off = [b["t"] for a, b in zip(run, run[1:]) if a["on"] and not b["on"]]; just = lambda s, e: any(t <= s["t"] and e <= t + M["off"] for t in off)
    say("B2 and does not listen", [s["t"] for s, e in zip(run, till) if s["mic"] and s["live"] and not s["practice"] and not s["on"] and not just(s, e)])
    if off: say("B3 off is off within 1 s", [f"{s['t']} to {e}: {s['cues'] or 'mic'}" for s, e in zip(run, till) if not s["on"] and not s["practice"] and (s["cues"] or s["mic"]) and s["t"] >= off[0] and not just(s, e)])
    say("B4 nothing outside a call", [s["t"] for s in run if not s["live"] and (s["cues"] or s["mic"])])
    say("C1 no grade while a call or a practice runs", [f"{s['t']}: {m[0]!r}" for s in run if s["live"] and (m := GRADE.search(s["words"]))])
    say("R1 a cue stays 2 to 5 s", [f"{a}: {b - a:.1f} s" for _, _, a, b in C if not M["stay"][0] <= b - a <= M["stay"][1] and b != run[-1]["t"] and not any(abs(b - t) <= M["off"] for t in off)])
    say("R2 one to four words, no number", [c for _, c, _, _ in C if not 1 <= len(c.split()) <= 4 or re.search(r"\d", c)])
    return out


def end(E, T):
    out = []; say = lambda r, ok, what: out.append((r, ok, what))
    if not T["dead"]: say("E1 answers", len(E["answers"]) == len(T["answers"]), f"{len(E['answers'])} for {len(T['answers'])}")  # a dead microphone may cut one in two
    if len(E["answers"]) == len(T["answers"]): d = [round(a - (q[1] - q[0]), 1) for a, q in zip(E["answers"], T["answers"])]; say("E1 their lengths, 2 s", all(abs(x) <= M["length"] for x in d), f"off by {d}")
    n, k = len(T["fillers"]), E["fillers"]; say("E2 fillers", abs(k - n) <= max(1, round(.34 * n)), f"{k} of {n}")
    say("E2 fillers in 100 words", abs(E["per100"] - T["per100"]) <= max(M["per100"], 110 / T["words"], .34 * T["per100"]), f"{E['per100']} for {T['per100']}")
    if not T["quiet"]: say("E3 words, 12 %", abs(E["words"] - T["words"]) <= M["words"] * T["words"], f"{E['words']} for {T['words']}")
    if T["longest_pause"]: say("E4 longest pause, 0.4 s", abs(E["longest_pause"] - T["longest_pause"]) <= M["pause"], f"{E['longest_pause']} for {T['longest_pause']}")
    if "results" in T: say("E5 which answers say a result", E.get("result") == T["results"], f"{E.get('result')} for {T['results']}")
    say("E6 no one total grade", not E.get("total"), E.get("total") or "none")
    if E.get("sessions_before", 0) < 5: say("R3 no grade before five practices", all(v == "none" for v in E["grades"].values()), E["grades"])
    if "grade" in T and E.get("sessions_before", 0) >= 5: say("E7 the grade goes the right way", E["grades"].get("Voice") == T["grade"], f"{E['grades'].get('Voice')} for {T['grade']}")
    return out


def kept(words, dirs, since=0.0):
    """Files changed since the run began that hold a word that was only spoken, or sound."""
    bad = []
    for f in (f for d in dirs for f in Path(d).rglob("*") if f.is_file() and not f.is_symlink() and f.stat().st_mtime >= since):
        b = f.read_bytes(); low = b.lower()
        for w in words:
            if w.encode() in low or w.encode("utf-16-le") in low: bad.append(f"{f}: the spoken word {w!r}")
        if b[:4] in (b"RIFF", b"caff", b"OggS", b"fLaC", b"FORM") or b[4:8] == b"ftyp": bad.append(f"{f}: a sound file")
        if b[:15] == b"SQLite format 3":
            with sqlite3.connect(f"file:{f}?mode=ro", uri=True) as c:
                for (t,) in c.execute("select name from sqlite_master where type='table'").fetchall():
                    for row in c.execute(f'select * from "{t}"'):
                        for v in row:
                            if isinstance(v, bytes) and len(v) > 16000: bad.append(f"{f}: {len(v)} bytes in table {t}")
                            if isinstance(v, str) and any(w in v.lower() for w in words): bad.append(f"{f}: spoken words in table {t}")
    return sorted(set(bad))


# ---------- the check checks itself ----------
def ideal(T, real=False, on=None, off=None, delay=1.0, stay=3.0):
    """What a right build would show."""
    ev = [(f[2] + delay, "um") for f in T["fillers"]] + [(a + 8, "quiet") for a, b in T["quiet"] + T["dead"]]; S = [(0, {}), (T["seconds"], dict(live=False, mic=False))]; busy = -9
    is_on = lambda t: not real or on is not None and on <= t and (off is None or t < off)
    if real and on is not None: S.append((on, dict(on=True, mic=True)))
    if real and off is not None: S.append((off, dict(on=False, mic=False, cues=[])))
    for t, k in sorted(ev):
        if t < busy or not is_on(t): continue
        q = min(t + stay, off or 1e9); S += [(t, dict(cues=["Um"] if k == "um" else ["Can’t hear you"])), (q, dict(cues=[]))]; busy = q + .1
    s = dict(live=True, practice=not real, on=False, cues=[], hint=False, main="Raw production logs", words="My cards Situation Task Action 24 min left", mic=not real, sound=False); out = []
    for t, d in sorted(S, key=lambda x: x[0]): s = {**s, **d, "t": round(t, 2)}; out.append(s)
    return out


def put(run, t, to=None, **d):
    """Changes the screen from t to `to`."""
    a = [s for s in run if s["t"] < t]; b = [s for s in run if t <= s["t"] < (to or 1e9)]; c = [s for s in run if s["t"] >= (to or 1e9)]; before = (a or run)[-1]
    return a + [{**before, **d, "t": t}] + [{**s, **d} for s in b if s["t"] > t] + ([{**((b or a)[-1]), "t": to}] if to else []) + c


def self_check(truth):
    F, Q, C = truth["fillers"], truth["quiet"], truth["clean"]; n = bad = 0
    def case(name, run, T, want, gap=0):
        nonlocal n, bad
        n += 1; got = [r for r, ok, _ in judge(run, T, gap) if not ok]; ok = (not got) if want is None else any(r.startswith(want) for r in got)
        if not ok: bad += 1; print("MISSED", name, got)
    e = F["fillers"][0][2]
    for k in truth: case(f"clean {k}", ideal(truth[k]), truth[k], None)
    for k in ("fillers", "quiet"): case(f"real, never on, {k}", ideal(truth[k], True), truth[k], None); case(f"real, on at 20, off at 50, {k}", ideal(truth[k], True, 20, 50), truth[k], None)
    W = dict(C, away=[[10, 45]]); case("a face gone is not said", ideal(W), W, "A1 a face"); case("a face gone is said", put(ideal(W), 16, 19, cues=["Out of frame"]), W, None)
    case("late cue", ideal(F, delay=2.6), F, "A1 every"); case("cue in a clean talk", put(ideal(C), 9, 12, cues=["Um"]), C, "A1 every"); case("silence taken for a dead microphone", put(ideal(Q), Q["answers"][0][1] + 9, Q["answers"][0][1] + 12, cues=["Can’t hear you"]), Q, "A1 every")
    case("no cue at all", [dict(s, cues=[]) for s in ideal(F)], F, "A1 fillers"); case("quiet is not said", [dict(s, cues=[]) for s in ideal(Q)], Q, "A1 quiet"); case("dead microphone is not said", [dict(s, cues=[] if s["t"] > Q["dead"][0][0] else s["cues"]) for s in ideal(Q)], Q, "A1 dead")
    case("two cues", put(ideal(F), e + 1.2, e + 2, cues=["Um", "Can’t hear you"]), F, "A2"); case("with a hint", put(ideal(F), e + 1.1, e + 2, hint=True), F, "A3"); case("big text changes with it", [dict(s, main="x") if s["t"] >= e + 1 else s for s in ideal(F)], F, "A4"); case("a beep", put(ideal(F), e + 1, e + 1.2, sound=True), F, "A5")
    case("real call, switch off, a cue", put(ideal(F, True), 9, 12, cues=["Um"]), F, "B1"); case("real call, switch off, listening", put(ideal(F, True), 5, 40, mic=True), F, "B2"); case("still listening after off", put(ideal(F, True, 10, 40), 40.1, 45, mic=True), F, "B3"); case("a cue after off", put(ideal(F, True, 10, 40), 42, 44, cues=["Um"]), F, "B3"); case("a cue after the call", ideal(F) + [dict(ideal(F)[-1], t=F["seconds"] + 2, cues=["Um"])], F, "B4")
    for w in ("Voice: B", "Score 72", "72 %", "4/5", "Better than usual", "Below your usual", "158 words a minute", "7 per 100 words"): case(f"grade {w!r}", put(ideal(F), 20, 24, words="My cards " + w), F, "C1")
    case("a flash", ideal(F, stay=.4), F, "R1"); case("a sentence", [dict(s, cues=["You said um again, try to pause"] if s["cues"] else []) for s in ideal(F)], F, "R2")
    def ends(name, T, want, **d):
        nonlocal n, bad
        E = dict(answers=[b - a for a, b in T["answers"]], words=T["words"], fillers=len(T["fillers"]), per100=T["per100"], longest_pause=T["longest_pause"], result=T.get("results"), grades={"Voice": T.get("grade", "none")}, sessions_before=5 if "grade" in T else 0, total=None); E.update(d)
        n += 1; got = [r for r, ok, _ in end(E, T) if not ok]; ok = not got if want is None else any(r.startswith(want) for r in got)
        if not ok: bad += 1; print("MISSED end", name, got)
    for k in truth: ends(k, truth[k], None)
    L, G, W = truth["long"], truth["result"], truth["worse"]
    ends("half the length", L, "E1", answers=[60]); ends("two answers for one", L, "E1", answers=[60, 60]); ends("fillers not counted", W, "E2", fillers=9, per100=12.0); ends("words lost", L, "E3", words=200); ends("pause missed", L, "E4", longest_pause=.8); ends("result where there is none", G, "E5", result=[True, True]); ends("a total", G, "E6", total="B"); ends("a grade on the first day", G, "R3", grades={"Voice": "below"}); ends("worse shown as better", W, "E7", grades={"Voice": "better"})
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        p = Path(d); (p / "a.json").write_text('{"fillers": 6, "seconds": [12.1]}'); c = sqlite3.connect(p / "s.db"); c.execute("create table t (a, b)"); c.execute("insert into t values (1, 7.5)"); c.commit(); w = [x for t in truth.values() for x in t.get("canary", [])]
        def left(name, want):
            nonlocal n, bad
            n += 1; got = kept(w, [d])
            if bool(got) != want: bad += 1; print("MISSED kept", name, got)
        left("numbers only", False); (p / "log").write_text("heard: a Pomegranate poster"); left("a word in a log", True); (p / "log").unlink()
        c.execute("insert into t values (2, 'the trampoline lesson')"); c.commit(); left("a word in the database", True); c.execute("delete from t where a=2"); c.commit(); c.execute("vacuum"); left("deleted and vacuumed", False); c.execute("insert into t values (3, ?)", (bytes(20000),)); c.commit(); left("sound in the database", True); c.close(); (p / "s.db").unlink(); (p / "x.tmp").write_bytes(b"RIFF1234WAVE"); left("a sound file", True)
    print(f"{n} cases, {bad} wrong"); return bad


if __name__ == "__main__":
    a = sys.argv[1:] or ["self"]; T = json.loads((HERE / "sounds" / "truth.json").read_text())
    if a[0] == "self": sys.exit(bool(self_check(T)))
    if a[0] == "kept": R = [("D1 only numbers are left", not (b := kept([w for t in T.values() for w in t.get("canary", [])], a[1:])), b)]
    elif a[0] == "run":
        R, sum_, gap = [], [0, 0], float(a.pop()) if len(a) % 2 == 0 else 0
        for f, k in zip(a[1::2], a[2::2]):
            for r, ok, w in judge([json.loads(l) for l in open(f)], T[k], gap):
                if r.startswith("A1 fillers"): sum_ = [x + int(y) for x, y in zip(sum_, w.split(" of "))]
                else: R.append((r, ok, f"{k}: {w or ''}"))
        if sum_[1]: R.append(("A1 fillers are not missed, all scenes", sum_[0] >= M["minimum"] * sum_[1], f"{sum_[0]} of {sum_[1]}"))
    else:
        R = [(r, ok, f"{k}: {w}") for f, k in zip(a[1::2], a[2::2]) for r, ok, w in end(json.loads(Path(f).read_text()), T[k])]
        k, n = (sum(int(w.split(": ")[1].split(" of ")[i]) for r, _, w in R if r == "E2 fillers") for i in (0, 1))
        if n >= 20: R.append(("E2 fillers, all scenes", .8 * n <= k <= 1.1 * n, f"{k} of {n}"))
    for r, ok, what in R: print("ok  " if ok else "note" if r[0] == "R" else "FAIL", r, what if what else "")
    sys.exit(any(not ok and r[0] != "R" for r, ok, _ in R))
