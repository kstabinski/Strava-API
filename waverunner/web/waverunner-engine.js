/* Waverunner's engine in the browser: the plugin's own C++ core, compiled to WebAssembly
   (waverunner-engine.wasm, from tools/build_wasm.sh). This wraps its flat interface for the audio
   worklet (waverunner-synth-worklet.js), the table worker (waverunner-tables.js) and the tests.

     const e = WaverunnerEngine.create(wasmModuleOrBytes);   // synchronous
     e.init(sampleRate); e.params(patch); e.macros(mac); e.tables(oscs); e.curves(curves);
     e.noteOn(60, 0.8); e.process(128); e.out(0); e.state();
     e.build(runNumber, track, grain) -> { oscs: [{ levels: [9 Float32Array], gain, frames }] }

   Works in a worklet, a worker, a page or Node (no TextEncoder or fetch needed). */
(function (root) {
  "use strict";
  // The C library asks for these only to print, which the engine never does.
  const wasi = { fd_write: () => 0, fd_close: () => 0, fd_seek: () => 0, proc_exit: () => 0 };

  // UTF-8 without TextEncoder (worklets don't always have it).
  function utf8(s) {
    const out = [];
    for (let i = 0; i < s.length; i++) {
      let c = s.charCodeAt(i);
      if (c >= 0xd800 && c < 0xdc00 && i + 1 < s.length) c = 0x10000 + ((c - 0xd800) << 10) + (s.charCodeAt(++i) - 0xdc00);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  const LEVELS = 9, SIZE = 2048, CURVES = ["hr", "cad", "pace", "pwr", "grade"];

  function create(wasm) {
    const mod = wasm instanceof WebAssembly.Module ? wasm : new WebAssembly.Module(wasm);
    const inst = new WebAssembly.Instance(mod, { wasi_snapshot_preview1: wasi });
    const x = inst.exports;
    if (x._initialize) x._initialize();
    const f32 = (ptr, n) => new Float32Array(x.memory.buffer, ptr, n);
    const f64 = (ptr, n) => new Float64Array(x.memory.buffer, ptr, n);
    const text = (s) => { const b = utf8(s), p = x.wr_text(b.length); new Uint8Array(x.memory.buffer, p, b.length).set(b); return b.length; };
    let st = null;
    return {
      x,
      init(sr, seed) { x.wr_init(sr, seed === undefined ? (Math.random() * 4294967295) >>> 0 : seed >>> 0); },
      params(p) { x.wr_params(text(JSON.stringify(p))); },
      // mac: { values: [4], targets: [{ id, lo, hi, curve, amts: [4] }] }; returns how many ids were unknown.
      macros(mac) { return x.wr_macros(text(JSON.stringify(mac || { values: [0, 0, 0, 0], targets: [] }))); },
      tables(oscs) {
        oscs.forEach((o, k) => {
          x.wr_table_new(k, o.frames);
          for (let l = 0; l < LEVELS; l++) f32(x.wr_table_level(k, l), o.frames * (SIZE >> l)).set(o.levels[l]);
          f32(x.wr_table_gain(k), o.frames).set(o.gain);
        });
        x.wr_tables_commit();
      },
      curves(c) {
        CURVES.forEach((name, i) => { const a = (c && c[name]) || []; if (a.length) f32(x.wr_curve(i, a.length), a.length).set(a); else x.wr_curve(i, 0); });
        x.wr_curves_commit((c && c.totalSecs) || 0);
      },
      noteOn(n, v) { x.wr_note_on(n, v); }, noteOff(n) { x.wr_note_off(n); }, allOff() { x.wr_all_off(); },
      bend(s) { x.wr_bend(s); }, wheel(v) { x.wr_wheel(v); },
      process(n) { x.wr_process(n); },
      out(c) { return f32(x.wr_out(c), 128); },
      // The engine's state, in the shape the window expects (see ui/host.js).
      state() {
        st = f32(x.wr_state(), 64);
        const lfos = [0, 1, 2, 3].map((i) => (st[9 + 3 * i] ? [st[7 + 3 * i], st[8 + 3 * i]] : null));
        const np = x.wr_pic_points(), pics = f32(x.wr_lfo_pics(), 4 * np);
        const lfoPics = [0, 1, 2, 3].map((i) => Array.from(pics.subarray(i * np, (i + 1) * np), (v) => Math.round(v * 1000) / 1000));
        return { pos: st[0], voices: st[1], cut: st[2], res: st[3], posMod: st[4], cutMod: st[5], resMod: st[6], lfos, lfoPics,
          env1: [st[19], st[20]], env2: [st[21], st[22]], env3: [st[23], st[24]], macrosNow: [st[25], st[26], st[27], st[28]] };
      },
      // The six oscillators' tables for a track, built by the plugin's TableBuilder.
      build(run, track, grain) {
        const n = track.lat.length, p = x.wr_track(n), a = f64(p, 3 * n);
        a.set(track.lat, 0); a.set(track.lng, n); a.set(track.alt && track.alt.length === n ? track.alt : new Float64Array(n), 2 * n);
        x.wr_build(run, n, grain, p);
        const oscs = [];
        for (let k = 0; k < 6; k++) {
          const frames = x.wr_built_frames(k), levels = [];
          for (let l = 0; l < LEVELS; l++) levels.push(f32(x.wr_built_level(k, l), frames * (SIZE >> l)).slice());
          oscs.push({ levels, gain: f32(x.wr_built_gain(k), frames).slice(), frames });
        }
        return { oscs };
      },
      fieldKnown(id) { return !!x.wr_field_known(text(id)); },
    };
  }

  const api = { create };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.WaverunnerEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
