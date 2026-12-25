"""Which way reads v3 fastest here: runtime, prepacking, threads; and the Core ML way."""
import sys,time,subprocess,urllib.request; from pathlib import Path
H=Path(__file__).resolve().parent.parent; sys.path.insert(0,str(H)); import kit
if sys.argv[1:2]==["one"]:
    ext,th=sys.argv[2]=="off",int(sys.argv[3]); x=kit.sound(); r=kit.load("v3",threads=th,ext=ext); kit.words(r,x[:16000]); o=[]
    for s in (4,8):
        T=[]
        for k in range(8): a=k*7*16000; t=time.perf_counter(); kit.words(r,x[a:a+s*16000]); T.append(time.perf_counter()-t)
        o.append(f"{s}s {sorted(T)[4]:.2f}/{max(T):.2f}")
    print(f"prepacking {sys.argv[2]}, {th} threads:",", ".join(o),f"{kit.footprint():.2f} GB",flush=True)
elif sys.argv[1:2]==["ane"]:
    import ane; d=H/".work/ane"; B="https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v3-coreml/resolve/7dd20fe6b1797d35f5e3307e8b1732d9a178edfe/"
    for l in open(H/"ane.sums"): h,n=l.split(); p=d/n; p.parent.mkdir(parents=True,exist_ok=True); kit.fetch(B+n,p,h)
    t=time.time(); m=ane.Ane(d); print("load",round(time.time()-t,1)); x=kit.wav(kit.REC/"a2.wav")
    for k in range(6): t=time.perf_counter(); w=m.tokens(x[k*8000:k*8000+8*16000]); print(round(time.perf_counter()-t,3),m.spent,"".join(q for q,_,_ in w)[:90],flush=True)
    print(w[:8],f"{kit.footprint():.2f} GB")
else:
    kit.keep_ort()
    for v in ("1.28","1.32"):
        kit.use_ort(v); print("runtime",v,flush=True)
        for p in ("off","on"):
            for th in ("2","3"): subprocess.run([sys.executable,"-I",__file__,"one",p,th])
    subprocess.run([sys.executable,"-I",__file__,"ane"])
