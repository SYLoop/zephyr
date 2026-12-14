#!/usr/bin/env python3
"""Turn a scenario's interviewer `say` lines and `silence`s into one English WAV (16 kHz mono, s16)
with Piper, plus a sidecar <out>.timeline.json that says where every piece landed in the WAV.

Timing: each `say` starts at its `at`, each `silence` keeps exactly `secs` of quiet. A real scenario
spans ~30 minutes of mostly nothing, so by default every other gap longer than --max-gap seconds is
shortened to --max-gap (`--full` keeps the scenario clock 1:1; the sidecar maps every event either way).
A `say` that would start before the previous one ended is pushed back and noted in `warnings`.

Variants (for M2's VAD and robustness tests; the clean file is the reference):
  --noise-snr DB      add pink noise this many dB under the speech level
  --crosstalk-db DB   overlay a second, quieter talker (the scenario's lines in reverse order,
                      slower) DB below the main voice, starting 0.7 s in

Run inside a container with Piper from qa/audio/setup.sh (see qa/README.md):
  /piper/py/bin/python qa/audio/gen.py qa/scenarios/coffee-chat-referral.json -o out/coffee.wav
"""

import argparse
import json
import os
import sys
import wave

import numpy as np

SR = 16000
FRAME_MS = 20


def parse_at(at):
    parts = [float(p) for p in str(at).split(":")]
    secs = 0.0
    for p in parts:
        secs = secs * 60 + p
    return int(round(secs * 1000))


def resample(x, sr_in, sr_out):
    """Band-limited resample by FFT (fine for short utterances)."""
    if sr_in == sr_out or len(x) == 0:
        return x.astype(np.float32)
    n_out = int(round(len(x) * sr_out / sr_in))
    spec = np.fft.rfft(x)
    keep = n_out // 2 + 1
    spec = spec[:keep] if len(spec) >= keep else np.pad(spec, (0, keep - len(spec)))
    return (np.fft.irfft(spec, n_out) * (n_out / len(x))).astype(np.float32)


class Tts:
    def __init__(self, model):
        from piper import PiperVoice, SynthesisConfig  # noqa: imported here so --help works anywhere

        self.voice = PiperVoice.load(model)
        self.cfg_cls = SynthesisConfig
        self.cache = {}

    def say(self, text, length_scale=None):
        key = (text, length_scale)
        if key not in self.cache:
            cfg = self.cfg_cls(length_scale=length_scale, noise_scale=0.5, noise_w_scale=0.6)
            chunks = list(self.voice.synthesize(text, syn_config=cfg))
            sr = chunks[0].sample_rate if chunks else SR
            x = np.concatenate([c.audio_float_array for c in chunks]) if chunks else np.zeros(0, np.float32)
            self.cache[key] = resample(x, sr, SR)
        return self.cache[key]


def frame_db(x):
    n = SR * FRAME_MS // 1000
    frames = len(x) // n
    if frames == 0:
        return np.zeros(0)
    rms = np.sqrt(np.mean(x[: frames * n].reshape(frames, n) ** 2, axis=1) + 1e-12)
    return 20 * np.log10(rms + 1e-9)


def voiced_spans(x, offset_ms, thresh_db=-40.0, merge_ms=250):
    """[start_ms, end_ms] runs of frames above thresh_db, gaps < merge_ms joined."""
    db = frame_db(x)
    spans = []
    for i, v in enumerate(db):
        if v > thresh_db:
            s, e = offset_ms + i * FRAME_MS, offset_ms + (i + 1) * FRAME_MS
            if spans and s - spans[-1][1] < merge_ms:
                spans[-1][1] = e
            else:
                spans.append([s, e])
    return spans


def pink(n, rng):
    white = rng.standard_normal(n)
    spec = np.fft.rfft(white)
    f = np.arange(len(spec), dtype=np.float64)
    f[0] = 1.0
    out = np.fft.irfft(spec / np.sqrt(f), n)
    return (out / (np.sqrt(np.mean(out**2)) + 1e-12)).astype(np.float32)


def layout(scenario, tts, max_gap_ms, lead_ms=1000, tail_ms=1500):
    """Place every audio event on the output clock. Returns (segments, events, warnings, length_ms)."""
    tl = sorted(scenario.get("timeline", []), key=lambda e: parse_at(e.get("at", "0")))
    segs, events, warns = [], [], []
    out_ms, sc_ms = lead_ms, None  # output cursor; scenario time the cursor stands for
    for ev in tl:
        at = parse_at(ev.get("at", "0"))
        if sc_ms is None:
            sc_ms = at
        gap = at - sc_ms
        if ev.get("type") == "say":
            if gap < 0:
                warns.append(f"say at {ev['at']} starts {-gap} ms before the previous piece ended; pushed back")
                gap = 0
            gap = min(gap, max_gap_ms) if max_gap_ms is not None else gap
            audio = tts.say(ev["text"])
            dur = int(round(len(audio) * 1000 / SR))
            start = out_ms + gap
            segs.append({"kind": "speech", "who": ev.get("who", "interviewer"), "text": ev["text"],
                         "at": ev["at"], "start_ms": start, "end_ms": start + dur, "_audio": audio})
            events.append({"type": "say", "at": ev["at"], "out_ms": start})
            out_ms, sc_ms = start + dur, at + dur
        elif ev.get("type") == "silence":
            secs_ms = int(round(float(ev.get("secs", 0)) * 1000))
            if gap < 0:
                warns.append(f"silence at {ev['at']} overlaps the previous say by {-gap} ms; it starts after it")
                gap = 0
            gap = min(gap, max_gap_ms) if max_gap_ms is not None else gap
            start = out_ms + gap
            segs.append({"kind": "silence", "at": ev["at"], "start_ms": start, "end_ms": start + secs_ms})
            events.append({"type": "silence", "at": ev["at"], "out_ms": start})
            out_ms, sc_ms = start + secs_ms, at + secs_ms
        else:
            g = max(0, gap)
            g = min(g, max_gap_ms) if max_gap_ms is not None else g
            events.append({k: v for k, v in ev.items() if k in ("type", "at", "label", "expect")} | {"out_ms": out_ms + g})
    last = max((e["out_ms"] for e in events), default=0)
    return segs, events, warns, max(out_ms + tail_ms, last + 500)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("scenario")
    ap.add_argument("-o", "--out", required=True, help="output .wav (the sidecar goes beside it)")
    ap.add_argument("--model", default=os.environ.get("PIPER_VOICE", os.environ.get("PIPER_HOME", "/piper") + "/voices/en_US-lessac-medium.onnx"))
    ap.add_argument("--max-gap", type=float, default=3.0, help="seconds; longer idle gaps are shortened")
    ap.add_argument("--full", action="store_true", help="keep the scenario clock 1:1 (a 30-min file)")
    ap.add_argument("--noise-snr", type=float, default=None)
    ap.add_argument("--crosstalk-db", type=float, default=None)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()

    scenario = json.load(open(a.scenario, encoding="utf-8"))
    if scenario.get("lang", "en") != "en":
        sys.exit(f"gen: scenario {scenario.get('id')} is lang={scenario.get('lang')}; this voice is English only")
    tts = Tts(a.model)
    segs, events, warns, length = layout(scenario, tts, None if a.full else int(a.max_gap * 1000))
    buf = np.zeros(length * SR // 1000 + 1, np.float32)
    speech_levels = []
    for s in segs:
        if s["kind"] == "speech":
            audio = s.pop("_audio") * 0.7
            i = s["start_ms"] * SR // 1000
            buf[i : i + len(audio)] += audio[: len(buf) - i]
            s["voiced"] = voiced_spans(audio, s["start_ms"])
            if s["voiced"]:
                s["voiced_start_ms"], s["voiced_end_ms"] = s["voiced"][0][0], s["voiced"][-1][1]
            speech_levels.append(np.sqrt(np.mean(audio**2)))
    variant = []
    rng = np.random.default_rng(a.seed)
    level = float(np.mean(speech_levels)) if speech_levels else 0.1
    if a.crosstalk_db is not None:
        other = [s["text"] for s in segs if s["kind"] == "speech"][::-1]
        talk = np.concatenate([np.concatenate([tts.say(t, 1.15), np.zeros(SR // 2, np.float32)]) for t in other]) if other else np.zeros(0)
        gain = 10 ** (a.crosstalk_db / 20) * 0.7
        i = int(0.7 * SR)
        n = min(len(talk), len(buf) - i)
        buf[i : i + n] += talk[:n] * gain
        variant.append(f"crosstalk{a.crosstalk_db:+g}dB")
    if a.noise_snr is not None:
        buf += pink(len(buf), rng) * level * 10 ** (-a.noise_snr / 20)
        variant.append(f"noise-snr{a.noise_snr:g}dB")
    peak = float(np.max(np.abs(buf))) if len(buf) else 0.0
    if peak > 0.99:
        buf *= 0.99 / peak
        warns.append(f"mix peaked at {peak:.2f}; scaled down")
    pcm = (np.clip(buf, -1, 1) * 32767).astype("<i2")
    os.makedirs(os.path.dirname(os.path.abspath(a.out)), exist_ok=True)
    with wave.open(a.out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    side = {
        "scenario": scenario.get("id"), "wav": os.path.basename(a.out), "sample_rate": SR,
        "duration_ms": length, "clock": "full" if a.full else f"max-gap {a.max_gap:g}s",
        "variant": "+".join(variant) or "clean", "voice": os.path.basename(a.model),
        "segments": segs, "events": events, "warnings": warns,
    }
    side_path = os.path.splitext(a.out)[0] + ".timeline.json"
    with open(side_path, "w", encoding="utf-8") as f:
        json.dump(side, f, indent=1, ensure_ascii=False)
    n_say = sum(1 for s in segs if s["kind"] == "speech")
    print(f"gen: {a.out} {length / 1000:.1f}s, {n_say} lines, {len(segs) - n_say} silences, {side['variant']}"
          + (f", {len(warns)} warnings" if warns else ""))
    for w_ in warns:
        print("gen: warning:", w_, file=sys.stderr)


if __name__ == "__main__":
    main()
