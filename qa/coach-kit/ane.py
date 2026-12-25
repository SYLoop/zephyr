"""Parakeet v3 on the Neural Engine through Core ML: FluidAudio's converted model, with its own small reading loop, so that no Swift has to be built."""
import json, time
from pathlib import Path

FILES = ("Preprocessor", "Encoder_v2", "Decoder", "JointDecisionv3")
BLANK, STEP, SPAN = 8192, .08, 240000


class Ane:
    def __init__(self, d):
        import coremltools as ct
        d = Path(d); L = lambda n, u: ct.models.CompiledMLModel(str(d / f"{n}.mlmodelc"), compute_units=u); U = ct.ComputeUnit
        self.pre, self.enc, self.dec, self.joint = L(FILES[0], U.CPU_ONLY), L(FILES[1], U.CPU_AND_NE), L(FILES[2], U.CPU_AND_NE), L(FILES[3], U.CPU_AND_NE)
        self.vocab = {int(k): v for k, v in json.loads((d / "parakeet_vocab.json").read_text()).items()}; self.spent = {}

    def tokens(self, x):
        """[(piece, start, end)]. The model always reads 15 s, so a short sound takes as long as a long one."""
        import numpy as np
        x = x[-SPAN:]; a = np.zeros((1, SPAN), np.float32); a[0, :len(x)] = x; t = [time.perf_counter()]
        m = self.pre.predict(dict(audio_signal=a, audio_length=np.array([len(x)], np.int32))); t.append(time.perf_counter())
        e = self.enc.predict(dict(mel=m["mel"], mel_length=np.asarray(m["mel_length"], np.int32).reshape(1))); t.append(time.perf_counter())
        E, n = np.asarray(e["encoder"], np.float32), int(np.asarray(e["encoder_length"]).ravel()[0]); h = c = np.zeros((2, 1, 640), np.float32)
        step = lambda k, h, c: (lambda o: (np.asarray(o["decoder"], np.float32), o["h_out"], o["c_out"]))(self.dec.predict(dict(targets=np.array([[k]], np.int32), target_length=np.array([1], np.int32), h_in=np.asarray(h, np.float32), c_in=np.asarray(c, np.float32))))
        d, h, c = step(BLANK, h, c); i, held, out = 0, 0, []
        while i < n:
            o = self.joint.predict(dict(encoder_step=E[:, :, i:i + 1], decoder_step=d.reshape(1, 640, 1))); k, w = int(np.asarray(o["token_id"]).ravel()[0]), int(np.asarray(o["duration"]).ravel()[0])
            if k == BLANK: i += max(1, w); held = 0; continue
            out.append((self.vocab[k], i * STEP, (i + max(1, w)) * STEP)); d, h, c = step(k, h, c); held = held + 1 if w == 0 else 0; i += w
            if held >= 10: i += 1; held = 0
        t.append(time.perf_counter()); self.spent = dict(zip(("sound", "encoder", "text"), (round(b - a, 3) for a, b in zip(t, t[1:])))); return out
