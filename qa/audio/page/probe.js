// Mic level probe: getUserMedia -> AnalyserNode, RMS (dBFS) every 10 ms on the audio clock.
// window.probe.start() resolves when the track is live; window.probe.samples holds [ms, dB] pairs,
// ms counted from the first sample after the track went live.
window.probe = {
  samples: [],
  async start() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });
    const ctx = new AudioContext();
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 512; // 32 ms window at 16 kHz input resampled to the context rate
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    const t0 = performance.now();
    this.label = stream.getAudioTracks()[0].label;
    this.rate = ctx.sampleRate;
    setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) + 1e-9);
      this.samples.push([Math.round(performance.now() - t0), Math.round(db * 10) / 10]);
    }, 10);
    document.getElementById('state').textContent = 'listening';
    return { label: this.label, rate: this.rate };
  },
};
