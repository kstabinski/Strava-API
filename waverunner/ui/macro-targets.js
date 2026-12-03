/* The knobs a macro can drive: every continuous parameter of src/plugin/ParamTable.cpp, by its id,
   as [min, max, curve] (curve 0 linear, 1 log, 2 squared, as the knobs turn). The plugin sends the
   same list itself ("macroInfo"); in a browser, browser.js uses this one, and the tests check the
   two agree. Each id's place in the patch comes with it (WaverunnerMacroTargets.path). */
(function (root) {
  "use strict";
  const lin = [0, 1, 0], amt = [-1, 1, 2];
  const t = { pos: lin, grain: [0.01, 1, 1], pack: lin, analog: lin, glide: lin, master: lin,
    sub: lin, noise: lin, noiseColour: lin,
    cutoff: [20, 20000, 1], res: lin, drive: lin, keytrack: lin, velCut: lin,
    env1A: [0.001, 5, 1], env1D: [0.005, 5, 1], env1S: lin, env1R: [0.005, 8, 1], velAmp: lin,
    env2A: [0.001, 5, 1], env2D: [0.005, 5, 1], env2S: lin, env2R: [0.005, 8, 1], env2Amt: amt,
    env3A: [0.001, 5, 1], env3D: [0.005, 5, 1], env3S: lin, env3R: [0.005, 8, 1], env3Amt: amt,
    distDrive: lin, distTone: lin, distMix: lin, chorusRate: [0.05, 5, 1], chorusDepth: lin, chorusMix: lin,
    delayTime: [0.02, 2.4, 1], delayFb: [0, 0.95, 0], delayMix: lin, reverbSize: lin, reverbDamp: lin, reverbMix: lin,
    eqLow: [-12, 12, 0], eqMid: [-12, 12, 0], eqHigh: [-12, 12, 0], phaserRate: [0.02, 5, 1], phaserColor: lin, phaserMix: lin,
    flangerRate: [0.02, 5, 1], flangerFb: [0, 0.9, 0], flangerMix: lin, crushBits: [2, 16, 0], crushRate: [500, 48000, 1], crushMix: lin,
    tapeWow: lin, tapeDrive: lin, tapeTone: lin, compAmount: lin, compRelease: [0.02, 1, 1], compMix: lin,
    reverbPre: [0, 0.2, 0], eqLowFreq: [30, 500, 1], eqMidFreq: [200, 8000, 1], eqHighFreq: [1500, 16000, 1], eqMidQ: [0.3, 4, 1], tapeMix: lin, compAttack: [0.0001, 0.1, 1] };
  for (let k = 1; k <= 6; k++) Object.assign(t, { [`osc${k}Level`]: lin, [`osc${k}Pan`]: [-1, 1, 0], [`osc${k}Detune`]: lin, [`osc${k}Width`]: lin, [`osc${k}WarpAmt`]: lin });
  for (let i = 1; i <= 4; i++) Object.assign(t, { [`lfo${i}Rate`]: [0.01, 20, 1], [`lfo${i}Amt`]: amt });

  // An id's place in the patch, e.g. "osc2Width" -> ["osc", 1, "spread"], "reverbMix" -> ["fx", "reverb", "mix"].
  const FX = ["dist", "chorus", "delay", "reverb", "eq", "phaser", "flanger", "crush", "tape", "comp"];
  const SIMPLE = { pos: ["pos"], grain: ["grain"], pack: ["pack"], analog: ["analog"], glide: ["glide"], master: ["master"], sub: ["sub", "level"],
    noise: ["noise", "level"], noiseColour: ["noise", "color"], cutoff: ["filter", "cutoff"], res: ["filter", "res"],
    drive: ["filter", "drive"], keytrack: ["filter", "keytrack"], velCut: ["vel", "cut"], velAmp: ["vel", "amp"] };
  const OSC = { Level: "level", Pan: "pan", Detune: "detune", Width: "spread", WarpAmt: "warpAmt" };
  function path(id) {
    if (SIMPLE[id]) return SIMPLE[id];
    let m = /^env([123])(A|D|S|R|Amt)$/.exec(id);
    if (m) return ["env" + m[1], { A: "a", D: "d", S: "s", R: "r", Amt: "amt" }[m[2]]];
    m = /^osc([1-6])(\w+)$/.exec(id);
    if (m && OSC[m[2]]) return ["osc", +m[1] - 1, OSC[m[2]]];
    m = /^lfo([1-4])(Rate|Amt)$/.exec(id);
    if (m) return ["lfo", +m[1] - 1, m[2].toLowerCase()];
    const fx = FX.find((f) => id.startsWith(f));
    if (fx) { const f = id.slice(fx.length); return ["fx", fx, f[0].toLowerCase() + f.slice(1)]; }
    return null;
  }
  Object.defineProperty(t, "path", { value: path, enumerable: false });
  if (typeof module !== "undefined" && module.exports) module.exports = t;
  else root.WaverunnerMacroTargets = t;
})(typeof self !== "undefined" ? self : this);
