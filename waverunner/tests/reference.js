#!/usr/bin/env node
/* Renders reference output with the engine the website plays: the plugin's C++ core compiled to
   WebAssembly (web/waverunner-engine.wasm), driven through the website's own worklet and table
   worker, for the parity test to compare against the native build:

     node tests/reference.js <out dir>

   Writes <out dir>/scenarios.json (what to play), <out dir>/*.f32 (the website's audio, left
   then right, 32-bit float), tables-*.f32 (every oscillator's band-limited tables and gains)
   and curves.json (heart rate / pace curves). Each scenario's engine gets the seed the native
   one gets, so the analog drift, random LFOs and noise line up too. If the C++ changes and the
   .wasm isn't rebuilt (tools/build_wasm.sh), the parity test fails. */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const here = __dirname, web = path.join(here, "../web"), out = process.argv[2];
if (!out) { console.error("usage: node tests/reference.js <out dir>"); process.exit(2); }
fs.mkdirSync(out, { recursive: true });
const src = (f) => fs.readFileSync(path.join(web, f), "utf8");
const SR = 48000, BLOCK = 128, SEED = 12345;

// ---- the synth's code, each in its own sandbox --------------------------------------------------
const coreCtx = vm.createContext({});
coreCtx.self = coreCtx;
vm.runInContext(src("waverunner-core.js"), coreCtx);
const W = coreCtx.WaverunnerCore;

const wasmBytes = fs.readFileSync(path.join(web, "waverunner-engine.wasm"));
const wasmModule = new WebAssembly.Module(wasmBytes);

// The website's table worker, as a page loads it (its fetch of the engine answered from disk).
function tableWorker() {
  const ctx = vm.createContext({ WebAssembly, Float32Array, Float64Array, Uint8Array });
  ctx.self = ctx;
  ctx.importScripts = (f) => vm.runInContext(src(f), ctx);
  ctx.fetch = async (f) => ({ ok: true, arrayBuffer: async () => fs.readFileSync(path.join(web, f)) });
  let reply = null;
  ctx.postMessage = (m) => { reply = m; };
  vm.runInContext(src("waverunner-tables.js"), ctx);
  let req = 0;
  return async (run, grain) => {
    await ctx.onmessage({ data: { reqId: ++req, id: run.id, track: { lat: run.track.lat, lng: run.track.lng, alt: run.track.alt }, grain } });
    if (reply.type !== "tables") throw new Error(reply.message);
    if (reply.engine !== "wasm") throw new Error("the table worker didn't use the WebAssembly engine");
    return reply.oscs;
  };
}

// The website's audio worklet, with the engine module it's given.
function newSynth(seed) {
  const ctx = vm.createContext({ sampleRate: SR, WebAssembly, Float32Array, Float64Array, Uint8Array });
  vm.runInContext(`class AudioWorkletProcessor { constructor() { this.port = { postMessage() {}, onmessage: null }; } }
    function registerProcessor(name, cls) { globalThis.__proc = cls; }`, ctx);
  vm.runInContext(src("waverunner-engine.js"), ctx);
  vm.runInContext(src("waverunner-synth-worklet.js"), ctx);
  return new ctx.__proc({ processorOptions: { wasm: wasmModule, seed } });
}

// ---- data -----------------------------------------------------------------------------------
const data = JSON.parse(fs.readFileSync(path.join(here, "../data/waverunner.json"), "utf8"));
data.runs.forEach((r) => { r.track = W.decodeTrack(r.track); });
const runs = Object.fromEntries(data.runs.map((r) => [r.id, r]));
// The factory presets (presets/*.waverunner), each over Init.
const presetDir = path.join(here, "../presets");
const presets = fs.readdirSync(presetDir).filter((f) => f.endsWith(".waverunner")).sort()
  .map((f) => JSON.parse(fs.readFileSync(path.join(presetDir, f), "utf8")));
const INIT = presets.find((p) => p.name === "Init").patch;
const merge = (base, over) => {
  const o = JSON.parse(JSON.stringify(base));
  (function walk(a, b) { for (const k in b) { if (b[k] && typeof b[k] === "object" && !Array.isArray(b[k]) && a[k]) walk(a[k], b[k]); else if (Array.isArray(b[k])) b[k].forEach((v, i) => { if (v && typeof v === "object") walk(a[k][i], v); else a[k][i] = v; }); else a[k] = b[k]; } })(o, over);
  return o;
};
const curvesOf = (run) => {
  const b = W.bodyCurves(run.track, 512), f32 = (a) => (a ? Float32Array.from(a) : null);
  return { body: b, curves: { hr: f32(b.hr), cad: f32(b.cad), pace: f32(b.pace), pwr: f32(b.pwr), grade: f32(b.grade), totalSecs: b.totalSecs || 0 } };
};

// ---- tables and curves ----------------------------------------------------------------------
const writeF32 = (file, chunks) => {
  const total = chunks.reduce((s, c) => s + c.length, 0), buf = new Float32Array(total);
  let o = 0;
  for (const c of chunks) { buf.set(c, o); o += c.length; }
  fs.writeFileSync(path.join(out, file), Buffer.from(buf.buffer));
};
(async () => {
// Every knob a macro can drive (ui/macro-targets.js) must be one the engine's macros know.
{
  const T = require(path.join(here, "../ui/macro-targets.js")), probe = vm.createContext({ WebAssembly, Float32Array, Float64Array, Uint8Array });
  vm.runInContext(src("waverunner-engine.js"), probe);
  const e = probe.WaverunnerEngine.create(wasmModule), unknown = Object.keys(T).filter((id) => !e.fieldKnown(id));
  if (unknown.length) throw new Error("the engine's macros don't know: " + unknown.join(", "));
  console.log(`Macros: all ${Object.keys(T).length} knobs a macro can drive are known to the engine`);
}
const tableChecks = [];
const worker = tableWorker();
for (const [id, grain] of [["cherry-blossom", 0.05], ["eugene", 0.05], ["marine-corps", 0.05], ["philly", 0.05], ["eugene", 0.01], ["eugene", 0.4], ["cherry-blossom", 1], ["eugene", 1]]) {
  const oscs = await worker(runs[id], grain), chunks = [];
  for (const o of oscs) { chunks.push(...o.levels, o.gain); }
  const file = `tables-${id}-${grain}.f32`;
  writeF32(file, chunks);
  tableChecks.push({ run: id, grain, file });
}
const curves = {};
for (const id in runs) {
  const b = W.bodyCurves(runs[id].track, 512);
  curves[id] = { time: b.time, hr: b.hr, cad: b.cad, pace: b.pace, pwr: b.pwr, grade: b.grade, totalSecs: b.totalSecs };
}
fs.writeFileSync(path.join(out, "curves.json"), JSON.stringify(curves));

// ---- audio scenarios ------------------------------------------------------------------------
// The same phrase for every patch: a chord, a lower note under it (overlapping, so mono and legato
// patches glide), then releases, and a tail for the envelopes and effects.
const phrase = [
  { block: 0, type: "noteOn", note: 60, vel: 0.8 }, { block: 0, type: "noteOn", note: 64, vel: 0.65 }, { block: 0, type: "noteOn", note: 67, vel: 0.9 },
  { block: 150, type: "noteOn", note: 48, vel: 0.5 },
  { block: 250, type: "noteOff", note: 60 }, { block: 250, type: "noteOff", note: 64 }, { block: 250, type: "noteOff", note: 67 },
  { block: 330, type: "noteOff", note: 48 },
];
const runIds = Object.keys(runs);
const scenarios = presets.map((p, i) => ({ name: "preset: " + p.name, run: runIds[i % runIds.length], patch: merge(INIT, p.patch), events: phrase, blocks: 480 }));
const custom = (name, run, over, events, blocks = 480) => scenarios.push({ name, run, patch: merge(INIT, over), events, blocks });
custom("run shapes as LFOs", "eugene", {
  lfo: [{ shape: "w0", rate: 3, dest: "pos", amt: 0.4 }, { shape: "w4", rate: 1.5, dest: "cutoff", amt: 0.3, retrig: true },
    { shape: "m:hr", rate: 2, dest: "pitch", amt: 0.02 }, { shape: "m:pace", rate: 0.7, dest: "pan", amt: 0.6, sync: true, div: "1/8T" }],
  osc: [{}, {}, { on: true }, { on: true, level: 0.3 }, {}, { on: true, level: 0.3, uni: 4 }], bpm: 97 }, phrase);
custom("a section wave as an LFO while Position moves", "lake-serene", {
  lfo: [{ shape: "tri", rate: 1.1, dest: "pos", amt: 0.35 }, { shape: "w0", rate: 2.5, dest: "cutoff", amt: 0.4 }, { shape: "w1", rate: 4, dest: "pitch", amt: 0.01, retrig: true }, {}],
  pos: 0.4, grain: 0.04 }, phrase);
custom("warp: sync, bend, mirror, quantize", "eugene", {
  osc: [{ warp: "sync", warpAmt: 0.6 }, { warp: "bend", warpAmt: 0.7 }, { on: true, warp: "mirror", warpAmt: 0.8 }, { on: true, level: 0.3, warp: "quantize", warpAmt: 0.5 }, {}, {}] }, phrase);
custom("warp: FM, ring and AM, from oscillators on and off, and the sub", "lake-serene", {
  osc: [{ warp: "fm", warpAmt: 0.5, warpSrc: 1 }, { warp: "ring", warpAmt: 0.7, warpSrc: 6 }, { on: true, warp: "am", warpAmt: 0.9, warpSrc: 4 }, {}, {}, {}], sub: { level: 0.2, oct: -1 } }, phrase);
custom("warp: FM, ring and AM from the noise (dark and bright), the noise itself off", "eugene", {
  osc: [{ warp: "fm", warpAmt: 0.4, warpSrc: 7 }, { on: true, level: 0.4, warp: "ring", warpAmt: 0.6, warpSrc: 7 }, { on: true, level: 0.3, warp: "am", warpAmt: 0.8, warpSrc: 7 }, {}, {}, {}],
  noise: { level: 0, color: 0.25 }, lfo: [{ shape: "w0", rate: 2, dest: "cutoff", amt: 0.4 }, { shape: "tri", rate: 0.5, dest: "pos", amt: 0.2 }, {}, {}] }, phrase);
custom("warp: FM from bright noise, with the noise playing too", "hiei", {
  osc: [{ warp: "fm", warpAmt: 0.8, warpSrc: 7, uni: 3 }, {}, {}, { on: true, level: 0.3, warp: "fm", warpAmt: 0.3, warpSrc: 7 }, {}, {}], noise: { level: 0.15, color: 0.9 } }, phrase);
custom("warp: FM from an oscillator that's off, while Position moves", "hiei", {
  lfo: [{ shape: "tri", rate: 1, dest: "pos", amt: 0.3 }, {}, {}, {}], osc: [{ warp: "fm", warpAmt: 0.9, warpSrc: 3 }, { warp: "sync", warpAmt: 1, uni: 3 }, {}, {}, {}, {}] }, phrase);
custom("warped oscillator waves as LFOs (every warp, Position moving)", "eugene", {
  lfo: [{ shape: "w0", rate: 2.2, dest: "cutoff", amt: 0.5 }, { shape: "w3", rate: 1.3, dest: "pitch", amt: 0.02, retrig: true },
    { shape: "w2", rate: 3.1, dest: "pan", amt: 0.7 }, { shape: "tri", rate: 0.9, dest: "pos", amt: 0.3 }],
  osc: [{ on: true, warp: "fm", warpAmt: 0.7, warpSrc: 4, semi: 7 }, { warp: "bend", warpAmt: 0.6 }, { warp: "ring", warpAmt: 0.8, warpSrc: 6 },
    { on: true, level: 0.3, warp: "am", warpAmt: 0.6, warpSrc: 1 }, { warp: "sync", warpAmt: 0.5 }, {}], sub: { oct: -2 } }, phrase);
custom("warped oscillator waves as LFOs (mirror, quantize, sync, bend)", "hiei", {
  lfo: [{ shape: "w0", rate: 1.7, dest: "cutoff", amt: 0.4 }, { shape: "w1", rate: 2.4, dest: "pos", amt: 0.2 },
    { shape: "w4", rate: 0.8, dest: "pitch", amt: 0.015, retrig: true }, { shape: "w5", rate: 1.9, dest: "vol", amt: 0.4 }],
  osc: [{ on: true, warp: "mirror", warpAmt: 0.9 }, { warp: "quantize", warpAmt: 0.7 }, {}, {}, { warp: "sync", warpAmt: 0.8 }, { warp: "bend", warpAmt: 1 }] }, phrase);
custom("LFOs over the activity's length (one free, one key-synced)", "cherry-blossom", {
  lfo: [{ shape: "m:hr", sync: true, div: "Activity", dest: "cutoff", amt: 0.6 }, { shape: "w4", sync: true, div: "Activity", dest: "pitch", amt: 0.05, retrig: true },
    { shape: "saw", sync: true, div: "1/8", dest: "pan", amt: 0.5 }, {}], osc: [{ on: true }, {}, {}, { on: true, level: 0.4 }, {}, {}] }, phrase);
custom("effects: EQ, phaser, flanger, bitcrush (then reordered mid-phrase)", "philly", {
  osc: [{}, {}, { on: true, level: 0.5 }, {}, {}, {}],
  fx: { slots: ["eq", "phaser", "flanger", "crush"], eq: { on: true, low: 6, mid: -4.5, high: 9 }, phaser: { on: true, rate: 0.8, color: 0.7, mix: 1 },
    flanger: { on: true, rate: 0.35, fb: 0.6, mix: 0.8 }, crush: { on: true, bits: 5.5, rate: 7000, mix: 0.7 } } },
  [...phrase, { block: 200, type: "params", patch: { fx: { slots: ["crush", "flanger", "eq", "phaser"] } } }]);
custom("effects: tape and compressor before delay and reverb", "eugene", {
  fx: { slots: ["tape", "comp", "delay", "reverb"], tape: { on: true, wow: 0.8, drive: 0.7, tone: 0.3 }, comp: { on: true, amount: 0.8, release: 0.08, mix: 0.75 },
    delay: { on: true, mix: 0.3 }, reverb: { on: true, mix: 0.3 } } }, phrase);
custom("effects: reverb first, distortion last", "cherry-blossom", {
  fx: { slots: ["reverb", "chorus", "delay", "dist"], reverb: { on: true, size: 0.8, mix: 0.4 }, chorus: { on: true }, dist: { on: true, drive: 0.8, mix: 0.7 } } }, phrase);
custom("effects: a type in two slots runs once; EQ cuts, bitcrush at full rate", "hiei", {
  fx: { slots: ["eq", "eq", "crush", "comp"], eq: { on: true, low: -12, mid: 12, high: -7 }, crush: { on: true, bits: 12, rate: 48000, mix: 1 }, comp: { on: true, amount: 0.3, release: 0.6, mix: 1 } } }, phrase);
custom("effect headers: hard distortion, 4-voice chorus, synced phaser (8 stages), synced flanger", "eugene", {
  fx: { slots: ["dist", "chorus", "phaser", "flanger"], dist: { on: true, type: "hard", drive: 0.6, mix: 0.8 }, chorus: { on: true, voices: 4, depth: 0.8, mix: 0.6 },
    phaser: { on: true, sync: true, div: "1/8", stages: 8, color: 0.6 }, flanger: { on: true, sync: true, div: "1/4D", fb: 0.5, mix: 0.7 } }, bpm: 104 },
  [...phrase, { block: 200, type: "params", patch: { fx: { dist: { type: "fold", drive: 0.9 }, phaser: { stages: 4 } } } }]);
custom("effect headers: EQ frequencies and Q, reverb pre-delay, tape mix", "philly", {
  fx: { slots: ["eq", "tape", "delay", "reverb"], eq: { on: true, low: 7, lowFreq: 300, mid: -6, midFreq: 2400, midQ: 2.5, high: 5, highFreq: 11000 },
    tape: { on: true, wow: 0.6, drive: 0.5, tone: 0.4, mix: 0.6 }, reverb: { on: true, pre: 0.08, size: 0.7, mix: 0.35 } } }, phrase);
custom("effect headers: compressor attack, ratios, release, auto gain off and on", "hiei", {
  osc: [{ on: true, level: 0.9 }, { on: true, level: 0.7 }, {}, {}, {}, {}],
  fx: { slots: ["comp", "chorus", "delay", "reverb"], comp: { on: true, amount: 0.7, attack: 0.03, release: 0.25, ratio: 10, auto: false, mix: 0.9 } } },
  [...phrase, { block: 120, type: "params", patch: { fx: { comp: { ratio: 2, auto: true, attack: 0.0005 } } } }]);
custom("power and grade as LFOs", "eugene", {
  lfo: [{ shape: "m:pwr", rate: 1.2, dest: "cutoff", amt: 0.35 }, { shape: "m:grade", rate: 0.8, dest: "pos", amt: 0.3, retrig: true }, {}, {}],
  osc: [{ on: true }, { on: true, level: 0.4 }, {}, {}, {}, {}] }, phrase);
custom("grade on a steep hike", "hiei", {
  lfo: [{ shape: "m:grade", rate: 2, dest: "pitch", amt: 0.01 }, { shape: "m:pwr", rate: 1, dest: "cutoff", amt: 0.5 }, {}, {}] }, phrase);
custom("high-pass, then band-pass", "philly", { filter: { type: "hp12", cutoff: 900, res: 0.6, drive: 0.5 } },
  [...phrase, { block: 200, type: "params", patch: { filter: { type: "bp12", cutoff: 1500, res: 0.7, drive: 0 } } }]);
custom("sub, noise and velocity", "cherry-blossom", { sub: { level: 0.5, oct: -2 }, noise: { level: 0.3, color: 0.7 }, vel: { amp: 1, cut: 0.8 }, analog: 1 },
  [{ block: 0, type: "noteOn", note: 57, vel: 0.2 }, { block: 60, type: "noteOn", note: 69, vel: 1 }, { block: 120, type: "noteOff", note: 57 },
    { block: 200, type: "noteOff", note: 69 }, { block: 220, type: "noteOn", note: 45, vel: 0.6 }, { block: 300, type: "noteOff", note: 45 }]);
custom("pitch bend and mod wheel", "marine-corps", { glide: 0.05 },
  [...phrase, { block: 80, type: "bend", value: 2 }, { block: 160, type: "wheel", value: 0.7 }, { block: 240, type: "bend", value: -1.5 }]);
custom("grain change mid-note (table crossfade)", "eugene", {},
  [...phrase, { block: 120, type: "params", patch: { grain: 0.2 } }, { block: 120, type: "tables", grain: 0.2 }]);
custom("voice stealing at a cap of 4", "philly", { cap: 4, env1: { r: 1.5 } },
  [60, 62, 64, 65, 67, 69].map((n, i) => ({ block: i * 30, type: "noteOn", note: n, vel: 0.7 }))
    .concat([60, 62, 64, 65, 67, 69].map((n) => ({ block: 260, type: "noteOff", note: n }))));
custom("ladder at full resonance", "cherry-blossom", { filter: { type: "ladder", cutoff: 800, res: 0.98, drive: 0.8 }, voices: "mono" }, phrase);
custom("notch, then comb following the note", "eugene", { filter: { type: "notch", cutoff: 1200, res: 0.5, drive: 0.3 } },
  [...phrase, { block: 200, type: "params", patch: { filter: { type: "comb", cutoff: 261.6, res: 0.9, drive: 0, keytrack: 1 } } }]);
custom("comb with a cutoff LFO and full drive", "philly", { filter: { type: "comb", cutoff: 90, res: 0.98, drive: 1, keytrack: 0 },
  lfo: [{ shape: "tri", rate: 2.3, dest: "cutoff", amt: 0.6 }] }, phrase);
custom("formant talking (LFO on cutoff)", "cherry-blossom", { filter: { type: "formant", cutoff: 600, res: 0.7, drive: 0.4 },
  lfo: [{ shape: "sine", rate: 1.7, dest: "cutoff", amt: 0.5 }] }, phrase);
custom("two mod envelopes: a pitch drop and a resonance sweep", "marine-corps", {
  env2: { a: 0.001, d: 0.4, s: 0.1, r: 0.3, dest: "cutoff", amt: 0.5 }, env3: { a: 0.001, d: 0.08, s: 0, r: 0.1, dest: "pitch", amt: -0.15 } },
  [...phrase, { block: 200, type: "params", patch: { env3: { a: 0.3, d: 0.5, s: 0.4, r: 0.6, dest: "res", amt: 0.6 } } }]);
custom("distortion, then the other effects", "philly", {
  fx: { dist: { on: true, drive: 0.8, tone: 0.45, mix: 0.85 }, chorus: { on: true, mix: 0.4 }, reverb: { on: true, mix: 0.3 } } }, phrase);
custom("section metrics as LFOs while Position moves (heart rate, speed, power, grade)", "eugene", {
  lfo: [{ shape: "s:hr", rate: 2.3, dest: "cutoff", amt: 0.5 }, { shape: "s:pace", rate: 1.7, dest: "pitch", amt: 0.02, retrig: true },
    { shape: "s:pwr", rate: 3, dest: "pan", amt: 0.8 }, { shape: "tri", rate: 0.9, dest: "pos", amt: 0.3 }], grain: 0.04 },
  [...phrase, { block: 200, type: "params", patch: { lfo: [{ shape: "s:grade" }, {}, {}, {}], grain: 0.2 } }, { block: 200, type: "tables", grain: 0.2 }]);
custom("section metrics driving Position (the loop), cadence and grade on a hike", "hiei", {
  lfo: [{ shape: "s:cad", rate: 2, dest: "cutoff", amt: 0.6 }, { shape: "s:grade", rate: 1.1, dest: "vol", amt: 0.5, retrig: true },
    { shape: "s:hr", rate: 0.7, dest: "pos", amt: 0.25 }, { shape: "s:pace", rate: 2.5, dest: "res", amt: 0.4 }] }, phrase);
custom("Mirror on whole-activity shapes (free and key-synced), and off", "cherry-blossom", {
  lfo: [{ shape: "m:hr", rate: 3, dest: "cutoff", amt: 0.5, mirror: true }, { shape: "w4", rate: 2.2, dest: "pitch", amt: 0.03, retrig: true, mirror: true },
    { shape: "m:pace", rate: 2.7, dest: "pan", amt: 0.6, mirror: false }, { shape: "w5", rate: 1.3, dest: "vol", amt: 0.4, mirror: true }],
  osc: [{ on: true }, {}, {}, { on: true, level: 0.4 }, {}, {}] }, phrase);
custom("Out and back on basic and section shapes (saw, ramp of a section, a section metric)", "eugene", {
  lfo: [{ shape: "saw", rate: 2.5, dest: "cutoff", amt: 0.5, mirror: true }, { shape: "w1", rate: 1.8, dest: "pitch", amt: 0.03, retrig: true, mirror: true },
    { shape: "s:hr", rate: 2.2, dest: "pan", amt: 0.7, mirror: true }, { shape: "square", rate: 1.1, dest: "vol", amt: 0.3, mirror: true }] }, phrase);
custom("Pack: unison copies and chord notes along the route, Position moving", "marine-corps", {
  pack: 0.7, osc: [{ uni: 5, detune: 0.2 }, { uni: 7, detune: 0.15, spread: 0.9 }, { on: true, uni: 3 }, {}, {}, {}],
  lfo: [{ shape: "tri", rate: 0.8, dest: "pos", amt: 0.2 }, {}, {}, {}] },
  [...phrase, { block: 220, type: "params", patch: { pack: 0.25 } }]);
custom("unsynced delay, chorus and reverb", "eugene", {
  fx: { chorus: { on: true, rate: 1.3, depth: 0.9, mix: 0.7 }, delay: { on: true, sync: false, time: 0.21, fb: 0.6, pingpong: false, mix: 0.4 }, reverb: { on: true, size: 0.9, damp: 0.7, mix: 0.5 } } },
  phrase, 700);

const t0 = Date.now();
for (const [i, sc] of scenarios.entries()) {
  const synth = newSynth(SEED + i), tables = await worker(runs[sc.run], sc.patch.grain);
  const send = (patch) => synth.onMessage({ type: "params", p: { ...patch, cap: patch.cap || 8 } });
  let patch = sc.patch;
  send(patch);
  synth.onMessage({ type: "tables", oscs: tables });
  synth.onMessage({ type: "curves", curves: curvesOf(runs[sc.run]).curves });
  const L = new Float32Array(sc.blocks * BLOCK), R = new Float32Array(sc.blocks * BLOCK);
  const oL = new Float32Array(BLOCK), oR = new Float32Array(BLOCK);
  for (let b = 0; b < sc.blocks; b++) {
    for (const e of sc.events) {
      if (e.block !== b) continue;
      if (e.type === "params") { patch = merge(patch, e.patch); send(patch); }
      else if (e.type === "tables") synth.onMessage({ type: "tables", oscs: await worker(runs[sc.run], e.grain) });
      else synth.onMessage(e);
    }
    synth.process([], [[oL, oR]]);
    L.set(oL, b * BLOCK); R.set(oR, b * BLOCK);
  }
  sc.seed = SEED + i;
  sc.file = `audio-${i}.f32`;
  writeF32(sc.file, [L, R]);
}
fs.writeFileSync(path.join(out, "scenarios.json"), JSON.stringify({ sampleRate: SR, block: BLOCK, tables: tableChecks, scenarios }, null, 1));
console.log(`Reference: ${tableChecks.length} table sets, ${scenarios.length} scenarios in ${((Date.now() - t0) / 1000).toFixed(1)} s -> ${out}`);
})().catch((e) => { console.error(e); process.exit(1); });
