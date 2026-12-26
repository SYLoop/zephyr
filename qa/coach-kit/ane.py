"""Parakeet v3 on the Neural Engine: FluidAudio's Core ML model with its own small reading loop, called through macOS itself, so that no Swift has to be built.
Not through coremltools: its arrays are let go on another thread behind Python's back, which stopped the program at random (seen on macOS 26 and 27)."""
import ctypes, json, time
from pathlib import Path

FILES = ("Preprocessor", "Encoder_v2", "Decoder", "JointDecisionv3")
BLANK, STEP, SPAN = 8192, .08, 240000
F32, I32 = 65568, 131104; KIND = {F32: "<f4", I32: "<i4", 65552: "<f2", 65600: "<f8"}


def seen(a):
    """An MLMultiArray's own memory as a numpy array, padding between rows and all. Use it only while `a` lives."""
    import numpy as np, objc
    c = ctypes.CDLL("/usr/lib/libobjc.dylib"); c.sel_registerName.restype = ctypes.c_void_p
    at = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(("objc_msgSend", c))(objc.pyobjc_id(a), c.sel_registerName(b"dataPointer"))
    t = np.dtype(KIND[a.dataType()]); shape, gap = [int(v) for v in a.shape()], [int(v) * t.itemsize for v in a.strides()]
    size = sum((n - 1) * g for n, g in zip(shape, gap)) + t.itemsize
    return np.ndarray(shape, t, (ctypes.c_char * size).from_address(at), strides=gap)


def room(shape, kind):
    import CoreML as C
    a, e = C.MLMultiArray.alloc().initWithShape_dataType_error_(shape, kind, None)
    if a is None: raise RuntimeError(e)
    seen(a)[...] = 0; return a


class Ane:
    def __init__(self, d):
        import CoreML as C
        d = Path(d); self.C = C; self.m = {}
        for n, u in zip(FILES, (C.MLComputeUnitsCPUOnly, *[C.MLComputeUnitsCPUAndNeuralEngine] * 3)):
            s = C.MLModelConfiguration.alloc().init(); s.setComputeUnits_(u)
            self.m[n], e = C.MLModel.modelWithContentsOfURL_configuration_error_(C.NSURL.fileURLWithPath_(str(d / f"{n}.mlmodelc")), s, None)
            if self.m[n] is None: raise RuntimeError(e)
        self.vocab = {int(k): v for k, v in json.loads((d / "parakeet_vocab.json").read_text()).items()}; self.spent = {}
        self.sound, self.long, self.many, self.token, self.one = room([1, SPAN], F32), room([1], I32), room([1], I32), room([1, 1], I32), room([1], I32); seen(self.one)[0] = 1
        self.enc, self.dec = room([1, 1024, 1], F32), room([1, 640, 1], F32)

    def ask(self, n, **k):
        C = self.C; p, e = C.MLDictionaryFeatureProvider.alloc().initWithDictionary_error_({q: C.MLFeatureValue.featureValueWithMultiArray_(v) for q, v in k.items()}, None)
        if p is not None: p, e = self.m[n].predictionFromFeatures_error_(p, None)
        if p is None: raise RuntimeError(e)
        return lambda q: p.featureValueForName_(q).multiArrayValue()

    def tokens(self, x):
        """[(piece, start, end)]. The model always reads 15 s, so a short sound takes as long as a long one."""
        import objc
        with objc.autorelease_pool(): return self._tokens(x[-SPAN:])

    def _tokens(self, x):
        num = lambda a: int(seen(a).flat[0]); s = seen(self.sound); s[:] = 0; s[0, :len(x)] = x; seen(self.long)[0] = len(x); t = [time.perf_counter()]
        m = self.ask(FILES[0], audio_signal=self.sound, audio_length=self.long); seen(self.many)[0] = num(m("mel_length")); t.append(time.perf_counter())
        e = self.ask(FILES[1], mel=m("mel"), mel_length=self.many); E, n = seen(e("encoder")).astype("f4"), num(e("encoder_length")); t.append(time.perf_counter())
        def step(k, h, c):
            seen(self.token)[0, 0] = k; o = self.ask(FILES[2], targets=self.token, target_length=self.one, h_in=h, c_in=c); d = o("decoder"); seen(self.dec)[...] = seen(d).reshape(1, 640, 1); return o("h_out"), o("c_out")
        h, c = step(BLANK, room([2, 1, 640], F32), room([2, 1, 640], F32)); i, held, out = 0, 0, []
        while i < n:
            seen(self.enc)[...] = E[:, :, i:i + 1]; o = self.ask(FILES[3], encoder_step=self.enc, decoder_step=self.dec); k, w = num(o("token_id")), num(o("duration"))
            if k == BLANK: i += max(1, w); held = 0; continue
            out.append((self.vocab[k], i * STEP, (i + max(1, w)) * STEP)); h, c = step(k, h, c); held = held + 1 if w == 0 else 0; i += w
            if held >= 10: i += 1; held = 0
        t.append(time.perf_counter()); self.spent = dict(zip(("sound", "encoder", "text"), (round(b - a, 3) for a, b in zip(t, t[1:])))); return out
