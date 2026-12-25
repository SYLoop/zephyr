"""Measures what the coach needs on this Mac: accuracy, fillers, delay, load beside Meet, a shared camera.
Everything it makes stays in .work/ (clean removes it) and results/ (numbers only). python kit.py COMMAND, through ./kit.sh"""
import json, os, re, shutil, subprocess, sys, time, hashlib, urllib.request, wave, ctypes, platform, random
from pathlib import Path

HERE = Path(__file__).resolve().parent
WORK, OUT = HERE / ".work", HERE / "results"
REC, TXT, MODELS = WORK / "rec", WORK / "text", WORK / "models"
MAC = sys.platform == "darwin"
R = 16000
S = json.loads((HERE / "script.json").read_text())
LIST = S["list"]

# Hugging Face commits: a commit's files cannot change, a release's can (they did on Dec 25).
HF = "https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-%s-int8/resolve/%s/%s"
REV = {"v2": "c71fb9dd741f3f98f5149db796c59affd29341f3", "v3": "1b9656b62082e659d631466eedad15e7fa75b2e0", "ultra": "4b0343cafa24552cee726dedd0c36d7aaf97d87d"}
SHA = {
    "v2": {"encoder.int8.onnx": "928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353", "decoder.int8.onnx": "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41", "joiner.int8.onnx": "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428", "tokens.txt": "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d", "bpe.vocab": "23286427234a08393da0a6511bbccaf8edab3dc77378279d8b129137a235dbbb"},
    "v3": {"encoder.int8.onnx": "75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f", "decoder.int8.onnx": "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5", "joiner.int8.onnx": "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98", "tokens.txt": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", "bpe.vocab": "41d5e71b3591642eff088151efd7acd4e750124cc0054c8ba9fa3245187a4804"},
    "ultra": {"encoder.int8.onnx": "11c856ea0e80397aeff33bdb14ff80e7adf67d331da1797626a9c57b16aa1250", "decoder.int8.onnx": "1fab98fe6c12aded87d2da66272cc9e148d0a0044ce3850a12fe56302ec4a922", "joiner.int8.onnx": "8a71aaccfdba3d451775507a889afd2257d2e754463fd81095a8c8f290f924c2", "tokens.txt": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d", "bpe.vocab": "41d5e71b3591642eff088151efd7acd4e750124cc0054c8ba9fa3245187a4804"},
}
ANE = "https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml/resolve/7dd20fe6b1797d35f5e3307e8b1732d9a178edfe/"  # v3 for the Neural Engine, sums in ane.sums
VAD_SHA = "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6"
# The marks, written before anything was measured (Dec 25, 2026).
PASS = dict(wer=12.0, found=24, extra=3, delay=1.5, right=90.0, reread=0.40, load=40.0, footprint=1.0, camera_gap=0.5, camera_fps=0.9)
FILL = re.compile(r"^(u+h+m*|u+m+|e+r+m+|h+m+|m+)$")


# ---------- set-up ----------
def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        while b := f.read(1 << 20): h.update(b)
    return h.hexdigest()


def fetch(url, to, want):
    if to.exists() and sha(to) == want: return
    part = to.with_suffix(to.suffix + ".part")
    for n in range(4):
        try:
            with urllib.request.urlopen(url, timeout=60) as r, open(part, "wb") as f: shutil.copyfileobj(r, f, 1 << 20)
            break
        except OSError as e:
            if n == 3: raise
            print("  again after", type(e).__name__); time.sleep(3 * (n + 1))
    if (got := sha(part)) != want: part.unlink(); sys.exit(f"STOP: {to.name} is not the file this kit was made for (sha256 {got}). Nothing else was done.")
    part.replace(to)


def setup():
    for d in (REC, TXT, MODELS, OUT): d.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(HERE).free / 1e9
    if free < 8: sys.exit(f"STOP: {free:.1f} GB free, the kit needs 8 GB for a while (about 4.5 GB once it is set up).")
    if sha(HERE / "silero_vad.onnx") != VAD_SHA: sys.exit("STOP: silero_vad.onnx is damaged.")
    for m, files in SHA.items():
        d = MODELS / m; d.mkdir(exist_ok=True)
        if (d / "ready").exists(): continue
        for n, want in files.items(): print(m, n, flush=True); fetch(HF % (m, REV[m], n), d / n, want)
        # Weights beside the graph and no prepacking: about 0.3 GB of memory instead of 1.8 GB (sherpa-onnx issue 4557).
        import onnx
        x = onnx.load(str(d / "encoder.int8.onnx")); (d / "encoder.int8.onnx").unlink()
        onnx.save(x, str(d / "encoder.ext.onnx"), save_as_external_data=True, all_tensors_to_one_file=True, location="encoder.ext.weights")
        (d / "ort.config").write_text("SessionConfig.session.disable_prepacking=1\n"); (d / "ready").write_text("")
    if MAC:
        for l in (HERE / "ane.sums").read_text().splitlines(): h, n = l.split(); p = MODELS / "ane" / n; p.parent.mkdir(parents=True, exist_ok=True); fetch(ANE + n, p, h)
    keep_ort(); info = machine(); (OUT / "machine.json").write_text(json.dumps(info, indent=1))
    print(json.dumps(info, indent=1)); print("SET UP. Next: ./kit.sh read (the owner, about 12 min)")


def lib():
    import sherpa_onnx
    return Path(sherpa_onnx.__file__).parent / "lib" / ("libonnxruntime.dylib" if MAC else "libonnxruntime.so")


def keep_ort():
    """Two runtimes: the one inside sherpa-onnx 2.0.4 (1.28.2) and the newer official 1.32.0, which is said to be faster on Apple chips."""
    d = WORK / "ort"; d.mkdir(exist_ok=True)
    if not (d / "1.28").exists(): shutil.copy(lib(), d / "1.28")
    if not (d / "1.32").exists():
        import importlib.util
        c = Path(importlib.util.find_spec("onnxruntime").origin).parent / "capi"
        f = sorted(c.glob("libonnxruntime.1.32.0.dylib") if MAC else c.glob("libonnxruntime.so.1.32.0"))
        if f: shutil.copy(f[0], d / "1.32")


def use_ort(v):
    if v == "ane": return True
    if not (WORK / "ort" / v).exists(): return False
    t = lib().with_name("next.tmp"); shutil.copy(WORK / "ort" / v, t); os.replace(t, lib())  # a new file: macOS stops a program whose signed library changes in place
    return True


def sysctl(k):
    return subprocess.run(["sysctl", "-n", k], capture_output=True, text=True).stdout.strip() if MAC else ""


def machine():
    g = lambda *a: subprocess.run(a, capture_output=True, text=True).stdout.strip()
    if not MAC: return dict(chip=platform.processor() or "linux", memory_gb=round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / 2**30, 1), os="linux")
    return dict(chip=sysctl("machdep.cpu.brand_string"), memory_gb=int(sysctl("hw.memsize")) / 2**30, fast_cores=sysctl("hw.perflevel0.physicalcpu"), slow_cores=sysctl("hw.perflevel1.physicalcpu"), os=g("sw_vers", "-productVersion"), power=(g("pmset", "-g", "batt").splitlines() or [""])[0])


# ---------- listening ----------
def load(m, names=False, threads=2, ext=True):
    if m == "ane": sys.path.insert(0, str(HERE)); import ane; return ane.Ane(MODELS / "ane")
    import sherpa_onnx as so
    d = MODELS / m; k = {}
    if names:
        h = WORK / "names.txt"; h.write_text("\n".join(LIST) + "\n")
        k = dict(decoding_method="modified_beam_search", max_active_paths=4, hotwords_file=str(h), hotwords_score=3.0, modeling_unit="bpe", bpe_vocab=str(d / "bpe.vocab"))
    return so.OfflineRecognizer.from_transducer(model_type="nemo_transducer", encoder=str(d / "encoder.ext.onnx"), decoder=str(d / "decoder.int8.onnx"), joiner=str(d / "joiner.int8.onnx"), tokens=str(d / "tokens.txt"), num_threads=threads, provider=f"cpu:{d / 'ort.config'}" if ext else "cpu", **k)


def words(rec, x):
    """[(word, start, end)] in seconds from the start of x."""
    import numpy as np
    x = np.concatenate([x, np.zeros(int(R * .3), np.float32)]); w = []
    if hasattr(rec, "tokens"): T = rec.tokens(x)
    else: s = rec.create_stream(); s.accept_waveform(R, x); rec.decode_stream(s); r = s.result; d = list(r.durations); T = [(t, a, a + (d[i] if i < len(d) else .08)) for i, (t, a) in enumerate(zip(r.tokens, r.timestamps))]
    for t, a, b in T:
        if t[:1] in (" ", "▁") or not w: w.append([t.strip(" ▁"), a, b])
        else: w[-1][0] += t; w[-1][2] = b
    return [tuple(v) for v in w if v[0]]


def clean(w): return re.sub(r"[^a-z0-9']", "", w.lower())
def filler(w): return bool(FILL.match(clean(w)))


def wav(p):
    import numpy as np
    with wave.open(str(p)) as f: assert (f.getframerate(), f.getnchannels(), f.getsampwidth()) == (R, 1, 2), p; return np.frombuffer(f.readframes(f.getnframes()), "<i2").astype("float32") / 32768


def vad():
    import sherpa_onnx as so
    return so.VadModel.create(so.VadModelConfig(silero_vad=so.SileroVadModelConfig(model=str(HERE / "silero_vad.onnx"), threshold=.5, min_silence_duration=.5, min_speech_duration=.1, window_size=512), sample_rate=R))


def pieces(x, most=14.0):
    """Cut long talk at quiet moments: one long clip reads badly. Talk without a break is cut at its quietest tenth of a second."""
    import numpy as np
    v, on, out, n = vad(), None, [], 512
    for i in range(0, len(x) - n + 1, n):
        t = (i + n) / R; s = v.is_speech(x[i:i + n])
        if s and on is None: on = max(0, t - .4)
        if on is None: continue
        if not s: out.append((on, t)); on = None
        elif t - on > most: k = min(np.arange(t - 4, t - .1, .05), key=lambda k: float((x[int(k * R):int((k + .1) * R)] ** 2).sum())) + .05; out.append((on, k)); on = k
    if on is not None: out.append((on, len(x) / R))
    return out


def live(rec, x, real=False, tick=None):
    """The coach's loop: the open phrase (last 8 s) is read again every 0.5 s. Yields (when it was known, seconds of sound read, seconds of work, words, whether the phrase is over).
    When `real` is off, the clock is the sound's own plus the time the work really took."""
    v, n, on, last, busy, t0 = vad(), 512, None, 0, 0.0, time.monotonic(); i = 0
    while (i + 1) * n <= len(x):
        t = (i + 1) * n / R
        if real and (d := t0 + t - time.monotonic()) > 0: time.sleep(d)
        s = v.is_speech(x[i * n:(i + 1) * n]); i += 1
        if s and on is None: on, last = max(0, t - .4), t
        if on is None: continue
        if s and t - last < .5: continue
        now = (time.monotonic() - t0) if real else max(t, busy)
        end = min(len(x), int(now * R)) if s else int(t * R); a = max(on, end / R - 8); c = time.perf_counter()
        w = [(q, a + b, a + e) for q, b, e in words(rec, x[int(a * R):end])]; c = time.perf_counter() - c
        busy = now + c; last = max(t, now); yield busy, end / R - a, c, w, not s
        if not s: on = None
        if tick: tick()


# ---------- scores ----------
def ops(a, b):
    from rapidfuzz.distance import Levenshtein
    return Levenshtein.opcodes(a, b)


def norm(s):
    from whisper_normalizer.english import EnglishTextNormalizer
    norm.f = getattr(norm, "f", None) or EnglishTextNormalizer(); return norm.f(s).split()


def errors(a, b): return sum(max(o.src_end - o.src_start, o.dest_end - o.dest_start) for o in ops(a, b) if o.tag != "equal")


def range95(per, n=1000):
    r = random.Random(1); v = sorted(sum(e for e, _ in s) / max(1, sum(w for _, w in s)) * 100 for s in ([r.choice(per) for _ in per] for _ in range(n)))
    return [round(v[int(n * .025)], 1), round(v[int(n * .975)], 1)]


def plain(t): return re.sub(r"\s+", " ", re.sub(r"\{\w+\}", " ", t)).strip()
def marked(t): return ["<f>" if w.startswith("{") else clean(w) for w in t.split()]


def score_one(m):
    """One model over every recording; the text stays in .work, the numbers go to results."""
    out = dict(model=m); text = {}
    for names in (False, True) if m != "ane" else (False,):
        rec = load(m, names); per, hit, all_, found, extra, delays, shown, false = [], 0, 0, 0, 0, [], [0, 0], [0, 0]
        for s in S["sentences"]:
            p = REC / f"{s['id']}.wav"
            if not p.exists(): sys.exit(f"STOP: {s['id']} is not recorded yet. ./kit.sh read")
            x = wav(p); w = [q for a, b in pieces(x) for q in shift(words(rec, x[int(a * R):int(b * R)]), a)]
            h = " ".join(q for q, _, _ in w); a, b = norm(plain(s["text"])), norm(h); per.append((errors(a, b), len(a)))
            flat = re.sub(r"[^a-z0-9]", "", h.lower()); all_ += len(s["terms"]); hit += sum(re.sub(r"[^a-z0-9]", "", t.lower()) in flat for t in s["terms"])
            k = ["<f>" if filler(q) else clean(q) for q, _, _ in w]; ref = marked(s["text"]); at = []
            for o in ops(ref, k):
                if o.tag == "equal": at += [o.dest_start + j for j in range(o.src_end - o.src_start) if ref[o.src_start + j] == "<f>"]
            found += len(at); extra += k.count("<f>") - len(at)
            if not names:
                H = heard(rec, x); delays += lag(H, [w[j][1:] for j in at])
                for i in (0, 1): c = sum(h[i + 1] is not None for h in H); shown[i] += c; false[i] += max(0, c - ref.count("<f>"))
        out["with names" if names else "plain"] = dict(wer=round(100 * sum(e for e, _ in per) / sum(n for _, n in per), 1), range=range95(per), terms=f"{hit}/{all_}", found=found, extra=extra)
        if not names:
            seen = [d for d in delays if d[0] is not None]; out["live"] = dict(fillers=len(delays), seen=len(seen), first=quant([d[0] for d in seen]), twice=quant([d[1] for d in seen if d[1] is not None]), shown=shown, false=false)
            for a in S["answers"]:
                if not (p := REC / f"{a['id']}.wav").exists(): continue
                x = wav(p); text[a["id"]] = [[a_, b_, words(rec, x[int(a_ * R):int(b_ * R)])] for a_, b_ in pieces(x)]
                if m == "v3": text["live-" + a["id"]] = heard(rec, x)
        del rec
    (TXT / f"{m}.json").write_text(json.dumps(text)); (OUT / f"score-{m}.json").write_text(json.dumps(out, indent=1)); print(json.dumps(out))


def shift(w, a): return [(q, b + a, e + a) for q, b, e in w]
def quant(v): v = sorted(v); return dict(n=len(v), half=round(v[len(v) // 2], 2), nine_of_ten=round(v[min(len(v) - 1, int(len(v) * .9))], 2), worst=round(v[-1], 2)) if v else dict(n=0)


def heard(rec, x):
    """Every filler the live loop wrote: [where it starts in the sound, first known, known for sure: a second reading had it too, or the phrase was over]."""
    H = []
    for now, _, _, w, over in live(rec, x):
        for q, b, _ in w:
            if not filler(q): continue
            h = next((h for h in H if abs(h[0] - b) < .6), None)
            if h is None: H.append([b, now, now if over else None])
            elif h[2] is None and now > h[1]: h[2] = now
    return H


def lag(H, spans):
    """Seconds from the end of each filler to the moment it was known: (first reading, second reading)."""
    out = []
    for b, e in spans:
        h = min(H, key=lambda h: abs(h[0] - b), default=None); out.append((h[1] - e, h[2] - e if h[2] else None) if h and abs(h[0] - b) < .7 else (None, None))
    return out


def score():
    """One model after another, so that none slows the other's delay."""
    use_ort(best())
    for m in [*REV] + (["ane"] if MAC else []):
        print(m, flush=True)
        c = subprocess.run([sys.executable, "-I", "-X", "faulthandler", __file__, "_score", m]).returncode
        if c and m != "ane": sys.exit(f"STOP: {m} could not be scored ({c}), see above.")
        if c: print(f"The Neural Engine way stopped ({c}); it is left out from here on.")
    n = spots(); print(f"SCORED. {n} places differ between the models. Next: ./kit.sh check (the owner, about {max(1, round(n * 6 / 60))} min)")


# ---------- free answers: only the places where the models differ are asked ----------
def spots():
    T = {m: json.loads((TXT / f"{m}.json").read_text()) for m in REV}; out = []; total = 0
    for a in S["answers"]:
        if a["id"] not in T["v3"]: continue
        for k, (t0, t1, w3) in enumerate(T["v3"][a["id"]]):
            raw = {m: [q for q in T[m][a["id"]][k][2]] for m in REV}; tok = {m: norm(" ".join(q[0] for q in raw[m])) for m in REV}; base = tok["v3"]; total += len(base); bad = [False] * (len(base) + 1)
            al = {m: ops(base, tok[m]) for m in REV}
            for m in ("v2", "ultra"):
                for o in al[m]:
                    if o.tag != "equal":
                        for i in range(o.src_start, max(o.src_end, o.src_start + 1)): bad[min(i, len(base))] = True
            i = 0
            while i <= len(base):
                if not bad[i]: i += 1; continue
                j = i
                while j <= len(base) and (bad[j] or (j + 1 <= len(base) and bad[j + 1])): j += 1
                j = min(j, len(base)); v = {m: " ".join(tok[m][at(al[m], i):at(al[m], j, True)]) for m in REV}
                n, f = max(1, len(base)), max(1, len(w3)); s = t0 + (w3[min(f - 1, int(i * f / n))][1] if w3 else 0); e = t0 + (w3[min(f - 1, int(j * f / n))][2] if w3 else t1 - t0)
                out.append(dict(id=f"{a['id']}-{k}-{i}", file=a["id"], start=round(max(0, s - 1), 2), end=round(e + 1, 2), before=" ".join(base[max(0, i - 4):i]), after=" ".join(base[j:j + 4]), says=v)); i = j + 1
        W = [(q, t0 + b, t0 + e) for t0, _, c in T["v3"][a["id"]] for q, b, e in c]; F = [b for q, b, _ in W if filler(q)]; H = [h[0] for h in T["v3"]["live-" + a["id"]]]
        for t in [t for t in F if all(abs(t - h) > .7 for h in H)] + [t for t in H if all(abs(t - f) > .7 for f in F)]:
            say = lambda w: " ".join(q for q, _, _ in w if not filler(q)); out.append(dict(id=f"{a['id']}-um-{t:.1f}", um=t, file=a["id"], start=round(max(0, t - 1.5), 2), end=round(t + 1.8, 2), before=say([w for w in W if t - 2 < w[1] < t][-4:]), after=say([w for w in W if t < w[1] < t + 2][:4]), says=dict(yes="um", no="")))
    (TXT / "spots.json").write_text(json.dumps(dict(words=total, spots=out))); return len(out)


def at(al, i, end=False):
    """Where v3's word i stands in the other model's words. Words put in before word i belong to a stretch that starts at i, not to one that ends there."""
    if end and al and i == al[-1].src_end: return al[-1].dest_end
    for o in al:
        if (o.src_start < i <= o.src_end) if end else (o.src_start == i or o.src_start < i < o.src_end): return min(o.dest_end, o.dest_start + i - o.src_start)
    return 0 if end or not al else al[-1].dest_end


def free():
    """Errors at the checked places over all words. Mistakes that all three share are not seen, so this is a floor; it compares the models rightly."""
    p, q = TXT / "spots.json", TXT / "answers.json"
    if not (p.exists() and q.exists()): return None
    d, a = json.loads(p.read_text()), json.loads(q.read_text()); all_ = [s for s in d["spots"] if "um" not in s]; done = [s for s in all_ if a.get(s["id"]) is not None]
    if all_ and not done: return None
    share = len(done) / len(all_) if all_ else 1; r = dict(words=d["words"], places=len(all_), checked=len(done))
    T = json.loads((TXT / "v3.json").read_text()); H = {k[5:]: v for k, v in T.items() if k.startswith("live-")}; no = [s for s in d["spots"] if "um" in s and a.get(s["id"]) == ""]
    for i, n in ((1, "once"), (2, "twice")): r[n] = dict(shown=sum(h[i] is not None for v in H.values() for h in v), false=sum(any(abs(h[0] - s["um"]) < .01 and h[i] is not None for h in H[s["file"]]) for s in no))
    for m in REV: r[m] = round(100 * sum(errors(norm(a[s["id"]]), s["says"][m].split()) for s in done) / share / d["words"], 1)
    return r


# ---------- load ----------
class RU(ctypes.Structure): _fields_ = [("uuid", ctypes.c_uint8 * 16)] + [(f"v{i}", ctypes.c_uint64) for i in range(12)]


def footprint():
    """GB of memory macOS counts for this program."""
    if not MAC: return int(re.search(r"VmRSS:\s+(\d+)", open("/proc/self/status").read())[1]) / 2**20
    r = RU(); assert ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage(os.getpid(), 0, ctypes.byref(r)) == 0; return r.v7 / 2**30


def swap_mb(): m = re.search(r"used = ([\d.]+)M", sysctl("vm.swapusage")); return float(m[1]) if m else 0.0


def heat():
    if not MAC: return 0
    from Foundation import NSProcessInfo
    return int(NSProcessInfo.processInfo().thermalState())


def sound():
    import numpy as np
    x = [wav(p) for p in sorted(REC.glob("*.wav"))]
    if not x: sys.exit("STOP: nothing is recorded yet. ./kit.sh read")
    q = np.zeros(int(1.5 * R), np.float32); return np.concatenate([y for v in x for y in (v, q)])


def speed_one(m, v):
    x = sound(); t = time.time(); rec = load("ane" if v == "ane" else m); words(rec, x[:R]); L = time.time() - t; r = {}
    for s in (2, 4, 8):
        T = []
        for k in range(12): a = (k * 7 * R) % max(1, len(x) - s * R); t = time.perf_counter(); words(rec, x[a:a + s * R]); T.append(time.perf_counter() - t)
        r[f"{s}s"] = quant(T)
    r = dict(model=m, runtime=v, load=round(L, 1), read=r, footprint=round(footprint(), 2)); (OUT / f"speed-{m}-{v}.json").write_text(json.dumps(r)); print(json.dumps(r), flush=True)


def speed():
    for m, v in (("v3", "1.28"), ("v3", "1.32"), ("v2", "1.32"), ("ultra", "1.32")) + ((("v3", "ane"),) if MAC else ()):
        if not use_ort(v): print("no runtime", v); continue
        if subprocess.run([sys.executable, "-I", __file__, "_speed", m, v]).returncode: print("could not run:", m, v)
    print("SPEED DONE. Next: ./kit.sh score")


def best():
    """How v3 is run in the long run and for the delays: on the processor if that is fast enough, else the fastest way there is."""
    r = {v: json.loads(p.read_text())["read"]["8s"] for v in ("1.28", "1.32", "ane") if (p := OUT / f"speed-v3-{v}.json").exists() and (v != "ane" or (OUT / "score-ane.json").exists())}
    ok = [v for v in r if v != "ane" and r[v]["nine_of_ten"] <= PASS["reread"]]; return min(ok or r, key=lambda v: r[v]["half"]) if r else "1.28"


def meet(minutes=20.0, quiet=2.0):
    v = best(); use_ort(v)
    keep = subprocess.Popen(["caffeinate", "-dims", "-w", str(os.getpid())]) if MAC else None
    sys.exit(subprocess.run([sys.executable, "-I", __file__, "_meet", v, str(minutes), str(quiet)]).returncode)


def meet_one(v, minutes, quiet):
    import numpy as np
    idle = lambda: os.getloadavg()[0]
    print(f"{quiet:g} min of the call alone, then {minutes:g} min with the coach's listening.", flush=True); s0 = swap_mb(); time.sleep(quiet * 60); before = dict(load=round(idle(), 2), swap=swap_mb(), heat=heat())
    x = sound(); x = np.tile(x, int(np.ceil(minutes * 60 * R / len(x))))[:int(minutes * 60 * R)]; rec = load("ane" if v == "ane" else "v3"); words(rec, x[:R])
    log, watch, t0, c0, w0 = [], [], time.monotonic(), time.process_time(), [time.monotonic()]
    def tick():
        if time.monotonic() - w0[0] < 10: return
        w0[0] = time.monotonic(); watch.append(dict(t=round(w0[0] - t0), footprint=round(footprint(), 2), swap=swap_mb(), pressure=int(sysctl("kern.memorystatus_vm_pressure_level") or 1), heat=heat(), load=round(idle(), 2)))
        if len(watch) % 12 == 0: print(f"  {watch[-1]['t'] // 60} min, last reads {quant([c for _, c in log[-100:]])}", flush=True)
    for e in live(rec, x, real=True, tick=tick): log.append((e[0], e[2]))
    n = time.monotonic() - t0; third = [c for t, c in log if t > n * 2 / 3]
    r = dict(runtime=v, minutes=round(n / 60, 1), reads=len(log), read=quant([c for _, c in log]), read_last_third=quant(third), busy=round(100 * sum(c for _, c in log) / n, 1), cpu=round(100 * (time.process_time() - c0) / n, 1), before=before, swap_grew=round(max([w["swap"] for w in watch] or [0]) - before["swap"]), footprint=max([w["footprint"] for w in watch] or [round(footprint(), 2)]), pressure=max([w["pressure"] for w in watch] or [1]), heat=max([w["heat"] for w in watch] or [0]), watch=watch)
    (OUT / "meet.json").write_text(json.dumps(r)); print(json.dumps({k: q for k, q in r.items() if k != "watch"}, indent=1)); print("MEET DONE. Ask the owner: did the picture or the sound on the phone break up after the first two minutes? Write the answer with ./kit.sh note meet yes|no")


# ---------- the report ----------
def report():
    J = lambda n: json.loads((OUT / n).read_text()) if (OUT / n).exists() else None
    L, notes, mac = [], J("notes.json") or {}, J("machine.json") or {}
    def line(ok, name, got, want): L.append((dict([(True, "통과"), (False, "실패"), (None, "안 잼")])[ok], name, got, want))
    sc = {m: J(f"score-{m}.json") for m in REV}; na = J("score-ane.json"); fr = free()
    if fr: (OUT / "free.json").write_text(json.dumps(fr))
    fr = fr or J("free.json")
    for m, n in (("v3", "v3"), ("v2", "v2"), ("ultra", "Ultra")) + ((("ane", "v3 뉴럴 엔진"),) if na else ()):
        s = na if m == "ane" else sc[m]
        if not s: line(None, f"{n} 정확도", "-", ""); continue
        p, q = s["plain"], s.get("with names"); line(p["wer"] <= PASS["wer"], f"{n} 틀린 단어, 문장 20개", f"{p['wer']} % ({p['range'][0]}-{p['range'][1]}), 이름 {p['terms']}" + (f" -> 목록 켜면 {q['terms']}, {q['wer']} %" if q else ""), f"{PASS['wer']:g} % 이하")
        if fr and m in fr: line(fr[m] <= PASS["wer"], f"{n} 틀린 단어, 자유 답변", f"{fr[m]} % 넘게 (셋이 함께 틀린 곳은 안 세어짐, {fr['checked']}/{fr['places']}곳 확인)", f"{PASS['wer']:g} % 이하")
        line(p["found"] >= PASS["found"] and p["extra"] <= PASS["extra"], f"{n} 군말", f"30개 중 {p['found']}개, 잘못 찾음 {p['extra']}개", f"{PASS['found']}개 이상, 잘못 {PASS['extra']}개 이하")
        d = s["live"]["first"]; g = s["live"]["twice"]; line(d["n"] > 0 and d["nine_of_ten"] <= PASS["delay"], f"{n} 군말에서 글까지", f"보통 {d.get('half', '-')}초, 열에 아홉 {d.get('nine_of_ten', '-')}초 (두 번 확인하면 {g.get('nine_of_ten', '-')}초)", f"{PASS['delay']}초 안")
    if sc["v3"] and fr:
        for i, n, k in ((0, "처음 보일 때 바로", "once"), (1, "두 번 읽어 확인하고", "twice")):
            c, f = sc["v3"]["live"]["shown"][i] + fr[k]["shown"], sc["v3"]["live"]["false"][i] + fr[k]["false"]; ok = 100 * (c - f) / max(1, c); line(c > 0 and ok >= PASS["right"], f"v3 군말 알림을 {n} 띄우면", f"{c}번 중 {c - f}번 맞음 ({ok:.0f} %)", f"{PASS['right']:g} % 이상")
    for f in sorted(OUT.glob("speed-*.json")):
        s = json.loads(f.read_text()); q = s["read"]["8s"]; line(q["nine_of_ten"] <= PASS["reread"], f"{s['model']} 8초 다시 읽기, " + ("뉴럴 엔진" if s["runtime"] == "ane" else f"실행기 {s['runtime']}"), f"보통 {q['half']}초, 열에 아홉 {q['nine_of_ten']}초, 메모리 {s['footprint']} GB", f"{PASS['reread']}초 안")
    if e := J("meet.json"):
        line(e["read"]["nine_of_ten"] <= PASS["reread"] and e["read_last_third"]["nine_of_ten"] <= PASS["reread"], f"Meet 켠 채 {e['minutes']}분, 다시 읽기 (" + ("뉴럴 엔진" if e["runtime"] == "ane" else "CPU") + ")", f"열에 아홉 {e['read']['nine_of_ten']}초, 끝 무렵 {e['read_last_third']['nine_of_ten']}초", f"{PASS['reread']}초 안")
        line(e["busy"] <= PASS["load"], "Meet 켠 채 부하", f"{e['busy']} %", f"{PASS['load']:g} % 이하")
        line(e["footprint"] <= PASS["footprint"] and e["pressure"] < 2 and e["swap_grew"] < 200, "Meet 켠 채 메모리", f"{e['footprint']} GB, 스왑 +{e['swap_grew']} MB, 압박 단계 {e['pressure']}", f"{PASS['footprint']:g} GB 이하, 스왑 +200 MB 미만, 단계 1")
        line({"no": True, "yes": False}.get(notes.get("meet")), "휴대폰에서 본 통화", {"no": "안 끊김", "yes": "끊김"}.get(notes.get("meet"), "답이 없음"), "안 끊김")
    else: line(None, "Meet 켠 채 재기", "-", "")
    if c := J("camera.json"):
        line(c["ok"], "카메라 함께 쓰기", f"크기 {'그대로' if c['same_size'] else '바뀜'}, 프레임 {c['fps_before']} -> {c['fps_during']}, 가장 긴 멈춤 {c['longest_gap']}초, {c['opens']}번 켬", "크기 그대로, 프레임 90 % 이상, 멈춤 0.5초 이하")
        line({"no": True, "yes": False}.get(notes.get("camera")), "휴대폰에서 본 화면", {"no": "그대로", "yes": "바뀜"}.get(notes.get("camera"), "답이 없음"), "그대로")
    else: line(None, "카메라 함께 쓰기", "-", "")
    w = f"{mac.get('chip', '?')}, 메모리 {mac.get('memory_gb', '?')} GB, macOS {mac.get('os', '?')}"
    t = "\n".join([w, ""] + [f"[{a}] {n}: {g}" + (f" (기준 {k})" if k else "") for a, n, g, k in L] + ["", "모델 고르기: " + choose(sc, fr)]); (OUT / "summary.txt").write_text(t + "\n"); print(t)


def choose(sc, fr):
    """The rule, written before the numbers: v3, unless Ultra is clearly better in words and still keeps the fillers. v2 only if both fail."""
    if not all(sc.values()): return "아직 못 정함"
    ok = lambda m: sc[m]["plain"]["found"] >= PASS["found"] and sc[m]["plain"]["extra"] <= PASS["extra"]
    w = lambda m: (sc[m]["plain"]["wer"] * 252 + fr[m] * fr["words"]) / (252 + fr["words"]) if fr else sc[m]["plain"]["wer"]
    if ok("ultra") and w("v3") - w("ultra") >= 3: return "Ultra (단어가 3점 넘게 정확하고 군말 기준도 통과)"
    if ok("v3"): return "v3" + (" (단, 단어는 기준 밖: 본인 소리만 클라우드로 보낼지 여쭤봐야 함)" if w("v3") > PASS["wer"] else "")
    if ok("ultra"): return "Ultra (v3가 군말 기준에 못 미침)"
    return "v3로 하되 군말 알림은 빼기 (어느 모델도 군말 기준에 못 미침)"


def note(k, v):
    if k not in ("meet", "camera") or v not in ("yes", "no"): sys.exit("note meet|camera yes|no (yes: the owner saw a problem)")
    p = OUT / "notes.json"; d = json.loads(p.read_text()) if p.exists() else {}; d[k] = v; p.write_text(json.dumps(d))


def clean_up():
    """Recordings, texts, models and programs go; the numbers in results/ stay."""
    if not (HERE / "script.json").exists() or WORK.parent != HERE: sys.exit("STOP: not the kit's folder.")
    n = sum(f.stat().st_size for f in WORK.rglob("*") if f.is_file() and not f.is_symlink()) / 1e9 if WORK.exists() else 0
    shutil.rmtree(WORK, ignore_errors=True); print(f"Removed .work ({n:.1f} GB)." if not WORK.exists() else "STOP: something in .work could not be removed.")


if __name__ == "__main__":
    c, a = (sys.argv[1:] or ["help"])[0], sys.argv[2:]
    if c == "setup": setup()
    elif c in ("read", "check", "camera"): sys.path.insert(0, str(HERE)); import serve; serve.main(c, sys.modules[__name__])
    elif c == "score": score()
    elif c == "_score": score_one(a[0])
    elif c == "speed": speed()
    elif c == "_speed": speed_one(*a)
    elif c == "meet": meet(*map(float, a))
    elif c == "_meet": meet_one(a[0], float(a[1]), float(a[2]))
    elif c == "note": note(*a)
    elif c == "report": report()
    elif c == "clean": clean_up()
    else: print("setup, read, score, check, speed, meet, camera, report, clean")
