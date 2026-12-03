/* Waverunner's audio thread in the browser: the plugin's C++ engine, compiled to WebAssembly,
   playing in 128-sample blocks. waverunner-engine.js is added to the worklet first, so
   WaverunnerEngine is already defined; the page passes the compiled module (or its bytes) as
   processorOptions.wasm.

   The window talks to it as it would to the plugin: params, macros, tables, curves, noteOn,
   noteOff, allOff, bend, wheel in; "state" out, about 30 times a second. */
/* global WaverunnerEngine, registerProcessor, sampleRate */
class WaverunnerSynth extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.e = WaverunnerEngine.create(options.processorOptions.wasm);
    this.e.init(sampleRate, options.processorOptions.seed);   // a random seed unless the tests give one
    this.hasMacros = false;
    this.peak = [0, 0];
    this.sincePost = 0;
    this.port.onmessage = ({ data }) => this.onMessage(data);
  }

  onMessage(m) {
    const e = this.e;
    if (m.type === "params") e.params(m.p);
    else if (m.type === "macros") { e.macros(m.mac); this.hasMacros = !!m.mac; }
    else if (m.type === "tables") e.tables(m.oscs);
    else if (m.type === "curves") e.curves(m.curves);
    else if (m.type === "noteOn") e.noteOn(m.note, m.vel);
    else if (m.type === "noteOff") e.noteOff(m.note);
    else if (m.type === "allOff") e.allOff();
    else if (m.type === "bend") e.bend(m.value);
    else if (m.type === "wheel") e.wheel(m.value);
  }

  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length, e = this.e;
    e.process(n);
    const L = e.out(0), R = e.out(1);
    for (let i = 0; i < n; i++) {
      const l = L[i], r = R[i];
      out[0][i] = l;
      if (out[1]) out[1][i] = r;
      const al = l < 0 ? -l : l, ar = r < 0 ? -r : r;
      if (al > this.peak[0]) this.peak[0] = al;
      if (ar > this.peak[1]) this.peak[1] = ar;
    }
    this.sincePost += n / sampleRate;
    if (this.sincePost > 1 / 30) {
      this.sincePost = 0;
      const s = e.state();
      if (!this.hasMacros) delete s.macrosNow;
      else s.peak = this.peak;
      this.port.postMessage({ type: "state", ...s });
      this.peak = [0, 0];
    }
    return true;
  }
}
registerProcessor("waverunner-synth", WaverunnerSynth);
