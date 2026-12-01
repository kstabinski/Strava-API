/* Waverunner synth engine (AudioWorklet).

   Voices: up to 8 (poly), or one (mono / legato, last-note priority). Each voice runs six
   wavetable oscillators with up to 8 unison voices each, a sine sub and noise, then drive
   and a filter (state-variable 12/24 dB and notch, a Moog-style ladder with saturation inside
   its resonance loop, a comb tuned to the cutoff, or a vowel formant filter), an amp envelope, a mod envelope and four LFOs (free-running or restarted
   on every note, and free or tempo-synced). After the voices: chorus, delay, reverb.

   Analog: every oscillator and unison voice gets its own small fixed tuning error per note
   and a slow random pitch drift, and each voice's filter cutoff is off by a little.

   LFO shapes include the run itself: Wander/Heading/Hills/Longitude/Elevation/Latitude waves,
   and the run's heart rate, cadence and pace from start to finish as one cycle.
   Tables arrive from waverunner-tables.js already band-limited. */

const SIZE = 2048, LEVELS = 9, MAX_UNI = 8, MAX_VOICES = 8, FADE_SEC = 0.03;
const BEND_STEPS = 256;   // Warp: Bend's curve is a table of this many steps
const COMB = 4096;   // the comb filter's delay line per channel (its lowest pitch is sampleRate / COMB)
// The formant filter's vowels, A E I O U: the first two formants, in Hz.
const VOWELS = [[730, 1090], [530, 1840], [270, 2290], [570, 840], [300, 870]];
// Tempo divisions in beats (quarter notes): T = triplet, D = dotted.
const DIV_BEATS = { "4 bars": 16, "2 bars": 8, "1 bar": 4, "1/2": 2, "1/4D": 1.5, "1/4": 1, "1/4T": 2 / 3, "1/8D": 0.75, "1/8": 0.5, "1/8T": 1 / 3, "1/16": 0.25, "1/16T": 1 / 6 };

class Voice {
  constructor() {
    this.note = -1; this.vel = 0; this.gate = false; this.active = false; this.age = 0;
    this.e1 = { stage: 0, level: 0 }; this.e2 = { stage: 0, level: 0 }; this.e3 = { stage: 0, level: 0 };
    this.f = new Float64Array(8);  // filter state: 2 channels x 4 (SVF uses 2 stages x 2, ladder 4 poles)
    this.lad = new Float64Array(2); // ladder: last output per channel, for the resonance feedback
    this.comb = new Float64Array(2 * COMB); this.combW = 0;   // comb: the delay line per channel, and where it writes
    this.ph = Array.from({ length: 6 }, () => new Float64Array(MAX_UNI));
    this.slop = new Float64Array(6 * MAX_UNI);     // fixed tuning error per note, -1..1
    this.drift = new Float64Array(6 * MAX_UNI);    // slow wander, -1..1
    this.driftTo = new Float64Array(6 * MAX_UNI);
    this.lfoPh = new Float64Array(8); this.lfoSH = new Float64Array(8);   // key-synced LFOs
    this.subPh = 0; this.nzL = 0; this.nzR = 0;
    this.mph = new Float64Array(7);   // Warp: each modulator's phase (the six oscillators, the sub)
    this.cutSlop = 0; this.slide = 0; this.cut = 0; this.res = 0;
  }
}

function envStep(e, p, gate, sr) {
  // stage 0 off, 1 attack, 2 decay, 3 sustain, 4 release
  switch (e.stage) {
    case 1: e.level += 1 / Math.max(1, p.a * sr); if (e.level >= 1) { e.level = 1; e.stage = 2; } break;
    case 2: e.level = p.s + (e.level - p.s) * Math.exp(-4.6 / Math.max(1, p.d * sr)); if (Math.abs(e.level - p.s) < 1e-4) { e.level = p.s; e.stage = 3; } break;
    case 3: e.level = p.s; break;
    case 4: e.level *= Math.exp(-4.6 / Math.max(1, p.r * sr)); if (e.level < 1e-4) { e.level = 0; e.stage = 0; } break;
  }
  if (!gate && e.stage > 0 && e.stage < 4) e.stage = 4;
  return e.level;
}

function lfoValue(shape, ph, sh) {
  switch (shape) {
    case "tri": return 1 - 4 * Math.abs(ph - 0.5);
    case "saw": return 2 * ph - 1;
    case "square": return ph < 0.5 ? 1 : -1;
    case "sh": return sh;
    default: return Math.sin(2 * Math.PI * ph);
  }
}
// Synced: a note value at the tempo, or "Activity", one cycle over the activity's moving time
// (an activity without times keeps the free rate).
const lfoRate = (L, bpm, secs) => (!L.sync ? L.rate : L.div === "Activity" ? (secs > 0 ? 1 / secs : L.rate) : bpm / 60 / (DIV_BEATS[L.div] || 1));
const lookup = (arr, x) => { const n = arr.length - 1, f = Math.min(n, Math.max(0, x * n)), i = Math.min(n - 1, Math.floor(f)), t = f - i; return arr[i] + t * (arr[i + 1] - arr[i]); };

// ---- effects ----------------------------------------------------------------------------------
class Ring {
  constructor(n) { this.b = new Float32Array(n); this.n = n; this.w = 0; }
  push(x) { this.b[this.w] = x; this.w = (this.w + 1) % this.n; }
  read(d) {  // d samples ago (fractional)
    let r = this.w - 1 - d; while (r < 0) r += this.n;
    const i = Math.floor(r), t = r - i, a = this.b[i % this.n], b = this.b[(i + 1) % this.n];
    return a + t * (b - a);
  }
}
class Comb {
  constructor(n) { this.b = new Float32Array(n); this.i = 0; this.z = 0; }
  run(x, fb, damp) { const y = this.b[this.i]; this.z = y * (1 - damp) + this.z * damp; this.b[this.i] = x + this.z * fb; this.i = (this.i + 1) % this.b.length; return y; }
}
class Allpass {
  constructor(n) { this.b = new Float32Array(n); this.i = 0; }
  run(x) { const y = this.b[this.i]; this.b[this.i] = x + y * 0.5; this.i = (this.i + 1) % this.b.length; return y - x; }
}
// The four effect slots, in the order they run, when a patch doesn't say.
const FX_SLOTS = ["dist", "chorus", "delay", "reverb"];
// EQ's bands as RBJ biquads (b0 b1 b2 a1 a2, over a0): 0 a low shelf, 1 a bell (Q 0.7), 2 a high shelf.
function eqCoeffs(out, kind, f0, gain, sr, q = 0.7) {
  const A = Math.pow(10, gain / 40), w = 2 * Math.PI * f0 / sr, cs = Math.cos(w), sn = Math.sin(w);
  let b0, b1, b2, a0, a1, a2;
  if (kind === 1) { const al = sn / (2 * q); b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; }
  else {
    const al = sn / Math.SQRT2, sq = 2 * Math.sqrt(A) * al, ap = A + 1, am = A - 1;
    if (kind === 0) { b0 = A * (ap - am * cs + sq); b1 = 2 * A * (am - ap * cs); b2 = A * (ap - am * cs - sq); a0 = ap + am * cs + sq; a1 = -2 * (am + ap * cs); a2 = ap + am * cs - sq; }
    else { b0 = A * (ap + am * cs + sq); b1 = -2 * A * (am + ap * cs); b2 = A * (ap + am * cs - sq); a0 = ap - am * cs + sq; a1 = 2 * (am - ap * cs); a2 = ap - am * cs - sq; }
  }
  out[0] = b0 / a0; out[1] = b1 / a0; out[2] = b2 / a0; out[3] = a1 / a0; out[4] = a2 / a0;
}
// Each band: its gain, its kind, its frequency (and default).
const EQ_BANDS = [["low", 0, "lowFreq", 120], ["mid", 1, "midFreq", 1000], ["high", 2, "highFreq", 6000]];

class WaverunnerSynth extends AudioWorkletProcessor {
  constructor() {
    super();
    this.p = null;
    this.tables = new Array(6).fill(null);   // { levels, gain, frames }
    this.old = new Array(6).fill(null);
    this.fade = new Float64Array(6);
    this.voices = Array.from({ length: MAX_VOICES }, () => new Voice());
    this.lfoPh = new Float64Array(8); this.lfoSH = new Float64Array(8); this.lastNote = -1; this.stack = [];
    this.dc = new Float64Array(8);   // DC blockers: [x1, y1] per channel, before and after the effects
    // Macros (the plugin's window in a browser): the knobs as set, what each macro drives, and the
    // LFOs' and mod envelopes' last outputs, which can turn a macro. The C++ engine has none of
    // this: there the plugin applies the macros around it.
    this.knobs = null; this.mac = null; this.macNow = [0, 0, 0, 0];
    this.lfoOut = new Float64Array(4); this.env2Out = 0; this.env3Out = 0; this.peak = [0, 0];
    this.pos = 0.35; this.shapePos = -1; this.bend = 0; this.wheel = 0; this.clock = 0; this.lastPost = 0;
    this.bufL = new Float64Array(128); this.bufR = new Float64Array(128);
    this.modBuf = Array.from({ length: 7 }, () => new Float64Array(128));   // Warp: this block's modulators
    this.bendT = new Float64Array(BEND_STEPS + 1);   // Warp: Bend's curve, for the oscillator being played
    this.curves = null;
    // Effects
    const sr = sampleRate, s = sr / 44100;
    this.dsL = 0; this.dsR = 0;
    this.chL = new Ring(Math.ceil(sr * 0.05)); this.chPh = 0;
    this.dlL = new Ring(Math.ceil(sr * 2.6)); this.dlR = new Ring(Math.ceil(sr * 2.6)); this.dTime = 0.3; this.dzL = 0; this.dzR = 0;
    const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], aps = [556, 441, 341, 225];
    this.rvL = combs.map((n) => new Comb(Math.round(n * s))); this.rvR = combs.map((n) => new Comb(Math.round((n + 23) * s)));
    this.apL = aps.map((n) => new Allpass(Math.round(n * s))); this.apR = aps.map((n) => new Allpass(Math.round((n + 23) * s)));
    this.eqC = new Float64Array(5); this.eqZ = [new Float64Array(4), new Float64Array(4), new Float64Array(4)];
    this.phPh = 0; this.phZL = new Float64Array(8); this.phZR = new Float64Array(8); this.phYL = 0; this.phYR = 0;
    this.flPh = 0; this.flL = new Ring(Math.ceil(sr * 0.01)); this.flR = new Ring(Math.ceil(sr * 0.01));
    this.crPh = 0; this.crL = 0; this.crR = 0;
    this.tpW = 0; this.tpF = 0; this.tpL = new Ring(Math.ceil(sr * 0.02)); this.tpR = new Ring(Math.ceil(sr * 0.02)); this.tzL = 0; this.tzR = 0;
    this.cmE = 0; this.cmA = 0;
    this.rvPre = new Ring(Math.ceil(sr * 0.21));
    this.port.onmessage = ({ data }) => this.onMessage(data);
  }

  // An oscillator's wave used as an LFO shape: Wander/Heading/Hills at the current position
  // (brought to full level), Longitude/Elevation/Latitude as their whole-run cycle. The position is
  // where the sound is (the last block's, with any LFO, envelope or mod wheel on Position), so a
  // section wave changes shape as Position moves. The oscillator's Warp shapes it too, as its
  // picture shows: one cycle of the table, warped, with an FM, ring or AM source at its pitch
  // relative to this oscillator, starting together.
  tableAt(k, x) {   // the table's wave at x (0..1) and the position, before its level
    const tab = this.tables[k], l = 3, sz = SIZE >> l, t = tab.levels[l];
    const fp = Math.min(1, Math.max(0, this.shapePos >= 0 ? this.shapePos : this.pos)) * (tab.frames - 1);
    const f0 = Math.min(Math.floor(fp), Math.max(0, tab.frames - 2)), ff = tab.frames > 1 ? fp - f0 : 0, f1 = tab.frames > 1 ? f0 + 1 : f0;
    const y = x * sz, a = Math.floor(y) % sz, fr = y - Math.floor(y), c = (a + 1) % sz;
    const s0 = t[f0 * sz + a] + fr * (t[f0 * sz + c] - t[f0 * sz + a]);
    const s1 = t[f1 * sz + a] + fr * (t[f1 * sz + c] - t[f1 * sz + a]);
    return s0 + ff * (s1 - s0);
  }
  tableGain(k) {   // Wander/Heading/Hills are brought to full level at every position
    const tab = this.tables[k];
    if (k >= 3) return 1;
    const fp = Math.min(1, Math.max(0, this.shapePos >= 0 ? this.shapePos : this.pos)) * (tab.frames - 1);
    const f0 = Math.min(Math.floor(fp), Math.max(0, tab.frames - 2)), ff = tab.frames > 1 ? fp - f0 : 0, f1 = tab.frames > 1 ? f0 + 1 : f0;
    return tab.gain[f0] + ff * (tab.gain[f1] - tab.gain[f0]);
  }
  plainWave(k, ph) {
    if (!this.tables[k]) return 0;
    return Math.max(-1, Math.min(1, this.tableAt(k, ph) * this.tableGain(k)));
  }
  waveValue(k, ph) {
    if (!this.tables[k]) return 0;
    const p = this.p, o = p && p.osc[k];
    const wm = o && o.warpAmt > 0 ? o.warp || "off" : "off";
    if (wm === "off") return this.plainWave(k, ph);
    const wa = o.warpAmt;
    let mod = 0;
    if (wm === "fm" || wm === "ring" || wm === "am") {
      const at = Math.min(1, Math.max(0, this.shapePos >= 0 ? this.shapePos : this.pos));
      const nph = ph - (k >= 3 ? at : 0), semis = o.oct * 12 + o.semi + o.fine / 100;   // where in the note's cycle
      if (o.warpSrc === 6) mod = Math.sin(2 * Math.PI * nph * Math.pow(2, (p.sub.oct * 12 - semis) / 12));
      else {
        const s = p.osc[o.warpSrc], r = Math.pow(2, (s.oct * 12 + s.semi + s.fine / 100 - semis) / 12);
        let y = nph * r + (o.warpSrc >= 3 ? at : 0); y -= Math.floor(y);
        mod = this.plainWave(o.warpSrc, y);
      }
    }
    let x = ph;
    if (wm === "sync") { x *= 1 + 7 * wa; x -= Math.floor(x); }
    else if (wm === "bend") { const e = 1 + 3 * wa; x = x < 0.5 ? 0.5 * Math.pow(2 * x, e) : 1 - 0.5 * Math.pow(2 - 2 * x, e); }
    else if (wm === "quantize") { const q = Math.round(Math.pow(2, 8 - 6 * wa)); x = Math.floor(x * q) / q; }
    else if (wm === "fm") { x += wa * 1.5 * mod; x -= Math.floor(x); }
    let s = this.tableAt(k, x);
    if (wm === "mirror" && ph >= 0.5) s += wa * (-this.tableAt(k, 1 - ph) - s);
    else if (wm === "ring") s += wa * (s * mod - s);
    else if (wm === "am") s += wa * (s * (0.5 + 0.5 * mod) - s);
    return Math.max(-1, Math.min(1, s * this.tableGain(k)));
  }
  shapeValue(L, ph, sh) {
    const k = L.shape.length === 2 && L.shape[0] === "w" ? +L.shape[1] : -1;
    if (k >= 0) return this.waveValue(k, ph);
    if (L.shape.startsWith("m:")) {   // heart rate, cadence or pace over the whole run, lowest -1 to highest +1
      const c = this.curves && this.curves[L.shape.slice(2)];
      return c ? lookup(c, ph) * 2 - 1 : 0;
    }
    return lfoValue(L.shape, ph, sh);
  }

  // The patch as played: the knobs, plus each macro's value (with any LFO or mod envelope on it)
  // times its amount, on the knob's own curve, clamped to its range. As the plugin does it.
  applyMacros() {
    const k = this.knobs, mac = this.mac;
    if (!k) return;
    if (!mac || !mac.targets.length) { this.p = k; this.macNow = mac ? mac.values.slice() : [0, 0, 0, 0]; return; }
    const v = mac.values.slice(), dest = (d) => (/^m[1-4]$/.test(d) ? +d[1] - 1 : -1);
    k.lfo.forEach((Lf, i) => { const m = dest(Lf.dest); if (m >= 0) v[m] += Lf.amt * this.lfoOut[i]; });
    if (k.env2 && dest(k.env2.dest) >= 0) v[dest(k.env2.dest)] += k.env2.amt * this.env2Out;
    if (k.env3 && dest(k.env3.dest) >= 0) v[dest(k.env3.dest)] += k.env3.amt * this.env3Out;
    for (let m = 0; m < 4; m++) v[m] = Math.min(1, Math.max(0, v[m]));
    this.macNow = v;
    if (this.p === k) this.p = JSON.parse(JSON.stringify(k));
    const to01 = (x, lo, hi, c) => { x = Math.min(hi, Math.max(lo, x)); return c === 1 ? Math.log(x / lo) / Math.log(hi / lo) : c === 2 ? 0.5 + 0.5 * Math.sign(x) * Math.sqrt(Math.abs(x) / hi) : (x - lo) / (hi - lo); };
    const from01 = (n, lo, hi, c) => { if (c === 1) return lo * Math.pow(hi / lo, n); if (c === 2) { const u = 2 * n - 1; return Math.sign(u) * u * u * hi; } return lo + (hi - lo) * n; };
    for (const t of mac.targets) {
      let base = k, into = this.p;
      for (let i = 0; i < t.path.length - 1; i++) { base = base[t.path[i]]; into = into[t.path[i]]; }
      const key = t.path[t.path.length - 1];
      let sum = 0;
      for (let m = 0; m < 4; m++) sum += v[m] * t.amts[m];
      into[key] = sum ? from01(Math.min(1, Math.max(0, to01(base[key], t.lo, t.hi, t.curve) + sum)), t.lo, t.hi, t.curve) : base[key];
    }
  }

  onMessage(m) {
    if (m.type === "params" || m.type === "macros") {
      if (m.type === "params") this.knobs = m.p; else this.mac = m.mac;
      this.p = this.knobs;
      const k = this.knobs, onMacro = (x) => !!x && /^m[1-4]$/.test(x.dest) && !!x.amt;
      this.macMoving = !!(this.mac && k && (k.lfo.some(onMacro) || onMacro(k.env2) || onMacro(k.env3)));
      this.applyMacros();
    }
    else if (m.type === "tables") {
      m.oscs.forEach((t, k) => { this.old[k] = this.tables[k]; this.tables[k] = t; this.fade[k] = this.old[k] ? 1 : 0; });
    } else if (m.type === "curves") this.curves = m.curves;
    else if (m.type === "noteOn") this.noteOn(m.note, m.vel);
    else if (m.type === "noteOff") this.noteOff(m.note);
    else if (m.type === "allOff") { this.stack = []; this.voices.forEach((v) => { v.gate = false; }); }
    else if (m.type === "bend") this.bend = m.value;
    else if (m.type === "wheel") this.wheel = m.value;
  }

  mode() { const v = this.p ? this.p.voices : "8"; return v === "mono" || v === "legato" ? v : "poly"; }
  limit() { const p = this.p || {}; const n = this.mode() === "poly" ? +p.voices || 8 : 1; return Math.max(1, Math.min(MAX_VOICES, n, p.cap || MAX_VOICES)); }

  trigger(v, vel, retrigger) {
    v.vel = vel; v.gate = true; v.age = this.clock++;
    if (!retrigger) return;
    for (let i = 0; i < v.slop.length; i++) { v.slop[i] = Math.random() * 2 - 1; v.drift[i] = v.driftTo[i] = Math.random() * 2 - 1; }
    v.cutSlop = Math.random() * 2 - 1;
    v.e1.stage = 1; v.e2.stage = 1; v.e3.stage = 1;
    for (let i = 0; i < 8; i++) { v.lfoPh[i] = 0; v.lfoSH[i] = Math.random() * 2 - 1; }
    if (!v.active) {
      v.e1.level = 0; v.e2.level = 0; v.e3.level = 0; v.f.fill(0); v.lad.fill(0); v.comb.fill(0); v.combW = 0; v.subPh = 0;
      for (let k = 0; k < 6; k++) for (let u = 0; u < MAX_UNI; u++) v.ph[k][u] = k < 3 ? Math.random() : 0;
      v.mph.fill(0);
    }
    v.active = true;
  }

  noteOn(note, vel) {
    const glide = this.p ? this.p.glide : 0, mode = this.mode();
    if (mode !== "poly") {
      // One voice, last-note priority. Legato: overlapping notes slide without restarting envelopes.
      this.stack = this.stack.filter((n) => n !== note); this.stack.push(note);
      const v = this.voices[0], held = v.active && v.gate;
      const from = v.active ? v.note + v.slide : this.lastNote;
      v.slide = glide > 0 && from >= 0 && (mode === "mono" || held) ? from - note : 0;
      v.note = note; this.lastNote = note;
      this.trigger(v, vel, !(mode === "legato" && held));
      for (let i = 1; i < MAX_VOICES; i++) this.voices[i].gate = false;
      return;
    }
    const n = this.limit(), pool = this.voices.slice(0, n);
    let v = pool.find((x) => x.active && x.note === note) || pool.find((x) => !x.active) || pool.reduce((a, b) => (a.age < b.age ? a : b));
    // Glide starts from wherever the most recent note is sounding right now (mid-slide included).
    let from = this.lastNote, newest = null;
    for (const x of this.voices) if (x.active && x.gate && (!newest || x.age > newest.age)) newest = x;
    if (newest) from = newest.note + newest.slide;
    v.slide = glide > 0 && from >= 0 ? from - note : 0;
    v.note = note; this.lastNote = note;
    this.trigger(v, vel, true);
  }

  noteOff(note) {
    if (this.mode() !== "poly") {
      this.stack = this.stack.filter((n) => n !== note);
      const v = this.voices[0];
      if (v.note !== note) return;
      if (this.stack.length) {   // fall back to the last note still held, sliding if glide is on
        const nn = this.stack[this.stack.length - 1];
        v.slide = this.p.glide > 0 ? v.note + v.slide - nn : 0;
        v.note = nn; this.lastNote = nn;
      } else v.gate = false;
      return;
    }
    for (const v of this.voices) if (v.active && v.note === note) v.gate = false;
  }

  process(inputs, outputs) {
    // An LFO or mod envelope on a macro: follow it every block (as the plugin does).
    if (this.macMoving) this.applyMacros();
    const out = outputs[0], L = out[0], R = out[1] || out[0], N = L.length, p = this.p;
    if (!p) return true;
    const blockSec = N / sampleRate, bpm = p.bpm || 120, actSecs = (this.curves && this.curves.totalSecs) || 0;

    // Smooth Position (about 20 ms) so turning it doesn't zipper.
    this.pos += (p.pos - this.pos) * (1 - Math.exp(-blockSec / 0.02));

    // Free-running LFOs (once per block); key-synced ones run per voice below.
    const globalMod = { pos: this.wheel * 0.5, cutoff: 0, res: 0, pitch: 0, vol: 0, pan: 0 };
    p.lfo.forEach((Lf, i) => {
      if (Lf.retrig) return;
      const prev = this.lfoPh[i];
      this.lfoPh[i] = (prev + lfoRate(Lf, bpm, actSecs) * blockSec) % 1;
      if (this.lfoPh[i] < prev) this.lfoSH[i] = Math.random() * 2 - 1;
      if (Lf.dest !== "none" && Lf.amt) globalMod[Lf.dest] += Lf.amt * this.shapeValue(Lf, this.lfoPh[i], this.lfoSH[i]);
    });

    // Velocity sensitivity: amp (0..1) and cutoff (0..1: the softest note is up to 4 octaves darker).
    const velAmp = p.vel ? p.vel.amp : 0.75, velCut = p.vel ? p.vel.cut : 0;
    const analog = p.analog || 0, driftK = 1 - Math.exp(-blockSec / 0.35), retarget = blockSec / 0.6;
    const glideK = p.glide > 0 ? Math.exp(-blockSec / (p.glide / 4.6)) : 0;
    const sub = p.sub || { level: 0, oct: -1 }, noise = p.noise || { level: 0, color: 0.5 };
    const nzA = 0.02 + 0.98 * noise.color * noise.color, nzG = Math.min(8, Math.sqrt((2 - nzA) / nzA)) * 0.6;
    for (let k = 0; k < 6; k++) if (this.fade[k] > 0) this.fade[k] = Math.max(0, this.fade[k] - blockSec / FADE_SEC);
    L.fill(0); if (R !== L) R.fill(0);

    let shownPos = Math.min(1, Math.max(0, this.pos + globalMod.pos)), newest = -1, newestV = null;

    for (const v of this.voices) {
      if (!v.active) continue;
      const bl = this.bufL, br = this.bufR;
      bl.fill(0); br.fill(0);

      // Mod envelopes 1 and 2 (per voice, sampled at block rate) and key-synced LFOs.
      let e2 = 0, e3 = 0;
      for (let i = 0; i < N; i += 16) { e2 = envStep(v.e2, p.env2, v.gate, sampleRate / 16); e3 = envStep(v.e3, p.env3, v.gate, sampleRate / 16); }
      const mod = { ...globalMod };
      if (p.env2.dest !== "none") mod[p.env2.dest] += p.env2.amt * e2;
      if (p.env3.dest !== "none") mod[p.env3.dest] += p.env3.amt * e3;
      p.lfo.forEach((Lf, i) => {
        if (!Lf.retrig) return;
        const prev = v.lfoPh[i];
        v.lfoPh[i] = (prev + lfoRate(Lf, bpm, actSecs) * blockSec) % 1;
        if (v.lfoPh[i] < prev) v.lfoSH[i] = Math.random() * 2 - 1;
        if (Lf.dest !== "none" && Lf.amt) mod[Lf.dest] += Lf.amt * this.shapeValue(Lf, v.lfoPh[i], v.lfoSH[i]);
      });

      const pos = Math.min(1, Math.max(0, this.pos + mod.pos));
      if (v.age > newest) { newest = v.age; shownPos = pos; newestV = v; }
      v.slide *= glideK;
      if (analog > 0) for (let i = 0; i < v.drift.length; i++) {
        if (Math.random() < retarget) v.driftTo[i] = Math.random() * 2 - 1;
        v.drift[i] += (v.driftTo[i] - v.drift[i]) * driftK;
      }
      const baseSemi = v.note + v.slide - 69 + this.bend + mod.pitch * 12;

      // Warp: an oscillator used for FM, ring or AM (even one switched off) runs as a modulator:
      // its wave at full level and its own pitch (no unison or analog), from the start of the note.
      let needMod = 0;
      for (let k = 0; k < 6; k++) {
        const o = p.osc[k];
        if (o.on && o.level > 0 && o.warpAmt > 0 && (o.warp === "fm" || o.warp === "ring" || o.warp === "am")) needMod |= 1 << o.warpSrc;
      }
      for (let s = 0; s < 7; s++) {
        if (!(needMod & (1 << s))) continue;
        const mb = this.modBuf[s];
        if (s === 6) {
          const inc = 440 * Math.pow(2, (baseSemi + sub.oct * 12) / 12) / sampleRate;
          let ph = v.mph[6];
          for (let i = 0; i < N; i++) { mb[i] = Math.sin(2 * Math.PI * ph); ph += inc; if (ph >= 1) ph -= 1; }
          v.mph[6] = ph;
          continue;
        }
        const o = p.osc[s], tab = this.tables[s];
        if (!tab) { mb.fill(0, 0, N); continue; }
        const fp = pos * (tab.frames - 1), f0 = Math.min(Math.floor(fp), Math.max(0, tab.frames - 2)), ff = tab.frames > 1 ? fp - f0 : 0;
        const f1 = tab.frames > 1 ? f0 + 1 : f0;
        const g = s < 3 ? tab.gain[f0] + ff * (tab.gain[f1] - tab.gain[f0]) : 1;
        const phaseOff = s >= 3 ? pos : 0;
        const freq = 440 * Math.pow(2, (baseSemi + o.oct * 12 + o.semi + o.fine / 100) / 12), inc = freq / sampleRate;
        const l = Math.min(LEVELS - 1, Math.max(0, Math.ceil(Math.log2(Math.max(1e-9, (1024 * freq) / (sampleRate / 2))))));
        const sz = SIZE >> l, t = tab.levels[l], b0 = f0 * sz, b1 = f1 * sz;
        let ph = v.mph[s];
        for (let i = 0; i < N; i++) {
          let x = ph + phaseOff; x -= Math.floor(x); x *= sz;
          const a = x | 0, fr = x - a, c = a + 1 === sz ? 0 : a + 1;
          const s0 = t[b0 + a] + fr * (t[b0 + c] - t[b0 + a]);
          let w = s0;
          if (b1 !== b0) { const s1 = t[b1 + a] + fr * (t[b1 + c] - t[b1 + a]); w = s0 + ff * (s1 - s0); }
          mb[i] = Math.max(-1, Math.min(1, w * g));
          ph += inc; if (ph >= 1) ph -= 1;
        }
        v.mph[s] = ph;
      }

      for (let k = 0; k < 6; k++) {
        const o = p.osc[k], tab = this.tables[k];
        if (!o.on || !tab || o.level <= 0) continue;
        // Warp, set up once per block: Sync up to 8x, Bend's curve, Quantize's steps.
        const wm = o.warpAmt > 0 ? o.warp || "off" : "off";
        const wa = o.warpAmt, syncR = 1 + 7 * wa, bendE = 1 + 3 * wa, qN = Math.round(Math.pow(2, 8 - 6 * wa));
        const mb = wm === "fm" || wm === "ring" || wm === "am" ? this.modBuf[o.warpSrc] : null;
        // Bend's curve, as a table (a power per sample costs too much): 256 steps, read between them.
        const bendT = this.bendT;
        if (wm === "bend") for (let j = 0; j <= BEND_STEPS; j++) { const x = j / BEND_STEPS; bendT[j] = x < 0.5 ? 0.5 * Math.pow(2 * x, bendE) : 1 - 0.5 * Math.pow(2 - 2 * x, bendE); }
        const U = Math.max(1, Math.min(MAX_UNI, o.uni | 0));
        const fp = pos * (tab.frames - 1), f0 = Math.min(Math.floor(fp), Math.max(0, tab.frames - 2)), ff = tab.frames > 1 ? fp - f0 : 0;
        const f1 = tab.frames > 1 ? f0 + 1 : f0;
        // Ingredient frames are always brought to full level, so every stretch of road plays as loud.
        const g = (k < 3 ? tab.gain[f0] + ff * (tab.gain[f1] - tab.gain[f0]) : 1) * o.level / Math.sqrt(U);
        const phaseOff = k >= 3 ? pos : 0;       // route oscillators: position sets the phase
        const old = this.fade[k] > 0 ? this.old[k] : null, fade = this.fade[k];
        const uniPhases = v.ph[k];
        for (let u = 0; u < U; u++) {
          const spreadPos = U > 1 ? (2 * u) / (U - 1) - 1 : 0;
          const j = k * MAX_UNI + u;
          // Analog: up to ±6 cents fixed per note and ±10 cents of slow drift at 100%.
          const semis = baseSemi + o.oct * 12 + o.semi + o.fine / 100 + spreadPos * o.detune * 0.5 + analog * (v.slop[j] * 0.06 + v.drift[j] * 0.1);
          const freq = 440 * Math.pow(2, semis / 12), inc = freq / sampleRate;
          // Pick the biggest band-limited table whose top harmonic stays under Nyquist.
          // (Sync plays the wave up to 8x faster: a smoother table keeps it from aliasing.)
          const steep = wm === "sync" ? syncR : wm === "bend" ? bendE : 1;   // how much faster the warp plays the wave, at most
          const l = Math.min(LEVELS - 1, Math.max(0, Math.ceil(Math.log2(Math.max(1e-9, (1024 * freq * steep) / (sampleRate / 2))))));
          const sz = SIZE >> l, t = tab.levels[l], b0 = f0 * sz, b1 = f1 * sz;
          const ot = old ? old.levels[l] : null, ofp = old ? pos * (old.frames - 1) : 0;
          const of0 = old ? Math.min(Math.floor(ofp), Math.max(0, old.frames - 2)) : 0, off = old && old.frames > 1 ? ofp - of0 : 0;
          const ob0 = of0 * sz, ob1 = (old && old.frames > 1 ? of0 + 1 : of0) * sz;
          const pan = Math.min(1, Math.max(-1, o.pan + spreadPos * o.spread + mod.pan));
          const gl = g * Math.cos((pan + 1) * Math.PI / 4), gr = g * Math.sin((pan + 1) * Math.PI / 4);
          let ph = uniPhases[u], fd = fade;
          const fdStep = blockSec / FADE_SEC / N;
          for (let i = 0; i < N; i++) {
            let x = ph + phaseOff; x -= Math.floor(x);
            // Warp: where in the wave to read.
            if (wm === "sync") { x *= syncR; x -= Math.floor(x); }
            else if (wm === "bend") { const y = x * BEND_STEPS, j = y | 0; x = bendT[j] + (y - j) * (bendT[j + 1] - bendT[j]); }
            else if (wm === "quantize") x = Math.floor(x * qN) / qN;
            else if (wm === "fm") { x += wa * 1.5 * mb[i]; x -= Math.floor(x); }
            x *= sz;
            const a = x | 0, fr = x - a, c = a + 1 === sz ? 0 : a + 1;
            const s0 = t[b0 + a] + fr * (t[b0 + c] - t[b0 + a]);
            let s = s0;
            if (b1 !== b0) { const s1 = t[b1 + a] + fr * (t[b1 + c] - t[b1 + a]); s = s0 + ff * (s1 - s0); }
            if (ot && fd > 0) {
              const o0 = ot[ob0 + a] + fr * (ot[ob0 + c] - ot[ob0 + a]);
              const o1 = ot[ob1 + a] + fr * (ot[ob1 + c] - ot[ob1 + a]);
              s = s * (1 - fd) + (o0 + off * (o1 - o0)) * fd;
              fd -= fdStep;
            }
            // Warp: Mirror plays the second half as the first, backward and upside down (so the
            // wave stays balanced around zero), blended in by the amount.
            if (wm === "mirror" && x >= 0.5 * sz) {
              let y = sz - x; if (y >= sz) y -= sz;
              const ma = y | 0, mf = y - ma, mc = ma + 1 === sz ? 0 : ma + 1;
              const m0 = t[b0 + ma] + mf * (t[b0 + mc] - t[b0 + ma]);
              let m = m0;
              if (b1 !== b0) { const m1 = t[b1 + ma] + mf * (t[b1 + mc] - t[b1 + ma]); m = m0 + ff * (m1 - m0); }
              s += wa * (-m - s);
            }
            // Warp: ring and AM multiply by the modulator.
            if (wm === "ring") s += wa * (s * mb[i] - s);
            else if (wm === "am") s += wa * (s * (0.5 + 0.5 * mb[i]) - s);
            bl[i] += s * gl; br[i] += s * gr;
            ph += inc; if (ph >= 1) ph -= 1;
          }
          uniPhases[u] = ph;
        }
      }

      // Sub: a sine one or two octaves down, in the center. Noise: white through a one-pole
      // low-pass (Color), separate left and right so it sounds wide.
      if (sub.level > 0) {
        const inc = 440 * Math.pow(2, (baseSemi + sub.oct * 12) / 12) / sampleRate, gs = sub.level * 0.7;
        let ph = v.subPh;
        for (let i = 0; i < N; i++) { const s = Math.sin(2 * Math.PI * ph) * gs; bl[i] += s; br[i] += s; ph += inc; if (ph >= 1) ph -= 1; }
        v.subPh = ph;
      }
      if (noise.level > 0) {
        const gn = noise.level * nzG * 0.5;
        for (let i = 0; i < N; i++) {
          v.nzL += nzA * (Math.random() * 2 - 1 - v.nzL); v.nzR += nzA * (Math.random() * 2 - 1 - v.nzR);
          bl[i] += v.nzL * gn; br[i] += v.nzR * gn;
        }
      }

      // Filter.
      const F = p.filter;
      if (F.type !== "off") {
        // Analog: each voice's cutoff is off by up to a third of an octave at 100%.
        const cutoff = Math.min(sampleRate * 0.45, Math.max(20, F.cutoff * Math.pow(2, (F.keytrack * (v.note - 60)) / 12 + mod.cutoff * 6 + analog * v.cutSlop / 3 + velCut * 4 * (v.vel - 1))));
        const res = Math.min(0.98, Math.max(0, F.res + mod.res));
        v.cut = cutoff; v.res = Math.min(1, res);
        const st = v.f;
        if (F.type === "ladder") {
          // Moog-style ladder: four one-pole stages, with the resonance fed back through a tanh, so
          // it thickens when driven, loses some low end as resonance rises and can sing at the top.
          const gw = Math.tan(Math.PI * cutoff / sampleRate), G = gw / (1 + gw), k = res * 4.1, drive = 1 + F.drive * 4, comp = 1 + k * 0.45;
          for (let ch = 0; ch < 2; ch++) {
            const buf = ch ? br : bl, o = ch * 4;
            let y4 = v.lad[ch];
            for (let i = 0; i < N; i++) {
              let x = Math.tanh(buf[i] * drive - k * y4);
              for (let s = 0; s < 4; s++) { const vv = (x - st[o + s]) * G, y = vv + st[o + s]; st[o + s] = y + vv; x = y; }
              y4 = x;
              buf[i] = y4 * comp / drive;
            }
            v.lad[ch] = y4;
          }
        } else if (F.type === "comb") {
          // Comb: a delay one period of the cutoff long, fed back by Resonance through a gentle
          // low-pass (so its harmonics fade from the top), mixed with its input. Key track at 100%
          // makes it follow the note: plucked, metallic, hollow.
          const D = Math.min(COMB - 2, Math.max(2, sampleRate / cutoff)), g = res * 0.97, out = 0.5 * (1 - 0.8 * g);
          const drive = 1 + F.drive * 8, w0 = v.combW;
          for (let ch = 0; ch < 2; ch++) {
            const buf = ch ? br : bl, o = ch * COMB, j = ch * 4;
            let w = w0;
            for (let i = 0; i < N; i++) {
              const x = F.drive > 0 ? Math.tanh(buf[i] * drive) / Math.tanh(drive) : buf[i];
              let rp = w - D; if (rp < 0) rp += COMB;
              const i0 = Math.floor(rp), fr = rp - i0, i1 = i0 + 1 === COMB ? 0 : i0 + 1;
              const d = v.comb[o + i0] + fr * (v.comb[o + i1] - v.comb[o + i0]);
              st[j] += 0.55 * (d - st[j]);
              const y = x + g * st[j];
              v.comb[o + w] = y;
              buf[i] = out * (y + st[j]);
              w = w + 1 === COMB ? 0 : w + 1;
            }
          }
          v.combW = (w0 + N) % COMB;
        } else if (F.type === "formant") {
          // Formant: two band-passes on a vowel's first two formants. The cutoff picks the vowel,
          // A E I O U from 80 Hz to 4 kHz (so an LFO on Cutoff talks); Resonance narrows them.
          const u = Math.min(1, Math.max(0, Math.log(cutoff / 80) / Math.log(50))) * 4, vi = Math.min(3, Math.floor(u)), t = u - vi;
          const kk = 0.6 - 0.5 * res, drive = 1 + F.drive * 8;
          const bands = [0, 1].map((b) => {
            const fq = VOWELS[vi][b] + t * (VOWELS[vi + 1][b] - VOWELS[vi][b]);
            const gg = Math.tan(Math.PI * Math.min(fq, sampleRate * 0.45) / sampleRate), a1 = 1 / (1 + gg * (gg + kk)), a2 = gg * a1, a3 = gg * a2;
            return [a1, a2, a3];
          });
          for (let ch = 0; ch < 2; ch++) {
            const buf = ch ? br : bl;
            for (let i = 0; i < N; i++) {
              const x = F.drive > 0 ? Math.tanh(buf[i] * drive) / Math.tanh(drive) : buf[i];
              let y = 0;
              for (let b = 0; b < 2; b++) {
                const j = ch * 4 + b * 2, [a1, a2, a3] = bands[b];
                const v3 = x - st[j + 1], v1 = a1 * st[j] + a2 * v3, v2 = st[j + 1] + a2 * st[j] + a3 * v3;
                st[j] = 2 * v1 - st[j]; st[j + 1] = 2 * v2 - st[j + 1];
                y += (b ? 0.7 : 1) * kk * v1;
              }
              buf[i] = 1.2 * y;
            }
          }
        } else {
          // Drive, then a TPT state-variable filter (two in series for 24 dB).
          const gg = Math.tan(Math.PI * cutoff / sampleRate), kk = 2 - 2 * res * 0.98;
          const a1 = 1 / (1 + gg * (gg + kk)), a2 = gg * a1, a3 = gg * a2;
          const drive = 1 + F.drive * 8, stages = F.type === "lp24" ? 2 : 1;
          for (let ch = 0; ch < 2; ch++) {
            const buf = ch ? br : bl;
            for (let i = 0; i < N; i++) {
              let x = F.drive > 0 ? Math.tanh(buf[i] * drive) / Math.tanh(drive) : buf[i];
              for (let sIdx = 0; sIdx < stages; sIdx++) {
                const j = ch * 4 + sIdx * 2;
                const v3 = x - st[j + 1], v1 = a1 * st[j] + a2 * v3, v2 = st[j + 1] + a2 * st[j] + a3 * v3;
                st[j] = 2 * v1 - st[j]; st[j + 1] = 2 * v2 - st[j + 1];
                x = F.type === "hp12" ? x - kk * v1 - v2 : F.type === "bp12" ? v1 : F.type === "notch" ? x - kk * v1 : v2;
              }
              buf[i] = x;
            }
          }
        }
      }

      // Amp envelope (per sample) and output.
      // Velocity: at Vel 100% a soft note is near silent; at 0% every note is full volume.
      const vol = Math.max(0, Math.min(2, 1 + mod.vol)) * (1 - velAmp + velAmp * v.vel);
      for (let i = 0; i < N; i++) {
        const e1 = envStep(v.e1, p.env1, v.gate, sampleRate) * vol;
        L[i] += bl[i] * e1; R[i] += br[i] * e1;
      }
      if (v.e1.stage === 0) v.active = false;
    }

    this.dcBlock(L, R, N, 0);   // Sync, Warp and the filter's drive can leave the voices off centre
    this.effects(L, R, N, p, bpm, blockSec);
    this.dcBlock(L, R, N, 4);   // and so can the distortion and tape

    const m = p.master;
    for (let i = 0; i < N; i++) { L[i] = Math.tanh(L[i] * m); if (R !== L) R[i] = Math.tanh(R[i] * m); }
    this.shapePos = shownPos;   // the activity-wave LFOs read the next block here
    if (this.mac) {   // for the macros (the plugin's window) and its meter
      p.lfo.forEach((Lf, i) => {
        const shown = !Lf.retrig || newestV, ph = Lf.retrig ? (newestV ? newestV.lfoPh[i] : 0) : this.lfoPh[i], sh = Lf.retrig ? (newestV ? newestV.lfoSH[i] : 0) : this.lfoSH[i];
        this.lfoOut[i] = shown ? this.shapeValue(Lf, ph, sh) : 0;
      });
      this.env2Out = newestV ? newestV.e2.level : 0; this.env3Out = newestV ? newestV.e3.level : 0;
      for (let i = 0; i < N; i++) { this.peak[0] = Math.max(this.peak[0], Math.abs(L[i])); this.peak[1] = Math.max(this.peak[1], Math.abs(R[i])); }
    }

    // Tell the page what's happening, for the map, displays and the explainer.
    this.lastPost += blockSec;
    if (this.lastPost > 1 / 30) {
      this.lastPost = 0;
      const lfos = p.lfo.map((Lf, i) => (Lf.retrig ? (newestV ? [newestV.lfoPh[i], newestV.lfoSH[i]] : null) : [this.lfoPh[i], this.lfoSH[i]]));
      this.port.postMessage({ type: "state", pos: shownPos, voices: this.voices.filter((x) => x.active).length,
        cut: newestV ? newestV.cut : 0, res: newestV ? newestV.res : 0, lfos,
        // What the modulation does now, apart from the knobs: Position's offset (the newest note's,
        // or the free-running LFOs'), and the free-running LFOs on Cutoff (x 6 octaves) and Resonance.
        posMod: shownPos - this.pos, cutMod: globalMod.cutoff, resMod: globalMod.res,
        env1: newestV ? [newestV.e1.stage, newestV.e1.level] : [0, 0], env2: newestV ? [newestV.e2.stage, newestV.e2.level] : [0, 0],
        env3: newestV ? [newestV.e3.stage, newestV.e3.level] : [0, 0],
        ...(this.mac ? { macrosNow: this.macNow, peak: this.peak } : {}) });
      this.peak = [0, 0];
    }
    return true;
  }

  // The effects, in the patch's four slots in order (each effect once: a type in two slots runs
  // in the first). Distortion (soft clipping with a little asymmetry, then a tone low-pass), chorus
  // (Juno-style: two taps swept in opposite directions), delay (stereo or ping-pong, free or
  // tempo-synced, darkening repeats), reverb (Freeverb-style combs and allpasses), EQ (three
  // bands), phaser (six allpass stages swept together), flanger (a short swept delay fed back),
  // bitcrush (fewer bits, a lower sample rate), tape (wow and flutter, saturation, a duller top)
  // and compressor (peak, 4:1, with makeup).
  // A one-pole high-pass at 8 Hz: takes out any offset without touching what can be heard.
  dcBlock(L, R, N, at) {
    const k = 1 - 2 * Math.PI * 8 / sampleRate, s = this.dc;
    for (let i = 0; i < N; i++) {
      const x = L[i], y = x - s[at] + k * s[at + 1]; s[at] = x; s[at + 1] = y; L[i] = y;
      if (R !== L) { const xr = R[i], yr = xr - s[at + 2] + k * s[at + 3]; s[at + 2] = xr; s[at + 3] = yr; R[i] = yr; }
    }
  }

  effects(L, R, N, p, bpm) {
    const fx = p.fx;
    if (!fx) return;
    const slots = Array.isArray(fx.slots) && fx.slots.length === 4 ? fx.slots : FX_SLOTS;
    for (let n = 0; n < 4; n++) {
      const t = slots[n], F = fx[t];
      if (!F || !F.on || slots.indexOf(t) !== n) continue;
      if (t === "dist") this.fxDist(L, R, N, F);
      else if (t === "chorus") this.fxChorus(L, R, N, F);
      else if (t === "delay") this.fxDelay(L, R, N, F, bpm);
      else if (t === "reverb") this.fxReverb(L, R, N, F);
      else if (t === "eq") this.fxEq(L, R, N, F);
      else if (t === "phaser") this.fxPhaser(L, R, N, F, bpm);
      else if (t === "flanger") this.fxFlanger(L, R, N, F, bpm);
      else if (t === "crush") this.fxCrush(L, R, N, F);
      else if (t === "tape") this.fxTape(L, R, N, F);
      else if (t === "comp") this.fxComp(L, R, N, F);
    }
  }
  // Its Type: Soft (tanh), Hard (clipped at full level) or Fold (a sine folder: past full level
  // the wave folds back on itself, brighter and more synthetic as Drive goes up).
  fxDist(L, R, N, d) {
    const sr = sampleRate;
    if (d.mix > 0) {
      const g = 1 + d.drive * 24, b = 0.15 * d.drive, mk = 1 / (1 + d.drive * 2.5);
      const shape = d.type === "hard" ? (u) => Math.max(-1, Math.min(1, u)) : d.type === "fold" ? (u) => Math.sin(1.5707963267948966 * u) : Math.tanh, tb = shape(b);
      const fc = Math.min(sr * 0.45, 700 * Math.pow(18000 / 700, d.tone)), a = 1 - Math.exp(-2 * Math.PI * fc / sr), mix = d.mix;
      for (let i = 0; i < N; i++) {
        this.dsL += a * ((shape(L[i] * g + b) - tb) * mk - this.dsL);
        this.dsR += a * ((shape(R[i] * g + b) - tb) * mk - this.dsR);
        L[i] += mix * (this.dsL - L[i]); R[i] += mix * (this.dsR - R[i]);
      }
    }
  }
  fxChorus(L, R, N, c) {
    const sr = sampleRate;
    if (c.mix > 0) {
      // Four voices: a second pair, a little later and a quarter cycle on, beside the first.
      const inc = c.rate / sr, base = 0.007 * sr, dep = 0.0035 * sr * c.depth, mix = c.mix, four = c.voices === 4, base2 = base * 1.4;
      for (let i = 0; i < N; i++) {
        this.chL.push((L[i] + R[i]) * 0.5);
        this.chPh += inc; if (this.chPh >= 1) this.chPh -= 1;
        const tri = 1 - 4 * Math.abs(this.chPh - 0.5);
        let wl = this.chL.read(base + dep * tri), wr = this.chL.read(base - dep * tri);
        if (four) {
          let p2 = this.chPh + 0.25; if (p2 >= 1) p2 -= 1;
          const tri2 = 1 - 4 * Math.abs(p2 - 0.5);
          wl = 0.5 * (wl + this.chL.read(base2 + dep * tri2)); wr = 0.5 * (wr + this.chL.read(base2 - dep * tri2));
        }
        L[i] = (L[i] + mix * wl) / (1 + mix * 0.5); R[i] = (R[i] + mix * wr) / (1 + mix * 0.5);
      }
    }
  }
  fxDelay(L, R, N, d, bpm) {
    const sr = sampleRate;
    if (d.mix > 0) {
      const want = Math.min(2.5, Math.max(0.01, d.sync ? (DIV_BEATS[d.div] || 0.5) * 60 / bpm : d.time));
      const fb = Math.min(0.95, d.fb), mix = d.mix, damp = 0.35;
      for (let i = 0; i < N; i++) {
        this.dTime += (want - this.dTime) * 0.0005;
        const ds = this.dTime * sr, rl = this.dlL.read(ds), rr = this.dlR.read(ds);
        this.dzL = rl * (1 - damp) + this.dzL * damp; this.dzR = rr * (1 - damp) + this.dzR * damp;
        if (d.pingpong) { this.dlL.push((L[i] + R[i]) * 0.5 + this.dzR * fb); this.dlR.push(this.dzL * fb); }
        else { this.dlL.push(L[i] + this.dzL * fb); this.dlR.push(R[i] + this.dzR * fb); }
        L[i] += rl * mix; R[i] += rr * mix;
      }
    }
  }
  fxReverb(L, R, N, rv) {
    if (rv.mix > 0) {
      // Pre-delay: the tail starts up to 200 ms after the sound.
      const fb = 0.7 + rv.size * 0.28, damp = rv.damp * 0.4, wet = rv.mix * 3, dry = 1 - rv.mix * 0.4, pre = Math.min(0.2, Math.max(0, rv.pre || 0)) * sampleRate;
      for (let i = 0; i < N; i++) {
        let x = (L[i] + R[i]) * 0.015;
        this.rvPre.push(x);
        if (pre > 0) x = this.rvPre.read(pre);
        let a = 0, b = 0;
        for (let k = 0; k < 8; k++) { a += this.rvL[k].run(x, fb, damp); b += this.rvR[k].run(x, fb, damp); }
        for (let k = 0; k < 4; k++) { a = this.apL[k].run(a); b = this.apR[k].run(b); }
        L[i] = L[i] * dry + a * wet; R[i] = R[i] * dry + b * wet;
      }
    }
  }

  // EQ: a low shelf (30 to 500 Hz, 120 at first), a bell (200 Hz to 8 kHz, 1 kHz at first; its Q
  // 0.3 to 4) and a high shelf (1.5 to 16 kHz, 6 kHz at first), each ±12 dB.
  fxEq(L, R, N, F) {
    for (const [key, kind, fk, f0] of EQ_BANDS) {
      const gain = F[key];
      if (!gain) continue;
      const c = this.eqC, z = this.eqZ[kind];
      eqCoeffs(c, kind, Math.min(sampleRate * 0.45, F[fk] || f0), gain, sampleRate, F.midQ || 0.7);
      for (let i = 0; i < N; i++) {
        let x = L[i], y = c[0] * x + z[0];
        z[0] = c[1] * x - c[3] * y + z[1]; z[1] = c[2] * x - c[4] * y; L[i] = y;
        x = R[i]; y = c[0] * x + z[2];
        z[2] = c[1] * x - c[3] * y + z[3]; z[3] = c[2] * x - c[4] * y; R[i] = y;
      }
    }
  }
  // Phaser: six first-order allpasses swept together from 150 Hz to about 4 kHz (the right side a
  // quarter cycle on), Color feeding the output back; at 100% Mix, half dry and half wet.
  fxPhaser(L, R, N, F, bpm) {
    const sr = sampleRate, inc = (F.sync ? bpm / 60 / (DIV_BEATS[F.div] || 1) : F.rate) / sr, fb = F.color * 0.85, mix = F.mix * 0.5;
    const stages = F.stages === 4 || F.stages === 8 ? F.stages : 6;
    for (let i = 0; i < N; i++) {
      this.phPh += inc; if (this.phPh >= 1) this.phPh -= 1;
      for (let c = 0; c < 2; c++) {
        const m = 0.5 - 0.5 * Math.cos(2 * Math.PI * (c ? this.phPh + 0.25 : this.phPh));
        const t = Math.tan(Math.PI * Math.min(sr * 0.45, 150 * Math.pow(2, 4.7 * m)) / sr), a = (t - 1) / (t + 1);
        const z = c ? this.phZR : this.phZL, x = c ? R[i] : L[i];
        let y = x + fb * (c ? this.phYR : this.phYL);
        for (let k = 0; k < stages; k++) { const o = a * y + z[k]; z[k] = y - a * o; y = o; }
        if (c) { this.phYR = y; R[i] = x + mix * (y - x); } else { this.phYL = y; L[i] = x + mix * (y - x); }
      }
    }
  }
  // Flanger: a delay swept between 0.4 and 4 ms (the right side a quarter cycle on), fed back.
  fxFlanger(L, R, N, F, bpm) {
    const sr = sampleRate, inc = (F.sync ? bpm / 60 / (DIV_BEATS[F.div] || 1) : F.rate) / sr, fb = F.fb, mix = F.mix * 0.5;
    for (let i = 0; i < N; i++) {
      this.flPh += inc; if (this.flPh >= 1) this.flPh -= 1;
      const mL = 0.5 - 0.5 * Math.cos(2 * Math.PI * this.flPh), mR = 0.5 - 0.5 * Math.cos(2 * Math.PI * (this.flPh + 0.25));
      const wl = this.flL.read((0.0004 + 0.0036 * mL) * sr), wr = this.flR.read((0.0004 + 0.0036 * mR) * sr);
      const xl = L[i], xr = R[i];
      this.flL.push(xl + fb * wl); this.flR.push(xr + fb * wr);
      L[i] = xl + mix * (wl - xl); R[i] = xr + mix * (wr - xr);
    }
  }
  // Bitcrush: held at a lower sample rate, rounded to fewer bits.
  fxCrush(L, R, N, F) {
    const inc = Math.min(1, F.rate / sampleRate), lv = Math.pow(2, F.bits - 1), mix = F.mix;
    for (let i = 0; i < N; i++) {
      this.crPh += inc;
      if (this.crPh >= 1) { this.crPh -= 1; this.crL = Math.floor(L[i] * lv + 0.5) / lv; this.crR = Math.floor(R[i] * lv + 0.5) / lv; }
      L[i] += mix * (this.crL - L[i]); R[i] += mix * (this.crR - R[i]);
    }
  }
  // Tape: saturation, then a short delay wobbled by wow (0.55 Hz) and flutter (6.3 Hz), then a
  // low-pass from 18 kHz (Tone up) down to 2.5 kHz.
  fxTape(L, R, N, F) {
    const sr = sampleRate, g = 1 + 3 * F.drive, mk = (1 + 0.5 * F.drive) / g, w = F.wow, mix = F.mix ?? 1;
    const fc = Math.min(sr * 0.45, 2500 * Math.pow(18000 / 2500, F.tone)), a = 1 - Math.exp(-2 * Math.PI * fc / sr);
    for (let i = 0; i < N; i++) {
      this.tpW += 0.55 / sr; if (this.tpW >= 1) this.tpW -= 1;
      this.tpF += 6.3 / sr; if (this.tpF >= 1) this.tpF -= 1;
      const d = (0.006 + w * (0.0025 * Math.sin(2 * Math.PI * this.tpW) + 0.0003 * Math.sin(2 * Math.PI * this.tpF))) * sr;
      this.tpL.push(Math.tanh(L[i] * g) * mk); this.tpR.push(Math.tanh(R[i] * g) * mk);
      this.tzL += a * (this.tpL.read(d) - this.tzL); this.tzR += a * (this.tpR.read(d) - this.tzR);
      L[i] += mix * (this.tzL - L[i]); R[i] += mix * (this.tzR - R[i]);
    }
  }
  // Compressor: follows the louder side's peaks (Attack to catch them: slower lets the front of a
  // note through, which punches; Release to let go). Above the threshold (0 to -40 dB as Amount turns
  // up) it turns down by its Ratio (2, 4 or 10 to 1). Auto gain gives back what it has been taking
  // off lately (catching up within about 50 ms, letting go over about 0.6 s), so a held chord comes
  // out about as loud as it went in, stabs in a row keep it, and a note after silence isn't made louder.
  fxComp(L, R, N, F) {
    const sr = sampleRate, thr = -40 * F.amount, ratio = F.ratio === 2 || F.ratio === 10 ? F.ratio : 4, slope = 1 - 1 / ratio, mix = F.mix, auto = F.auto !== false;
    const at = Math.exp(-1 / (Math.max(0.0001, F.attack ?? 0.01) * sr)), rl = Math.exp(-1 / (Math.max(0.01, F.release) * sr)), up = Math.exp(-1 / (0.05 * sr)), down = Math.exp(-1 / (0.6 * sr));
    for (let i = 0; i < N; i++) {
      const xl = L[i], xr = R[i], pk = Math.max(Math.abs(xl), Math.abs(xr)), k = pk > this.cmE ? at : rl;
      this.cmE = k * this.cmE + (1 - k) * pk;
      const over = 20 * Math.log10(Math.max(this.cmE, 1e-6)) - thr, gr = over > 0 ? over * slope : 0;
      const av = gr > this.cmA ? up : down;
      this.cmA = av * this.cmA + (1 - av) * gr;
      const gn = Math.pow(10, ((auto ? this.cmA : 0) - gr) / 20);
      L[i] = xl + mix * (xl * gn - xl); R[i] = xr + mix * (xr * gn - xr);
    }
  }
}

registerProcessor("waverunner-synth", WaverunnerSynth);
