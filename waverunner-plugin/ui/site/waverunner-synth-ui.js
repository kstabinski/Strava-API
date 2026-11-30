/* Waverunner synth: the controls, the on-screen and computer keyboards, MIDI, and the link
   between the page's chosen run, the table builder (waverunner-tables.js) and the audio
   engine (waverunner-synth-worklet.js). */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const root = $("synth");
  if (!root) return;
  const W = window.WaverunnerCore;
  const NS = "http://www.w3.org/2000/svg";
  const STORE = "waverunner-synth-v1";
  // Inside the Waverunner plugin, the plugin plays the sound and keeps the patch, presets and
  // clipboard, through window.WaverunnerHost. On the website there's no host and the browser
  // does all of that.
  const HOST = window.WaverunnerHost || null;
  // Grain's top: 40% of the run here; in a host that asks for more (the plugin: up to the whole run).
  const GRAIN_MAX = HOST && HOST.grainMax ? HOST.grainMax : 0.4;
  const store = HOST ? HOST.storage : { getItem: (k) => localStorage.getItem(k), setItem: (k, v) => localStorage.setItem(k, v) };

  const OSC = [
    { name: "Wander", sub: "How far the route strays from the straight line", color: "--bend", file: "bend" },
    { name: "Heading", sub: "Direction of travel, with the overall turn taken out", color: "--turn", file: "heading" },
    { name: "Hills", sub: "Height above or below a steady slope", color: "--hill", file: "hills" },
    { name: "Longitude", sub: "How far east or west, over the whole activity", color: "--lon", file: "longitude" },
    { name: "Elevation", sub: "How high, over the whole activity", color: "--ele", file: "elevation" },
    { name: "Latitude", sub: "How far north or south, over the whole activity", color: "--lat", file: "latitude" },
  ];
  const DESTS = [["none", "Off"], ["pos", "Position"], ["cutoff", "Cutoff"], ["res", "Resonance"], ["pitch", "Pitch"], ["vol", "Volume"], ["pan", "Pan"]];
  // A host with macros (the plugin) lets the LFOs and the mod envelope turn them too.
  if (HOST && HOST.macroDests) DESTS.push(["m1", "Macro 1"], ["m2", "Macro 2"], ["m3", "Macro 3"], ["m4", "Macro 4"]);
  const SHAPES = [["sine", "Sine"], ["tri", "Triangle"], ["saw", "Saw"], ["square", "Square"], ["sh", "Random"],
    ["w0", "Wander"], ["w1", "Heading"], ["w2", "Hills"], ["w3", "Longitude"], ["w4", "Elevation"], ["w5", "Latitude"],
    ["m:hr", "Heart rate"], ["m:cad", "Cadence"], ["m:pace", "Speed"], ["m:pwr", "Power"], ["m:grade", "Grade"]];
  // Warp: how an oscillator's wave is bent (the engine's comments say how each works).
  const WARPS = [["off", "No warp"], ["sync", "Sync"], ["bend", "Bend"], ["mirror", "Mirror"], ["quantize", "Quantize"], ["fm", "FM"], ["ring", "Ring mod"], ["am", "AM"]];
  // The effects: four slots, each holding one of these, in the order the sound goes through them.
  const FX_TYPES = [["dist", "Distortion"], ["chorus", "Chorus"], ["delay", "Delay"], ["reverb", "Reverb"], ["eq", "EQ"], ["phaser", "Phaser"],
    ["flanger", "Flanger"], ["crush", "Bitcrush"], ["tape", "Tape"], ["comp", "Compressor"]];
  const WARP_FROM = (w) => w === "fm" || w === "ring" || w === "am";   // these use another oscillator
  const FILTERS = [["ladder", "Ladder 24"], ["lp24", "Low-pass 24"], ["lp12", "Low-pass 12"], ["hp12", "High-pass 12"], ["bp12", "Band-pass 12"],
    ["notch", "Notch 12"], ["comb", "Comb"], ["formant", "Formant"], ["off", "Off"]];
  const VOWELS = [[730, 1090], [530, 1840], [270, 2290], [570, 840], [300, 870]];   // as in the engine: A E I O U
  const DIVS = ["4 bars", "2 bars", "1 bar", "1/2", "1/4D", "1/4", "1/4T", "1/8D", "1/8", "1/8T", "1/16", "1/16T"];
  // An LFO can also take as long as the activity did: one cycle over its moving time.
  const LFO_DIVS = ["Activity", ...DIVS];
  const VOICES = [["8", "8 voices"], ["6", "6 voices"], ["4", "4 voices"], ["mono", "Mono"], ["legato", "Legato"]];
  // The activity's own readings as LFO shapes: the whole activity, start to finish, as one cycle.
  // Grade (how steep) comes from the elevation, so every activity with elevation has it.
  const METRICS = { hr: { name: "Heart rate", color: "--hr" }, cad: { name: "Cadence", color: "--cad" }, pace: { name: "Speed", color: "--pace" },
    pwr: { name: "Power", color: "--pwr" }, grade: { name: "Grade", color: "--grade" } };
  const metricName = (k) => METRICS[k].name;
  // Phones and small laptops: fewer voices, so heavy patches don't crackle.
  const LOW_POWER = (navigator.hardwareConcurrency || 8) <= 4 || matchMedia("(pointer: coarse)").matches;

  // ---- patch ---------------------------------------------------------------
  const osc = (on, level, x = {}) => ({ on, level, pan: 0, oct: 0, semi: 0, fine: 0, uni: 1, detune: 0.2, spread: 0.5, warp: "off", warpAmt: 0, warpSrc: 1, ...x });
  const lfo = (shape, rate, dest = "none", amt = 0) => ({ shape, rate, dest, amt, sync: false, div: "1/4", retrig: false });
  const INIT = {
    pos: 0.35, grain: 0.05, master: 0.7, analog: 0, glide: 0, bpm: 120, voices: "8", vel: { amp: 0.75, cut: 0 },
    sub: { level: 0, oct: -1 }, noise: { level: 0, color: 0.5 },
    fx: { dist: { on: false, drive: 0.5, tone: 0.6, mix: 1, type: "soft" }, chorus: { on: false, rate: 0.5, depth: 0.5, mix: 0.5, voices: 2 }, delay: { on: false, sync: true, div: "1/8D", time: 0.35, fb: 0.35, mix: 0.25, pingpong: true },
      reverb: { on: false, size: 0.6, damp: 0.4, mix: 0.25, pre: 0 }, eq: { on: false, low: 0, mid: 0, high: 0, lowFreq: 120, midFreq: 1000, highFreq: 6000, midQ: 0.7 },
      phaser: { on: false, rate: 0.3, color: 0.5, mix: 1, sync: false, div: "1/4", stages: 6 }, flanger: { on: false, rate: 0.15, fb: 0.5, mix: 1, sync: false, div: "1/2" },
      crush: { on: false, bits: 8, rate: 12000, mix: 1 }, tape: { on: false, wow: 0.3, drive: 0.3, tone: 0.6, mix: 1 },
      comp: { on: false, amount: 0.5, attack: 0.01, release: 0.15, ratio: 4, auto: true, mix: 1 }, slots: ["dist", "chorus", "delay", "reverb"] },
    osc: [osc(true, 0.8), osc(true, 0.45, { uni: 3, detune: 0.15 }), osc(false, 0.6), osc(false, 0.5), osc(false, 0.5), osc(false, 0.5)],
    filter: { type: "lp24", cutoff: 2400, res: 0.2, drive: 0, keytrack: 0.3 },
    env1: { a: 0.01, d: 0.4, s: 0.75, r: 0.5 },
    env2: { a: 0.01, d: 0.6, s: 0.2, r: 0.5, dest: "cutoff", amt: 0.35 },
    env3: { a: 0.001, d: 0.3, s: 0, r: 0.3, dest: "none", amt: 0 },
    lfo: [lfo("tri", 0.15, "pos"), lfo("sine", 5, "pitch"), lfo("sine", 0.4, "cutoff"), lfo("sh", 2, "pan")],
  };
  const merge = (base, over) => {
    const out = JSON.parse(JSON.stringify(base));
    (function walk(o, x) { for (const k in x) { if (x[k] && typeof x[k] === "object" && !Array.isArray(x[k]) && o[k]) walk(o[k], x[k]); else if (Array.isArray(x[k])) x[k].forEach((v, i) => { if (v && typeof v === "object") walk(o[k][i], v); else o[k][i] = v; }); else o[k] = x[k]; } })(out, over);
    return out;
  };
  const PRESETS = {
    "Init": INIT,

    // Chords first: keys, pads and stabs in the spirit of lo-fi, neo-soul, future beats and house.
    // The activity's metrics (heart rate, speed, grade) and its waves drift pitch, filter and level
    // a little, slowly; Switchback Chords and Contour Keys move Position and read Wander, Heading and
    // Hills where it goes. "macros" is for the plugin: what each of its four macros drives (an
    // amount of each knob's travel), where it sits and its name. "activity" is the activity it was
    // made on, which the plugin switches to when the preset loads (unless you lock yours);
    // "category" groups the menu. The website uses neither: it loads the patch alone.
    // Bright, saturated chords that scoop up into pitch and wobble like tape (heart rate drifts the pitch; Wander adds a flutter).
    "Tape Wobble": merge(INIT, {
      pos: 0.4, grain: 0.15, master: 0.403, analog: 0.35,
      fx: {dist: {on: true, drive: 0.45, tone: 0.75, mix: 0.55}, chorus: {on: true, rate: 0.45, depth: 0.45, mix: 0.3}, reverb: {on: true, size: 0.55, mix: 0.2}},
      osc: [{level: 0.3, uni: 3, detune: 0.12, spread: 0.7}, {level: 0.75, uni: 4, detune: 0.1, spread: 0.85}, {}, {}, {on: true, level: 0.4, oct: 1, uni: 2, detune: 0.08}, {}],
      filter: {type: "lp12", cutoff: 5000, res: 0.15, drive: 0.6}, env1: {a: 0.012, d: 1.2, s: 0.8}, env2: {a: 0.002, d: 0.5, s: 0.3, r: 0.4, amt: 0.18},
      env3: {d: 0.14, r: 0.1, dest: "pitch", amt: -0.03},
      lfo: [{shape: "m:hr", rate: 0.07, dest: "pitch", amt: 0.005}, {shape: "w0", rate: 0.55, amt: 0.002}, {shape: "m:hr", rate: 0.05, dest: "vol", amt: 0.05}, {shape: "m:pace", rate: 0.05, dest: "cutoff", amt: 0.06}],
      activity: "eugene", category: "Keys",
      macros: {map: [[{id: "lfo1Amt", amt: 0.0279}, {id: "lfo2Amt", amt: 0.0195}, {id: "chorusDepth", amt: 0.4}, {id: "env3Amt", amt: -0.0457}], [{id: "cutoff", amt: 0.1141}, {id: "env2Amt", amt: 0.0837}, {id: "osc5Level", amt: 0.3}, {id: "reverbMix", amt: 0.12}], [{id: "distDrive", amt: 0.35}, {id: "distMix", amt: 0.3}, {id: "drive", amt: 0.3}], [{id: "reverbMix", amt: 0.25}, {id: "reverbSize", amt: 0.3}]], values: [0.3, 0, 0, 0.25], names: ["Wobble", "Bloom", "Grit", "Space"]} }),
    // Warm, heavily chorused chords with a soft attack; heart rate drifts the pitch and speed drifts the filter.
    "Flower Juno": merge(INIT, {
      pos: 0.3, grain: 0.08, master: 0.3, analog: 0.55,
      fx: {chorus: {on: true, rate: 0.55, depth: 0.7, mix: 0.55}, reverb: {on: true, size: 0.7, mix: 0.28}},
      osc: [{level: 0.45, uni: 2, detune: 0.08}, {level: 0.6, uni: 2, detune: 0.07}, {}, {}, {}, {}],
      filter: {type: "lp12", cutoff: 2800, res: 0.12, drive: 0.25, keytrack: 0.35}, env1: {a: 0.05, d: 1.5, r: 1.1},
      env2: {a: 0.04, d: 1.2, s: 0.4, r: 0.8, amt: 0.12}, env3: {retrig: false, sync: false},
      lfo: [{shape: "m:hr", rate: 0.04, dest: "pitch", amt: 0.0035}, {shape: "m:pace", rate: 0.06, dest: "cutoff", amt: 0.07}, {shape: "w4", rate: 0.03, dest: "vol", amt: 0.05}, {shape: "sine", rate: 0.15, amt: 0.12}],
      activity: "philly", category: "Keys",
      macros: {map: [[{id: "cutoff", amt: -0.1353}, {id: "drive", amt: 0.35}, {id: "keytrack", amt: -0.25}, {id: "osc2Level", amt: -0.3}], [{id: "lfo1Amt", amt: 0.0252}, {id: "analog", amt: 0.45}, {id: "chorusDepth", amt: 0.3}], [], [{id: "reverbMix", amt: 0.22}, {id: "reverbSize", amt: 0.2}]], values: [0, 0.35, 0, 0.2], names: ["Warmth", "Drift", "", "Space"]} }),
    // Wide stacks that swell in and bend up into the chord; Elevation moves the filter and, gently, the level.
    "Neon Swell": merge(INIT, {
      pos: 0.55, grain: 0.12, master: 0.241, analog: 0.3,
      fx: {chorus: {on: true, mix: 0.3}, delay: {on: true, mix: 0.18}, reverb: {on: true, size: 0.85, mix: 0.32}},
      osc: [{level: 0.16, uni: 6, detune: 0.3, spread: 1}, {level: 0.26, uni: 6, detune: 0.25, spread: 1}, {}, {}, {on: true, level: 0.17, oct: 1, uni: 3, detune: 0.3}, {}],
      filter: {type: "lp12", cutoff: 4200, res: 0.15, drive: 0.5}, env1: {a: 0.35, d: 1, s: 0.95, r: 0.9}, env2: {a: 0.6, d: 1.5, s: 0.6, r: 1, amt: 0.22},
      env3: {d: 0.45, r: 0.2, dest: "pitch", amt: -0.06},
      lfo: [{shape: "w4", rate: 0.09, dest: "cutoff", amt: 0.08}, {shape: "m:hr", rate: 0.05, amt: 0.003}, {shape: "w4", rate: 0.07, dest: "vol", amt: 0.06}, {dest: "none"}],
      activity: "marine-corps", category: "Pads",
      macros: {map: [[{id: "env3Amt", amt: -0.1011}, {id: "env3D", amt: 0.1003}, {id: "env1A", amt: 0.0633}], [{id: "cutoff", amt: 0.1103}, {id: "env2Amt", amt: 0.0817}, {id: "osc2Level", amt: 0.19}, {id: "osc5Level", amt: 0.18}], [], [{id: "reverbMix", amt: 0.18}, {id: "delayMix", amt: 0.14}, {id: "delayFb", amt: 0.2105}]], values: [0.3, 0, 0, 0.25], names: ["Bend in", "Bloom", "", "Space"]} }),
    // Short, filtered chord stabs, brighter when hit harder; heart rate opens the filter over the track.
    "Bounce Stabs": merge(INIT, {
      pos: 0.45, grain: 0.06, master: 0.332, analog: 0.4, vel: {amp: 0.6, cut: 0.35},
      fx: {chorus: {on: true, mix: 0.2}, delay: {on: true, fb: 0.25, mix: 0.12}, reverb: {on: true, size: 0.35, mix: 0.12}},
      osc: [{level: 0.5, uni: 2, detune: 0.06}, {level: 0.6, uni: 2, detune: 0.05}, {}, {}, {}, {}],
      filter: {cutoff: 650, res: 0.38, drive: 0.4, keytrack: 0.4}, env1: {a: 0.002, d: 0.32, s: 0.15, r: 0.18},
      env2: {a: 0.001, d: 0.2, s: 0.05, r: 0.15, amt: 0.5}, env3: {retrig: false, sync: false},
      lfo: [{shape: "m:hr", rate: 0.06, dest: "cutoff", amt: 0.1}, {shape: "m:pace", rate: 0.04, amt: 0.002}, {shape: "w1", rate: 0.25, dest: "vol", amt: 0.05}, {dest: "none"}],
      activity: "cherry-blossom", category: "Stabs and plucks",
      macros: {map: [[{id: "env1D", amt: 0.1497}, {id: "env2D", amt: 0.1326}, {id: "env1S", amt: 0.2}], [{id: "cutoff", amt: 0.1765}, {id: "res", amt: 0.17}], [], [{id: "delayMix", amt: 0.18}, {id: "reverbMix", amt: 0.18}]], values: [0, 0.2, 0, 0.15], names: ["Length", "Filter", "", "Space"]} }),
    // Clipped stabs through the vowel filter; Heading's wave gives each stab its own vowel.
    "Vowel Stabs": merge(INIT, {
      grain: 0.04, master: 0.766, analog: 0.2,
      fx: {dist: {on: true, drive: 0.55, tone: 0.55, mix: 0.6}, delay: {on: true, div: "1/16", fb: 0.2, mix: 0.1}, reverb: {on: true, size: 0.3, mix: 0.1}},
      osc: [{level: 0.6}, {level: 0.7, uni: 2, detune: 0.05}, {}, {}, {on: true, level: 0.3}, {}],
      filter: {type: "formant", cutoff: 1000, res: 0.6, drive: 0.35, keytrack: 0}, env1: {a: 0.001, d: 0.18, s: 0.1, r: 0.08},
      env2: {dest: "none", amt: 0, retrig: false, sync: false}, env3: {d: 0.05, r: 0.05, dest: "pitch", amt: 0.04},
      lfo: [{shape: "w1", dest: "cutoff", amt: 0.2, sync: true, div: "1/16"}, {shape: "sh", dest: "pan", amt: 0.25, sync: true, div: "1/8"}, {dest: "none"}, {dest: "none"}],
      activity: "nakasendo", category: "Stabs and plucks",
      macros: {map: [[{id: "cutoff", amt: 0.1383}, {id: "lfo1Amt", amt: 0.0926}], [{id: "distDrive", amt: 0.35}, {id: "distMix", amt: 0.3}], [], []], values: [0.25, 0.2, 0, 0], names: ["Vowel", "Grit", "", ""]} }),
    // An electric-piano feel: tremolo, a bell overtone, tape drift from heart rate, grade nudging the filter.
    "Dusty Keys": merge(INIT, {
      pos: 0.25, master: 0.386, analog: 0.6, vel: {amp: 0.8, cut: 0.25}, noise: {level: 0.03, color: 0.2},
      fx: {chorus: {on: true, rate: 0.35, depth: 0.4, mix: 0.25}, reverb: {on: true, size: 0.45, mix: 0.18}},
      osc: [{level: 0.75}, {on: false}, {}, {}, {}, {on: true, level: 0.12, oct: 2}],
      filter: {type: "lp12", cutoff: 2200, res: 0.08, drive: 0.35, keytrack: 0.4}, env1: {a: 0.003, d: 1.8, s: 0.3, r: 0.7},
      env2: {a: 0.001, d: 0.7, s: 0.1, amt: 0.2}, env3: {retrig: false, sync: false},
      lfo: [{shape: "m:hr", rate: 0.05, dest: "pitch", amt: 0.005}, {rate: 4.6, dest: "vol", amt: 0.06}, {shape: "m:grade", rate: 0.07, amt: 0.05}, {shape: "sine", rate: 4.6, amt: 0.15}],
      activity: "eugene", category: "Keys",
      macros: {map: [[{id: "analog", amt: 0.4}, {id: "noise", amt: 0.09}, {id: "lfo1Amt", amt: 0.0238}, {id: "chorusMix", amt: 0.25}], [{id: "lfo2Amt", amt: 0.1275}, {id: "lfo4Amt", amt: 0.1936}], [{id: "osc6Level", amt: 0.33}], []], values: [0.3, 0.25, 0.2, 0], names: ["Age", "Tremolo", "Bell", ""]} }),
    // An LFO walks Position along the route while Wander and Heading, read where it walks, move the filter and the pitch: the movement changes shape as it goes.
    "Switchback Chords": merge(INIT, {
      pos: 0.4, master: 0.309, analog: 0.35, fx: {chorus: {on: true, rate: 0.4, mix: 0.35}, reverb: {on: true, mix: 0.24}},
      osc: [{level: 0.55, uni: 3, detune: 0.1, spread: 0.8}, {level: 0.5, uni: 2, detune: 0.07}, {}, {}, {}, {}],
      filter: {cutoff: 1800, res: 0.22, drive: 0.35, keytrack: 0.4}, env1: {a: 0.03, d: 1.2, s: 0.8, r: 0.9}, env2: {d: 0.9, s: 0.3, r: 0.6, amt: 0.12},
      env3: {retrig: false, sync: false},
      lfo: [{rate: 0.05, amt: 0.2}, {shape: "w0", rate: 0.6, dest: "cutoff", amt: 0.1}, {shape: "w1", rate: 0.35, dest: "pitch", amt: 0.0025}, {shape: "w2", rate: 0.2, dest: "vol", amt: 0.05}],
      activity: "lake-serene", category: "Pads",
      macros: {map: [[{id: "lfo1Amt", amt: 0.1299}, {id: "lfo1Rate", amt: 0.1152}], [{id: "lfo2Amt", amt: 0.1157}, {id: "lfo3Amt", amt: 0.0197}, {id: "lfo4Amt", amt: 0.0614}], [], [{id: "reverbMix", amt: 0.21}]], values: [0.35, 0.3, 0, 0.2], names: ["Travel", "Terrain", "", "Space"]} }),
    // Keys where your speed moves Position, so Hills' wave, read there, swells the filter and level in the shape of the climbs.
    "Contour Keys": merge(INIT, {
      pos: 0.5, grain: 0.06, master: 0.397, analog: 0.4, vel: {amp: 0.8, cut: 0.3},
      fx: {chorus: {on: true, rate: 0.3, depth: 0.4, mix: 0.25}, delay: {on: true, div: "1/4D", fb: 0.3, mix: 0.12}, reverb: {on: true, size: 0.5, mix: 0.2}},
      osc: [{level: 0.5}, {level: 0.35, uni: 2, detune: 0.06}, {on: true, level: 0.3, oct: 1}, {}, {}, {}],
      filter: {type: "lp12", cutoff: 2000, res: 0.15, drive: 0.3, keytrack: 0.45}, env1: {a: 0.004, d: 2, s: 0.4, r: 0.8},
      env2: {a: 0.002, d: 0.8, s: 0.15, amt: 0.18}, env3: {retrig: false, sync: false},
      lfo: [{shape: "m:pace", rate: 0.03, amt: 0.25}, {shape: "w2", rate: 0.25, dest: "cutoff", amt: 0.08}, {shape: "w2", rate: 0.25, dest: "vol", amt: 0.05}, {shape: "m:hr", rate: 0.04, dest: "pitch", amt: 0.003}],
      activity: "nakasendo", category: "Keys",
      macros: {map: [[{id: "lfo2Amt", amt: 0.1086}, {id: "lfo3Amt", amt: 0.0753}, {id: "lfo1Amt", amt: 0.1036}], [{id: "cutoff", amt: 0.1326}, {id: "osc2Level", amt: 0.3}, {id: "osc3Level", amt: 0.25}], [], []], values: [0.3, 0.2, 0, 0], names: ["Terrain", "Tone", "", ""]} }),
    // Bright, ringing chords through a comb filter that follows the notes; Wander's wave shimmers the comb.
    "Glass Steps": merge(INIT, {
      pos: 0.5, grain: 0.04, master: 0.823, analog: 0.25, fx: {chorus: {on: true, mix: 0.3}, delay: {on: true, mix: 0.16}, reverb: {on: true, size: 0.65}},
      osc: [{level: 0.5, uni: 2, detune: 0.05}, {level: 0.5}, {}, {}, {on: true, level: 0.25, oct: 1}, {}],
      filter: {type: "comb", cutoff: 1200, res: 0.45, drive: 0.2, keytrack: 1}, env1: {a: 0.002, d: 1.4, s: 0.3, r: 0.9},
      env2: {a: 0.001, s: 0.1, dest: "res", amt: 0.2}, env3: {d: 0.08, r: 0.05, dest: "pitch", amt: -0.015},
      lfo: [{shape: "w0", rate: 0.4, dest: "cutoff", amt: 0.06}, {shape: "m:hr", rate: 0.05, amt: 0.003}, {shape: "m:hr", rate: 0.04, dest: "vol", amt: 0.05}, {dest: "none"}],
      activity: "cherry-blossom", category: "Stabs and plucks",
      macros: {map: [[{id: "lfo1Amt", amt: 0.1011}, {id: "res", amt: 0.25}, {id: "chorusDepth", amt: 0.35}], [{id: "env1D", amt: 0.152}, {id: "env1S", amt: 0.25}], [], [{id: "reverbMix", amt: 0.2}, {id: "delayMix", amt: 0.14}]], values: [0.25, 0, 0, 0.2], names: ["Shimmer", "Length", "", "Space"]} }),
    // Bouncy organ chords for house grooves, from the smoother activity waves; the drawbar macro brings in the upper octave.
    "House Organ": merge(INIT, {
      pos: 0.4, master: 0.29, analog: 0.3, vel: {amp: 0.4, cut: 0.2}, sub: {level: 0.15},
      fx: {chorus: {on: true, rate: 0.9, mix: 0.4}, reverb: {on: true, size: 0.3, mix: 0.12}},
      osc: [{on: false}, {on: false}, {}, {on: true, level: 0.55}, {on: true, level: 0.2, oct: 1}, {on: true, level: 0.45, oct: 1}],
      filter: {type: "lp12", cutoff: 3500, res: 0.1, drive: 0.4}, env1: {a: 0.002, d: 0.35, s: 0.5, r: 0.12},
      env2: {a: 0.001, d: 0.1, s: 0, r: 0.1, amt: 0.2}, env3: {retrig: false, sync: false},
      lfo: [{shape: "sine", rate: 6, dest: "vol", amt: 0.05}, {shape: "m:hr", rate: 0.05, dest: "cutoff", amt: 0.06}, {shape: "m:pace", rate: 0.04, dest: "pitch", amt: 0.002}, {dest: "none"}],
      activity: "philly", category: "Keys",
      macros: {map: [[{id: "osc5Level", amt: 0.35}, {id: "osc6Level", amt: 0.3}], [{id: "lfo1Amt", amt: 0.1003}, {id: "chorusRate", amt: 0.2218}, {id: "chorusDepth", amt: 0.3}], [{id: "env1D", amt: 0.152}, {id: "env1S", amt: 0.3}, {id: "env1R", amt: 0.1632}], []], values: [0.3, 0.2, 0, 0], names: ["Drawbar", "Rotary", "Length", ""]} }),
    // A dark, wide pad: heart rate opens the filter, grade breathes the level, and the Latitude wave detunes it a touch.
    "Night Pad": merge(INIT, {
      pos: 0.2, grain: 0.1, master: 0.253, analog: 0.45, fx: {chorus: {on: true, mix: 0.4}, reverb: {on: true, size: 0.85, mix: 0.38}},
      osc: [{level: 0.4, uni: 5, detune: 0.25, spread: 0.9}, {level: 0.3, detune: 0.18}, {}, {}, {}, {on: true, level: 0.25, oct: -1}],
      filter: {cutoff: 1100, drive: 0.15}, env1: {a: 1.2, d: 1.5, s: 0.9, r: 3}, env2: {dest: "none", amt: 0, retrig: false, sync: false},
      env3: {retrig: false, sync: false},
      lfo: [{shape: "m:hr", rate: 0.035, dest: "cutoff", amt: 0.2}, {shape: "w5", rate: 0.05, amt: 0.003}, {shape: "m:grade", rate: 0.06, dest: "vol", amt: 0.06}, {shape: "sine", rate: 0.17, amt: 0.15}],
      activity: "marine-corps", category: "Pads",
      macros: {map: [[{id: "cutoff", amt: 0.2039}, {id: "res", amt: 0.1}, {id: "drive", amt: 0.45}, {id: "osc2Level", amt: 0.35}], [{id: "lfo2Amt", amt: 0.0274}, {id: "analog", amt: 0.45}], [], [{id: "reverbMix", amt: 0.17}, {id: "reverbSize", amt: 0.1}]], values: [0.2, 0.3, 0, 0.3], names: ["Open", "Drift", "", "Space"]} }),
    // A bouncy, gliding bass to sit under the chords: Wander's wave wobbles the filter in the shape of the route.
    "Rubber Bass": merge(INIT, {
      pos: 0.55, master: 1, analog: 0.3, glide: 0.05, voices: "legato", sub: {level: 0.5},
      osc: [{level: 1, oct: -1}, {level: 0.8, oct: -1, uni: 2, detune: 0.05}, {}, {}, {}, {}],
      filter: {type: "ladder", cutoff: 420, res: 0.45, drive: 0.55, keytrack: 0.4}, env1: {a: 0.002, d: 0.3, s: 0.65, r: 0.08},
      env2: {a: 0.001, d: 0.18, s: 0, r: 0.1, amt: 0.4}, env3: {retrig: false, sync: false},
      lfo: [{shape: "w0", rate: 0.5, dest: "cutoff", amt: 0.15, sync: true, div: "1 bar"}, {dest: "none"}, {dest: "none"}, {dest: "none"}],
      activity: "lake-serene", category: "Bass",
      macros: {map: [[{id: "lfo1Amt", amt: 0.1226}, {id: "res", amt: 0.15}], [{id: "drive", amt: 0.35}, {id: "cutoff", amt: 0.0739}], [], []], values: [0.25, 0.2, 0, 0], names: ["Wobble", "Grit", "", ""]} }),
  };
  // Anything loaded from the browser or a shared link is checked against the Init patch's shape:
  // numbers must be finite, switches true/false, and choices from the known lists.
  INIT.osc.forEach((o, k) => { o.warpSrc = (k + 1) % 6; });   // Warp's source: the next oscillator along
  const ENUMS = { warp: WARPS.map((d) => d[0]), dest: DESTS.map((d) => d[0]), shape: SHAPES.map((d) => d[0]), type: FILTERS.map((d) => d[0]), div: DIVS, voices: VOICES.map((d) => d[0]) };
  function clean(x, ref) {
    if (Array.isArray(ref)) return ref.map((r, i) => clean(Array.isArray(x) ? x[i] : undefined, r));
    if (ref && typeof ref === "object") { const o = {}; for (const k in ref) o[k] = clean(x && typeof x === "object" ? x[k] : undefined, ref[k]); return o; }
    if (typeof ref === "number") { const n = Number(x); return Number.isFinite(n) ? n : ref; }
    if (typeof ref === "boolean") return typeof x === "boolean" ? x : ref;
    return typeof x === "string" ? x : ref;
  }
  function sanitize(x) {
    const o = clean(x, INIT);
    const fix = (obj, key, list) => { if (!list.includes(obj[key])) obj[key] = list[0] === "none" ? "none" : list.includes(INIT[key]) ? INIT[key] : list[0]; };
    o.lfo.forEach((L, i) => { if (!ENUMS.dest.includes(L.dest)) L.dest = "none"; if (!ENUMS.shape.includes(L.shape)) L.shape = "sine"; if (!LFO_DIVS.includes(L.div)) L.div = "1/4"; });
    if (!ENUMS.dest.includes(o.env2.dest)) o.env2.dest = "none";
    if (!ENUMS.dest.includes(o.env3.dest)) o.env3.dest = "none";
    if (!ENUMS.type.includes(o.filter.type)) o.filter.type = "lp24";
    o.osc.forEach((c, k) => {
      if (!ENUMS.warp.includes(c.warp)) c.warp = "off";
      c.warpAmt = Math.min(1, Math.max(0, c.warpAmt));
      c.warpSrc = Math.min(6, Math.max(0, Math.round(c.warpSrc)));
    });
    if (!DIVS.includes(o.fx.delay.div)) o.fx.delay.div = "1/8D";
    // Four known effects, each once: an unknown one, or one already in an earlier slot, is replaced
    // by the first effect not in a slot.
    const fxKeys = FX_TYPES.map((d) => d[0]);
    o.fx.slots = o.fx.slots.map((t, n, all) => (fxKeys.includes(t) && all.indexOf(t) === n ? t : null));
    o.fx.slots = o.fx.slots.map((t) => t || fxKeys.find((k) => !o.fx.slots.includes(k) && (o.fx.slots.push(k), true)));
    o.fx.slots.length = 4;
    o.fx.crush.bits = Math.min(16, Math.max(2, o.fx.crush.bits));
    const X = o.fx, near = (v, list) => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
    if (!["soft", "hard", "fold"].includes(X.dist.type)) X.dist.type = "soft";
    X.chorus.voices = near(X.chorus.voices, [2, 4]); X.phaser.stages = near(X.phaser.stages, [4, 6, 8]); X.comp.ratio = near(X.comp.ratio, [2, 4, 10]);
    if (!DIVS.includes(X.phaser.div)) X.phaser.div = "1/4";
    if (!DIVS.includes(X.flanger.div)) X.flanger.div = "1/2";
    X.reverb.pre = Math.min(0.2, Math.max(0, X.reverb.pre));
    X.eq.lowFreq = Math.min(500, Math.max(30, X.eq.lowFreq)); X.eq.midFreq = Math.min(8000, Math.max(200, X.eq.midFreq));
    X.eq.highFreq = Math.min(16000, Math.max(1500, X.eq.highFreq)); X.eq.midQ = Math.min(4, Math.max(0.3, X.eq.midQ));
    X.comp.attack = Math.min(0.1, Math.max(0.0001, X.comp.attack));
    o.fx.crush.rate = Math.min(48000, Math.max(500, o.fx.crush.rate));
    fix(o, "voices", ENUMS.voices);
    o.osc.forEach((c) => { c.uni = Math.max(1, Math.min(8, Math.round(c.uni))); });
    o.pos = Math.min(1, Math.max(0, o.pos)); o.grain = Math.min(GRAIN_MAX, Math.max(0.01, o.grain)); o.bpm = Math.min(240, Math.max(40, o.bpm));
    return o;
  }
  const load = () => { try { const s = JSON.parse(store.getItem(STORE)); return s && s.osc && s.osc.length === 6 ? sanitize(merge(INIT, s)) : null; } catch (e) { return null; } };
  let P = load() || merge(INIT, {});
  let saveTimer = 0;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => { try { store.setItem(STORE, JSON.stringify(P)); } catch (e) {} }, 300); };

  // ---- engine ----------------------------------------------------------------
  const engine = { ctx: null, node: null, ready: null, pending: null };
  let liveCut = 0, liveRes = 0, liveEnv = [[0, 0], [0, 0], [0, 0]], liveLfo = [];
  let shownPos = P.pos, voicesOn = 0, run = null, previews = null, reqId = 0, gotId = 0;
  // The modulation apart from the knobs, as the engine reports it: Position's offset (the newest
  // note's, or the free-running LFOs'), and the free-running LFOs on Cutoff and Resonance. The
  // pictures add it to the knobs as they are now, so they move with an LFO even in silence, and
  // follow a knob being turned even when the host isn't running the plugin.
  let posMod = 0, cutMod = 0, resMod = 0;
  const clamp01 = (x) => Math.min(1, Math.max(0, x));
  // A knob as it plays: in the plugin, the macros (and any LFO on them) move it too.
  const asPlayed = (id, v) => (HOST && HOST.modulated ? HOST.modulated(id, v) : v);
  // Where the sound is reading the activity now.
  const posNow = () => (engine.node ? clamp01(asPlayed("pos", P.pos) + posMod) : P.pos);

  // What the engine reports about 30 times a second: where it's reading, the newest voice's
  // filter and envelopes, and the LFOs.
  function onEngineState(data) {
    if (data.type !== "state") return;
    const pm = +data.posMod || 0, cm = +data.cutMod || 0, rm = +data.resMod || 0;
    // A full redraw while something sounds or the modulation moves; otherwise only the dots.
    const moved = data.voices || voicesOn || Math.abs(pm - posMod) > 1e-5 || Math.abs(cm - cutMod) > 1e-5 || Math.abs(rm - resMod) > 1e-5;
    posMod = pm; cutMod = cm; resMod = rm;
    shownPos = data.pos; voicesOn = data.voices; liveCut = data.cut; liveRes = data.res;
    liveEnv = [data.env1, data.env2, data.env3 || [0, 0]]; liveLfo = data.lfos || [];
    if (moved) scheduleDraw(); else scheduleMod();
  }
  function startEngine() {
    if (engine.ready) return engine.ready;
    engine.ready = (async () => {
      if (HOST) {   // the plugin makes the sound
        engine.ctx = { state: "running", resume() {} };
        engine.node = { port: { postMessage: (m) => HOST.send(m) } };
        HOST.onState = onEngineState;
        sendParams(); sendCurves();
        return;
      }
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !("audioWorklet" in AC.prototype)) throw new Error("This browser can’t run the synth (it needs AudioWorklet).");
      const ctx = new AC({ latencyHint: "interactive" });
      await ctx.audioWorklet.addModule("waverunner-synth-worklet.js");
      const node = new AudioWorkletNode(ctx, "waverunner-synth", { numberOfInputs: 0, outputChannelCount: [2] });
      node.connect(ctx.destination);
      node.port.onmessage = ({ data }) => onEngineState(data);
      engine.ctx = ctx; engine.node = node;
      sendParams(); sendCurves();
      if (engine.pending) { sendTables(engine.pending); engine.pending = null; }
    })();
    engine.ready.catch((e) => { engine.ready = null; say(e.message); });
    return engine.ready;
  }
  const sendParams = () => { if (engine.node) engine.node.port.postMessage({ type: "params", p: { ...P, cap: LOW_POWER ? 4 : 8 } }); };
  let curves = null;
  const sendCurves = () => { if (engine.node && curves) engine.node.port.postMessage({ type: "curves", curves }); };
  function sendTables(msg) {
    if (!engine.node) { engine.pending = msg; return; }
    const transfer = [];
    msg.oscs.forEach((o) => { o.levels.forEach((l) => transfer.push(l.buffer)); transfer.push(o.gain.buffer); });
    engine.node.port.postMessage({ type: "tables", oscs: msg.oscs }, transfer);
  }
  async function noteOn(note, vel = 0.8) {
    keyState(note, true, vel);
    showVel(vel);
    try { await startEngine(); } catch (e) { return; }
    if (engine.ctx.state !== "running") engine.ctx.resume();
    engine.node.port.postMessage({ type: "noteOn", note, vel });
  }
  function noteOff(note) { keyState(note, false); if (engine.node) engine.node.port.postMessage({ type: "noteOff", note }); }
  // Start the audio engine on the first click or key press anywhere, so the first note isn't late.
  const warm = () => { startEngine().then(() => { if (engine.ctx.state !== "running") engine.ctx.resume(); }).catch(() => {}); };
  window.addEventListener("pointerdown", warm, { once: true, capture: true });
  window.addEventListener("keydown", warm, { once: true, capture: true });
  function allOff() { root.querySelectorAll(".key.on").forEach((k) => k.classList.remove("on")); if (engine.node) engine.node.port.postMessage({ type: "allOff" }); }

  // ---- tables (background worker) ---------------------------------------------
  let worker = null;
  try { worker = new Worker("waverunner-tables.js"); } catch (e) { worker = null; }
  if (worker) worker.onmessage = ({ data }) => {
    if (data.type === "error") { say(data.message); return; }
    if (typeof data.reqId !== "number" || data.reqId < gotId) return;
    gotId = data.reqId;
    previews = data.previews;
    sendTables(data);
    $("syn-building").hidden = data.reqId !== reqId ? false : true;
    scheduleDraw();
  };
  let tableTimer = 0;
  function requestTables(delay = 0) {
    if (!worker || !run || !run.track) return;
    clearTimeout(tableTimer);
    tableTimer = setTimeout(() => {
      $("syn-building").hidden = false;
      worker.postMessage({ reqId: ++reqId, id: run.id, track: { lat: run.track.lat, lng: run.track.lng, alt: run.track.alt }, grain: P.grain });
    }, delay);
  }

  // ---- knob ------------------------------------------------------------------
  const arc = (r, a0, a1) => {
    const p = (a) => [24 + r * Math.cos(a), 24 + r * Math.sin(a)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const A0 = Math.PI * 0.75, SPAN = Math.PI * 1.5;
  // chip: a compact one for a card's title row (its name and value in a small box; drag it up or
  // down, or double-click it to type a value). pid: the parameter it is, for the plugin's macros.
  function knob({ label, min, max, get, set, def, log = false, step = 0, fmt, read, big = false, bipolar = false, sq = false, chip = false, pid = "" }) {
    const wrap = document.createElement("div");
    wrap.className = "knob" + (big ? " big" : "") + (chip ? " chip" : "");
    if (pid) wrap.dataset.pid = pid;
    const id = "k" + Math.random().toString(36).slice(2, 8);
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 48 48"); svg.setAttribute("aria-hidden", "true");
    const track = document.createElementNS(NS, "path"), val = document.createElementNS(NS, "path"), tick = document.createElementNS(NS, "line");
    track.setAttribute("d", arc(19, A0, A0 + SPAN)); track.setAttribute("class", "k-track");
    val.setAttribute("class", "k-val"); tick.setAttribute("class", "k-tick");
    svg.append(track, val, tick);
    const dial = document.createElement("div");
    dial.className = "k-dial"; dial.tabIndex = 0; dial.setAttribute("role", "slider"); dial.id = id;
    dial.setAttribute("aria-valuemin", min); dial.setAttribute("aria-valuemax", max);
    const lab = document.createElement("span"); lab.className = "k-label"; lab.textContent = label; lab.id = id + "l";
    const out = document.createElement("span"); out.className = "k-out";
    dial.setAttribute("aria-labelledby", id + "l");
    dial.appendChild(svg);
    wrap.append(dial, lab, out);
    // sq: bipolar knob with a squared curve, so small amounts (vibrato, drift) are easy to set.
    const toN = (x) => (sq ? 0.5 + 0.5 * Math.sign(x) * Math.sqrt(Math.abs(x) / max) : log ? Math.log(x / min) / Math.log(max / min) : (x - min) / (max - min));
    const fromN = (n) => {
      let x;
      if (sq) { const u = 2 * n - 1; x = Math.sign(u) * u * u * max; } else x = log ? min * Math.pow(max / min, n) : min + n * (max - min);
      if (step) x = Math.round(x / step) * step;
      return Math.min(max, Math.max(min, x));
    };
    const show = () => {
      const x = get(), n = Math.min(1, Math.max(0, toN(x)));
      const from = bipolar ? A0 + SPAN / 2 : A0, to = A0 + SPAN * n;
      val.setAttribute("d", Math.abs(to - from) < 1e-3 ? "" : arc(19, Math.min(from, to), Math.max(from, to)));
      const a = A0 + SPAN * n;
      tick.setAttribute("x1", (24 + 9 * Math.cos(a)).toFixed(2)); tick.setAttribute("y1", (24 + 9 * Math.sin(a)).toFixed(2));
      tick.setAttribute("x2", (24 + 17 * Math.cos(a)).toFixed(2)); tick.setAttribute("y2", (24 + 17 * Math.sin(a)).toFixed(2));
      const text = fmt ? fmt(x) : String(x);
      // A chip has no dial to show a macro on: its value reads as the macro has it (cyan when that
      // differs from its own setting), except while it's being dragged.
      const played = chip && pid && !drag ? asPlayed(pid, x) : x, ptext = played === x ? text : fmt ? fmt(played) : String(played);
      wrap.classList.toggle("played", ptext !== text);
      out.textContent = ptext; dial.setAttribute("aria-valuenow", x);
      dial.setAttribute("aria-valuetext", ptext !== text ? `${text}, playing at ${ptext}` : text);
    };
    const put = (n) => { set(fromN(Math.min(1, Math.max(0, n)))); show(); changed(); };
    let drag = null;
    dial.addEventListener("pointerdown", (e) => { dial.setPointerCapture(e.pointerId); drag = { y: e.clientY, n: toN(get()) }; dial.focus(); e.preventDefault(); show(); });
    dial.addEventListener("pointermove", (e) => { if (!drag) return; const k = e.shiftKey ? 1000 : 180; put(drag.n + (drag.y - e.clientY) / k); });
    const end = () => { if (!drag) return; drag = null; show(); };
    dial.addEventListener("pointerup", end); dial.addEventListener("pointercancel", end); dial.addEventListener("lostpointercapture", end);
    dial.addEventListener("dblclick", () => { if (chip && typeIn) { typeIn(); return; } set(def); show(); changed(); });
    read = read || (fmt && fmt.read);
    const typeIn = TYPED && read ? () => editValue(out, { name: dial.getAttribute("aria-label") || label, read, min, max, step, fmt: fmt || String,
      put: (x) => { set(x); show(); changed(); }, back: () => dial.focus() }) : null;
    if (typeIn) {
      out.classList.add("typable"); out.title = "Double-click to type a value";
      out.addEventListener("dblclick", (e) => { e.preventDefault(); typeIn(); });
    }
    dial.addEventListener("wheel", (e) => { e.preventDefault(); put(toN(get()) - Math.sign(e.deltaY) * (step ? (step / (max - min)) : (e.shiftKey ? 0.002 : 0.02))); }, { passive: false });
    dial.addEventListener("keydown", (e) => {
      const fine = e.shiftKey ? 0.2 : 1, d = step && !log ? step / (max - min) : 0.01 * fine;
      const map = { ArrowUp: d, ArrowRight: d, ArrowDown: -d, ArrowLeft: -d, PageUp: 0.1, PageDown: -0.1 };
      if (e.key in map) { put(toN(get()) + map[e.key]); e.preventDefault(); }
      else if (e.key === "Enter" && typeIn) { typeIn(); e.preventDefault(); }
      else if (e.key === "Home") { put(0); e.preventDefault(); } else if (e.key === "End") { put(1); e.preventDefault(); }
    });
    show();
    wrap.refresh = show;
    allKnobs.push(wrap);
    return wrap;
  }

  // The Warp knob: its amount, with its kind as a menu where its name would be. FM, Ring mod and AM
  // take another oscillator (or the sub): the menu lists them by source ("FM from Heading").
  function warpKnob(o, O, b) {
    const k = b("Warp", "warpAmt", { min: 0, max: 1, fmt: pct, def: 0 });
    k.classList.add("warp");
    const sel = document.createElement("select");
    sel.className = "warp-sel"; sel.setAttribute("aria-label", `${O.name} warp`);
    const opt = (parent, value, text) => { const e = document.createElement("option"); e.value = value; e.textContent = text; parent.appendChild(e); };
    for (const [w, t] of WARPS) if (!WARP_FROM(w)) opt(sel, w, t);
    // The sources in the order the cards are shown (the plugin puts Latitude before Longitude), then the sub.
    const shown = (HOST && HOST.oscOrder) || OSC.map((_, i) => i);
    for (const [w, t] of WARPS) if (WARP_FROM(w)) {
      const g = document.createElement("optgroup"); g.label = t;
      [...shown, 6].forEach((i) => opt(g, `${w}:${i}`, `${t} from ${i === 6 ? "Sub" : OSC[i].name}`));
      sel.appendChild(g);
    }
    sel.value = WARP_FROM(o.warp) ? `${o.warp}:${o.warpSrc}` : o.warp;
    // Shown: a short face ("WARP" when off, else its kind); the menu over it, clear, opens the whole list.
    const face = document.createElement("span"); face.className = "warp-face"; face.setAttribute("aria-hidden", "true");
    const SHORT = { off: "Warp", sync: "Sync", bend: "Bend", mirror: "Mirror", quantize: "Quant", fm: "FM", ring: "Ring", am: "AM" };
    const show = () => { face.textContent = SHORT[o.warp] || "Warp"; k.dataset.warp = o.warp; sel.title = sel.selectedOptions[0] ? sel.selectedOptions[0].textContent : ""; };
    sel.addEventListener("change", () => { const [w, src] = sel.value.split(":"); o.warp = w; if (src !== undefined) o.warpSrc = +src; show(); changed(); });
    // The menu takes the name's place; the name stays, for screen readers and tooltips.
    const lab = k.querySelector(".k-label");
    const holder = document.createElement("span"); holder.className = "warp-pick";
    lab.classList.add("sr-label"); lab.after(holder); holder.append(face, sel);
    show();
    return k;
  }

  const select = (label, options, get, set) => {
    const wrap = document.createElement("label"); wrap.className = "pick";
    const span = document.createElement("span"); span.className = "k-label"; span.textContent = label;
    const sel = document.createElement("select");
    options.forEach(([v, t]) => { const o = document.createElement("option"); o.value = v; o.textContent = t; sel.appendChild(o); });
    sel.value = get();
    sel.addEventListener("change", () => { set(sel.value); changed(); });
    wrap.append(span, sel);
    return wrap;
  };

  // ---- formatting ---------------------------------------------------------------
  // Each format also reads a typed value back (see typed values, below): read(t, shown, raw)
  // gives the values t could mean, best first, given what the knob shows now.
  const reads = (fmt, read) => Object.assign(fmt, { read });
  const only = (t, ...units) => !!t && !t.side && units.includes(t.unit);
  const asPct = (t) => (only(t, "", "%") ? [t.n / 100] : []);
  const pct = reads((x) => Math.round(x * 100) + "%", asPct);
  const spct = reads((x) => (x > 0 ? "+" : "") + Math.round(x * 100) + "%", asPct);
  // A plain number is in the unit shown; if that's out of range, the other unit is tried.
  const sec = reads((x) => (x < 1 ? Math.round(x * 1000) + " ms" : x.toFixed(2) + " s"), (t, shown) =>
    only(t, "ms") ? [t.n / 1000] : only(t, "s") ? [t.n] : !only(t, "") ? [] : / ms$/.test(shown) ? [t.n / 1000, t.n] : [t.n, t.n / 1000]);
  const hz = reads((x) => (x >= 1000 ? (x / 1000).toFixed(x >= 10000 ? 0 : 1) + " kHz" : Math.round(x) + " Hz"), (t, shown) =>
    only(t, "khz") ? [t.n * 1000] : only(t, "hz") ? [t.n] : !only(t, "") ? [] : / kHz$/.test(shown) ? [t.n * 1000, t.n] : [t.n, t.n * 1000]);
  const lfoHz = reads((x) => (x < 1 ? x.toFixed(2) : x.toFixed(1)) + " Hz", (t) => (only(t, "", "hz") ? [t.n] : []));
  const signed = reads((x) => (x > 0 ? "+" : "") + x, (t) => (only(t, "") ? [t.n] : []));
  const int = reads((x) => String(x), (t) => (only(t, "") ? [t.n] : []));
  const msFmt = reads((x) => (x < 0.001 ? (x * 1000).toFixed(2) : x < 0.01 ? (x * 1000).toFixed(1) : Math.round(x * 1000)) + " ms", (t, shown) => sec.read(t, " ms"));
  const qFmt = reads((x) => x.toFixed(x < 1 ? 2 : 1), (t) => (only(t, "") ? [t.n] : []));
  // (Compact, so three EQ bands' readouts fit side by side: "+8.3dB", "\u221212dB".)
  const dB = reads((x) => (x > 0.05 ? "+" : x < -0.05 ? "\u2212" : "") + (Math.abs(x) >= 9.95 ? Math.round(Math.abs(x)) : Math.abs(x).toFixed(1)) + "dB", (t) => (only(t, "", "db") ? [t.n] : []));
  const bitsFmt = reads((x) => (Math.abs(x - Math.round(x)) < 0.05 ? Math.round(x) : x.toFixed(1)) + " bits", (t) => (only(t, "", "bits") ? [t.n] : []));
  const amtFmt = (dest) => reads((x) => {
    if (dest() === "pitch") { const st = x * 12; return (st > 0 ? "+" : st < 0 ? "\u2212" : "") + (Math.abs(st) < 1 ? Math.round(Math.abs(st) * 100) + "\u00a2" : Math.abs(st).toFixed(1) + " st"); }
    if (dest() === "cutoff") { const oc = x * 6; if (Math.abs(oc) < 0.005) return "0 oct"; return (oc > 0 ? "+" : "\u2212") + Math.abs(oc).toFixed(Math.abs(oc) < 1 ? 2 : 1) + " oct"; }
    return spct(x);
  }, (t, shown) => {
    if (dest() === "pitch") return only(t, "st") ? [t.n / 12] : only(t, "c") ? [t.n / 1200] : !only(t, "") ? [] : shown.endsWith("\u00a2") ? [t.n / 1200, t.n / 12] : [t.n / 12, t.n / 1200];
    if (dest() === "cutoff") return only(t, "", "oct") ? [t.n / 6] : [];
    return asPct(t);
  });
  const panFmt = reads((x) => (Math.abs(x) < 0.005 ? "C" : (x < 0 ? "L" : "R") + Math.round(Math.abs(x) * 100)), (t) =>
    !t || t.unit ? [] : t.side === "c" ? [0] : t.side === "l" ? [-Math.abs(t.n) / 100] : t.side === "r" ? [Math.abs(t.n) / 100] : [t.n / 100]);

  // ---- typed values (inside the plugin) -------------------------------------------------
  // Double-click a knob's value, or press Enter on the knob, to type an exact one, in the knob's
  // own units: "800", "800 Hz" or "0.8k" on Cutoff, "250", "250 ms" or "1.5 s" on a time,
  // "L30" on Pan. Enter or leaving the field sets it; Esc keeps the knob as it was.
  const TYPED = !!(HOST && HOST.typedValues);
  const UNITS = { "": "", "%": "%", db: "db", bit: "bits", bits: "bits", hz: "hz", k: "khz", khz: "khz", ms: "ms", s: "s", sec: "s", secs: "s", second: "s", seconds: "s",
    "\u00a2": "c", c: "c", ct: "c", cent: "c", cents: "c", st: "st", semi: "st", semis: "st", semitone: "st", semitones: "st",
    oct: "oct", octave: "oct", octaves: "oct" };
  // "+1,5 kHz" -> { n: 1.5, unit: "khz", side: "" }; "L 30" -> { n: 30, unit: "", side: "l" }.
  function token(raw) {
    let s = String(raw).trim().toLowerCase().replace(/[\u2212\u2013]/g, "-").replace(/\s+/g, " "), side = "", m;
    if (s === "off") return { n: 0, unit: "off", side };
    if (s === "c" || s === "center") return { n: 0, unit: "", side: "c" };
    if ((m = /^([lr]) ?(.*)$/.exec(s))) { side = m[1]; s = m[2]; }
    else if ((m = /^(.*\d) ?([lr])$/.exec(s))) { side = m[2]; s = m[1]; }
    if (!(m = /^([+-]?)(\d+(?:[.,]\d*)?|[.,]\d+) ?(.*)$/.exec(s)) || !(m[3] in UNITS)) return null;
    const num = /^\d{1,3},\d{3}$/.test(m[2]) ? m[2].replace(",", "") : m[2].replace(",", ".");   // 1,000 or 1,5
    const n = (m[1] === "-" ? -1 : 1) * parseFloat(num);
    return Number.isFinite(n) ? { n, unit: UNITS[m[3]], side } : null;
  }
  // A field over the value `out`. read(t, shown, raw) gives what was typed could mean, best first;
  // the first in [min, max] is set with put(x), or the first, held to the range. back: refocus.
  function editValue(out, { name, read, min, max, step = 0, fmt = String, put, back }) {
    if (out.hidden || !out.isConnected) return;
    const was = out.textContent, input = document.createElement("input");
    input.className = "k-edit"; input.type = "text"; input.value = was;
    input.spellcheck = false; input.autocomplete = "off"; input.setAttribute("enterkeyhint", "done");
    input.setAttribute("aria-label", name + ", type a value");
    out.hidden = true; out.after(input);
    input.focus(); input.select();
    let done = false;
    const close = () => { done = true; input.remove(); out.hidden = false; };
    const finish = (how) => {
      if (done) return;
      const raw = input.value.trim();
      if (how === "cancel" || !raw || raw === was) { close(); if (how !== "blur" && back) back(); return; }
      const found = (read(token(raw), was, raw) || []).filter(Number.isFinite);
      if (!found.length) {
        if (how === "enter") { input.setAttribute("aria-invalid", "true"); say(`\u201c${raw}\u201d isn\u2019t a value for ${name}. Try ${was}.`); input.select(); return; }
        close(); say(`\u201c${raw}\u201d isn\u2019t a value for ${name}, so it stayed at ${was}.`); return;
      }
      let x = found.find((v) => v >= min && v <= max);
      if (x === undefined) x = found[0];
      if (step) x = Math.round(x / step) * step;
      const v = Math.min(max, Math.max(min, x));
      close(); put(v);
      say(v === x ? "" : x > max ? `${name} goes up to ${fmt(max)}.` : `${name} goes down to ${fmt(min)}.`);
      if (how !== "blur" && back) back();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();   // typing mustn't play the piano or move other controls
      if (e.key === "Enter") { e.preventDefault(); finish("enter"); }
      else if (e.key === "Escape") { e.preventDefault(); finish("cancel"); }
    });
    input.addEventListener("keyup", (e) => e.stopPropagation());
    input.addEventListener("input", () => input.removeAttribute("aria-invalid"));
    input.addEventListener("blur", () => finish("blur"));
  }
  if (HOST) HOST.editValue = editValue;
  if (HOST) HOST.redraw = () => scheduleDraw();
  // The plugin's cards can be dragged into another order: the slots, as the sound goes through them.
  if (HOST) HOST.moveFx = (slots) => {
    if (!Array.isArray(slots) || slots.length !== 4 || [...slots].sort().join() !== [...P.fx.slots].sort().join() || slots.join() === P.fx.slots.join()) return false;
    P.fx.slots = slots.slice(); build(); changed();
    return true;
  };   // something the pictures show moved (a macro on Warp)

  // ---- build -------------------------------------------------------------------------
  let onChange = null;
  function changed() { save(); sendParams(); if (onChange) onChange(); scheduleDraw(); }

  const card = (cls, title, extra) => {
    const c = document.createElement("section"); c.className = "syn-card " + cls;
    const head = document.createElement("div"); head.className = "card-head";
    const h = document.createElement("h3"); h.textContent = title; head.appendChild(h);
    if (extra) head.appendChild(extra);
    c.appendChild(head);
    const k = document.createElement("div"); k.className = "knobs"; c.appendChild(k);
    return [c, k];
  };

  const scopes = [], allKnobs = [];
  function refreshAll() { allKnobs.forEach((k) => k.isConnected && k.refresh()); }
  // A small on/off switch for a card's title row.
  const toggle = (label, get, set, title) => {
    const b = document.createElement("button"); b.type = "button"; b.className = "tog"; b.textContent = label;
    if (title) { b.title = title; b.setAttribute("aria-label", title); }
    b.setAttribute("aria-pressed", String(get()));
    b.addEventListener("click", () => { set(!get()); b.setAttribute("aria-pressed", String(get())); changed(); });
    return b;
  };
  // The EQ band whose frequency the EQ's title row shows (the one last clicked).
  let eqBand = "mid";
  function showBand(card, band) {
    if (!card || eqBand === band && card.querySelector(`.knob.band-on[data-band="${band}"]`)) return;
    eqBand = band;
    card.querySelectorAll(".knob[data-band]").forEach((k) => {
      if (k.classList.contains("chip")) k.hidden = k.dataset.band !== band;
      else k.classList.toggle("band-on", k.dataset.band === band);
    });
  }
  function build() {
    const oscBox = $("syn-oscs"), modBox = $("syn-mods"), glob = $("syn-global-knobs"), fxBox = $("syn-fx");
    [oscBox, modBox, glob, fxBox].forEach((b) => { b.textContent = ""; });
    scopes.length = 0; allKnobs.length = 0;

    let lastGrain = P.grain;
    glob.append(...[
      knob({ label: "Position", big: true, min: 0, max: 1, def: INIT.pos, get: () => P.pos, set: (v) => { P.pos = v; }, fmt: pct }),
      knob({ label: "Grain", big: true, min: 0.01, max: GRAIN_MAX, log: true, def: INIT.grain, get: () => P.grain, set: (v) => { P.grain = v; }, fmt: reads((x) => (x * 100).toFixed(x < 0.1 ? 1 : 0) + "%", asPct) }),
      knob({ label: "Analog", min: 0, max: 1, def: 0, get: () => P.analog, set: (v) => { P.analog = v; }, fmt: pct }),
      knob({ label: "Glide", min: 0, max: 1, def: 0, get: () => P.glide, set: (v) => { P.glide = v; }, fmt: reads((x) => (x < 0.001 ? "Off" : sec(x)), (t, shown) => (only(t, "off") ? [0] : sec.read(t, shown === "Off" ? " ms" : shown))) }),
      // In the plugin, the project's tempo sets the BPM.
      HOST ? null : knob({ label: "BPM", min: 40, max: 240, step: 1, def: 120, get: () => P.bpm, set: (v) => { P.bpm = v; }, fmt: int }),
      knob({ label: "Master", min: 0, max: 1, def: INIT.master, get: () => P.master, set: (v) => { P.master = v; }, fmt: pct }),
      select("Voices", VOICES, () => P.voices, (v) => { P.voices = v; if (engine.node) engine.node.port.postMessage({ type: "allOff" }); }),
    ].filter(Boolean));
    onChange = () => { if (P.grain !== lastGrain) { lastGrain = P.grain; requestTables(120); } };

    OSC.forEach((O, k) => {
      const o = P.osc[k];
      const c = document.createElement("article"); c.className = "osc" + (o.on ? "" : " off"); c.style.setProperty("--c", `var(${O.color})`);
      c.dataset.osc = String(k);   // which oscillator (a host may show the cards in another order)
      const head = document.createElement("header");
      const pow = document.createElement("button"); pow.type = "button"; pow.className = "pow"; pow.setAttribute("aria-pressed", String(o.on));
      pow.innerHTML = `<span class="led" aria-hidden="true"></span>`; pow.append(O.name);
      pow.addEventListener("click", () => { o.on = !o.on; pow.setAttribute("aria-pressed", String(o.on)); c.classList.toggle("off", !o.on); changed(); });
      const sub = document.createElement("span"); sub.className = "osc-sub"; sub.textContent = O.sub;
      head.append(pow, sub);
      sub.title = O.sub;

      const cv = document.createElement("canvas"); cv.className = "scope"; cv.setAttribute("role", "img");
      cv.setAttribute("aria-label", `${O.name} wave at the current position`);
      scopes.push({ cv, k });
      const kn = document.createElement("div"); kn.className = "knobs";
      const b = (label, key, opt) => knob({ label, get: () => o[key], set: (v) => { o[key] = v; }, def: INIT.osc[0][key] ?? 0, ...opt });
      kn.append(
        b("Level", "level", { min: 0, max: 1, fmt: pct, def: 0.6 }),
        b("Pan", "pan", { min: -1, max: 1, fmt: panFmt, bipolar: true }),
        b("Oct", "oct", { min: -3, max: 3, step: 1, fmt: signed, bipolar: true }),
        b("Semi", "semi", { min: -12, max: 12, step: 1, fmt: signed, bipolar: true }),
        b("Fine", "fine", { min: -100, max: 100, step: 1, fmt: reads((x) => signed(x) + "¢", (t) => (only(t, "", "c") ? [t.n] : [])), bipolar: true }),
        b("Uni", "uni", { min: 1, max: 8, step: 1, fmt: int, def: 1 }),
        b("Detune", "detune", { min: 0, max: 1, fmt: pct }),
        b("Width", "spread", { min: 0, max: 1, fmt: pct }),
        warpKnob(o, O, b),
      );
      c.append(head, cv, kn);
      oscBox.appendChild(c);
    });

    const [fc, fk] = card("filter", "Filter", select("Type", FILTERS, () => P.filter.type, (v) => { P.filter.type = v; }));
    const graph = document.createElementNS(NS, "svg");
    graph.setAttribute("viewBox", `0 0 ${FG.W} ${FG.H}`); graph.setAttribute("class", "fgraph");
    graph.setAttribute("role", "img"); graph.setAttribute("aria-label", "Filter response: drag left and right for cutoff, up and down for resonance");
    const fbody = document.createElement("div"); fbody.className = "fbody";
    fc.insertBefore(fbody, fk); fbody.append(graph, fk);
    filterGraph.svg = graph;
    let fdrag = null;
    const fromEvent = (e) => { const r = graph.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height]; };
    graph.addEventListener("pointerdown", (e) => { graph.setPointerCapture(e.pointerId); fdrag = true; dragFilter(fromEvent(e)); e.preventDefault(); });
    graph.addEventListener("pointermove", (e) => { if (fdrag) dragFilter(fromEvent(e)); });
    graph.addEventListener("pointerup", () => { fdrag = null; }); graph.addEventListener("pointercancel", () => { fdrag = null; }); graph.addEventListener("lostpointercapture", () => { fdrag = null; });
    const cutKnob = knob({ label: "Cutoff", min: 20, max: 20000, log: true, def: INIT.filter.cutoff, get: () => P.filter.cutoff, set: (v) => { P.filter.cutoff = v; }, fmt: hz });
    const resKnob = knob({ label: "Res", min: 0, max: 1, def: INIT.filter.res, get: () => P.filter.res, set: (v) => { P.filter.res = v; }, fmt: pct });
    filterGraph.knobs = [cutKnob, resKnob];
    const velCutKnob = knob({ label: "Vel", min: 0, max: 1, def: 0, get: () => P.vel.cut, set: (v) => { P.vel.cut = v; }, fmt: pct });
    fk.append(
      cutKnob,
      resKnob,
      knob({ label: "Drive", min: 0, max: 1, def: 0, get: () => P.filter.drive, set: (v) => { P.filter.drive = v; }, fmt: pct }),
      knob({ label: "Key track", min: 0, max: 1, def: INIT.filter.keytrack, get: () => P.filter.keytrack, set: (v) => { P.filter.keytrack = v; }, fmt: pct }),
      velCutKnob,
    );
    const envCard = (title, E, I, withDest, which) => {
      const g = document.createElementNS(NS, "svg"); g.setAttribute("viewBox", "0 0 200 52"); g.setAttribute("class", "envg");
      g.setAttribute("role", "img"); g.setAttribute("aria-label", title + " shape");
      const head = withDest ? select("Target", DESTS, () => E.dest, (v) => { E.dest = v; }) : null;
      const [c, kk] = card("env", title, head);
      c.insertBefore(g, kk);
      const draw = () => { g.innerHTML = envShape(E) + `<circle class="viz-dot" r="3.6" visibility="hidden"/>`; };
      envViz[which] = { svg: g, E, draw };
      const t = (label, key) => knob({ label, min: key === "a" ? 0.001 : 0.005, max: key === "r" ? 8 : 5, log: true, def: I[key], get: () => E[key], set: (v) => { E[key] = v; draw(); }, fmt: sec });
      kk.append(t("Attack", "a"), t("Decay", "d"),
        knob({ label: "Sustain", min: 0, max: 1, def: I.s, get: () => E.s, set: (v) => { E.s = v; draw(); }, fmt: pct }), t("Release", "r"));
      if (!withDest) kk.append(knob({ label: "Vel", min: 0, max: 1, def: INIT.vel.amp, get: () => P.vel.amp, set: (v) => { P.vel.amp = v; }, fmt: pct }));
      if (withDest) kk.append(knob({ label: "Amount", min: -1, max: 1, bipolar: true, sq: true, def: 0, get: () => E.amt, set: (v) => { E.amt = v; }, fmt: amtFmt(() => E.dest) }));
      draw();
      return c;
    };
    const lfoCard = (i) => {
      const L = P.lfo[i];
      const head = document.createElement("div"); head.className = "picks";
      const g = document.createElementNS(NS, "svg"); g.setAttribute("viewBox", "0 0 120 44"); g.setAttribute("class", "lfog");
      g.setAttribute("role", "img"); g.setAttribute("aria-label", `LFO ${i + 1} shape`);
      const redraw = () => {
        g.innerHTML = lfoShape(L.shape) + `<circle class="viz-dot" r="3.4" visibility="hidden"/>`;
        g.classList.toggle("idle", L.dest === "none" || !L.amt);
        // A run wave wears its oscillator's color; a metric its own.
        g.style.color = waveK(L.shape) >= 0 ? `var(${OSC[waveK(L.shape)].color})` : metricK(L.shape) ? `var(${METRICS[metricK(L.shape)].color})` : "";
      };
      head.append(select("Shape", SHAPES, () => L.shape, (v) => { L.shape = v; redraw(); }), select("Target", DESTS, () => L.dest, (v) => { L.dest = v; redraw(); }));
      const [c, kk] = card("lfo", `LFO ${i + 1}`, head);
      const tg = document.createElement("div"); tg.className = "tg-row";
      tg.append(toggle("Sync", () => L.sync, (v) => { L.sync = v; build(); }, `LFO ${i + 1}: sync the rate to BPM`),
        toggle("Trig", () => L.retrig, (v) => { L.retrig = v; }, `LFO ${i + 1}: restart on every note`));
      c.insertBefore(tg, kk);
      const body = document.createElement("div"); body.className = "lbody";
      c.insertBefore(body, kk); body.append(g, kk);
      lfoViz[i] = { svg: g, L, redraw };
      redraw();
      kk.append(
        L.sync ? divKnob("Rate", () => L.div, (v) => { L.div = v; }, "1/4", LFO_DIVS)
          : knob({ label: "Rate", min: 0.01, max: 20, log: true, def: INIT.lfo[i].rate, get: () => L.rate, set: (v) => { L.rate = v; }, fmt: lfoHz }),
        knob({ label: "Amount", min: -1, max: 1, bipolar: true, sq: true, def: 0, get: () => L.amt, set: (v) => { L.amt = v; redraw(); }, fmt: amtFmt(() => L.dest) }),
      );
      return c;
    };
    const lfoBox = document.createElement("div"); lfoBox.className = "syn-lfos";
    lfoBox.append(...P.lfo.map((_, i) => lfoCard(i)));
    modBox.append(fc, envCard("Amp envelope", P.env1, INIT.env1, false, 0), envCard("Mod envelope 1", P.env2, INIT.env2, true, 1),
      envCard("Mod envelope 2", P.env3, INIT.env3, true, 2), lfoBox);

    // Sub and noise
    const [sc, sk] = card("subnoise", "Sub & noise");
    sk.append(
      knob({ label: "Sub", min: 0, max: 1, def: 0, get: () => P.sub.level, set: (v) => { P.sub.level = v; }, fmt: pct }),
      knob({ label: "Sub oct", min: -2, max: -1, step: 1, def: -1, get: () => P.sub.oct, set: (v) => { P.sub.oct = v; }, fmt: int }),
      knob({ label: "Noise", min: 0, max: 1, def: 0, sq: false, get: () => P.noise.level, set: (v) => { P.noise.level = v; }, fmt: pct }),
      knob({ label: "Color", min: 0, max: 1, def: 0.5, get: () => P.noise.color, set: (v) => { P.noise.color = v; }, fmt: pct }),
    );



    // Effects: four slots in the order the sound goes through them. Each card's title is a menu of
    // the effects; choosing one already in another slot swaps the two. Each effect keeps its own
    // settings, wherever it sits.
    const fx = P.fx;
    // Distortion: soft clipping with a little asymmetry (so it growls rather than buzzes), then a
    // tone control (a low-pass from 700 Hz to 18 kHz). Tape's Tone runs from 2.5 to 18 kHz.
    const distTone = (x) => 700 * Math.pow(18000 / 700, x), tapeTone = (x) => 2500 * Math.pow(18000 / 2500, x);
    const toneFmt = (f, lo) => reads((x) => hz(f(x)), (t, shown) => hz.read(t, shown).map((v) => (v > 0 ? Math.log(v / lo) / Math.log(18000 / lo) : NaN)));
    const mixKnob = (F, def) => knob({ label: "Mix", min: 0, max: 1, def, get: () => F.mix, set: (v) => { F.mix = v; }, fmt: pct });
    // Each effect: three knobs, Mix always the third (EQ has none: its bands are the knobs), and
    // its other settings in its title row: switches, small menus, and chips (compact knobs).
    const pick = (label, options, get, set) => {   // a small menu for a title row, its name for screen readers
      const w = select(label, options, () => String(get()), (v) => set(v)); w.classList.add("fx-menu"); return w;
    };
    const FX_KNOBS = {
      dist: (F) => [knob({ label: "Drive", min: 0, max: 1, def: 0.5, get: () => F.drive, set: (v) => { F.drive = v; }, fmt: pct }),
        knob({ label: "Tone", min: 0, max: 1, def: 0.6, get: () => F.tone, set: (v) => { F.tone = v; }, fmt: toneFmt(distTone, 700) }), mixKnob(F, 1)],
      chorus: (F) => [knob({ label: "Rate", min: 0.05, max: 5, log: true, def: 0.5, get: () => F.rate, set: (v) => { F.rate = v; }, fmt: lfoHz }),
        knob({ label: "Depth", min: 0, max: 1, def: 0.5, get: () => F.depth, set: (v) => { F.depth = v; }, fmt: pct }), mixKnob(F, 0.5)],
      delay: (F) => [F.sync ? divKnob("Time", () => F.div, (v) => { F.div = v; }, "1/8D")
          : knob({ label: "Time", min: 0.02, max: 2.4, log: true, def: 0.35, get: () => F.time, set: (v) => { F.time = v; }, fmt: sec }),
        knob({ label: "Feedback", min: 0, max: 0.95, def: 0.35, get: () => F.fb, set: (v) => { F.fb = v; }, fmt: pct }), mixKnob(F, 0.25)],
      reverb: (F) => [knob({ label: "Size", min: 0, max: 1, def: 0.6, get: () => F.size, set: (v) => { F.size = v; }, fmt: pct }),
        knob({ label: "Damp", min: 0, max: 1, def: 0.4, get: () => F.damp, set: (v) => { F.damp = v; }, fmt: pct }), mixKnob(F, 0.25)],
      // EQ's bands: click one to set its frequency (and the middle one's Q) in the title row.
      eq: (F) => [["Low", "low"], ["Mid", "mid"], ["High", "high"]].map(([label, key]) => {
        const k = knob({ label, min: -12, max: 12, def: 0, get: () => F[key], set: (v) => { F[key] = v; }, fmt: dB });
        k.dataset.band = key; k.classList.toggle("band-on", eqBand === key);
        k.addEventListener("pointerdown", () => showBand(k.closest(".syn-card"), key), true);
        k.addEventListener("focusin", () => showBand(k.closest(".syn-card"), key));
        return k;
      }),
      phaser: (F) => [F.sync ? divKnob("Rate", () => F.div, (v) => { F.div = v; }, "1/4")
          : knob({ label: "Rate", min: 0.02, max: 5, log: true, def: 0.3, get: () => F.rate, set: (v) => { F.rate = v; }, fmt: lfoHz }),
        knob({ label: "Color", min: 0, max: 1, def: 0.5, get: () => F.color, set: (v) => { F.color = v; }, fmt: pct }), mixKnob(F, 1)],
      flanger: (F) => [F.sync ? divKnob("Rate", () => F.div, (v) => { F.div = v; }, "1/2")
          : knob({ label: "Rate", min: 0.02, max: 5, log: true, def: 0.15, get: () => F.rate, set: (v) => { F.rate = v; }, fmt: lfoHz }),
        knob({ label: "Feedback", min: 0, max: 0.9, def: 0.5, get: () => F.fb, set: (v) => { F.fb = v; }, fmt: pct }), mixKnob(F, 1)],
      crush: (F) => [knob({ label: "Bits", min: 2, max: 16, def: 8, get: () => F.bits, set: (v) => { F.bits = v; }, fmt: bitsFmt }),
        knob({ label: "Rate", min: 500, max: 48000, log: true, def: 12000, get: () => F.rate, set: (v) => { F.rate = v; }, fmt: hz }), mixKnob(F, 1)],
      tape: (F) => [knob({ label: "Wow", min: 0, max: 1, def: 0.3, get: () => F.wow, set: (v) => { F.wow = v; }, fmt: pct }),
        knob({ label: "Drive", min: 0, max: 1, def: 0.3, get: () => F.drive, set: (v) => { F.drive = v; }, fmt: pct }), mixKnob(F, 1)],
      comp: (F) => [knob({ label: "Amount", min: 0, max: 1, def: 0.5, get: () => F.amount, set: (v) => { F.amount = v; }, fmt: pct }),
        knob({ label: "Attack", min: 0.0001, max: 0.1, log: true, def: 0.01, get: () => F.attack, set: (v) => { F.attack = v; }, fmt: msFmt }), mixKnob(F, 1)],
    };
    const FX_EXTRA = {
      dist: (F) => [pick("Type", [["soft", "Soft"], ["hard", "Hard"], ["fold", "Fold"]], () => F.type, (v) => { F.type = v; })],
      chorus: (F) => [pick("Voices", [["2", "2 voices"], ["4", "4 voices"]], () => F.voices, (v) => { F.voices = +v; })],
      delay: (F) => [toggle("Sync", () => F.sync, (v) => { F.sync = v; build(); }, "Sync the delay to BPM"), toggle("Ping-pong", () => F.pingpong, (v) => { F.pingpong = v; }, "Bounce repeats left and right")],
      reverb: (F) => [knob({ label: "Pre", chip: true, pid: "reverbPre", min: 0, max: 0.2, def: 0, get: () => F.pre, set: (v) => { F.pre = v; }, fmt: sec })],
      eq: (F) => [
        ...[["low", "lowFreq", 30, 500, 120], ["mid", "midFreq", 200, 8000, 1000], ["high", "highFreq", 1500, 16000, 6000]].map(([band, key, mn, mx, def]) => {
          const c = knob({ label: "Freq", chip: true, pid: "eq" + key[0].toUpperCase() + key.slice(1), min: mn, max: mx, log: true, def, get: () => F[key], set: (v) => { F[key] = v; }, fmt: hz });
          c.dataset.band = band; c.hidden = eqBand !== band; return c;
        }),
        (() => { const c = knob({ label: "Q", chip: true, pid: "eqMidQ", min: 0.3, max: 4, log: true, def: 0.7, get: () => F.midQ, set: (v) => { F.midQ = v; }, fmt: qFmt }); c.dataset.band = "mid"; c.hidden = eqBand !== "mid"; return c; })(),
      ],
      phaser: (F) => [toggle("Sync", () => F.sync, (v) => { F.sync = v; build(); }, "Sync the phaser to BPM"),
        pick("Stages", [["4", "4 st"], ["6", "6 st"], ["8", "8 st"]], () => F.stages, (v) => { F.stages = +v; })],
      flanger: (F) => [toggle("Sync", () => F.sync, (v) => { F.sync = v; build(); }, "Sync the flanger to BPM")],
      tape: (F) => [knob({ label: "Tone", chip: true, pid: "tapeTone", min: 0, max: 1, def: 0.6, get: () => F.tone, set: (v) => { F.tone = v; }, fmt: toneFmt(tapeTone, 2500) })],
      comp: (F) => [pick("Ratio", [["2", "2:1"], ["4", "4:1"], ["10", "10:1"]], () => F.ratio, (v) => { F.ratio = +v; }),
        knob({ label: "Rel", chip: true, pid: "compRelease", min: 0.02, max: 1, log: true, def: 0.15, get: () => F.release, set: (v) => { F.release = v; }, fmt: sec })],
      // (Its auto gain is always on: it gives back what it takes off.)
    };
    const fxCard = (n) => {
      const t = fx.slots[n], F = fx[t], name = FX_TYPES.find((d) => d[0] === t)[1];
      const head = document.createElement("div"); head.className = "picks";
      const [c, k] = card("fx" + (F.on ? "" : " off"), name, head);
      c.dataset.fx = t; c.dataset.slot = String(n);
      // The title is the slot's menu.
      const h = c.querySelector("h3"), sel = document.createElement("select");
      sel.className = "fx-type"; sel.setAttribute("aria-label", `Effect ${n + 1} of 4`);
      FX_TYPES.forEach(([v, text]) => { const o = document.createElement("option"); o.value = v; o.textContent = text; sel.appendChild(o); });
      sel.value = t;
      sel.addEventListener("change", () => {
        const to = sel.value, m = fx.slots.indexOf(to);
        if (m >= 0) fx.slots[m] = t;   // already in another slot: the two swap
        fx.slots[n] = to; fx[to].on = true;
        build(); changed();
        document.querySelector(`#syn-fx .syn-card.fx[data-slot="${n}"] .fx-type`)?.focus();
      });
      // (A transparent menu over the name, so the title is as wide as the name, not the longest choice.)
      const pick = document.createElement("span"), face = document.createElement("span");
      pick.className = "fx-pick"; face.className = "fx-name"; face.textContent = name; face.setAttribute("aria-hidden", "true");
      pick.append(face, sel);
      h.textContent = ""; h.append(pick);
      head.append(toggle("On", () => F.on, (v) => { F.on = v; c.classList.toggle("off", !v); }, name + " on"), ...(FX_EXTRA[t] ? FX_EXTRA[t](F) : []));
      k.append(...FX_KNOBS[t](F));
      return c;
    };
    fxBox.append(sc, ...[0, 1, 2, 3].map(fxCard));
    metricLabels();
    scheduleDraw();
  }
  // A knob that steps through tempo divisions (4 bars ... 1/16T).
  const divKnob = (label, get, set, def, list = DIVS) => noteValue(knob({ label, min: 0, max: list.length - 1, step: 1, def: list.indexOf(def),
    get: () => Math.max(0, list.indexOf(get())), set: (v) => set(list[v]), fmt: (x) => list[x],
    read: (t, shown, raw) => { const k = (d) => d.toLowerCase().replace(/\s+/g, ""), i = list.findIndex((d) => k(d) === k(raw)); return i < 0 ? [] : [i]; } }));
  // (A note value isn't a knob a macro can turn: it says so.)
  const noteValue = (k) => { k.dataset.notevalue = "1"; return k; };

  // Metric shapes say when the run doesn't have that reading.
  function metricLabels() {
    document.querySelectorAll('.syn-card.lfo option[value^="m:"]').forEach((o) => {
      const k = o.value.slice(2);
      o.textContent = metricName(k) + (curves && !curves[k] ? " (not in this activity)" : "");
    });
  }

  // ---- drawing ------------------------------------------------------------------------
  let drawQueued = false;
  function scheduleDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(() => { drawQueued = false; draw(); }); } }
  let lastView = "";
  function draw() {
    const pos = posNow();
    // Tell the explainer below where the synth is reading the run.
    const view = { pos, grain: P.grain }, key = pos.toFixed(4) + "/" + P.grain;
    window.waverunnerSynthView = view;
    if (key !== lastView) { lastView = key; window.dispatchEvent(new CustomEvent("waverunner:synth", { detail: view })); }
    drawMap(pos);
    filterGraph();
    allKnobs.forEach((k) => { if (k.isConnected && k.classList.contains("chip") && k.dataset.pid) k.refresh(); });   // (a macro may have moved one)
    lfoViz.forEach((v) => { if (v && waveK(v.L.shape) >= 0) v.redraw(); });
    drawMod();
    const dpr = window.devicePixelRatio || 1;
    for (const { cv, k } of scopes) {
      const w = cv.clientWidth, h = cv.clientHeight;
      if (!w) continue;
      if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
      const g = cv.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
      const css = getComputedStyle(cv);
      g.strokeStyle = css.getPropertyValue("--grid-line").trim() || "#241a13"; g.lineWidth = 1;
      g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
      if (!previews) continue;
      const o = P.osc[k];
      const wave = warpedWave(k, o, pos);
      const n = wave.length;
      g.strokeStyle = css.getPropertyValue("color").trim(); g.lineWidth = 1.6; g.lineJoin = "round";
      g.beginPath();
      wave.forEach((v, i) => { const x = (i / (n - 1)) * w, y = h / 2 - Math.max(-1, Math.min(1, v)) * (h / 2 - 3); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
      if (k >= 3) {  // where the cycle starts reading: set by the position
        g.strokeStyle = css.getPropertyValue("color").trim(); g.globalAlpha = 0.5; g.setLineDash([3, 3]);
        g.beginPath(); g.moveTo(pos * w, 2); g.lineTo(pos * w, h - 2); g.stroke(); g.setLineDash([]); g.globalAlpha = 1;
      }
    }
    if (run && run.km) {
      const w = Math.min(1, P.grain), s = pos * (1 - w);
      const kmOf = (x) => (x * run.km).toFixed(2), grainText = w * run.km * 1000 >= 1000 ? (w * run.km).toFixed(2) + " km" : Math.round(w * run.km * 1000) + " m";
      if (HOST) $("syn-readout").textContent = `(${kmOf(s)} to ${kmOf(s + w)} km) of ${run.km.toFixed(1)} km [grain ${grainText}]`;
      else $("syn-readout").textContent = `Position ${Math.round(pos * 100)}%: the section from ${(s * run.km).toFixed(2)} to ${((s + w) * run.km).toFixed(2)} km of ${run.km.toFixed(1)} km (grain ${(w * run.km * 1000 >= 1000 ? (w * run.km).toFixed(2) + " km" : Math.round(w * run.km * 1000) + " m")}).`;
    }
  }

  // An oscillator's wave as it plays, one cycle (in the table's own phase, as the cards show it),
  // with its Warp: the same reshaping as the engine (waverunner-synth-worklet.js). For FM, ring
  // and AM the modulator is the source oscillator's wave (or the sub's sine) at its pitch
  // relative to this one, starting together, as at the start of a note.
  function previewAt(k, pos) {
    const pv = previews[k], n = 128;
    let wave;
    if (pv.frames > 1) {
      const fp = pos * (pv.frames - 1), f0 = Math.min(Math.floor(fp), pv.frames - 2), t = fp - f0;
      const gain = k < 3 ? pv.gain[f0] + t * (pv.gain[f0 + 1] - pv.gain[f0]) : 1;
      wave = Array.from({ length: n }, (_, i) => (pv.wave[f0 * n + i] * (1 - t) + pv.wave[(f0 + 1) * n + i] * t) * gain);
    } else wave = Array.from(pv.wave);
    return wave;
  }
  const readCycle = (wave, x) => { const n = wave.length, y = (((x % 1) + 1) % 1) * n, a = Math.floor(y) % n, f = y - Math.floor(y); return wave[a] + f * (wave[(a + 1) % n] - wave[a]); };
  // The Warp amount as it plays: in the plugin, the macros (and any LFO on them) move it too.
  const warpAmtOf = (k, o) => (HOST && HOST.modulated ? HOST.modulated("osc" + (k + 1) + "WarpAmt", o.warpAmt) : o.warpAmt);
  function warpedWave(k, o, pos) {
    const wa = warpAmtOf(k, o), plain = previewAt(k, pos), wm = wa > 0 ? o.warp || "off" : "off";
    if (wm === "off") return plain;
    const N = 512, off = k >= 3 ? pos : 0;
    const syncR = 1 + 7 * wa, bendE = 1 + 3 * wa, qN = Math.round(Math.pow(2, 8 - 6 * wa));
    let mod = null;
    if (WARP_FROM(wm)) {
      const semis = (x) => x.oct * 12 + x.semi + x.fine / 100;
      if (o.warpSrc === 6) { const r = Math.pow(2, (P.sub.oct * 12 - semis(o)) / 12); mod = (ph) => Math.sin(2 * Math.PI * ph * r); }
      else {
        const s = P.osc[o.warpSrc], src = previewAt(o.warpSrc, pos), r = Math.pow(2, (semis(s) - semis(o)) / 12), soff = o.warpSrc >= 3 ? pos : 0;
        mod = (ph) => Math.max(-1, Math.min(1, readCycle(src, ph * r + soff)));
      }
    }
    return Array.from({ length: N }, (_, i) => {
      const u = i / N, ph = u - off;   // u: where in the table (as drawn); ph: where in the note's cycle
      let x = u;
      if (wm === "sync") x = (x * syncR) % 1;
      else if (wm === "bend") x = x < 0.5 ? 0.5 * Math.pow(2 * x, bendE) : 1 - 0.5 * Math.pow(2 - 2 * x, bendE);
      else if (wm === "quantize") x = Math.floor(x * qN) / qN;
      else if (wm === "fm") x = x + wa * 1.5 * mod(ph);
      let s = readCycle(plain, x);
      if (wm === "mirror" && u >= 0.5) s += wa * (-readCycle(plain, 1 - u) - s);
      if (wm === "ring") s += wa * (s * mod(ph) - s);
      else if (wm === "am") s += wa * (s * (0.5 + 0.5 * mod(ph)) - s);
      return s;
    });
  }

  // ---- envelope and LFO displays ----------------------------------------------------------
  const envViz = [], lfoViz = [];
  const ENV = { x0: 4, x1: 196, top: 6, base: 48, hold: 0.6 };
  function envGeom(E) {
    const tot = E.a + E.d + ENV.hold + E.r, x = (t) => ENV.x0 + (t / tot) * (ENV.x1 - ENV.x0), y = (v) => ENV.base - v * (ENV.base - ENV.top);
    return { x, y, xa: x(E.a), xd: x(E.a + E.d), xs: x(E.a + E.d + ENV.hold) };
  }
  function envShape(E) {
    const { y, xa, xd, xs } = envGeom(E);
    const d = `M${ENV.x0} ${ENV.base}L${xa.toFixed(1)} ${ENV.top}L${xd.toFixed(1)} ${y(E.s).toFixed(1)}L${xs.toFixed(1)} ${y(E.s).toFixed(1)}L${ENV.x1} ${ENV.base}`;
    return `<path class="viz-fill" d="${d}Z"/><path class="viz-line" d="${d}"/>`;
  }
  // Where the newest note is on its envelope: stage 1 attack, 2 decay, 3 sustain, 4 release.
  function envDot(E, stage, level) {
    const { y, xa, xd, xs } = envGeom(E);
    if (!stage) return null;
    let x;
    if (stage === 1) x = ENV.x0 + (xa - ENV.x0) * level;
    else if (stage === 2) x = xa + (xd - xa) * Math.min(1, Math.max(0, E.s < 1 ? (1 - level) / (1 - E.s) : 1));
    else if (stage === 3) x = (xd + xs) / 2;
    else x = xs + (ENV.x1 - xs) * Math.min(1, Math.max(0, 1 - level / Math.max(E.s, 1e-3)));
    return [x, y(level)];
  }
  // One cycle of each LFO shape. Random shows a fixed set of steps as a stand-in.
  const SH_STEPS = [0.6, -0.3, 0.9, -0.8, 0.1, -0.5, 0.4, -0.1];
  const waveK = (shape) => (shape && shape.length === 2 && shape[0] === "w" ? +shape[1] : -1);
  const metricK = (shape) => (shape && shape.startsWith("m:") ? shape.slice(2) : null);
  const metricAt = (k, ph) => { const c = curves && curves[k]; if (!c) return 0; const n = c.length - 1, f = Math.min(n, Math.max(0, ph * n)), i = Math.min(n - 1, Math.floor(f)), t = f - i; return (c[i] + t * (c[i + 1] - c[i])) * 2 - 1; };
  // An oscillator's wave at the current position, as drawn in its display: with its Warp, as the
  // engine plays it as an LFO shape. Worked out once per position and setting, then read from.
  const waveCache = [];
  function waveAt(k, ph) {
    if (!previews) return 0;
    const pos = posNow(), o = P.osc[k], s = P.osc[o.warpSrc] || P.sub;
    const key = [pos, warpAmtOf(k, o), o.warp, o.warpSrc, o.oct, o.semi, o.fine, s.oct, s.semi, s.fine, P.sub.oct].join("|");
    let c = waveCache[k];
    if (!c || c.key !== key || c.pv !== previews) c = waveCache[k] = { key, pv: previews, wave: warpedWave(k, o, pos) };
    return Math.max(-1, Math.min(1, readCycle(c.wave, ph)));
  }
  const lfoAt = (shape, ph, sh) => metricK(shape) ? metricAt(metricK(shape), ph) : waveK(shape) >= 0 ? waveAt(waveK(shape), ph) : shape === "tri" ? 1 - 4 * Math.abs(ph - 0.5) : shape === "saw" ? 2 * ph - 1 : shape === "square" ? (ph < 0.5 ? 1 : -1)
    : shape === "sh" ? (sh ?? SH_STEPS[Math.min(7, Math.floor(ph * 8))]) : Math.sin(2 * Math.PI * ph);
  const LX = (ph) => 4 + ph * 112, LY = (v) => 22 - v * 17;
  function lfoShape(shape) {
    let d = "";
    const n = shape === "square" || shape === "sh" ? 0 : waveK(shape) >= 0 || metricK(shape) ? 128 : 64;
    if (shape === "square") d = `M4 ${LY(1)}L${LX(0.5)} ${LY(1)}L${LX(0.5)} ${LY(-1)}L${LX(1)} ${LY(-1)}`;
    else if (shape === "sh") SH_STEPS.forEach((v, i) => { d += `${i ? "L" : "M"}${LX(i / 8).toFixed(1)} ${LY(v).toFixed(1)}L${LX((i + 1) / 8).toFixed(1)} ${LY(v).toFixed(1)}`; });
    else for (let i = 0; i <= n; i++) { const ph = i / n; d += `${i ? "L" : "M"}${LX(ph).toFixed(1)} ${LY(lfoAt(shape, ph)).toFixed(1)}`; }
    return `<line class="viz-mid" x1="4" y1="22" x2="116" y2="22"/><path class="viz-line" d="${d}"/>`;
  }
  let modQueued = false;
  function scheduleMod() { if (!modQueued) { modQueued = true; requestAnimationFrame(() => { modQueued = false; drawMod(); }); } }
  function drawMod() {
    envViz.forEach((v, i) => {
      if (!v || !v.svg.isConnected) return;
      const dot = v.svg.querySelector(".viz-dot"), at = engine.node ? envDot(v.E, liveEnv[i][0], liveEnv[i][1]) : null;
      if (at) { dot.setAttribute("cx", at[0].toFixed(1)); dot.setAttribute("cy", at[1].toFixed(1)); }
      dot.setAttribute("visibility", at ? "visible" : "hidden");
    });
    lfoViz.forEach((v, i) => {
      if (!v || !v.svg.isConnected) return;
      const dot = v.svg.querySelector(".viz-dot"), st = liveLfo[i];
      dot.setAttribute("visibility", st ? "visible" : "hidden");
      if (!st) return;
      dot.setAttribute("cx", LX(st[0]).toFixed(1));
      dot.setAttribute("cy", LY(lfoAt(v.L.shape, st[0], v.L.shape === "sh" ? st[1] : undefined)).toFixed(1));
    });
  }

  // ---- filter response (the engine's state-variable filter, evaluated exactly) ---------------
  const FG = { W: 400, H: 120, top: 8, bot: 16, lo: 20, hi: 20000, dbTop: 24, dbBot: -36, sr: 48000 };
  const fx = (f) => (Math.log(f / FG.lo) / Math.log(FG.hi / FG.lo)) * FG.W;
  const fy = (db) => FG.top + ((FG.dbTop - Math.max(FG.dbBot, Math.min(FG.dbTop, db))) / (FG.dbTop - FG.dbBot)) * (FG.H - FG.top - FG.bot);
  function responseDb(type, cutoff, res, f) {
    const g = Math.tan(Math.PI * Math.min(cutoff, FG.sr * 0.45) / FG.sr), k = 2 - 2 * res * 0.98;
    const w = Math.tan(Math.PI * Math.min(f, FG.sr * 0.499) / FG.sr) / g;   // s on the unit circle, prewarped
    const dRe = 1 - w * w, dIm = k * w, den = Math.hypot(dRe, dIm);
    let mag = type === "hp12" ? (w * w) / den : type === "bp12" ? w / den : 1 / den;
    if (type === "lp24") mag *= mag;
    if (type === "ladder") {   // four one-pole stages with resonance feedback: 1 / ((1 + s)^4 + k)
      const kL = res * 4.1, a = 1 - w * w, re = a * a - 4 * w * w + kL, im = 4 * w * a;
      mag = (1 + kL * 0.45) / Math.hypot(re, im);
    }
    if (type === "notch") mag = Math.abs(1 - w * w) / den;
    if (type === "comb") {   // 0.5 (1 - 0.8 g) (1 + E) / (1 - g E), E = the loop's low-pass and delay
      const g2 = res * 0.97, D = Math.min(4094, Math.max(2, FG.sr / Math.min(cutoff, FG.sr * 0.45))), om = (2 * Math.PI * f) / FG.sr;
      const lr = 1 - 0.45 * Math.cos(om), li = 0.45 * Math.sin(om), ld = lr * lr + li * li;   // 0.55 / (1 - 0.45 e^-jw)
      const Lr = (0.55 * lr) / ld, Li = (-0.55 * li) / ld, c = Math.cos(om * D), sn = -Math.sin(om * D);
      const Er = Lr * c - Li * sn, Ei = Lr * sn + Li * c;
      mag = (0.5 * (1 - 0.8 * g2) * Math.hypot(1 + Er, Ei)) / Math.hypot(1 - g2 * Er, -g2 * Ei);
    }
    if (type === "formant") {   // two band-passes on the vowel the cutoff picks
      const u = Math.min(1, Math.max(0, Math.log(cutoff / 80) / Math.log(50))) * 4, vi = Math.min(3, Math.floor(u)), t = u - vi, kf = 0.6 - 0.5 * res;
      let re = 0, im = 0;
      [0, 1].forEach((b) => {
        const fq = VOWELS[vi][b] + t * (VOWELS[vi + 1][b] - VOWELS[vi][b]);
        const wb = Math.tan(Math.PI * Math.min(f, FG.sr * 0.499) / FG.sr) / Math.tan(Math.PI * Math.min(fq, FG.sr * 0.45) / FG.sr);
        const a = 1 - wb * wb, bb = kf * wb, dd = a * a + bb * bb, gain = 1.2 * (b ? 0.7 : 1) * kf;   // k s / (s^2 + k s + 1), s = j wb
        re += (gain * wb * bb) / dd; im += (gain * wb * a) / dd;
      });
      mag = Math.hypot(re, im);
    }
    return 20 * Math.log10(Math.max(mag, 1e-6));
  }
  function curvePath(type, cutoff, res) {
    let d = "";
    const n = type === "comb" ? 640 : 160;   // a comb's teeth need more points
    for (let i = 0; i <= n; i++) {
      const f = FG.lo * Math.pow(FG.hi / FG.lo, i / n);
      const db = type === "off" ? 0 : responseDb(type, cutoff, res, f);
      d += (i ? "L" : "M") + fx(f).toFixed(1) + " " + fy(db).toFixed(1);
    }
    return d;
  }
  function filterGraph() {
    const svg = filterGraph.svg;
    if (!svg) return;
    // Live: the newest note's cutoff and resonance (with key tracking, envelopes and all); in
    // silence, the knobs as they play with the free-running LFOs on them, when that moves them.
    const F = P.filter, kCut = asPlayed("cutoff", F.cutoff), kRes = asPlayed("res", F.res);
    const sCut = Math.min(FG.sr * 0.45, Math.max(20, kCut * Math.pow(2, cutMod * 6))), sRes = Math.min(0.98, Math.max(0, kRes + resMod));
    const sounding = engine.node && voicesOn && liveCut > 0;
    const live = F.type !== "off" && (sounding || (engine.node && (Math.abs(sCut / F.cutoff - 1) > 0.002 || Math.abs(sRes - F.res) > 0.002)));
    const [lCut, lRes] = sounding ? [liveCut, liveRes] : [sCut, sRes];
    let grid = "";
    [100, 1000, 10000].forEach((f) => { grid += `<line class="fg-grid" x1="${fx(f)}" y1="${FG.top}" x2="${fx(f)}" y2="${FG.H - FG.bot}"/><text class="fg-lab" x="${fx(f) + 3}" y="${FG.H - 4}">${f >= 1000 ? f / 1000 + "k" : f}</text>`; });
    grid += `<line class="fg-zero" x1="0" y1="${fy(0)}" x2="${FG.W}" y2="${fy(0)}"/>`;
    const base = curvePath(F.type, F.cutoff, F.res);
    const area = base + `L${FG.W} ${FG.H - FG.bot}L0 ${FG.H - FG.bot}Z`;
    let html = grid + `<path class="fg-area" d="${area}"/><path class="fg-line${live ? " dim" : ""}" d="${base}"/>`;
    if (live) html += `<path class="fg-live" d="${curvePath(F.type, lCut, lRes)}"/>`;
    if (F.type !== "off") {
      const hx = fx(Math.min(FG.hi, Math.max(FG.lo, F.cutoff))), hy = fy(responseDb(F.type, F.cutoff, F.res, F.cutoff));
      html += `<circle class="fg-handle" cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" r="5"/>`;
    }
    svg.innerHTML = html;
  }
  function dragFilter([nx, ny]) {
    P.filter.cutoff = Math.round(FG.lo * Math.pow(FG.hi / FG.lo, Math.min(1, Math.max(0, nx))));
    P.filter.res = Math.round(Math.min(1, Math.max(0, 1 - (ny - 0.1) / 0.8)) * 100) / 100;
    (filterGraph.knobs || []).forEach((k) => k.refresh && k.refresh());
    changed();
  }

  let mapCache = null;
  function drawMap(pos) {
    const svg = $("syn-map");
    if (!run || !run.route) return;
    if (!mapCache || mapCache.run !== run) {
      const pts = run.route.filter(Boolean), xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const W0 = 360, H0 = 240, pad = 14, minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      const sc = Math.min((W0 - 2 * pad) / (maxX - minX || 1), (H0 - 2 * pad) / (maxY - minY || 1));
      const ox = (W0 - (maxX - minX) * sc) / 2, oy = (H0 - (maxY - minY) * sc) / 2;
      const P2 = run.route.map((p) => (p ? [ox + (p[0] - minX) * sc, H0 - oy - (p[1] - minY) * sc] : null));
      const path = (a) => { let d = "", pen = false; for (const p of a) { if (!p) { pen = false; continue; } d += (pen ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); pen = true; } return d; };
      svg.innerHTML = `<path class="m-route" d="${path(P2)}"/><path class="m-hi" d=""/><circle class="m-dot" r="4.5"/>`;
      mapCache = { run, P2, path };
    }
    const { P2, path } = mapCache, N = P2.length - 1, w = Math.min(1, P.grain), s = pos * (1 - w);
    const a = Math.round(s * N), b = Math.max(a + 1, Math.round((s + w) * N));
    svg.querySelector(".m-hi").setAttribute("d", path(P2.slice(a, b + 1)));
    const dot = P2[Math.min(N, Math.round(pos * N))];
    const c = svg.querySelector(".m-dot");
    if (dot) { c.setAttribute("cx", dot[0]); c.setAttribute("cy", dot[1]); }
  }

  // ---- keyboards and MIDI ------------------------------------------------------------
  let octave = 4;
  // Computer keyboard, laid out like Ableton's: A W S E D F T G Y H U J K O L P ;
  const QWERTY = "awsedftgyhujkolp;";
  // In a plugin host, notes come only from the host (its MIDI, and its own computer keyboard when
  // that's switched on there), so the computer keyboard doesn't play the synth directly.
  const COMPUTER_KEYS = !(HOST && HOST.computerKeyboard === false);
  const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];
  const keysBox = $("syn-keys");
  // The full 88-key piano, A0 to C8. The octave buttons and Z/X only move which keys the
  // computer keyboard plays; those keys are marked on the piano.
  const LOW = 21, HIGH = 108;
  function buildKeys() {
    keysBox.textContent = "";
    for (let n = LOW; n <= HIGH; n++) {
      const pc = n % 12, black = [1, 3, 6, 8, 10].includes(pc);
      const b = document.createElement("button");
      b.type = "button"; b.className = "key " + (black ? "black" : "white"); b.dataset.note = n; b.tabIndex = -1;
      b.setAttribute("aria-label", NAMES[pc] + (Math.floor(n / 12) - 1));
      if (pc === 0) { const s = document.createElement("span"); s.textContent = "C" + (Math.floor(n / 12) - 1); b.appendChild(s); }
      keysBox.appendChild(b);
    }
    markRange();
  }
  function markRange() {
    const first = 12 * (octave + 1), last = first + QWERTY.length - 1;
    keysBox.querySelectorAll(".key").forEach((k) => { const n = +k.dataset.note; k.classList.toggle("qw", COMPUTER_KEYS && n >= first && n <= last); });
    $("syn-oct").textContent = `Keys C${octave}\u2013E${octave + 1}`;
  }
  // Mouse and touch: press a key, or hold and slide across the piano for a glissando.
  let padNote = -1, padId = null;
  // Velocity from where the key is pressed: near the top is soft, near the bottom is hard.
  const keyUnder = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); const k = el && el.closest && el.closest(".key"); return k && keysBox.contains(k) ? k : null; };
  const velOf = (k, e) => { const r = k.getBoundingClientRect(); return Math.min(1, Math.max(0.15, 0.15 + 0.85 * (e.clientY - r.top) / r.height)); };
  const padTo = (k, e) => { const n = k ? +k.dataset.note : -1; if (n === padNote) return; if (padNote >= 0) noteOff(padNote); padNote = n; if (n >= 0) noteOn(n, velOf(k, e)); };
  keysBox.addEventListener("pointerdown", (e) => { const k = keyUnder(e); if (!k) return; padId = e.pointerId; keysBox.setPointerCapture(e.pointerId); padTo(k, e); e.preventDefault(); });
  keysBox.addEventListener("pointermove", (e) => { if (padId === e.pointerId) padTo(keyUnder(e), e); });
  const padEnd = (e) => { if (padId !== e.pointerId) return; padId = null; padTo(null, e); };
  keysBox.addEventListener("pointerup", padEnd); keysBox.addEventListener("pointercancel", padEnd); keysBox.addEventListener("lostpointercapture", padEnd);
  function keyState(n, on, vel) {
    const k = keysBox.querySelector(`[data-note="${n}"]`);
    if (!k) return;
    k.classList.toggle("on", on);
    if (on && vel != null) k.style.setProperty("--v", vel.toFixed(2));   // the lit key gets brighter the harder it's played
  }
  // Velocity readout: the last note's velocity, as MIDI's 1-127.
  function showVel(v) {
    const n = Math.max(1, Math.min(127, Math.round(v * 127)));
    $("syn-vel-num").textContent = "Vel " + n;
    $("syn-vel-bar").style.width = (n / 127 * 100).toFixed(1) + "%";
  }
  $("syn-oct-down").addEventListener("click", () => { allOff(); held.clear(); octave = Math.max(0, octave - 1); markRange(); });
  $("syn-oct-up").addEventListener("click", () => { allOff(); held.clear(); octave = Math.min(6, octave + 1); markRange(); });

  const held = new Map();
  let compVel = 100;   // computer-keyboard velocity, changed with C and V like Ableton
  const typing = (t) => t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable);
  window.addEventListener("keydown", (e) => {
    if (!COMPUTER_KEYS || e.repeat || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === "c" || key === "v") { compVel = Math.max(1, Math.min(127, compVel + (key === "v" ? 20 : -20))); showVel(compVel / 127); return; }
    if (key === "z") { allOff(); held.clear(); octave = Math.max(0, octave - 1); markRange(); return; }
    if (key === "x") { allOff(); held.clear(); octave = Math.min(6, octave + 1); markRange(); return; }
    const i = QWERTY.indexOf(key);
    if (i < 0 || held.has(key)) return;
    const n = 12 * (octave + 1) + i;
    held.set(key, n); noteOn(n, compVel / 127);
  });
  window.addEventListener("keyup", (e) => { const key = e.key.toLowerCase(); if (held.has(key)) { noteOff(held.get(key)); held.delete(key); } });
  window.addEventListener("blur", () => { held.forEach((n) => noteOff(n)); held.clear(); });

  $("syn-midi").addEventListener("click", async () => {
    if (!navigator.requestMIDIAccess) { say("This browser doesn’t support MIDI. Try Chrome or Edge."); return; }
    try {
      const access = await navigator.requestMIDIAccess();
      const hook = () => {
        const names = [];
        access.inputs.forEach((inp) => {
          names.push(inp.name);
          inp.onmidimessage = ({ data }) => {
            const [st, d1, d2] = data, cmd = st & 0xf0;
            if (cmd === 0x90 && d2 > 0) noteOn(d1, d2 / 127);
            else if (cmd === 0x80 || (cmd === 0x90 && d2 === 0)) noteOff(d1);
            else if (cmd === 0xe0 && engine.node) engine.node.port.postMessage({ type: "bend", value: (((d2 << 7) | d1) - 8192) / 8192 * 2 });
            else if (cmd === 0xb0 && d1 === 1 && engine.node) engine.node.port.postMessage({ type: "wheel", value: d2 / 127 });
            else if (cmd === 0xb0 && d1 === 123) allOff();
          };
        });
        say(names.length ? `MIDI: ${names.join(", ")}. The mod wheel moves the position.` : "No MIDI devices found. Plug one in and it’ll connect.");
      };
      access.onstatechange = hook; hook();
      $("syn-midi").setAttribute("aria-pressed", "true");
    } catch (e) { say("MIDI access was blocked."); }
  });

  // ---- presets ---------------------------------------------------------------------
  const presetSel = $("syn-preset"), USER = "waverunner-user-presets";
  const userPresets = () => { try { const u = JSON.parse(store.getItem(USER)); return u && typeof u === "object" ? u : {}; } catch (e) { return {}; } };
  function fillPresets(selected = "") {
    presetSel.querySelectorAll("optgroup").forEach((g) => g.remove());
    const group = (label, names, prefix) => {
      if (!names.length) return;
      const g = document.createElement("optgroup"); g.label = label;
      names.forEach((name) => { const o = document.createElement("option"); o.value = prefix + name; o.textContent = name; g.appendChild(o); });
      presetSel.appendChild(g);
    };
    // The built-in presets by category (Init first, on its own), then yours.
    const cats = [];
    for (const n of Object.keys(PRESETS)) { const c = PRESETS[n].category || "Start"; if (!cats.includes(c)) cats.push(c); }
    for (const c of cats) group(c, Object.keys(PRESETS).filter((n) => (PRESETS[n].category || "Start") === c), "b:");
    group("Your presets", Object.keys(userPresets()).sort((a, b) => a.localeCompare(b)), "u:");
    if (HOST && HOST.presetMenuExtras) HOST.presetMenuExtras(presetSel);   // the plugin's own items (its presets folder)
    presetSel.value = selected;
    $("syn-del").hidden = !selected.startsWith("u:");
  }
  function applyPatch(next) {
    const grainBefore = P.grain;
    P = sanitize(next); build(); save(); sendParams();
    if (P.grain !== grainBefore) requestTables();
  }
  // The plugin's parameters changed (automation, undo, a preset chosen in the host): show them.
  // Only numbers changed: update the patch in place and redraw, so a knob being dragged isn't
  // rebuilt under the mouse. Anything else (a filter type, a switch): rebuild the controls.
  if (HOST) HOST.setPatch = (next) => {
    const nxt = sanitize(merge(INIT, next)), grainBefore = P.grain;
    const layout = (p) => JSON.stringify(p, (k, v) => (typeof v === "number" ? undefined : v));
    if (layout(nxt) !== layout(P)) { P = nxt; build(); }
    else {
      (function into(a, b) { for (const k in b) { if (b[k] && typeof b[k] === "object") into(a[k], b[k]); else a[k] = b[k]; } })(P, nxt);
      refreshAll();
      envViz.forEach((v) => v && v.draw && v.draw());
      lfoViz.forEach((v) => v && v.redraw());
    }
    save();
    if (P.grain !== grainBefore) requestTables(120);
    scheduleDraw();
  };
  presetSel.addEventListener("change", () => {
    const v = presetSel.value, name = v.slice(2);
    const pr = v.startsWith("b:") ? PRESETS[name] : v.startsWith("u:") ? userPresets()[name] : null;
    $("syn-del").hidden = !v.startsWith("u:");
    if (pr) applyPatch(merge(INIT, pr));
  });
  fillPresets();
  // A host that changes the stored presets itself (the plugin's Undo) redraws the menu with this,
  // and a host with macros (the plugin) reads what a built-in preset sets them to (the website has
  // none, and drops the field when it loads the patch).
  if (HOST) { HOST.refreshPresets = fillPresets; HOST.presetMacros = (name) => (PRESETS[name] && PRESETS[name].macros) || null;
    HOST.presetActivity = (name) => (PRESETS[name] && PRESETS[name].activity ? { id: PRESETS[name].activity } : null); }

  const form = $("syn-save-form"), actions = root.querySelector(".syn-actions");
  $("syn-save").addEventListener("click", () => {
    actions.hidden = true; form.hidden = false;
    const cur = presetSel.value.startsWith("u:") ? presetSel.value.slice(2) : "";
    $("syn-save-name").value = cur; $("syn-save-name").focus();
  });
  const closeForm = () => { form.hidden = true; actions.hidden = false; };
  $("syn-save-cancel").addEventListener("click", closeForm);
  form.addEventListener("keydown", (e) => { if (e.key === "Escape") closeForm(); });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("syn-save-name").value.trim().slice(0, 40);
    if (!name) { $("syn-save-name").focus(); return; }
    const all = userPresets(); all[name] = JSON.parse(JSON.stringify(P));
    try { store.setItem(USER, JSON.stringify(all)); say(HOST ? `Saved \u201c${name}\u201d.` : `Saved \u201c${name}\u201d in this browser.`); }
    catch (err) { say("Couldn\u2019t save: this browser is blocking storage for the site."); }
    closeForm(); fillPresets("u:" + name);
  });
  $("syn-del").addEventListener("click", () => {
    const name = presetSel.value.slice(2), all = userPresets();
    delete all[name];
    try { store.setItem(USER, JSON.stringify(all)); } catch (err) {}
    fillPresets(); say(`Deleted \u201c${name}\u201d.`);
  });

  // Share: the whole patch goes in the link after #, so it never reaches a server.
  const b64u = (str) => btoa(String.fromCharCode(...new TextEncoder().encode(str))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = (str) => new TextDecoder().decode(Uint8Array.from(atob(str.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));
  $("syn-share").addEventListener("click", async () => {
    const raceId = run && !String(run.id).startsWith("gpx-") ? "&activity=" + encodeURIComponent(run.id) : "";
    const url = (HOST ? HOST.siteUrl : location.origin + location.pathname) + "#patch=" + b64u(JSON.stringify(P)) + raceId;
    if (!HOST) history.replaceState(null, "", url);
    try { await (HOST ? HOST.copyText(url) : navigator.clipboard.writeText(url)); say("Link copied. Anyone who opens it gets this patch" + (raceId ? " on this activity." : ".")); }
    catch (err) { say("The link is in the address bar: copy it from there."); }
  });
  function loadFromLink() {
    const m = /[#&]patch=([A-Za-z0-9_-]+)/.exec(location.hash);
    if (!m) return;
    try { applyPatch(merge(INIT, JSON.parse(unb64u(m[1])))); say("Loaded a shared patch."); }
    catch (err) { say("That link\u2019s patch couldn\u2019t be read, so the synth kept your last settings."); }
  }

  // Randomize within ranges that stay musical: 1-3 oscillators, a sensible filter, one of
  // three envelope characters, and LFOs that move things gently. Master volume is kept.
  const rnd = (a, b) => a + Math.random() * (b - a);
  const rlog = (a, b) => a * Math.pow(b / a, Math.random());
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const chance = (p) => Math.random() < p;
  function randomPatch() {
    const R = merge(INIT, {});
    R.master = P.master;
    R.pos = Math.random(); R.grain = rlog(0.02, 0.2); R.analog = rnd(0.15, 0.7); R.glide = chance(0.25) ? rlog(0.02, 0.15) : 0;
    R.vel = { amp: rnd(0.4, 0.95), cut: chance(0.5) ? rnd(0.1, 0.5) : 0 };
    const count = pick([1, 2, 2, 2, 3]), on = new Set();
    on.add(Math.floor(Math.random() * 3));                     // always one road oscillator
    while (on.size < count) on.add(Math.floor(Math.random() * 6));
    R.osc = R.osc.map((o, k) => ({ ...o, on: on.has(k), level: rnd(0.4, 0.85), pan: chance(0.3) ? rnd(-0.35, 0.35) : 0,
      oct: pick([0, 0, 0, -1, -1, 1, -2]), semi: chance(0.15) ? pick([7, 12, -12, 5]) : 0, fine: chance(0.3) ? Math.round(rnd(-12, 12)) : 0,
      uni: pick([1, 1, 2, 3, 4, 6]), detune: rnd(0.05, 0.35), spread: rnd(0.3, 1) }));
    R.filter = { type: pick(["ladder", "ladder", "lp24", "lp24", "lp12", "lp12", "bp12", "hp12", "notch", "comb", "formant"]), cutoff: Math.round(rlog(220, 6000)), res: rnd(0, 0.6), drive: rnd(0, 0.6), keytrack: rnd(0.2, 0.6) };
    R.bpm = P.bpm;
    R.sub = { level: chance(0.3) ? rnd(0.2, 0.6) : 0, oct: pick([-1, -1, -2]) };
    R.noise = { level: chance(0.2) ? rnd(0.03, 0.15) : 0, color: rnd(0.2, 0.8) };
    // The effects: usually distortion and chorus before delay and reverb; now and then one or both
    // of the first two slots hold another effect instead (time effects stay at the end).
    const colour = ["eq", "phaser", "flanger", "crush", "tape", "comp"], firstTwo = ["dist", "chorus"];
    for (let n = 0; n < 2; n++) if (chance(0.35)) { const t = pick(colour.filter((c) => !firstTwo.includes(c))); firstTwo[n] = t; }
    R.fx = { ...R.fx, slots: [...firstTwo, "delay", "reverb"],
      eq: { on: chance(0.6), low: rnd(-3, 5), mid: rnd(-4, 2), high: rnd(-3, 4) },
      phaser: { on: chance(0.6), rate: rlog(0.08, 0.8), color: rnd(0.2, 0.8), mix: rnd(0.5, 1) },
      flanger: { on: chance(0.6), rate: rlog(0.05, 0.5), fb: rnd(0.2, 0.75), mix: rnd(0.4, 1) },
      crush: { on: chance(0.6), bits: rnd(5, 12), rate: Math.round(rlog(4000, 24000)), mix: rnd(0.3, 0.8) },
      tape: { on: chance(0.6), wow: rnd(0.1, 0.6), drive: rnd(0.1, 0.6), tone: rnd(0.3, 0.8) },
      comp: { on: chance(0.6), amount: rnd(0.2, 0.6), release: rlog(0.05, 0.4), mix: rnd(0.5, 1) },
      dist: { on: chance(0.2), drive: rnd(0.15, 0.7), tone: rnd(0.3, 0.8), mix: rnd(0.5, 1) },
      chorus: { on: chance(0.4), rate: rlog(0.2, 1.2), depth: rnd(0.3, 0.8), mix: rnd(0.25, 0.6) },
      delay: { on: chance(0.3), sync: true, div: pick(["1/8D", "1/8", "1/4", "1/4D", "1/16"]), time: 0.35, fb: rnd(0.2, 0.5), mix: rnd(0.12, 0.3), pingpong: chance(0.6) },
      reverb: { on: chance(0.5), size: rnd(0.4, 0.9), damp: rnd(0.2, 0.6), mix: rnd(0.12, 0.35) } };
    const kind = pick(["pluck", "keys", "pad", "mono"]);
    R.voices = kind === "mono" ? pick(["mono", "legato"]) : "8";
    R.env1 = kind === "pluck" || kind === "mono" ? { a: rlog(0.001, 0.01), d: rlog(0.2, 0.8), s: rnd(kind === "mono" ? 0.4 : 0, kind === "mono" ? 0.8 : 0.3), r: rlog(0.08, 0.6) }
      : kind === "keys" ? { a: rlog(0.003, 0.03), d: rlog(0.4, 1.5), s: rnd(0.3, 0.75), r: rlog(0.3, 0.9) }
      : { a: rlog(0.2, 1.5), d: rlog(0.5, 2), s: rnd(0.6, 0.95), r: rlog(0.8, 3) };
    const e2dest = pick(["cutoff", "cutoff", "cutoff", "pos", "none"]);
    R.env2 = { a: rlog(0.001, kind === "pad" ? 1.5 : 0.05), d: rlog(0.15, 1.5), s: rnd(0, 0.5), r: rlog(0.2, 1.5), dest: e2dest,
      amt: e2dest === "none" ? 0 : e2dest === "pos" ? rnd(-0.3, 0.3) : rnd(0.15, 0.6) };
    // Now and then the second mod envelope: a quick pitch or position blip, or a resonance sweep.
    const e3dest = chance(0.3) ? pick(["pitch", "pos", "res"]) : "none";
    R.env3 = { a: rlog(0.001, 0.02), d: rlog(0.05, 0.6), s: 0, r: rlog(0.1, 0.6), dest: e3dest,
      amt: e3dest === "none" ? 0 : e3dest === "pitch" ? rnd(-0.1, 0.1) : rnd(-0.25, 0.25) };
    R.lfo = R.lfo.map(() => {
      if (!chance(0.5)) return { shape: "sine", rate: 1, dest: "none", amt: 0, sync: false, div: "1/4", retrig: false };
      const dest = pick(["pos", "pos", "cutoff", "pitch", "pan", "vol"]);
      const metrics = Object.keys(METRICS).filter((k) => curves && curves[k]).map((k) => "m:" + k);
      const shape = pick(["sine", "tri", "saw", "sh", "w0", "w1", "w2", "w3", "w4", "w5", ...metrics]);
      const amt = dest === "pitch" ? rnd(0.002, 0.008) : dest === "pos" ? rnd(0.05, 0.4) : dest === "cutoff" ? rnd(0.03, 0.2) : rnd(0.05, 0.4);
      const sync = dest !== "pitch" && chance(0.35);
      return { shape, rate: dest === "pitch" ? rnd(4, 6.5) : rlog(0.04, 3), dest, amt: chance(0.5) ? amt : -amt,
        sync, div: pick(["1 bar", "1/2", "1/4", "2 bars", "1/8"]), retrig: dest === "pitch" || chance(0.25) };
    });
    return R;
  }
  $("syn-random").addEventListener("click", () => {
    const grainBefore = P.grain;
    P = sanitize(randomPatch()); build(); save(); sendParams();
    presetSel.value = ""; $("syn-del").hidden = true;
    if (P.grain !== grainBefore) requestTables();
  });

  function say(msg) { $("syn-status").textContent = msg; }

  // ---- the run (chosen in the race bar above) ---------------------------------------
  function useRun(r) {
    if (!r || !r.track) return;
    run = r; mapCache = null;
    // Heart rate, cadence and pace over the run (by distance), for the metric LFO shapes.
    if (!r.body) r.body = W.bodyCurves(r.track, 512);
    const b = r.body, f32 = (a) => (a ? Float32Array.from(a) : null);
    curves = { hr: f32(b.hr), cad: f32(b.cad), pace: f32(b.pace), pwr: f32(b.pwr), grade: f32(b.grade), totalSecs: b.totalSecs || 0 };
    sendCurves();
    metricLabels();
    lfoViz.forEach((v) => { if (v && metricK(v.L.shape)) v.redraw(); });
    requestTables();
    scheduleDraw();
  }
  window.addEventListener("waverunner:run", (e) => useRun(e.detail));
  window.addEventListener("resize", scheduleDraw);
  if (!worker) say("This browser can’t build the wavetables in the background, so the synth is unavailable.");

  build();
  buildKeys();
  loadFromLink();
  // In the plugin, MIDI comes from the host, and the engine is there from the start.
  if (HOST) { $("syn-midi").hidden = true; startEngine(); }
  window.addEventListener("hashchange", loadFromLink);
  if (window.waverunnerRun) useRun(window.waverunnerRun);
})();
