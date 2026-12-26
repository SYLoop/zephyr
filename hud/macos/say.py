#!/usr/bin/env python3
"""Sounds for the check of src/speech.rs on a Mac (hud.yml), in macOS's own voices, and what is true in them.
say.py DIR          writes them: two answers with fillers, one with words that only sound like fillers
say.py DIR OUTPUT   judges what `listens_to_files` said about them: the notes in time and none for nothing"""
import json, pathlib, subprocess, sys, wave

RATE = 16000
SCENES = {
    # Each: what is said, and whether it is an "um".
    "fillers": ("Samantha", ["Last spring we saw double charges at checkout.", "Um,", "we rolled the change back in twenty minutes.", None,
                             "The result was no repeats in three months.", "Um,", "and I learned to test what fails."]),
    "clean": ("Daniel", ["The umbrella team shipped every week last summer, and nobody had to ask what came next.", None, "I hummed along, and the album of numbers was done before the end of the month."]),
}
DIR = pathlib.Path(sys.argv[1])


def say(voice, text):
    if text is None:
        return b"\0\0" * RATE * 6  # the other side's turn
    out = DIR / "part.wav"
    subprocess.run(["say", "-v", voice, "--data-format=LEI16@16000", "-o", out, text], check=True)
    with wave.open(str(out)) as w:
        return w.readframes(w.getnframes())


def make():
    DIR.mkdir(parents=True, exist_ok=True)
    truth = {}
    for name, (voice, parts) in SCENES.items():
        sound, ums = b"\0\0" * RATE, []
        for text in parts:
            part = say(voice, text)
            sound += part
            if text == "Um,":
                ums.append(len(sound) / 2 / RATE)
        with wave.open(str(DIR / f"{name}.wav"), "wb") as w:
            w.setnchannels(1), w.setsampwidth(2), w.setframerate(RATE)
            w.writeframes(sound + b"\0\0" * RATE * 3)
        truth[name] = ums
    (DIR / "part.wav").unlink()
    (DIR / "truth.json").write_text(json.dumps(truth))


def judge(output):
    truth, now, notes, facts, bad = json.loads((DIR / "truth.json").read_text()), None, {}, {}, []
    for line in pathlib.Path(output).read_text().splitlines():
        if not line.startswith("{"):
            continue
        got = json.loads(line)
        now = got.get("sound", now)
        if "facts" in got:
            facts[now] = got["facts"]
        elif got.get("note") == "um":
            notes.setdefault(now, []).append(got["t"])
    for name, ums in truth.items():
        said = notes.get(name, [])
        late = [round(min((t - um for t in said if t > um - 1), default=99), 1) for um in ums]
        print(f"judge: {name}: {len(said)} notes for {len(ums)}, after {late} s, {facts.get(name)}")
        if len(said) > len(ums):
            bad.append(f"{name}: a note for nothing")
        if sum(d <= 2.5 for d in late) < len(ums):
            bad.append(f"{name}: a note is missing or late")
        if facts[name]["fillers"] != len(ums) or facts[name]["answers"] != 2:
            bad.append(f"{name}: the numbers are wrong")
    print("\n".join(bad) or "judge: ok")
    sys.exit(bool(bad))


judge(sys.argv[2]) if len(sys.argv) > 2 else make()
