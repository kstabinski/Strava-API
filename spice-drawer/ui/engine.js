// The engine (spice-engine.wasm) from JavaScript: loading it, its tables, and turning a kit's
// drawers into settings. The page, the audio thread and the tests all use this file.
(function (root) {
  const wasi = new Proxy({}, { get: () => () => 0 });   // the engine never prints or opens files

  function decodeTable(x) {
    const ptr = x.sd_table(), len = x.sd_table_len();
    const bytes = new Uint8Array(x.memory.buffer, ptr, len);
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[i]);
    const t = JSON.parse(s);
    t.byId = {};
    t.params.forEach((p, i) => {
      p.index = i;
      if (p.options) p.options = p.options.split('|');
      t.byId[p.id] = p;
    });
    return t;
  }

  // Knob value <-> 0..1, as the engine's curves.
  function norm(d, v) {
    if (d.max === d.min) return 0;
    const n = d.curve === 'log' ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min);
    return Math.min(1, Math.max(0, n));
  }
  function denorm(d, n) {
    n = Math.min(1, Math.max(0, n));
    const v = d.curve === 'log' ? d.min * Math.pow(d.max / d.min, n) : d.min + (d.max - d.min) * n;
    return d.curve === 'int' || d.curve === 'enum' ? Math.round(v) : v;
  }

  // A kit's drawer (a generator, the settings that differ from the defaults, effects by name)
  // as every setting's value, by id.
  function expandDrawer(t, preset) {
    const values = {};
    for (const p of t.params) values[p.id] = p.def;
    if (!preset || !preset.gen || preset.gen === 'Empty') return { gen: 'Empty', name: '', notes: '', values };
    for (const [id, v] of Object.entries(preset.set || {})) {
      const p = t.byId[id];
      if (!p) continue;
      values[id] = typeof v === 'string' && p.options ? Math.max(0, p.options.indexOf(v)) + p.min : v;
    }
    (preset.fx || []).forEach((fx, s) => {
      const kind = t.fx.findIndex(k => k.name === fx.kind);
      if (kind < 0) return;
      setFxKind(t, values, s, kind);
      t.fx[kind].knobs.forEach((k, j) => {
        if (fx[k.name] != null) values[`fx${s + 1}_${'abcdef'[j]}`] = norm(k, fx[k.name]);
      });
    });
    return { gen: preset.gen, name: preset.name || preset.gen, notes: preset.notes || '', values };
  }
  // A slot's kind, with that kind's default knobs.
  function setFxKind(t, values, s, kind) {
    values[`fx${s + 1}_kind`] = kind;
    const knobs = t.fx[kind].knobs;
    for (let j = 0; j < 6; j++) values[`fx${s + 1}_${'abcdef'[j]}`] = j < knobs.length ? norm(knobs[j], knobs[j].def) : 0;
  }

  class SpiceEngine {
    static compile(bytes) { return WebAssembly.compile(bytes); }
    static async create(module, sr) {
      const inst = await WebAssembly.instantiate(module, { wasi_snapshot_preview1: wasi });
      return new SpiceEngine(inst, sr);
    }
    static createSync(module, sr) {
      return new SpiceEngine(new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi }), sr);
    }
    constructor(inst, sr) {
      this.x = inst.exports;
      if (this.x._initialize) this.x._initialize();   // runs the C++ static constructors
      this.sr = sr;
      this.x.sd_init(sr);
      this.table = decodeTable(this.x);
      this.gens = this.table.gens.map(g => g.name);
    }
    f32(ptr, n) { return new Float32Array(this.x.memory.buffer, ptr, n); }
    // Every setting of a drawer at once.
    load(d, state) {
      this.x.sd_set_gen(d, Math.max(0, this.gens.indexOf(state.gen)));
      for (const p of this.table.params) this.x.sd_set(d, p.index, state.values[p.id] ?? p.def);
    }
    set(d, id, v) { const p = this.table.byId[id]; if (p) this.x.sd_set(d, p.index, v); }
    render(d, vel, tap, maxSec) {
      const max = Math.ceil((maxSec || 4) * this.sr);
      const n = this.x.sd_render(d, vel, tap, max);
      return { L: this.f32(this.x.sd_render_buf(0), n).slice(), R: this.f32(this.x.sd_render_buf(1), n).slice(), sr: this.sr };
    }
    modes(d) {
      const n = this.x.sd_modes(d), s = this.f32(this.x.sd_scratch(), n * 3), out = [];
      for (let i = 0; i < n; i++) out.push({ freq: s[3 * i], amp: s[3 * i + 1], t60: s[3 * i + 2] });
      return out;
    }
    envelope(d, which, n) {
      const ms = this.x.sd_envelope(d, which, n);
      return { ms, v: this.f32(this.x.sd_scratch(), n).slice() };
    }
    eq(d, freqs) {
      this.f32(this.x.sd_scratch(), freqs.length).set(freqs);
      this.x.sd_eq(d, freqs.length);
      return this.f32(this.x.sd_scratch(), freqs.length).slice();
    }
    loadSample(d, data, sr) {
      const ptr = this.x.sd_sample_alloc(data.length);
      this.f32(ptr, data.length).set(data);
      this.x.sd_sample_commit(d, sr);
    }
    clearSample(d) { this.x.sd_sample_clear(d); }
  }

  const api = { SpiceEngine, expandDrawer, setFxKind, norm, denorm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : (typeof globalThis !== 'undefined' ? globalThis : this));
