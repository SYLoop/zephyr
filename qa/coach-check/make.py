"""Test sound for the built coach: made-up voices, and beside each sound what is true in it (truth.json).
make.py OUTDIR   (needs piper-tts and scipy, and the voice in ../voices)"""
import json, re, sys, wave, numpy as np
from pathlib import Path
from scipy.signal import resample_poly
from piper_tts import PiperVoice, SynthesisConfig
R = 16000; OUT = Path(sys.argv[1]); OUT.mkdir(parents=True, exist_ok=True)
V = PiperVoice.load(str(Path(__file__).resolve().parent.parent / "voices/en_US-l2arctic-medium.onnx")); SR = V.config.sample_rate
SAY = {"DNS": "D N S"}
rng = np.random.default_rng(5)


def tts(t, sid, slow):
    for a, b in SAY.items(): t = t.replace(a, b)
    x = np.concatenate([c.audio_float_array for c in V.synthesize(t, SynthesisConfig(speaker_id=sid, length_scale=slow, noise_scale=0.0, noise_w_scale=0.0))]); x = resample_poly(x, R, SR).astype("float32")
    i = np.where(np.abs(x) > .01)[0]; return x[max(0, i[0] - 160):i[-1] + 320] / max(.01, np.abs(x).max()) * .5


def scene(name, parts, sid, slow=None, **more):
    """parts: text | ("wait", s) the other side talks, only the room is heard | ("pause", s) inside an answer | ("gain", dB) | ("dead", s) exact zeros. {um} inside a text is a filler."""
    slow = slow or {KOR: 1.5, B: 1.3}[sid]; y, n, g, F, A, words, P, quiet, dead = [], 0, 1.0, [], [], 0, [], [], []; cur = None
    def add(x):
        nonlocal n
        y.append(x); n += len(x)
    for p in [("wait", 1.5)] + parts + [("wait", 2)]:
        if isinstance(p, tuple):
            k, v = p
            if k == "gain": g = 10 ** (v / 20); (quiet.append([n / R, None]) if v < 0 else quiet and quiet[-1][1] is None and quiet[-1].__setitem__(1, n / R)); continue
            if k == "wait" and cur is not None: A.append([cur, n / R]); cur = None
            if k == "pause": P.append([n / R, n / R + v])
            if k == "dead": dead.append([n / R, n / R + v]); add(np.zeros(int(v * R), "float32") * np.nan); continue
            add(np.zeros(int(v * R), "float32")); continue
        if cur is None: cur = n / R
        for q in re.split(r"(\{\w+\})", p):
            if not q.strip(" ,."): continue
            f = re.match(r"\{(\w+)\}", q); x = tts(f[1] + "..." if f else q.strip(), sid, slow) * g
            if f: F.append([f[1].lower(), round(n / R, 2), round((n + len(x)) / R, 2)])
            else: words += len(q.split())
            add(x); add(np.zeros(int((.18 if f else .15) * R), "float32"))
    y = np.concatenate(y); z = np.isnan(y); y = np.nan_to_num(y) + rng.normal(0, .0009, len(y)).astype("float32"); y[z] = 0
    with wave.open(str(OUT / f"{name}.wav"), "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(R); w.writeframes((np.clip(y, -1, 1) * 32767).astype("<i2").tobytes())
    talk = sum(b - a for a, b in A) - sum(b - a for a, b in dead)
    return dict(sound=f"{name}.wav", seconds=round(n / R, 1), fillers=F, answers=[[round(a, 2), round(b, 2)] for a, b in A], pauses=[[round(a, 2), round(b, 2)] for a, b in P], quiet=[[round(a, 2), round(b, 2)] for a, b in quiet], dead=[[round(a, 2), round(b, 2)] for a, b in dead],
                words=words, per100=round(100 * len(F) / max(1, words), 1), wpm=round(words / max(1, talk) * 60), longest_pause=round(max([b - a for a, b in P] or [0]), 1), **more)


KOR, B = 11, 7
T = {}
# Rare real words nobody types in the app: found anywhere after the call, the words were kept.
T["fillers"] = scene("fillers", [
    "I like the ferry project most. {Um} it was a small team, and we shipped every Friday.", ("wait", 6),
    "We kept a list on the wall next to a pomegranate poster. {Uh} everyone could see what was late, and nobody had to ask.", ("wait", 7),
    "An umbrella term for that is ownership. A summer of humming servers taught me a lot, and I hum when I think.", ("wait", 6),
    "The test was slow {um} {uh} so I split it into four parts. {Um} after that it took two minutes.", ("wait", 7),
    "I would do the same thing again {uh}", ("wait", 3)], KOR, canary=["pomegranate"], about="fillers alone, two in a row, at the very end, and words that only sound like fillers")
T["clean"] = scene("clean", [
    "First I read the numbers from the last week. Then I look for the hour when they changed.", ("wait", 8),
    "The cause was a trampoline lesson page with forty large pictures. We made them smaller, and the page was fast again.", ("wait", 9),
    "I learned to measure before I change anything. That is the part I would keep.", ("wait", 3)], B, canary=["trampoline"], about="nothing to say about it: no cue may come")
T["quiet"] = scene("quiet", [
    "I started on the search page of a watermelon farm, because most people begin there.", "It was easy to test and easy to explain.", ("gain", -18),
    "Then I moved to the garden catalogue, which was much harder. The names were long and the pictures were heavy. I asked two people from the garden shop to try it every week, and their notes changed the order of the work.", "They wanted fewer steps and larger pictures on the phone, so we did that first and left the rest for later.", ("gain", 0),
    "In the end the shop kept using it.", ("wait", 16), "Yes, I can say more about that. The hard part was the data.", ("dead", 14), "The easy part was the page.", ("wait", 3)], KOR, canary=["watermelon"], about="far too quiet for a while, then 16 s of only the room (the other side talks: no cue), then a dead microphone")
T["long"] = scene("long", [
    "The project was a map for rented bikes. The map showed every station and how many bikes it had. On sunny days it was often wrong, and people walked to an empty station.",
    "My task was to make the numbers right within one minute. We had three people and six weeks.", ("pause", 2.4),
    "So first I looked at where the numbers came from. Each station sent a message when a bike came or left. Some messages were lost, and some came twice. {Um} I gave every message a number, so the server could see a gap and ask again.",
    "Then I looked at the page. It asked for all the stations every ten seconds, and that was slow on a phone. I changed it so that it asks only for what is on the screen. After that the kaleidoscope of colours on the map also made more sense, because old numbers turned grey.",
    "We tried it with ten people from the bike club for one week. They found two problems. One was a station with a broken clock. The other was my mistake, because I had sorted the stations by name and not by distance.",
    "I fixed both in a day. After the release the wrong numbers went down from thirty a day to two. The bike club still uses it, and they asked us for a second map for the next town.",
    "What I would do in another way is the start. I would ask the bike club in the first week and not in the fifth. Then we would have found the clock problem much earlier, and the last week would have been calm.",
    "I also learned to write down each number that we show and where it comes from. New people read that page on the first day, and they ask much better questions after it. It took me one afternoon, and it has saved us many long calls since then. I still keep a page like that for every project.", ("wait", 3)], KOR, 1.6, canary=["kaleidoscope"], about="one answer of over two minutes with a pause of 2.4 s in it")
T["result"] = scene("result", [
    "People waited forty minutes for a ticket. My job was to sell tickets on the phone. I built the seat map first and then the payment.", "In the end the line was gone, and nine of ten people bought on the phone.", ("wait", 8),
    "The parser broke on empty files, and I had to find out why. I wrote small tests for each case and changed the reading step near the hippopotamus example.", ("wait", 3)], B, canary=["hippopotamus"], results=[True, False], about="the first answer says its result, the second stops before it")
U = ["I read the plan {um} and then I wrote the first test. It took one day, and the team could use it right away.", "We had a small bug in the date. {Uh} it came only at the end of the month, so nobody saw it for weeks.", "I asked for help early, and that saved a lot of time. The second version was simple and easy to read.", "The page was slow in the evening. {Um} I moved the heavy work to the night, and it was fine after that."]
W = "{Um} so the plan was {uh} not clear. {Um} we talked about it {uh} for a long time, {um} and then {uh} we changed it. {Um} it was better {uh} after that, {um} I think."
C = "The plan was clear from the start. We talked about it for one hour and wrote it down. It worked well, and the team kept it."
for i, k in enumerate(([0, 1, 2], [1, 3, 2], [3, 0, 2], [0, 2, 1], [2, 3, 1])): T[f"usual{i + 1}"] = scene(f"usual{i + 1}", sum(([U[j], ("wait", 7)] for j in k), []), KOR, about="an ordinary practice")
T["worse"] = scene("worse", [W, ("wait", 7), W, ("wait", 7), U[2], ("wait", 2)], KOR, grade="below", about="many more fillers than usual")
T["better"] = scene("better", [C, ("wait", 7), U[2], ("wait", 7), C, ("wait", 2)], KOR, grade="better", about="no filler at all")
(OUT / "truth.json").write_text(json.dumps(T, indent=1))
for k, t in T.items(): print(f"{k:8s} {t['seconds']:6.1f} s, {t['words']} words, {len(t['fillers'])} fillers ({t['per100']}/100), {t['wpm']} a minute, longest pause {t['longest_pause']}, {len(t['answers'])} answers")
