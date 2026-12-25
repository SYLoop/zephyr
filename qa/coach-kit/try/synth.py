"""Made-up voices read the script, so the kit can be tried without anyone's recording. synth.py SPEAKER OUTDIR"""
import json,re,sys,wave,numpy as np,random
from pathlib import Path
from scipy.signal import resample_poly
from piper_tts import PiperVoice,SynthesisConfig
sid=int(sys.argv[1]); out=Path(sys.argv[2]); out.mkdir(parents=True,exist_ok=True)
V=PiperVoice.load("voices/en_US-l2arctic-medium.onnx"); sr=V.config.sample_rate
SAY={"PostgreSQL":"post gres Q L","GraphQL":"graph Q L","JSON":"jason","OAuth":"oh auth","Kubernetes":"Koobernetties","DNS":"D N S","Redis":"reddiss"}
def tts(t):
    for a,b in SAY.items(): t=t.replace(a,b)
    x=np.concatenate([c.audio_float_array for c in V.synthesize(t,SynthesisConfig(speaker_id=sid,length_scale=1.1))]); return resample_poly(x,16000,sr).astype("float32")
def trim(x):
    i=np.where(np.abs(x)>.01)[0]; return x[max(0,i[0]-160):i[-1]+320] if len(i) else x
rng=np.random.default_rng(3)
def build(t):
    """Pieces between fillers and the fillers themselves are spoken apart, so each filler's place is known."""
    parts=[p for p in re.split(r"(\{\w+\})",t) if p.strip(" ,.")]; y=[np.zeros(8000,"float32")]; F=[]; n=8000
    for p in parts:
        f=re.match(r"\{(\w+)\}",p); x=trim(tts((f[1]+"...") if f else p.strip()))
        if f: F.append([f[1].lower(),n/16000,(n+len(x))/16000])
        g=np.zeros(int(16000*(.18 if f else .12)),"float32"); y+=[x,g]; n+=len(x)+len(g)
    y.append(np.zeros(8000,"float32")); y=np.concatenate(y); y=y*.5/max(.01,np.abs(y).max()); return y+rng.normal(0,.0008,len(y)).astype("float32"),F
def save(p,x):
    with wave.open(str(p),"wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(16000); w.writeframes((np.clip(x,-1,1)*32767).astype("<i2").tobytes())
A={"a1":"So first the browser needs an address, {um} so it asks DNS for the number behind the name. Then it opens a connection, {uh} and it sends a request to the server. The server sends back a page, and {um} the browser reads it from top to bottom. It asks for the pictures and the styles too. Then the page draws, and you can press things.",
"a2":"At Harborline we had very long lines on Saturdays. {Um} people waited forty minutes for a ferry ticket. My task was to let them buy one on the phone. {Uh} I built the seat map first, because two people must never get the same seat. A seat is held for ten minutes, {um} and then it goes back. In the end the lines got shorter, and most people just showed their phone.",
"a3":"I would start with what changed last night. {Um} maybe there was a release, or a job that runs at midnight. Then I compare the numbers from yesterday and today. {Uh} if the database is slow I look at the slow queries. If it is the network I look at the size of the page. If I am not sure, I roll back first and look for the cause after that.",
"a4":"I would choose one big service. {Um} four people can not look after ten small ones. It is easier to test and easier to release. {Uh} I would still keep the parts clean inside, so we can split them later. I would change my mind when two teams start to wait for each other.",
"a5":"The bike map at Northwick showed an empty city. {Uh} the shop called us before our alerts did. In the first hour we put back the old version. The cause was {um} a file with the stations that was empty. Next time I would check the file before we use it, and {uh} keep the last good one."}
if __name__=="__main__":
    S=json.load(open(Path(__file__).resolve().parent.parent/"script.json")); T={}
    for s in S["sentences"]: x,F=build(s["text"]); save(out/f"{s['id']}.wav",x); T[s["id"]]=dict(f=F,sec=len(x)/16000)
    for k,t in A.items(): x,F=build(t); save(out/f"{k}.wav",x); T[k]=dict(f=F,sec=len(x)/16000,text=t)
    json.dump(T,open(out/"truth.json","w")); print(sum(v["sec"] for k,v in T.items() if k[0]=="s"),sum(v["sec"] for k,v in T.items() if k[0]=="a"))
