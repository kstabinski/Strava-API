// The factory kits. A drawer lists only the settings that differ from the defaults (the table in
// src/core/Params.cpp); effect knobs are given by name, in their own units.
(function (root) {
  // Where a new drawer of each generator starts (anything not listed: the table's defaults).
  const IMPACT = {
    clk_freq: 500, nz_type: 'Brown', nz_level: 0.5, nz_decay: 900, nz_tone: 3000, nz_hp: 40,
    res_pitch: 38, res_decay: 2500, res_damp: 0.35, res_strike: 0.45, res_modes: 12, res_tension: 0.5,
    res_sweep: 24, res_stime: 300, res_dry: 0.3, res_level: -4, variation: 0.1 };
  const IMPACT_FX = [
    { kind: 'Saturate', Drive: 6, Shape: 0.2, Color: 0.3, Output: -4, Mix: 1 },
    { kind: 'Glue', Threshold: -16, Ratio: 3, Attack: 10, Release: 400, Makeup: 3, Mix: 1 },
    { kind: 'Room', Size: 0.9, Decay: 3.5, Damping: 4000, Predelay: 15, Width: 1, Mix: 0.35 } ];
  const inits = { Impact: { set: IMPACT, fx: IMPACT_FX } };
  const kits = [
    {
      name: 'Kick Drawer',
      notes: 'Eight kicks, from the exciter-resonator sketch to a sine drop, and two impacts.',
      drawers: [
        { gen: 'Kick', name: 'Glitch FM', notes: 'A pulse, frequency-modulated by glitch noise, rung through tuned peaks.', set: {
          clk_wave: 'Pulse', clk_freq: 900, clk_fm: 0.6, env_decay: 9, env_release: 30,
          nz_type: 'Glitch', nz_level: 0.1, nz_decay: 140, nz_rate: 38, nz_hp: 120, nz_tone: 12000,
          res_mode: 'Peaks', res_sweep: 10, res_stime: 45, res_dry: 0.35, res_tension: 0.2,
          pk1_freq: 79, pk1_gain: 11, pk1_decay: 380, pk2_freq: 160, pk2_gain: -4, pk2_decay: 120,
          pk3_freq: 1200, pk3_gain: -10, pk3_decay: 40, res_level: -5 },
          fx: [
            { kind: 'Saturate', Drive: 4, Shape: 0.1, Color: 0.4, Output: -4, Mix: 1 },
            { kind: 'Punch', Crunch: 0.25, Boom: 0.2, 'Boom freq': 55, 'Boom decay': 300, Transients: 0.3, Mix: 1 },
            { kind: 'Glue', Threshold: -16, Ratio: 3, Attack: 3, Release: 150, Makeup: 3, Mix: 1 },
            { kind: 'Drive', Drive: 0.5, Tone: 6500, Body: 60, Dynamics: 0.5, Output: -6, Mix: 0.5 } ] },
        { gen: 'Kick', name: 'Studio', notes: 'A felt beater on a tuned, damped head.', set: {
          clk_freq: 2200, nz_level: 0.08, nz_decay: 15, nz_hp: 2000,
          res_pitch: 55, res_decay: 380, res_damp: 0.6, res_strike: 0.15, res_tension: 0.25, res_sweep: 9, res_stime: 60, res_dry: 0.2, res_level: 2 },
          fx: [ { kind: 'Glue', Threshold: -12, Ratio: 2.5, Attack: 6, Release: 120, Makeup: 2, Mix: 1 } ] },
        { gen: 'Kick', name: 'Deep Sub', notes: 'A long, low membrane with a slow drop.', set: {
          clk_freq: 700, nz_level: 0, res_pitch: 42, res_decay: 1100, res_damp: 0.8, res_modes: 4,
          res_tension: 0.15, res_sweep: 14, res_stime: 90, res_dry: 0.1, eq_hp: 25 },
          fx: [ { kind: 'Saturate', Drive: 8, Shape: 0, Color: 0.2, Output: -5, Mix: 1 } ] },
        { gen: 'Kick', name: 'Thud', notes: 'Two short peaks and a soft pulse: all body, no ring.', set: {
          clk_freq: 400, nz_type: 'Brown', nz_level: 0.2, nz_decay: 40,
          res_mode: 'Peaks', res_sweep: 6, res_stime: 30, res_dry: 0.15,
          pk1_freq: 70, pk1_gain: 8, pk1_decay: 160, pk2_freq: 140, pk2_gain: -2, pk2_decay: 80, pk3_gain: -36, res_level: -4 },
          fx: [ { kind: 'Drive', Drive: 0.35, Tone: 3000, Body: 40, Dynamics: 0.7, Output: -4, Mix: 0.6 } ] },
        { gen: 'Kick', name: 'Sine Drop', notes: 'No resonator: a sine falling 40 semitones.', set: {
          clk_wave: 'Sine', clk_level: 0.6, clk_freq: 48, clk_pitch: 40, clk_ptime: 70, env_decay: 500, env_release: 60,
          nz_type: 'Pink', nz_level: 0.2, nz_decay: 8, res_mode: 'Off' },
          fx: [ { kind: 'Saturate', Drive: 6, Shape: 0.3, Color: 0.1, Output: -4, Mix: 1 } ] },
        { gen: 'Kick', name: 'Live Room', notes: 'Struck off-centre, so more modes ring, in a small room.', set: {
          clk_freq: 1600, nz_level: 0.12, nz_decay: 30,
          res_pitch: 62, res_decay: 300, res_damp: 0.45, res_strike: 0.35, res_modes: 12, res_tension: 0.35, res_sweep: 7 },
          fx: [ { kind: 'Glue', Threshold: -18, Ratio: 4, Attack: 8, Release: 200, Makeup: 4, Mix: 0.7 },
                { kind: 'Room', Size: 0.5, Decay: 1.0, Damping: 5000, Predelay: 10, Width: 0.9, Mix: 0.3 } ] },
        { gen: 'Kick', name: 'Hard Drive', notes: 'One long peak, clipped hard.', set: {
          clk_freq: 1400, clk_fm: 0.2, nz_type: 'White', nz_level: 0.1, nz_decay: 20,
          res_mode: 'Peaks', res_sweep: 18, res_stime: 50, res_dry: 0.3,
          pk1_freq: 58, pk1_gain: 12, pk1_decay: 600, pk2_gain: -36, pk3_gain: -36, res_level: -5 },
          fx: [ { kind: 'Saturate', Drive: 18, Shape: 0.7, Color: 0.5, Output: -8, Mix: 1 },
                { kind: 'Drive', Drive: 0.85, Tone: 5000, Body: 50, Dynamics: 0.2, Output: -8, Mix: 0.7 },
                { kind: 'Glue', Threshold: -20, Ratio: 6, Attack: 1, Release: 90, Makeup: 2, Mix: 1 } ] },
        { gen: 'Kick', name: 'Crackle', notes: 'Crackling noise excites the head along with the click.', set: {
          clk_level: 0.4, nz_type: 'Crackle', nz_level: 0.6, nz_rate: 300, nz_decay: 200, nz_hp: 60,
          res_pitch: 50, res_strike: 0.5, res_decay: 500, res_tension: 0.2, res_level: 5, level: -5 },
          fx: [ { kind: 'Punch', Crunch: 0.4, Boom: 0.15, 'Boom freq': 50, 'Boom decay': 250, Transients: 0.5, Mix: 1 },
                { kind: 'Room', Size: 0.2, Decay: 0.5, Damping: 4000, Predelay: 4, Width: 0.7, Mix: 0.15 } ] },
        { gen: 'Impact', name: 'Boom', notes: 'A huge, loose head falling two octaves, in a hall.', set: IMPACT, fx: IMPACT_FX },
        { gen: 'Impact', name: 'Metal Slam', notes: 'Inharmonic peaks that ring like a struck plate, driven.', set: {
          clk_freq: 1200, clk_fm: 0.3, nz_type: 'White', nz_level: 0.35, nz_decay: 300, nz_tone: 9000, nz_hp: 300,
          res_mode: 'Peaks', res_sweep: 5, res_stime: 120, res_dry: 0.2, res_tension: 0.1, res_level: 3,
          pk1_freq: 46, pk1_gain: 9, pk1_decay: 1400, pk2_freq: 183, pk2_gain: -2, pk2_decay: 1800,
          pk3_freq: 417, pk3_gain: -6, pk3_decay: 1500, pk4_freq: 1130, pk4_gain: -10, pk4_decay: 1100,
          pk5_freq: 2710, pk5_gain: -14, pk5_decay: 700 },
          fx: [ { kind: 'Drive', Drive: 0.45, Tone: 7000, Body: 80, Dynamics: 0.6, Output: -6, Mix: 0.6 },
                { kind: 'Glue', Threshold: -18, Ratio: 4, Attack: 2, Release: 300, Makeup: 3, Mix: 1 },
                { kind: 'Room', Size: 0.85, Decay: 2.8, Damping: 6000, Predelay: 20, Width: 1, Mix: 0.3 } ] },
      ],
    },
  ];
  kits.inits = inits;
  if (typeof module !== 'undefined' && module.exports) module.exports = kits;
  else { root.SD_KITS = kits; root.SD_INITS = inits; }
})(typeof self !== 'undefined' ? self : this);
