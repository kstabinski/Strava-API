// The plugin's stand-in when the window runs in a browser (the website): the engine plays in an
// AudioWorklet, and a second copy on the page draws (single hits, modes, envelopes, the EQ).
// The plugin will answer the same calls from C++.
/* global SpiceEngine */
(function (root) {
  class BrowserHost {
    static async create() {
      const res = await fetch('spice-engine.wasm');
      if (!res.ok) throw new Error('The engine did not load (' + res.status + ')');
      const bytes = await res.arrayBuffer();
      const mod = await SpiceEngine.compile(bytes);
      const draw = await SpiceEngine.create(mod, 48000);
      return new BrowserHost(bytes, draw);
    }
    constructor(bytes, draw) {
      this.bytes = bytes;
      this.draw = draw;                  // the copy that draws
      this.table = draw.table;
      this.states = new Array(16).fill(null);
      this.samples = new Array(16).fill(null);
      this.ctx = null; this.node = null; this.starting = null;
      this.meterCbs = [];
      this.kind = 'browser';
    }
    // Audio starts on the first click or key (browsers require it).
    start() {
      if (this.starting) return this.starting;
      this.starting = (async () => {
        const Ctx = root.AudioContext || root.webkitAudioContext;
        const ctx = new Ctx({ latencyHint: 'interactive' });
        await ctx.audioWorklet.addModule('engine.js');
        await ctx.audioWorklet.addModule('worklet.js');
        const node = new AudioWorkletNode(ctx, 'spice-drawer', {
          numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2],
          processorOptions: { wasm: this.bytes },
        });
        await new Promise(res => { node.port.onmessage = e => { if (e.data.t === 'ready') res(); }; });
        node.port.onmessage = e => { if (e.data.t === 'meter') for (const cb of this.meterCbs) cb(e.data); };
        node.connect(ctx.destination);
        this.ctx = ctx; this.node = node;
        this.states.forEach((s, d) => { if (s) node.port.postMessage({ t: 'load', d, state: s }); });
        this.samples.forEach((s, d) => { if (s) node.port.postMessage({ t: 'sample', d, data: s.data, sr: s.sr }); });
      })();
      return this.starting;
    }
    get running() { return !!this.node; }
    post(m) { if (this.node) this.node.port.postMessage(m); }

    load(d, state) {
      this.states[d] = JSON.parse(JSON.stringify(state));
      this.draw.load(d, state);
      this.post({ t: 'load', d, state });
    }
    set(d, id, v) {
      if (this.states[d]) this.states[d].values[id] = v;
      this.draw.set(d, id, v);
      this.post({ t: 'set', d, id, v });
    }
    async play(d, vel) {
      await this.start();
      if (this.ctx.state !== 'running') await this.ctx.resume();
      this.post({ t: 'note', d, vel });
    }
    stop() { this.post({ t: 'stop' }); }
    loadSample(d, data, sr, name) {
      this.samples[d] = { data, sr, name };
      this.draw.loadSample(d, data, sr);
      this.post({ t: 'sample', d, data, sr });
    }
    clearSample(d) { this.samples[d] = null; this.draw.clearSample(d); this.post({ t: 'clear', d }); }
    onMeter(cb) { this.meterCbs.push(cb); }

    // Drawing: computed on the page's copy.
    render(d, vel, tap, maxSec) { return this.draw.render(d, vel, tap, maxSec); }
    modes(d) { return this.draw.modes(d); }
    envelope(d, which, n) { return this.draw.envelope(d, which, n); }
    eq(d, freqs) { return this.draw.eq(d, freqs); }

    // Audio files for the noise source: decoded at the page's sample rate, mixed to mono.
    async decodeAudio(file) {
      const buf = await file.arrayBuffer();
      const Ctx = root.OfflineAudioContext || root.webkitOfflineAudioContext;
      const ctx = new Ctx(1, 1, 48000);
      const audio = await ctx.decodeAudioData(buf);
      const n = Math.min(audio.length, audio.sampleRate * 20);
      const mono = new Float32Array(n);
      for (let c = 0; c < audio.numberOfChannels; c++) {
        const ch = audio.getChannelData(c);
        for (let i = 0; i < n; i++) mono[i] += ch[i] / audio.numberOfChannels;
      }
      return { data: mono, sr: audio.sampleRate };
    }

    // MIDI from a controller (Web MIDI): notes 36 to 51 play the drawers.
    async connectMidi(onNote) {
      if (!navigator.requestMIDIAccess) throw new Error('This browser has no Web MIDI');
      const access = await navigator.requestMIDIAccess();
      const hook = input => {
        input.onmidimessage = async ev => {
          const [st, note, vel] = ev.data;
          if ((st & 0xf0) === 0x90 && vel > 0) {
            await this.start();
            if (this.ctx.state !== 'running') await this.ctx.resume();
            this.post({ t: 'midi', note, vel });
            onNote && onNote(note - 36, vel / 127);
          }
        };
      };
      access.inputs.forEach(hook);
      access.onstatechange = e => { if (e.port.type === 'input' && e.port.state === 'connected') hook(e.port); };
      return [...access.inputs.values()].map(i => i.name);
    }
  }
  root.BrowserHost = BrowserHost;
})(typeof self !== 'undefined' ? self : this);
