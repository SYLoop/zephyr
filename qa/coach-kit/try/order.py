"""Which way the Core ML reader and sherpa's phrase finder live in one program."""
import subprocess, sys; from pathlib import Path
K = Path(__file__).resolve().parent.parent; P = f"import sys; sys.path.insert(0, {str(K)!r}); import kit; x = kit.wav(sorted(kit.REC.glob('s*.wav'))[0]); "
W = {"coreml, then sherpa": "r = kit.load('ane'); print(kit.words(r, x)[:4]); print(kit.pieces(x)); print(kit.words(r, x)[:4])",
     "sherpa, then coreml": "print(kit.pieces(x)); r = kit.load('ane'); print(kit.words(r, x)[:4]); print(kit.pieces(x)); print(kit.words(r, x)[:4])",
     "import sherpa first": "import sherpa_onnx; r = kit.load('ane'); print(kit.words(r, x)[:4]); print(kit.pieces(x)); print(kit.words(r, x)[:4])",
     "coreml import, sherpa, load": "import coremltools; print(kit.pieces(x)); r = kit.load('ane'); print(kit.words(r, x)[:4]); print(len(kit.pieces(x)))"}
for n, c in W.items():
    for _ in (1, 2):
        r = subprocess.run([sys.executable, "-I", "-X", "faulthandler", "-c", P + c], capture_output=True, text=True); print("==", n, "->", r.returncode); print(r.stdout[-900:]); print(r.stderr[-1800:], flush=True)
