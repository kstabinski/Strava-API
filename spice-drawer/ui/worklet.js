// The audio thread in the browser: the engine plays here, in 128-sample blocks. engine.js is
// added to the same worklet first, so SpiceEngine is already defined.
/* global SpiceEngine, registerProcessor, sampleRate */
class SpiceDrawerProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.engine = SpiceEngine.createSync(new WebAssembly.Module(options.processorOptions.wasm), sampleRate);
    this.x = this.engine.x;
    this.blocks = 0;
    this.port.onmessage = e => this.message(e.data);
    this.port.postMessage({ t: 'ready' });
  }
  message(m) {
    const e = this.engine;
    switch (m.t) {
      case 'load': e.load(m.d, m.state); break;
      case 'set': e.set(m.d, m.id, m.v); break;
      case 'note': this.x.sd_note(m.d, m.vel); break;
      case 'midi': this.x.sd_midi(m.note, m.vel); break;
      case 'sample': e.loadSample(m.d, m.data, m.sr); break;
      case 'clear': e.clearSample(m.d); break;
      case 'stop': this.x.sd_stop(); break;
    }
  }
  process(inputs, outputs) {
    const out = outputs[0], n = out[0].length;
    this.x.sd_process(n);
    const mem = this.x.memory.buffer;
    out[0].set(new Float32Array(mem, this.x.sd_out(0), n));
    if (out[1]) out[1].set(new Float32Array(mem, this.x.sd_out(1), n));
    if (++this.blocks % 3 === 0) {   // meters about every 8 ms
      this.port.postMessage({ t: 'meter', peaks: new Float32Array(mem, this.x.sd_peaks(), 16).slice(), gr: new Float32Array(mem, this.x.sd_gr(), 64).slice() });
    }
    return true;
  }
}
registerProcessor('spice-drawer', SpiceDrawerProcessor);
