// Spice Drawer's window: the cabinet of sixteen drawers, and the open drawer's signal flow
// (exciter, resonator, EQ, effects), each stage drawn from the engine itself. It talks to the
// plugin through `host` (host-browser.js stands in for it in a browser).
/* global BrowserHost, SD_KITS, SD_INITS, expandDrawer, setFxKind, norm, denorm */
(function () {
  'use strict';

  const GEN_COLORS = { Empty: '#937c66', Kick: '#FF8A3D', Impact: '#FF6B9A', Tom: '#E8A87C', 808: '#FCC419', Snare: '#F06595', Clap: '#CC5DE8', Hat: '#3BC9DB', Cymbal: '#74C0FC', Perc: '#51CF66' };
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 2);
  // Keys of the computer keyboard, drawer 1 to 16: the bottom row first, as the cabinet is laid out.
  const KEYS = ['z', 'x', 'c', 'v', 'a', 's', 'd', 'f', 'q', 'w', 'e', 'r', '1', '2', '3', '4'];
  const SAVE_KEY = 'spicedrawer.kit.v2';   // v2: the Peaks resonator is gone
  const FX_LETTERS = 'abcdef';
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  const semis = st => Math.pow(2, st / 12);

  let host, T;
  const S = { kitName: '', drawers: [], sel: 0 };
  const hitAt = new Array(16).fill(-1e9);   // when each drawer last played (performance.now)
  const peaks = new Float32Array(16);
  let gr = new Float32Array(64);

  // ---- small helpers --------------------------------------------------------------------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'text') el.textContent = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c != null && c !== false) el.append(c.nodeType ? c : document.createTextNode(c));
    return el;
  }
  const $ = s => document.querySelector(s);
  const P = id => T.byId[id];
  const cur = () => S.drawers[S.sel];
  const val = id => cur().values[id];

  function fmt(unit, v, id) {
    if (id === 'pan') return Math.abs(v) < 0.005 ? 'C' : (v < 0 ? 'L' : 'R') + Math.round(Math.abs(v) * 100);
    if (id === 'level' && v <= -47.9) return '−∞ dB';
    switch (unit) {
      case 'Hz': return v >= 1000 ? (v / 1000).toFixed(v >= 10000 ? 1 : 2) + ' kHz' : (v >= 100 ? Math.round(v) : v.toFixed(1)) + ' Hz';
      case 'ms': return v >= 1000 ? (v / 1000).toFixed(2) + ' s' : (v >= 100 ? Math.round(v) : v >= 10 ? v.toFixed(1) : v.toFixed(2)) + ' ms';
      case 's': return v.toFixed(2) + ' s';
      case 'dB': return (v > 0.05 ? '+' : '') + v.toFixed(1) + ' dB';
      case 'st': return (v > 0.05 ? '+' : '') + (Math.abs(v - Math.round(v)) < 0.05 ? Math.round(v) : v.toFixed(1)) + ' st';
      case '%': return Math.round(v * 100) + '%';
      case ':1': return v.toFixed(1) + ':1';
      default: return Math.abs(v - Math.round(v)) < 1e-6 ? String(Math.round(v)) : v.toFixed(2);
    }
  }
  function parseValue(unit, text) {
    const t = text.trim().toLowerCase().replace(',', '.');
    let v = parseFloat(t);
    if (!isFinite(v)) return null;
    if (unit === 'Hz' && /k/.test(t)) v *= 1000;
    if (unit === 'ms' && /\ds\b|\ds$/.test(t) && !/ms/.test(t)) v *= 1000;
    if (unit === '%') v /= 100;
    return v;
  }

  // ---- undo ------------------------------------------------------------------------------
  const undo = { back: [], fwd: [], pending: null };
  const snapshot = () => JSON.stringify({ kitName: S.kitName, drawers: S.drawers });
  function beginChange() { if (!undo.pending) undo.pending = snapshot(); }
  function endChange() {
    if (!undo.pending) return;
    if (undo.pending !== snapshot()) { undo.back.push(undo.pending); if (undo.back.length > 100) undo.back.shift(); undo.fwd = []; }
    undo.pending = null;
    saveSoon(); updateUndo();
  }
  function change(fn) { beginChange(); fn(); endChange(); }
  function restore(json) {
    const o = JSON.parse(json);
    S.kitName = o.kitName; S.drawers = o.drawers;
    S.drawers.forEach((st, d) => host.load(d, st));
    buildCabinet(); buildEditor(); drawersDirty(true); saveSoon();
  }
  function stepUndo(dir) {
    const from = dir < 0 ? undo.back : undo.fwd, to = dir < 0 ? undo.fwd : undo.back;
    if (!from.length) return;
    to.push(snapshot());
    restore(from.pop());
    updateUndo();
    status(dir < 0 ? 'Undone.' : 'Redone.');
  }
  function updateUndo() { $('#undo').disabled = !undo.back.length; $('#redo').disabled = !undo.fwd.length; }

  // ---- saving ----------------------------------------------------------------------------
  let saveT = 0;
  function saveSoon() {
    clearTimeout(saveT);
    saveT = setTimeout(() => { try { localStorage.setItem(SAVE_KEY, snapshot()); } catch (e) { /* private window: fine */ } }, 400);
  }
  function loadSaved() {
    try { const s = localStorage.getItem(SAVE_KEY); return s ? JSON.parse(s) : null; } catch (e) { return null; }
  }

  // ---- settings --------------------------------------------------------------------------
  function setParam(d, id, v, quiet) {
    S.drawers[d].values[id] = v;
    host.set(d, id, v);
    if (!quiet) { drawersDirty(); if (d === S.sel) editorDirty(); }
  }
  function loadKit(kit) {
    S.kitName = kit.name;
    S.drawers = [];
    for (let d = 0; d < 16; d++) {
      const st = expandDrawer(T, kit.drawers[d]);
      S.drawers.push(st);
      host.load(d, st);
    }
  }
  function initDrawer(gen) { return expandDrawer(T, Object.assign({ gen, name: gen === 'Empty' ? '' : gen }, (window.SD_INITS || {})[gen] || {})); }

  // ---- status ----------------------------------------------------------------------------
  let statusT = 0;
  function status(msg, keep) {
    const el = $('#status');
    el.textContent = msg;
    clearTimeout(statusT);
    if (!keep) statusT = setTimeout(() => { el.textContent = ''; }, 5000);
  }

  // ---- playing ---------------------------------------------------------------------------
  function play(d, vel) {
    if (S.drawers[d].gen === 'Empty') return;
    host.play(d, vel).catch(e => status('Audio could not start: ' + e.message));
    noteHit(d);
  }
  function noteHit(d) {
    hitAt[d] = performance.now();
    const el = document.querySelector(`.drawer[data-d="${d}"]`);
    if (el) { el.classList.add('hit'); setTimeout(() => el.classList.remove('hit'), 90); }
    animate();
  }

  // ---- knobs -----------------------------------------------------------------------------
  const knobs = [];
  // A knob on a 0..1 position: get() and set(n) move it; text() shows its value.
  function knob(o) {
    const el = h('div', { class: 'knob', title: o.title || null });
    const dial = h('div', { class: 'dial', tabindex: 0, role: 'slider', 'aria-label': o.label });
    const label = h('div', { class: 'k-label', text: o.label });
    const out = h('div', { class: 'k-val' });
    el.append(dial, label, out);
    if (o.color) el.style.setProperty('--c', o.color);
    const draw = () => {
      const n = o.get(), a0 = -135, a1 = a0 + 270 * n, r = 13, c = 16;
      const pt = a => [c + r * Math.sin(a * Math.PI / 180), c - r * Math.cos(a * Math.PI / 180)];
      const arc = (from, to) => { const [x0, y0] = pt(from), [x1, y1] = pt(to); return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`; };
      const [px, py] = pt(a1);
      dial.innerHTML = `<svg viewBox="0 0 32 32"><path d="${arc(a0, 135)}" fill="none" stroke="#3a2a1d" stroke-width="3" stroke-linecap="round"/>` +
        (n > 0.002 ? `<path d="${arc(a0, a1)}" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>` : '') +
        `<circle cx="16" cy="16" r="8.5" fill="#1d140d" stroke="#4a3626"/><line x1="16" y1="16" x2="${(16 + (px - 16) * 0.62).toFixed(2)}" y2="${(16 + (py - 16) * 0.62).toFixed(2)}" stroke="#f3e6d6" stroke-width="2" stroke-linecap="round"/></svg>`;
      out.textContent = o.text();
      dial.setAttribute('aria-valuetext', out.textContent);
    };
    let drag = null;
    dial.addEventListener('pointerdown', e => {
      if (e.altKey && o.reset) { change(() => o.set(o.reset())); draw(); return; }
      dial.setPointerCapture(e.pointerId);
      drag = { y: e.clientY, n: o.get() };
      beginChange();
      e.preventDefault();
    });
    dial.addEventListener('pointermove', e => {
      if (!drag) return;
      const sens = e.shiftKey ? 0.0015 : 0.006;
      const n = Math.min(1, Math.max(0, drag.n + (drag.y - e.clientY) * sens));
      o.set(n); draw();
    });
    const up = () => { if (drag) { drag = null; endChange(); } };
    dial.addEventListener('pointerup', up);
    dial.addEventListener('pointercancel', up);
    dial.addEventListener('wheel', e => {
      e.preventDefault();
      change(() => o.set(Math.min(1, Math.max(0, o.get() - Math.sign(e.deltaY) * (e.shiftKey ? 0.004 : 0.02)))));
      draw();
    }, { passive: false });
    dial.addEventListener('keydown', e => {
      const step = e.shiftKey ? 0.004 : 0.02;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') { change(() => o.set(Math.min(1, o.get() + step))); draw(); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') { change(() => o.set(Math.max(0, o.get() - step))); draw(); e.preventDefault(); e.stopPropagation(); }
    });
    const edit = () => {
      if (!o.parse) return;
      const inp = h('input', { value: o.text() });
      out.replaceWith(inp); inp.focus(); inp.select();
      let done = false;
      const finish = ok => {
        if (done) return; done = true;
        if (ok) { const n = o.parse(inp.value); if (n != null) change(() => o.set(Math.min(1, Math.max(0, n)))); }
        inp.replaceWith(out); draw();
      };
      inp.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); });
      inp.addEventListener('blur', () => finish(true));
    };
    dial.addEventListener('dblclick', edit);
    out.addEventListener('dblclick', edit);
    draw();
    const k = { el, draw };
    knobs.push(k);
    return el;
  }
  // A knob for one of the drawer's settings.
  function pk(id, label, extra) {
    const p = P(id);
    return knob(Object.assign({
      label: label || p.name,
      get: () => norm(p, val(id)),
      set: n => setParam(S.sel, id, denorm(p, n)),
      text: () => fmt(p.unit, val(id), id),
      parse: t => { const v = parseValue(p.unit, t); return v == null ? null : norm(p, v); },
      reset: () => norm(p, p.def),
    }, extra || {}));
  }
  // A knob of an effect slot: stored 0..1, shown in the kind's own units.
  function fk(slot, j) {
    const id = `fx${slot + 1}_${FX_LETTERS[j]}`;
    const kind = T.fx[val(`fx${slot + 1}_kind`)], k = kind.knobs[j];
    return knob({
      label: k.name,
      get: () => val(id),
      set: n => setParam(S.sel, id, n),
      text: () => fmt(k.unit, denorm(k, val(id))),
      parse: t => { const v = parseValue(k.unit, t); return v == null ? null : norm(k, v); },
      reset: () => norm(k, k.def),
    });
  }
  function pick(id, label, onChange) {
    const p = P(id);
    const sel = h('select', { 'aria-label': label || p.name }, p.options.map((o, i) => h('option', { value: p.min + i, text: o })));
    sel.value = String(val(id));
    sel.addEventListener('change', () => { change(() => setParam(S.sel, id, Number(sel.value))); onChange && onChange(); });
    return h('label', { class: 'pick' }, sel, label || p.name);
  }
  function seg(id, onChange, color) {
    const p = P(id);
    const box = h('div', { class: 'seg', role: 'group', 'aria-label': p.name });
    if (color) box.style.setProperty('--c', color);
    p.options.forEach((o, i) => {
      const b = h('button', { type: 'button', 'aria-pressed': String(val(id) === p.min + i), text: o });
      b.addEventListener('click', () => { change(() => setParam(S.sel, id, p.min + i)); onChange && onChange(); });
      box.append(b);
    });
    return box;
  }
  const arrow = cls => h('div', { class: 'arrow ' + (cls || ''), 'aria-hidden': 'true', html: null },
    (() => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 16 16'); s.innerHTML = '<path d="M2 8h10M8 3l5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.6"/>'; return s; })());

  // ---- canvases --------------------------------------------------------------------------
  function canvasIn(box) {
    const c = h('canvas');
    box.append(c);
    return c;
  }
  function ctxFor(c) {
    const w = c.clientWidth, hgt = c.clientHeight, r = dpr();
    if (c.width !== Math.round(w * r) || c.height !== Math.round(hgt * r)) { c.width = Math.round(w * r); c.height = Math.round(hgt * r); }
    const g = c.getContext('2d');
    g.setTransform(r, 0, 0, r, 0, 0);
    g.clearRect(0, 0, w, hgt);
    return { g, w, h: hgt };
  }
  const FMIN = 20, FMAX = 20000;
  const fx2x = (f, w) => Math.log(f / FMIN) / Math.log(FMAX / FMIN) * w;
  const x2f = (x, w) => FMIN * Math.pow(FMAX / FMIN, Math.min(1, Math.max(0, x / w)));
  function freqGrid(g, w, hgt) {
    g.strokeStyle = 'rgba(147,124,102,.14)'; g.lineWidth = 1;
    g.fillStyle = 'rgba(147,124,102,.7)'; g.font = '9px ui-monospace, Menlo, monospace';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) {
      const x = Math.round(fx2x(f, w)) + 0.5;
      g.beginPath(); g.moveTo(x, 0); g.lineTo(x, hgt); g.stroke();
      g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 2, hgt - 3);
    }
  }
  function wave(g, sig, x0, y0, w, hgt, color, from, to) {
    from = from || 0; to = to || sig.length;
    const n = to - from;
    if (n <= 0) return;
    g.fillStyle = color;
    for (let x = 0; x < w; x++) {
      const a = from + Math.floor(x / w * n), b = Math.max(a + 1, from + Math.floor((x + 1) / w * n));
      let lo = 0, hi = 0;
      for (let i = a; i < b && i < sig.length; i++) { const v = sig[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      const yh = y0 + hgt / 2 - hi * hgt / 2, yl = y0 + hgt / 2 - lo * hgt / 2;
      g.fillRect(x0 + x, yh, 1, Math.max(1, yl - yh));
    }
  }

  // ---- Bessel functions, for the membrane picture ----------------------------------------
  function besselJ(m, x) {
    let term = 1;
    for (let k = 1; k <= m; k++) term *= (x / 2) / k;
    let sum = term; const q = -(x * x) / 4;
    for (let k = 1; k < 60; k++) { term *= q / (k * (k + m)); sum += term; if (Math.abs(term) < 1e-10) break; }
    return sum;
  }
  const MEMBRANE = [[0, 2.40483], [1, 3.83171], [2, 5.13562], [0, 5.52008], [3, 6.38016], [1, 7.01559], [4, 7.58834], [2, 8.41724], [0, 8.65373], [5, 8.77148], [3, 9.76102], [6, 9.93611]];
  const HEAD = 64;
  let headBasis = null;
  function buildHeadBasis() {
    headBasis = MEMBRANE.map(([m, j]) => {
      const b = new Float32Array(HEAD * HEAD);
      for (let y = 0; y < HEAD; y++) for (let x = 0; x < HEAD; x++) {
        const dx = (x + 0.5) / HEAD * 2 - 1, dy = (y + 0.5) / HEAD * 2 - 1, r = Math.hypot(dx, dy);
        if (r > 1) { b[y * HEAD + x] = NaN; continue; }
        const th = Math.atan2(dy, dx) + 5 * Math.PI / 6;   // measured from the strike, drawn up and to the left
        b[y * HEAD + x] = besselJ(m, j * r) * Math.cos(m * th);
      }
      return b;
    });
  }

  // ---- pictures of the physical things ---------------------------------------------------
  // Every stage is drawn as the object it models, in the drum head's colours: amber where it
  // moves one way, teal the other, on a dark ground. Everything moves on a hit, slowed down
  // about fourfold so it can be seen.
  function lut(stops) {
    const out = new Uint8ClampedArray(256 * 3);
    const rgb = s => [1, 3, 5].map(i => parseInt(s.slice(i, i + 2), 16));
    for (let i = 0; i < 256; i++) {
      const t = i / 255;
      let k = 0; while (k < stops.length - 2 && t > stops[k + 1][0]) k++;
      const [t0, c0] = stops[k], [t1, c1] = stops[k + 1], u = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
      const a = rgb(c0), b = rgb(c1);
      for (let j = 0; j < 3; j++) out[i * 3 + j] = a[j] + (b[j] - a[j]) * u;
    }
    return out;
  }
  const EMBER = lut([[0, '#2a1c12'], [0.45, '#a5531f'], [0.75, '#eb9a4f'], [1, '#fff0da']]);
  const SLOW = 4;   // how much slower than real time the pictures move
  const ringOf = (m, k, t) => t >= 0 && t < 5 ? Math.exp(-6.9 * t / Math.max(0.05, m.t60 * SLOW)) * Math.cos(2 * Math.PI * 1.4 * (MEMBRANE[k][1] / MEMBRANE[0][1]) * t) : 0;
  const lineThrough = (g, pts, color, width) => { g.strokeStyle = color; g.lineWidth = width; g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y)); g.stroke(); };
  function mulberry(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let x = Math.imul(a ^ a >>> 15, 1 | a); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; }; }
  // A pixel field to a canvas: v in -1..1, amber above zero, teal below (as the head).
  function fieldImage(W, H, at, colours) {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d'), img = g.createImageData(W, H), px = img.data;
    const [pos, neg, base] = colours || [[224, 138, 60], [127, 182, 179], [30, 22, 16]];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const v = at(x, y), p = (y * W + x) * 4;
      if (v !== v) { px[p + 3] = 0; continue; }
      const a = Math.min(1, Math.abs(v)), col = v > 0 ? pos : neg;
      px[p] = base[0] + (col[0] - base[0]) * a; px[p + 1] = base[1] + (col[1] - base[1]) * a; px[p + 2] = base[2] + (col[2] - base[2]) * a; px[p + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  // ---- drawing the open drawer -----------------------------------------------------------
  const V = {};   // the selected drawer's renders, recomputed when its settings change
  let edT = 0;
  function editorDirty() { clearTimeout(edT); edT = setTimeout(computeEditor, 40); }
  function computeEditor() {
    const d = S.sel, st = cur();
    if (st.gen === 'Empty') return;
    V.full = host.render(d, 1, 2, 8);
    V.eqOut = host.render(d, 1, 3, 8);
    V.env = host.envelope(d, 0, 400);
    V.nenv = host.envelope(d, 1, 400);
    V.modes = st.values.res_mode === 0 ? host.modes(d) : [];
    const freqs = new Float32Array(220); for (let i = 0; i < 220; i++) freqs[i] = FMIN * Math.pow(FMAX / FMIN, i / 219);
    V.eq = host.eq(d, freqs);
    let pkv = 0; for (const x of V.full.L) pkv = Math.max(pkv, Math.abs(x)); for (const x of V.full.R) pkv = Math.max(pkv, Math.abs(x));
    V.peak = pkv;
    let pe = 0; for (const x of V.eqOut.L) pe = Math.max(pe, Math.abs(x));
    V.eqPeak = pe;
    V.f0 = V.modes[0] ? V.modes[0].freq : Math.max(30, st.values.clk_freq * semis(st.values.tune));
    // each mode's shape as a small disc, and along the head's diameter (for the beater's view)
    if (!headBasis) buildHeadBasis();
    const mx = Math.max(1e-6, ...V.modes.map(m => m.amp));
    V.rel = V.modes.map(m => m.amp / mx);
    V.discs = V.modes.map((m, k) => {
      const [mm, j] = MEMBRANE[k], D = 44;
      let peak = 1e-6; const vals = new Float32Array(D * D);
      for (let y = 0; y < D; y++) for (let x = 0; x < D; x++) {
        const dx = (x + 0.5) / D * 2 - 1, dy = (y + 0.5) / D * 2 - 1, r = Math.hypot(dx, dy);
        const v = r > 1 ? NaN : besselJ(mm, j * r) * Math.cos(mm * (Math.atan2(dy, dx) + 5 * Math.PI / 6));
        vals[y * D + x] = v; if (v === v) peak = Math.max(peak, Math.abs(v));
      }
      const at = s => (x, y) => { const v = vals[y * D + x]; return v !== v ? NaN : s * Math.sign(v) * Math.pow(Math.abs(v) / peak, 0.7); };
      return [fieldImage(D, D, at(1)), fieldImage(D, D, at(-1))];
    });
    V.cross = V.modes.map((m, k) => {
      const [mm, j] = MEMBRANE[k], out = new Float32Array(97);
      for (let i = 0; i < 97; i++) { const u = i / 48 - 1; out[i] = besselJ(mm, j * Math.abs(u)) * Math.cos(mm * (u < 0 ? 0 : Math.PI)); }
      return out;
    });
    let crossMax = 1e-6;
    for (let i = 0; i < 97; i++) { let s = 0; V.modes.forEach((m, k) => { s += m.amp * V.cross[k][i]; }); crossMax = Math.max(crossMax, Math.abs(s)); }
    V.crossMax = crossMax;
    // the level going into the effects, for Glue
    const n = 160, sr = V.eqOut.sr, span = Math.min(V.eqOut.L.length, Math.round(1.2 * sr)), lv = new Float32Array(n);
    for (let i = 0; i < n; i++) { let m = 0; for (let q = Math.floor(i / n * span); q < Math.floor((i + 1) / n * span); q++) m = Math.max(m, Math.abs(V.eqOut.L[q])); lv[i] = 20 * Math.log10(m + 1e-6); }
    V.level = { db: lv, T: Math.max(1e-3, span / sr) };
    drawEditor();
  }
  function drawEditor(now) {
    if (cur().gen === 'Empty' || !V.full) return;
    now = now || performance.now();
    const t = (now - hitAt[S.sel]) / 1000;
    drawBeater(t); drawClick(t); drawNoise(t); drawHead(t); drawModes(t); drawEq(t); drawFx(t); drawHit(t);
  }

  // ---- exciter: the beater ----------------------------------------------------------------
  // From the side: the beater comes down on the head and the head's cross-section ripples with
  // the modes it really has. A pulse is a strike: the wider the pulse, the longer the contact,
  // so the beater is softer (felt), bigger and squashes more. An oscillator wave drives the
  // beater instead: it buzzes against the head, faster for a higher pitch, and FM shakes it.
  function envAt(e, ms) { const i = Math.round(ms / Math.max(1e-6, e.ms) * (e.v.length - 1)); return i >= 0 && i < e.v.length ? e.v[i] : 0; }
  function drawBeater(t) {
    const c = $('#g-beater'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const v = cur().values, pulse = v.clk_wave === 0, off = v.res_mode !== 0;
    const ym = hh * 0.62, x0 = 10, x1 = w - 10, half = (x1 - x0) / 2, cx = (x0 + x1) / 2;
    const us = -Math.min(0.9, v.res_strike), xs = cx + us * half;
    const contactMs = 1000 / Math.max(20, v.clk_freq * semis(v.tune));
    const soft = Math.min(1, Math.max(0, Math.log(contactMs / 0.08) / Math.log(60)));   // 0.08 ms: hard plastic; 5 ms: soft felt
    const rb = 5 + 8 * soft;
    // the strike over time
    let force = 0, lift = 26;
    const hitOn = t >= 0 && t < 5;
    if (hitOn && pulse) {
      const cv = 0.06 + 0.3 * soft;
      if (t < cv) { force = Math.sin(Math.PI * t / cv); lift = 0; }
      else lift = 26 * (1 - Math.exp(-(t - cv) / 0.12));
    } else if (hitOn) {
      const e = envAt(V.env, t / SLOW * 1000), pe = semis(v.clk_pitch * Math.exp(-5 * t / SLOW * 1000 / Math.max(1, v.clk_ptime)));
      const fv = (2 + 5 * Math.min(1, Math.log(Math.max(20, v.clk_freq) / 20) / Math.log(400))) * Math.min(3, pe);
      const jit = v.clk_fm * e * (mulberry(Math.floor(t * 60) + 3)() - 0.5) * 10;
      const y = Math.sin(2 * Math.PI * fv * t);
      force = e * Math.max(0, y);
      lift = e > 0.02 ? 3 + (1 - y) * 8 * e + jit : 26 * (1 - Math.exp(-t * 3));
    }
    // the head's cross-section: the modes ringing, and the dent under the beater
    const N = 97, pts = [];
    for (let i = 0; i < N; i++) {
      const u = i / 48 - 1;
      let d = 0;
      if (!off) V.modes.forEach((m, k) => { d += m.amp * ringOf(m, k, t) * V.cross[k][i]; });
      d = d / V.crossMax * hh * 0.3;
      d -= force * hh * 0.11 * Math.exp(-Math.pow((u - us) / (0.07 + 0.14 * soft), 2));
      pts.push([cx + u * half, ym - d, d]);
    }
    // shell walls and the space inside the drum
    const gr = g.createLinearGradient(0, ym, 0, hh);
    gr.addColorStop(0, '#1d140d'); gr.addColorStop(1, '#0d0a08');
    g.fillStyle = gr; g.fillRect(x0, ym, x1 - x0, hh - ym);
    g.fillStyle = '#4a3626'; g.fillRect(x0 - 6, ym - 3, 6, hh - ym + 3); g.fillRect(x1, ym - 3, 6, hh - ym + 3);
    // light under the moving head, as in the head picture
    for (let i = 1; i < N; i++) {
      const [xa, ya, da] = pts[i - 1], [xb, yb] = pts[i];
      const a = Math.min(1, Math.abs(da) / (hh * 0.08));
      g.fillStyle = da > 0 ? `rgba(224,138,60,${(0.55 * a).toFixed(3)})` : `rgba(127,182,179,${(0.55 * a).toFixed(3)})`;
      g.beginPath(); g.moveTo(xa, ym); g.lineTo(xa, ya); g.lineTo(xb, yb); g.lineTo(xb, ym); g.fill();
    }
    lineThrough(g, pts.map(p => [p[0], p[1]]), off ? 'rgba(194,171,148,.5)' : '#f3e6d6', 2);
    // the beater: shaft from a pivot up and to the right, ball at the strike point
    const dent = force * hh * 0.11;
    const by = ym - rb + dent * 0.7 - lift, bx = xs;
    const px = Math.min(w - 6, bx + w * 0.42), py = 6;
    g.strokeStyle = '#8a6440'; g.lineWidth = 3; g.lineCap = 'round';
    g.beginPath(); g.moveTo(px, py); g.lineTo(bx, by); g.stroke();
    g.fillStyle = '#5a4029'; g.beginPath(); g.arc(px, py, 3.5, 0, 7); g.fill();
    const sq = force * soft * 0.35;
    if (force > 0.05) { const glow = g.createRadialGradient(bx, ym, 0, bx, ym, rb * 2.4); glow.addColorStop(0, `rgba(235,154,79,${(0.6 * force).toFixed(3)})`); glow.addColorStop(1, 'rgba(235,154,79,0)'); g.fillStyle = glow; g.fillRect(bx - rb * 2.4, ym - rb * 2.4, rb * 4.8, rb * 4.8); }
    const ball = g.createRadialGradient(bx - rb * 0.35, by - rb * 0.4, rb * 0.1, bx, by, rb * (1 + sq));
    if (soft > 0.5) { ball.addColorStop(0, '#efe0c8'); ball.addColorStop(0.7, '#c9ad86'); ball.addColorStop(1, 'rgba(160,130,95,.85)'); }
    else { ball.addColorStop(0, '#ffffff'); ball.addColorStop(0.35, '#f3e6d6'); ball.addColorStop(1, '#9a8670'); }
    g.fillStyle = ball;
    g.beginPath(); g.ellipse(bx, by, rb * (1 + sq), rb * (1 - sq * 0.8), 0, 0, 7); g.fill();
    g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(pulse ? (soft > 0.55 ? 'felt' : soft > 0.25 ? 'wood' : 'plastic') + ' · ' + fmt('ms', contactMs) : 'driven · ' + fmt('Hz', v.clk_freq), 4, hh - 4);
    if (off) { g.fillStyle = 'rgba(194,171,148,.85)'; g.fillText('no head', w - 46, hh - 4); }
  }

  // The click's envelope (the shape of the sketch's DAHDSR), with handles to drag.
  const env = { dragging: null, T: 0 };
  function envTimes() {
    const v = cur().values;
    const a = v.env_delay, b = a + v.env_attack, c = b + v.env_hold, d = c + v.env_decay, e = d + v.env_release;
    return [a, b, c, d, e];
  }
  function drawClick(t) {
    const c = $('#g-click'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const times = envTimes();
    if (!env.dragging) env.T = Math.max(times[4] * 1.08, 8);
    const X = ms => ms / env.T * w;
    const top = 10, base = hh - 14;
    const e = V.env.v, len = V.env.ms;
    g.beginPath(); g.moveTo(0, base);
    for (let i = 0; i < e.length; i++) g.lineTo(X(i / (e.length - 1) * len), base - e[i] * (base - top));
    g.lineTo(X(len), base); g.closePath();
    const fill = g.createLinearGradient(0, top, 0, base); fill.addColorStop(0, 'rgba(127,182,179,.45)'); fill.addColorStop(1, 'rgba(127,182,179,.05)');
    g.fillStyle = fill; g.fill();
    const pts = []; for (let i = 0; i < e.length; i++) pts.push([X(i / (e.length - 1) * len), base - e[i] * (base - top)]);
    lineThrough(g, pts, '#7fb6b3', 1.8);
    const v = cur().values, hy = [base, top, top, base - v.env_sustain * (base - top), base];
    g.fillStyle = '#f3e6d6'; g.strokeStyle = '#1a0f07'; g.lineWidth = 1.5;
    times.forEach((ms, i) => { g.beginPath(); g.arc(X(ms), hy[i], 4, 0, 7); g.fill(); g.stroke(); });
    g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(fmt('ms', env.T), w - 46, hh - 3); g.fillText('0', 2, hh - 3);
    const tm = t / SLOW * 1000;   // the playhead moves at the pictures' pace
    if (t >= 0 && tm < env.T) { g.fillStyle = 'rgba(255,240,218,.9)'; g.fillRect(X(tm), 0, 1.5, hh); }
  }
  function clickGraphDrag(c) {
    const ids = ['env_delay', 'env_attack', 'env_hold', 'env_decay', 'env_release'];
    let i = -1, x0 = 0, v0 = 0, s0 = 0, y0 = 0;
    c.addEventListener('pointerdown', e => {
      const r = c.getBoundingClientRect(), x = e.clientX - r.left;
      const times = envTimes(), y = e.clientY - r.top, top = 10, base = r.height - 14;
      const hy = [base, top, top, base - val('env_sustain') * (base - top), base];
      let best = 1e9;
      times.forEach((ms, k) => { const d = Math.hypot(ms / env.T * r.width - x, hy[k] - y); if (d < best - 0.5) { best = d; i = k; } });
      if (best > 14) { i = -1; return; }
      c.setPointerCapture(e.pointerId);
      env.dragging = true; x0 = e.clientX; y0 = e.clientY; v0 = val(ids[i]); s0 = val('env_sustain');
      beginChange();
    });
    c.addEventListener('pointermove', e => {
      if (i < 0 || !env.dragging) return;
      const r = c.getBoundingClientRect();
      const p = P(ids[i]);
      setParam(S.sel, ids[i], Math.min(p.max, Math.max(p.min, v0 + (e.clientX - x0) / r.width * env.T)));
      if (i === 3) setParam(S.sel, 'env_sustain', Math.min(1, Math.max(0, s0 - (e.clientY - y0) / (r.height - 24))));
      refreshKnobs();
    });
    const up = () => { if (i >= 0) { env.dragging = false; i = -1; endChange(); editorDirty(); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  }

  // ---- exciter: the noise -----------------------------------------------------------------
  // A field of grain whose texture is the noise's colour: white is fine and even, pink mixes
  // every size, brown is big slow swells, crackle is sparse sparks, glitch is blocks and
  // stripes. Tone softens it (highs gone), Low cut takes the big swells away. It flickers while
  // the noise sounds, as bright as its envelope.
  const NZ_W = 96, NZ_H = 24;
  function valueNoise(rng, cell) {
    const gw = Math.ceil(NZ_W / cell) + 2, gh = Math.ceil(NZ_H / cell) + 2, grid = new Float32Array(gw * gh);
    for (let i = 0; i < grid.length; i++) grid[i] = rng() * 2 - 1;
    const out = new Float32Array(NZ_W * NZ_H);
    for (let y = 0; y < NZ_H; y++) for (let x = 0; x < NZ_W; x++) {
      const fx = x / cell, fy = y / cell, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
      const s = q => q * q * (3 - 2 * q), a = grid[iy * gw + ix], b = grid[iy * gw + ix + 1], c2 = grid[(iy + 1) * gw + ix], d = grid[(iy + 1) * gw + ix + 1];
      out[y * NZ_W + x] = (a + (b - a) * s(u)) + ((c2 + (d - c2) * s(u)) - (a + (b - a) * s(u))) * s(v);
    }
    return out;
  }
  function blur(f, r) {
    if (r <= 0) return f;
    const out = new Float32Array(f.length);
    for (let y = 0; y < NZ_H; y++) for (let x = 0; x < NZ_W; x++) {
      let s = 0, n = 0;
      for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const xx = x + dx, yy = y + dy; if (xx >= 0 && yy >= 0 && xx < NZ_W && yy < NZ_H) { s += f[yy * NZ_W + xx]; n++; } }
      out[y * NZ_W + x] = s / n;
    }
    return out;
  }
  function noiseField(v, seed) {
    const rng = mulberry(seed * 7919 + 13), type = v.nz_type;
    let f = new Float32Array(NZ_W * NZ_H);
    if (type === 0) for (let i = 0; i < f.length; i++) f[i] = rng() * 2 - 1;
    else if (type === 1 || type === 2) {
      const cells = type === 1 ? [1, 2, 4, 8, 16] : [3, 6, 12, 24];
      for (const c of cells) { const o = c === 1 ? Float32Array.from(f, () => rng() * 2 - 1) : valueNoise(rng, c), wgt = type === 1 ? 0.55 : c / 24; for (let i = 0; i < f.length; i++) f[i] += o[i] * wgt; }
    } else if (type === 3) {
      const p = Math.min(0.3, Math.max(0.006, v.nz_rate / 1800));
      for (let i = 0; i < f.length; i++) f[i] = rng() < p ? (rng() < 0.5 ? -1 : 1) * (0.6 + 0.4 * rng()) : (rng() - 0.5) * 0.06;
    } else if (type === 4) {
      for (let y = 0; y < NZ_H; y++) {
        let x = 0;
        while (x < NZ_W) {
          const len = 2 + Math.floor(rng() * rng() * 30 * 60 / Math.max(8, v.nz_rate)), mode = Math.floor(rng() * 5), a = 0.35 + 0.65 * rng(), hold = rng() * 2 - 1;
          for (let k = 0; k < len && x < NZ_W; k++, x++) {
            f[y * NZ_W + x] = mode === 0 ? hold * a : mode === 1 ? 0 : mode === 2 ? ((k >> 1) & 1 ? a : -a) * 0.8 : mode === 3 ? Math.round((rng() * 2 - 1) * 2) / 2 * a : (rng() * 2 - 1) * a;
          }
        }
        if (rng() < 0.35 && y > 0) for (let x2 = 0; x2 < NZ_W; x2++) f[y * NZ_W + x2] = f[(y - 1) * NZ_W + x2];   // rows repeat, as a stutter
      }
    }
    // Tone: the highs go, so the grain softens. Low cut: the big swells go.
    const tone = Math.min(1, Math.max(0, Math.log(v.nz_tone / 100) / Math.log(200)));
    if (type !== 4) f = blur(f, Math.round((1 - tone) * 2.4));
    const lc = Math.min(1, Math.max(0, Math.log(v.nz_hp / 20) / Math.log(250)));
    if (lc > 0.05 && type !== 3) { const big = blur(f, 4); for (let i = 0; i < f.length; i++) f[i] -= big[i] * lc; }
    let mx = 1e-6; for (const x of f) mx = Math.max(mx, Math.abs(x));
    for (let i = 0; i < f.length; i++) f[i] /= mx;
    return f;
  }
  function drawNoise(t) {
    const c = $('#g-noise'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const v = cur().values, smp = host.samples[S.sel];
    const tm = t / SLOW * 1000, sounding = t >= 0 && tm < V.nenv.ms;
    const e = sounding ? envAt(V.nenv, tm) : 0;
    if (v.nz_type === 5) {   // a sample: its own waveform, lit as it plays
      g.fillStyle = '#120c08'; g.fillRect(0, 0, w, hh);
      if (!smp) { g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '11px Figtree, sans-serif'; g.fillText('No sound loaded', 8, hh / 2 + 4); return; }
      const d = smp.data, start = Math.floor(v.nz_start * d.length), n = Math.min(d.length - start, Math.round(0.5 * smp.sr));
      g.fillStyle = `rgba(155,140,242,${(0.45 + 0.55 * e).toFixed(3)})`;
      for (let x = 0; x < w; x++) {
        let lo = 0, hi = 0; for (let i = start + Math.floor(x / w * n); i < start + Math.floor((x + 1) / w * n); i++) { lo = Math.min(lo, d[i]); hi = Math.max(hi, d[i]); }
        g.fillRect(x, hh / 2 - hi * hh / 2, 1, Math.max(1, (hi - lo) * hh / 2));
      }
      if (sounding) { g.fillStyle = '#efebff'; g.fillRect(Math.min(w - 2, tm / 500 * w), 0, 1.5, hh); }
      return;
    }
    const f = noiseField(v, sounding ? Math.floor(t * 24) + 2 : 1);
    const bright = sounding ? 0.3 + 0.7 * e : 0.55;
    const img = fieldImage(NZ_W, NZ_H, (x, y) => f[y * NZ_W + x] * bright, [[183, 170, 255], [70, 56, 140], [16, 12, 22]]);
    g.imageSmoothingEnabled = v.nz_type === 1 || v.nz_type === 2;
    g.drawImage(img, 0, 0, w, hh);
    if (v.nz_level < 0.001) { g.fillStyle = 'rgba(239,235,255,.95)'; g.font = '10px Figtree, sans-serif'; g.fillText(v.clk_fm > 0 ? 'level 0: FM only' : 'level 0: silent', 6, 12); }
  }

  // ---- resonator: the head and its modes --------------------------------------------------
  function drawHead(t) {
    const c = $('#g-head'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const v = cur().values;
    if (!headBasis) buildHeadBasis();
    const size = Math.min(w, hh), ox = (w - size) / 2, oy = (hh - size) / 2;
    const img = g.createImageData(HEAD, HEAD), px = img.data;
    const count = Math.min(V.modes.length, 12);
    const field = new Float32Array(HEAD * HEAD), still = new Float32Array(HEAD * HEAD);
    for (let k = 0; k < count; k++) {
      const m = V.modes[k], b = headBasis[k], ring = ringOf(m, k, t);
      for (let i = 0; i < field.length; i++) { still[i] += m.amp * b[i]; field[i] += m.amp * b[i] * ring; }
    }
    const energy = t >= 0 && t < 5 && V.modes[0] ? Math.exp(-6.9 * t / Math.max(0.05, V.modes[0].t60 * SLOW)) : 0;
    let mx = 1e-6;
    for (let i = 0; i < field.length; i++) { const f = field[i] + 0.15 * still[i]; if (f === f) mx = Math.max(mx, Math.abs(f)); }
    const bright = 0.4 + 0.6 * energy;
    for (let i = 0; i < field.length; i++) {
      const f = field[i] + 0.15 * still[i];
      if (f !== f) { px[4 * i + 3] = 0; continue; }
      const a = Math.pow(Math.min(1, Math.abs(f) / mx), 0.7) * bright;
      const [r, gg, bb] = f > 0 ? [224, 138, 60] : [127, 182, 179];
      px[4 * i] = 30 + (r - 30) * a; px[4 * i + 1] = 22 + (gg - 22) * a; px[4 * i + 2] = 16 + (bb - 16) * a; px[4 * i + 3] = 255;
    }
    const off = document.createElement('canvas'); off.width = HEAD; off.height = HEAD;
    off.getContext('2d').putImageData(img, 0, 0);
    g.imageSmoothingEnabled = true;
    g.drawImage(off, ox, oy, size, size);
    g.strokeStyle = '#5a4029'; g.lineWidth = 3; g.beginPath(); g.arc(ox + size / 2, oy + size / 2, size / 2 - 1.5, 0, 7); g.stroke();
    const sr = v.res_strike * (size / 2 - 3), ang = Math.PI + Math.PI / 6;
    const sx = ox + size / 2 + Math.cos(ang) * sr, sy = oy + size / 2 + Math.sin(ang) * sr;
    g.fillStyle = '#f3e6d6'; g.strokeStyle = '#1a0f07'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(sx, sy, 4.5, 0, 7); g.fill(); g.stroke();
  }
  function headDrag(c) {
    let on = false;
    const setFrom = e => {
      const r = c.getBoundingClientRect(), size = Math.min(r.width, r.height);
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      setParam(S.sel, 'res_strike', Math.min(0.9, Math.hypot(dx, dy) / (size / 2 - 3)));
      refreshKnobs();
    };
    c.addEventListener('pointerdown', e => { on = true; c.setPointerCapture(e.pointerId); beginChange(); setFrom(e); });
    c.addEventListener('pointermove', e => { if (on) setFrom(e); });
    const up = () => { if (on) { on = false; endChange(); play(S.sel, 0.9); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  }
  // Each mode on its own: its shape, lit as strongly as the strike excites it, ringing for its
  // own decay (Damping makes the higher ones fall silent first).
  function drawDisc(g, k, x, y, size, t, gain) {
    const m = V.modes[k], ring = ringOf(m, k, t), rel = V.rel[k] * (gain == null ? 1 : gain);
    const restA = 0.18 + 0.4 * Math.min(1, rel), live = Math.min(1, Math.abs(ring) * Math.min(1, rel) * 1.3);
    g.imageSmoothingEnabled = true;
    g.globalAlpha = restA; g.drawImage(V.discs[k][0], x, y, size, size);
    if (live > 0.01) { g.globalAlpha = live; g.drawImage(V.discs[k][ring >= 0 ? 0 : 1], x, y, size, size); }
    g.globalAlpha = 1;
    g.strokeStyle = live > 0.15 ? '#c27b3c' : '#4a3626'; g.lineWidth = 1.5;
    g.beginPath(); g.arc(x + size / 2, y + size / 2, size / 2, 0, 7); g.stroke();
  }
  function drawModes(t) {
    const c = $('#g-modes'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const n = V.modes.length; if (!n) return;
    let cols = 1, size = 0;   // as many columns as make the discs largest
    for (let c2 = 1; c2 <= Math.min(4, n); c2++) { const s2 = Math.min(w / c2 - 8, hh / Math.ceil(n / c2) - 16); if (s2 > size) { size = s2; cols = c2; } }
    const rows = Math.ceil(n / cols), cw = w / cols, ch = hh / rows;
    for (let k = 0; k < n; k++) {
      const col = k % cols, row = Math.floor(k / cols), x = col * cw + (cw - size) / 2, y = row * ch + (ch - size - 12) / 2;
      drawDisc(g, k, x, y, size, t);
      g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '9px ui-monospace, Menlo, monospace'; g.textAlign = 'center';
      g.fillText(Math.round(V.modes[k].freq) + ' Hz', col * cw + cw / 2, y + size + 11); g.textAlign = 'left';
    }
  }

  // ---- EQ: the curve, with the head's modes sitting on it -----------------------------------
  // Each mode's disc sits where the EQ curve is at its frequency, brighter where the EQ lifts
  // it and darker where it cuts, so you see which parts of the drum each band changes.
  const EQ_BANDS = [
    { f: 'eq_hp', label: 'HP' }, { f: 'eq_ls_freq', g: 'eq_ls_gain', label: 'L' }, { f: 'eq_pk_freq', g: 'eq_pk_gain', q: 'eq_pk_q', label: 'M' },
    { f: 'eq_hs_freq', g: 'eq_hs_gain', label: 'H' }, { f: 'eq_lp', label: 'LP' },
  ];
  function eqGeom(H) { return { top: 12, bot: H - 18 }; }
  function eqY(db, top, bot) { return top + (24 - Math.max(-24, Math.min(24, db))) / 48 * (bot - top); }
  function eqAt(f) { const i = Math.log(f / FMIN) / Math.log(FMAX / FMIN) * (V.eq.length - 1); const a = Math.max(0, Math.min(V.eq.length - 1, Math.floor(i))), b = Math.min(V.eq.length - 1, a + 1), u = i - a; return V.eq[a] * (1 - u) + V.eq[b] * u; }
  function drawEq(t) {
    const c = $('#g-eq'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const G = eqGeom(hh), v = cur().values;
    g.strokeStyle = 'rgba(147,124,102,.14)'; g.lineWidth = 1;
    g.fillStyle = 'rgba(194,171,148,.75)'; g.font = '9px ui-monospace, Menlo, monospace';
    for (const f of [50, 100, 200, 500, 1000, 2000, 5000, 10000]) { const x = Math.round(fx2x(f, w)) + 0.5; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, G.bot); g.stroke(); g.fillText(f >= 1000 ? f / 1000 + 'k' : String(f), x + 2, hh - 4); }
    const zero = eqY(0, G.top, G.bot);
    g.strokeStyle = 'rgba(147,124,102,.45)'; g.beginPath(); g.moveTo(0, zero + 0.5); g.lineTo(w, zero + 0.5); g.stroke();
    const pts = Array.from(V.eq, (db, i) => [i / (V.eq.length - 1) * w, eqY(db, G.top, G.bot)]);
    g.beginPath(); g.moveTo(0, zero); pts.forEach(([x, y]) => g.lineTo(x, y)); g.lineTo(w, zero); g.closePath();
    g.fillStyle = 'rgba(224,138,60,.16)'; g.fill();
    lineThrough(g, pts, '#eb9a4f', 2);
    // the modes on the curve
    // the modes, each on a stem from the curve, staggered so neighbours don't cover each other
    V.modes.forEach((m, k) => {
      if (m.freq > FMAX) return;
      const db = eqAt(m.freq), gain = Math.pow(10, db / 20), size = 9 + 9 * Math.min(1, V.rel[k] * gain);
      const x = fx2x(m.freq, w), y = eqY(db, G.top, G.bot), up = 16 + (k % 4) * 15, yy = Math.max(G.top + size / 2, y - up);
      g.strokeStyle = 'rgba(194,171,148,.35)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x, y); g.lineTo(x, yy + size / 2); g.stroke();
      drawDisc(g, k, x - size / 2, yy - size / 2, size, t, gain);
    });
    for (const b of EQ_BANDS) {
      const x = Math.min(w - 8, Math.max(8, fx2x(v[b.f], w))), y = b.g ? eqY(v[b.g], G.top, G.bot) : zero;
      const off = (b.f === 'eq_hp' && v.eq_hp <= 20.5) || (b.f === 'eq_lp' && v.eq_lp >= 19900);
      g.fillStyle = off ? 'rgba(147,124,102,.6)' : '#f3e6d6'; g.strokeStyle = '#e08a3c'; g.lineWidth = 1.5;
      g.beginPath(); g.arc(x, y, 7.5, 0, 7); g.fill(); if (!off) g.stroke();
      g.fillStyle = '#1a0f07'; g.font = 'bold 8px Figtree, sans-serif'; g.textAlign = 'center';
      g.fillText(b.label, x, y + 3); g.textAlign = 'left';
    }
  }
  function eqDrag(c) {
    let b = null, x0 = 0, y0 = 0, f0 = 0, g0 = 0;
    c.addEventListener('pointerdown', e => {
      const v = cur().values, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, G = eqGeom(r.height);
      let best = 1e9;
      for (const band of EQ_BANDS) {
        const px = Math.min(r.width - 8, Math.max(8, fx2x(v[band.f], r.width))), py = band.g ? eqY(v[band.g], G.top, G.bot) : eqY(0, G.top, G.bot);
        const d = Math.hypot(px - x, py - y); if (d < best) { best = d; b = band; }
      }
      if (best > 16) { b = null; return; }
      x0 = e.clientX; y0 = e.clientY; f0 = v[b.f]; g0 = b.g ? v[b.g] : 0;
      c.setPointerCapture(e.pointerId); beginChange(); e.preventDefault();
    });
    c.addEventListener('pointermove', e => {
      if (!b) return;
      const r = c.getBoundingClientRect(), p = P(b.f), G = eqGeom(r.height);
      setParam(S.sel, b.f, Math.min(p.max, Math.max(p.min, f0 * Math.pow(FMAX / FMIN, (e.clientX - x0) / r.width))));
      if (b.g) setParam(S.sel, b.g, Math.min(18, Math.max(-18, g0 - (e.clientY - y0) / (G.bot - G.top) * 48)));
      refreshKnobs();
    });
    const up = () => { if (b) { b = null; endChange(); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {
      e.preventDefault();
      const p = P('eq_pk_q');
      change(() => setParam(S.sel, 'eq_pk_q', Math.min(p.max, Math.max(p.min, val('eq_pk_q') * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))));
      refreshKnobs();
    }, { passive: false });
  }

  // ---- effects, each as the thing it imitates ------------------------------------------------
  // They show the sound coming out of the EQ (an effect later in the chain also hears the ones
  // before it).
  function fxValues(s) {
    const v = cur().values, kind = v[`fx${s + 1}_kind`], def = T.fx[kind];
    return { kind, name: def.id, k: def.knobs.map((k, j) => denorm(k, v[`fx${s + 1}_${FX_LETTERS[j]}`])) };
  }
  function satFn(name, k) {
    if (name === 'saturate') {
      const gn = Math.pow(10, k[0] / 20), b = k[2] * 0.6, tb = Math.tanh(b), out = Math.pow(10, k[3] / 20);
      return x => { const xx = x * gn + b, y = (Math.tanh(xx) - tb) * (1 - k[1]) + (Math.max(-1, Math.min(1, xx)) - Math.max(-1, Math.min(1, b))) * k[1]; return x * (1 - k[4]) + y * out * k[4]; };
    }
    const d = 1 + k[0] * k[0] * 60, out = Math.pow(10, k[4] / 20);
    return x => { const xx = x * d, y = xx > 0 ? Math.tanh(xx) : Math.tanh(xx * 0.7) / 0.7 * 0.9; return x * (1 - k[5]) + y * out * k[5]; };
  }
  function drawFx(t) {
    for (let s = 0; s < 4; s++) {
      const c = document.getElementById('g-fx' + s); if (!c) continue;
      const { g, w, h: hh } = ctxFor(c);
      const f = fxValues(s), k = f.k;
      if (f.name === 'saturate' || f.name === 'drive') drawRibbon(g, w, hh, satFn(f.name, k), t);
      else if (f.name === 'glue') drawPress(g, w, hh, k, t, s);
      else if (f.name === 'punch') drawCone(g, w, hh, k, t);
      else if (f.name === 'room') drawRoom(g, w, hh, k, t);
    }
  }
  // Saturate and Drive: the wave as a ribbon pressed between two rails. Where the curve squashes
  // it, it flattens and runs hot; the dashed line is where it would have gone.
  function drawRibbon(g, w, hh, fn, t) {
    const mid = hh / 2, A = hh / 2 - 9;
    for (const y of [mid - A - 4, mid + A]) { const gr = g.createLinearGradient(0, y, 0, y + 4); gr.addColorStop(0, '#6b5340'); gr.addColorStop(1, '#2a1c12'); g.fillStyle = gr; g.fillRect(0, y, w, 4); }
    const slope = (fn(1e-3) - fn(-1e-3)) / 2e-3 || 1;
    const sig = V.eqOut.L, sr = V.eqOut.sr, span = 2.5 / V.f0;
    const playing = t >= 0 && t / SLOW < sig.length / sr;
    const at = x => {
      if (playing) { const i = Math.floor((t / SLOW - span * (1 - x / w)) * sr); return i >= 0 && i < sig.length ? sig[i] : 0; }
      return V.eqPeak * Math.sin(2 * Math.PI * 2.5 * x / w);
    };
    const ghost = [], ribbon = [];
    for (let x = 0; x <= w; x += 2) {
      const i = at(x), o = fn(i), lin = slope * i;
      ghost.push([x, mid - Math.max(-1.3, Math.min(1.3, lin)) * A]);
      ribbon.push([x, mid - Math.max(-1.05, Math.min(1.05, o)) * A, Math.min(1, Math.max(0, (Math.abs(lin) - Math.abs(o)) / Math.max(Math.abs(lin), 0.02)) * 1.6)]);
    }
    g.setLineDash([3, 3]); lineThrough(g, ghost, 'rgba(127,182,179,.5)', 1); g.setLineDash([]);
    g.lineWidth = 3.5; g.lineCap = 'round';
    for (let i = 1; i < ribbon.length; i++) {
      const q = Math.round(Math.min(1, 0.3 + ribbon[i][2]) * 255) * 3;
      g.strokeStyle = `rgb(${EMBER[q]},${EMBER[q + 1]},${EMBER[q + 2]})`;
      g.beginPath(); g.moveTo(ribbon[i - 1][0], ribbon[i - 1][1]); g.lineTo(ribbon[i][0], ribbon[i][1]); g.stroke();
    }
  }
  // Glue: a press on a spring. The column is the level going in; when it rises past the
  // threshold the plate comes down on it, as far as the ratio says, and the squeezed part glows.
  function drawPress(g, w, hh, k, t, s) {
    const thr = k[0], ratio = k[1], L = V.level, n = L.db.length;
    const Y = db => 4 + (0 - Math.max(-48, Math.min(0, db))) / 48 * (hh - 8);
    const playing = t >= 0 && t / SLOW < L.T;
    let db = playing ? L.db[Math.min(n - 1, Math.floor(t / SLOW / L.T * n))] : Math.max(...L.db);
    const out = db > thr ? thr + (db - thr) / ratio : db;
    const cx = w * 0.42, cw = Math.min(46, w * 0.3);
    g.fillStyle = '#120c08'; g.fillRect(cx - cw / 2 - 3, 2, cw + 6, hh - 4);
    const col = g.createLinearGradient(0, Y(out), 0, hh);
    col.addColorStop(0, '#7fb6b3'); col.addColorStop(1, '#1f3a39');
    g.fillStyle = col; g.fillRect(cx - cw / 2, Y(out), cw, hh - 4 - Y(out));
    if (db > out) {   // the part pressed down, squeezed into the plate
      const hot = Math.min(1, (out - db) / -12 + 0.3);
      g.fillStyle = `rgba(235,154,79,${(0.35 + 0.5 * hot).toFixed(3)})`;
      const yy = Y(out), hgt = Math.max(2, (Y(out) - Y(db)) / ratio);
      for (let i = 0; i < 4; i++) g.fillRect(cx - cw / 2, yy + i * hgt / 4, cw, Math.max(1, hgt / 8));
    }
    const py = Math.min(Y(out), Y(thr));
    // spring from the top to the plate
    g.strokeStyle = '#a58a6a'; g.lineWidth = 1.5; g.beginPath();
    const coils = 7, top = 3, bot = py - 4;
    g.moveTo(cx, top);
    for (let i = 0; i <= coils * 2; i++) g.lineTo(cx + (i % 2 ? 1 : -1) * cw * 0.28, top + (bot - top) * (i + 0.5) / (coils * 2 + 1));
    g.lineTo(cx, bot); g.stroke();
    const plate = g.createLinearGradient(0, py - 5, 0, py);
    plate.addColorStop(0, '#d8c3a5'); plate.addColorStop(1, '#6b5340');
    g.fillStyle = plate; g.fillRect(cx - cw / 2 - 6, py - 5, cw + 12, 5);
    g.strokeStyle = 'rgba(255,240,218,.7)'; g.setLineDash([2, 2]); g.beginPath(); g.moveTo(cx - cw / 2 - 12, Y(thr) + 0.5); g.lineTo(cx + cw / 2 + 12, Y(thr) + 0.5); g.stroke(); g.setLineDash([]);
    g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(Math.round(thr) + ' dB', cx + cw / 2 + 10, Y(thr) - 2);
    const r = Math.min(24, Math.max(gr[S.sel * 4 + s] || 0, db - out));
    g.fillText('−' + r.toFixed(1), w - 30, hh - 4);
    g.fillStyle = '#e08a3c'; g.fillRect(w - 6, 3, 4, r / 24 * (hh - 6));
  }
  // Punch: a speaker cone from above. Boom rings it at its frequency, Transients flash the
  // attack, Crunch throws sparks off the edge.
  function drawCone(g, w, hh, k, t) {
    const R = Math.min(w, hh) / 2 - 3, cx = w / 2, cy = hh / 2;
    const ringing = t >= 0 && t < 4, dec = k[3] / 1000;
    const move = ringing ? Math.sin(2 * Math.PI * (k[2] / 22) * t) * Math.exp(-6.9 * t / Math.max(0.05, dec * SLOW)) * (0.25 + 0.75 * k[1]) : 0;
    const flash = ringing ? Math.max(0, k[4]) * Math.exp(-t * 10) : 0;
    const img = fieldImage(48, 48, (x, y) => {
      const dx = (x + 0.5) / 24 - 1, dy = (y + 0.5) / 24 - 1, r = Math.hypot(dx, dy);
      if (r > 1) return NaN;
      const rib = 0.06 * Math.cos(Math.atan2(dy, dx) * 16) * r;
      if (r > 0.86) return 0.12 + 0.1 * Math.cos(r * 60) + move * 0.4;            // the surround
      return (move * (1 - r * 0.6) + flash * (1 - r)) + rib + 0.1 * (1 - r);      // the cone, lit from the centre
    });
    g.imageSmoothingEnabled = true;
    g.drawImage(img, cx - R, cy - R, 2 * R, 2 * R);
    g.strokeStyle = '#5a4029'; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, R, 0, 7); g.stroke();
    const cap = g.createRadialGradient(cx - R * 0.08, cy - R * 0.08, 1, cx, cy, R * 0.26);
    cap.addColorStop(0, flash > 0.1 ? '#fff0da' : '#7a5c42'); cap.addColorStop(1, '#2a1c12');
    g.fillStyle = cap; g.beginPath(); g.arc(cx, cy, R * 0.26, 0, 7); g.fill();
    if (ringing && k[0] > 0.01 && t < 0.6) {
      const n = Math.round(k[0] * 30), rng = mulberry(Math.floor(t * 30) + 7);
      g.fillStyle = `rgba(255,240,218,${(0.9 * Math.exp(-t * 5)).toFixed(3)})`;
      for (let i = 0; i < n; i++) { const an = rng() * 6.283, rr = R * (0.9 + rng() * 0.3); g.fillRect(cx + Math.cos(an) * rr, cy + Math.sin(an) * rr, 1.8, 1.8); }
    }
    g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(fmt('Hz', k[2]), 3, hh - 3);
  }
  // Room: the room from above, sized by Size. The sound and its images in the walls (the first
  // and second reflections) send out real wavefronts that meet and interfere; Decay sets how
  // long they last, Damping how soft and dull they get. The two ears are Width apart.
  function drawRoom(g, w, hh, k, t) {
    const size = k[0], t60 = k[1], damp = k[2], pre = k[3] / 1000, width = k[4];
    const rw = w * (0.5 + 0.48 * size), rh = hh * (0.55 + 0.42 * size), ox = (w - rw) / 2, oy = (hh - rh) / 2;
    const sx = 0.3 * rw, sy = 0.6 * rh, lx = 0.72 * rw, ly = 0.4 * rh;
    const srcs = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      if (Math.abs(i) + Math.abs(j) > 2) continue;
      srcs.push({ x: i === 0 ? sx : i < 0 ? -sx : 2 * rw - sx, y: j === 0 ? sy : j < 0 ? -sy : 2 * rh - sy, order: Math.abs(i) + Math.abs(j) });
    }
    const dull = Math.max(0, Math.min(1, (16000 - damp) / 15000));
    const tv = t / SLOW - pre, sounding = t >= 0 && tv > 0 && t < Math.min(8, t60 * SLOW * 1.2);
    const FW = 72, FH = Math.max(16, Math.round(72 * rh / rw));
    const life = sounding ? Math.exp(-6.9 * (t / SLOW) / Math.max(0.1, t60)) : 0;
    const speed = rw * 3.2, sigma = (2.5 + 5 * dull) * rw / FW, refl = 0.8 - 0.35 * dull;
    const img = fieldImage(FW, FH, (x, y) => {
      if (!sounding) return 0;
      const px = (x + 0.5) / FW * rw, py = (y + 0.5) / FH * rh;
      let p = 0;
      for (const s of srcs) {
        const d = Math.hypot(px - s.x, py - s.y), q = (d - speed * tv) / sigma;
        if (q > 3 || q < -9) continue;
        const a = Math.pow(refl, s.order) / (1 + d / (rw * 0.25));
        p += a * (q > 0 ? Math.exp(-q * q) * Math.cos(q * 1.8) : Math.exp(q * 0.45) * Math.cos(q * 1.8) * 0.5);   // the front, and the ringing behind it
      }
      return p * life * 1.4;
    });
    g.fillStyle = '#120c08'; g.fillRect(ox, oy, rw, rh);
    g.imageSmoothingEnabled = true;
    if (sounding) g.drawImage(img, ox, oy, rw, rh);
    else {   // at rest: the first reflections' paths
      g.strokeStyle = 'rgba(127,182,179,.3)'; g.lineWidth = 1;
      for (const s of srcs) if (s.order === 1) {
        const wx = Math.max(0, Math.min(rw, s.x)), wy = Math.max(0, Math.min(rh, s.y));
        const u = s.x !== sx ? (wx - lx) / (s.x - lx) : (wy - ly) / (s.y - ly), qx = lx + (s.x - lx) * u, qy = ly + (s.y - ly) * u;
        g.beginPath(); g.moveTo(ox + sx, oy + sy); g.lineTo(ox + qx, oy + qy); g.lineTo(ox + lx, oy + ly); g.stroke();
      }
    }
    g.strokeStyle = '#6b5340'; g.lineWidth = 3; g.strokeRect(ox - 1.5, oy - 1.5, rw + 3, rh + 3);
    g.fillStyle = '#e08a3c'; g.beginPath(); g.arc(ox + sx, oy + sy, 3.5, 0, 7); g.fill();
    g.fillStyle = '#f3e6d6';
    for (const e of [-1, 1]) { g.beginPath(); g.arc(ox + lx + e * (2 + 7 * width), oy + ly, 2.4, 0, 7); g.fill(); }
  }
  // The hit: its waveform, as it will sound.
  function drawHit(t) {
    const c = $('#g-hit'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const L = V.full.L, R = V.full.R, len = L.length, sr = V.full.sr;
    const span = Math.max(len, 0.25 * sr), cw = len / span * w;
    g.strokeStyle = 'rgba(147,124,102,.25)'; g.beginPath(); g.moveTo(0, hh / 2 + 0.5); g.lineTo(w, hh / 2 + 0.5); g.stroke();
    wave(g, R, 0, 2, cw, hh - 4, 'rgba(127,182,179,.55)');
    wave(g, L, 0, 2, cw, hh - 4, 'rgba(224,138,60,.85)');
    if (t >= 0 && t * sr < len) { g.fillStyle = '#fff0da'; g.fillRect(t * sr / span * w, 0, 1.5, hh); }
    $('#hit-facts').textContent = `${fmt('ms', len / sr * 1000)} · peak ${(20 * Math.log10(V.peak + 1e-9)).toFixed(1)} dBFS · velocity 1`;
  }

  // ---- the cabinet ----------------------------------------------------------------------
  const mini = new Array(16).fill(null);
  let miniT = 0, miniAll = false;
  function drawersDirty(all) { if (all) miniAll = true; clearTimeout(miniT); miniT = setTimeout(computeMinis, 150); }
  function computeMinis() {
    for (let d = 0; d < 16; d++) {
      if (!miniAll && d !== S.sel && mini[d]) continue;
      mini[d] = S.drawers[d].gen === 'Empty' ? null : host.render(d, 1, 2, 2).L;
      drawMini(d);
    }
    miniAll = false;
  }
  function drawMini(d) {
    const el = document.querySelector(`.drawer[data-d="${d}"] canvas`); if (!el) return;
    const { g, w, h: hh } = ctxFor(el);
    const s = mini[d]; if (!s) return;
    let m = 1e-6; for (const x of s) m = Math.max(m, Math.abs(x));
    wave(g, s.map(x => x / m), 0, 1, w, hh - 2, GEN_COLORS[S.drawers[d].gen] || '#e08a3c');
  }
  function buildCabinet() {
    const box = $('#drawers'); box.innerHTML = '';
    // drawer 1 at the bottom left, as on a Drum Rack and a pad controller
    for (let row = 3; row >= 0; row--) for (let col = 0; col < 4; col++) {
      const d = row * 4 + col, st = S.drawers[d];
      const el = h('div', { title: `Key ${KEYS[d].toUpperCase()} · note ${noteName(36 + d)}`, class: 'drawer' + (st.gen === 'Empty' ? ' empty' : '') + (d === S.sel ? ' sel' : ''), 'data-d': d, role: 'button', tabindex: 0,
        'aria-label': `Drawer ${d + 1}, ${st.gen === 'Empty' ? 'empty' : st.name}, key ${KEYS[d].toUpperCase()}` },
        h('div', { class: 'lbl' }, h('span', { text: String(d + 1) }), h('span', { text: noteName(36 + d) })),
        h('div', { class: 'card' }, st.gen === 'Empty' ? 'Empty' : st.name, h('small', { text: st.gen === 'Empty' ? 'pick a generator' : st.gen })),
        h('canvas'),
        h('div', { class: 'handle' }),
        h('div', { class: 'glow' }));
      el.style.setProperty('--gc', GEN_COLORS[st.gen] || GEN_COLORS.Empty);
      el.addEventListener('pointerdown', e => {
        // play it, harder nearer the top, and open it
        const r = el.getBoundingClientRect(), vel = Math.min(1, Math.max(0.3, 1 - (e.clientY - r.top) / r.height * 0.75));
        select(d);
        play(d, vel);
      });
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { select(d); play(d, 0.9); e.preventDefault(); } });
      box.append(el);
    }
    for (let d = 0; d < 16; d++) drawMini(d);
  }
  function select(d) {
    if (S.sel === d) return;
    S.sel = d;
    document.querySelectorAll('.drawer').forEach(el => el.classList.toggle('sel', Number(el.dataset.d) === d));
    buildEditor();
  }

  // ---- the editor ------------------------------------------------------------------------
  function refreshKnobs() { for (const k of knobs) if (k.el.isConnected) k.draw(); }
  function buildEditor() {
    knobs.length = 0;
    const ed = $('#editor'); ed.innerHTML = '';
    const d = S.sel, st = cur();
    const name = h('input', { class: 'ed-name', value: st.name, 'aria-label': 'Drawer name', maxlength: 24 });
    name.addEventListener('keydown', e => e.stopPropagation());
    name.addEventListener('change', () => change(() => { st.name = name.value.trim() || st.gen; buildCabinet(); }));
    const gen = h('select', { 'aria-label': 'Generator' }, T.gens.map(g => h('option', { value: g.name, disabled: !g.ready, text: g.name === 'Empty' ? 'Empty' : g.ready ? g.name : g.name + ' (coming)' })));
    gen.value = st.gen;
    gen.addEventListener('change', () => setGen(d, gen.value));
    ed.append(h('div', { class: 'ed-head' },
      h('span', { class: 'ed-num', text: `Drawer ${d + 1} · ${noteName(36 + d)}` }),
      st.gen === 'Empty' ? null : name, gen,
      st.gen === 'Empty' ? null : h('span', { class: 'play' },
        h('button', { class: 'btn', type: 'button', text: '▶ Play', title: 'Play at full velocity (or press ' + KEYS[d].toUpperCase() + ')', onclick: () => play(d, 1) }),
        h('button', { class: 'btn', type: 'button', text: 'Soft', title: 'Play at velocity 0.4', onclick: () => play(d, 0.4) }),
        h('button', { class: 'btn', type: 'button', text: 'Copy', title: 'Copy this drawer', onclick: copyDrawer }),
        h('button', { class: 'btn', type: 'button', text: 'Paste', title: 'Paste a copied drawer here', disabled: !clip, onclick: pasteDrawer }),
        h('button', { class: 'btn', type: 'button', text: 'Reset', title: 'Back to the generator’s starting point', onclick: () => setGen(d, st.gen, true) })),
      st.notes ? h('span', { class: 'ed-notes', text: st.notes }) : null));
    if (st.gen === 'Empty') {
      ed.append(h('div', { class: 'lane' }, h('h3', null, 'This drawer is empty'),
        h('p', { style: 'margin:0;color:var(--ink-soft)' }, 'Pick a generator for it. Kick and Impact are built; Tom, 808, Snare, Clap, Hat, Cymbal and Perc follow, one at a time.'),
        h('div', { class: 'play' }, T.gens.filter(g => g.name !== 'Empty').map(g => h('button', { class: 'btn', type: 'button', disabled: !g.ready, text: g.ready ? g.name : g.name + ' (coming)', onclick: () => setGen(d, g.name) })))));
      return;
    }
    // Signal row: exciter → resonator → EQ
    const flow = h('div', { class: 'flow' });
    flow.append(buildExciter(), arrow('a1'), buildResonator(), arrow('a2'), buildEq());
    ed.append(flow);
    // Effects → output
    const flow2 = h('div', { class: 'flow2' });
    flow2.append(buildFx(), arrow(), buildOut());
    ed.append(flow2);
    // The hit
    const hit = h('section', { class: 'lane hit' },
      h('h3', null, 'The hit', h('span', { class: 'tag', id: 'hit-facts' })),
      h('div', { class: 'graph', id: 'w-hit' }));
    ed.append(hit);
    canvasIn($('#w-hit')).id = 'g-hit';
    computeEditor();
  }
  function setGen(d, gen, reset) {
    change(() => {
      const st = initDrawer(gen);
      if (!reset && S.drawers[d].gen !== 'Empty' && gen !== 'Empty') st.name = S.drawers[d].name;
      S.drawers[d] = st;
      host.load(d, st);
      if (gen === 'Empty') host.clearSample(d);
    });
    buildCabinet(); buildEditor(); drawersDirty();
  }
  let clip = null;
  function copyDrawer() { clip = JSON.parse(JSON.stringify(cur())); status(`Copied ${clip.name}. Open another drawer and Paste.`); buildEditor(); }
  function pasteDrawer() {
    if (!clip) return;
    change(() => { S.drawers[S.sel] = JSON.parse(JSON.stringify(clip)); host.load(S.sel, S.drawers[S.sel]); });
    buildCabinet(); buildEditor(); drawersDirty();
    status(`Pasted ${clip.name} into drawer ${S.sel + 1}.`);
  }

  function buildExciter() {
    const v = cur().values;
    const lane = h('section', { class: 'lane exc-lane' }, h('h3', null, 'Exciter', h('span', { class: 'tag', text: 'the strike' })));
    // Click
    const clickWave = h('div', { class: 'graph', id: 'w-click', title: 'The click’s envelope: drag the points' }, h('span', { class: 'hint', text: 'drag the points' }));
    const beater = h('div', { class: 'graph', id: 'w-beater', title: 'The beater on the head, from the side. A wider pulse is a softer beater that stays on the head longer.' });
    const click = h('div', { class: 'sub fm-target' },
      h('h4', null, 'Click', seg('clk_wave', () => buildEditor())),
      h('div', { class: 'pic-row' }, beater, clickWave),
      h('div', { class: 'knobs grid6' }, pk('env_delay', 'Delay'), pk('env_attack', 'Attack'), pk('env_hold', 'Hold'), pk('env_decay', 'Decay'), pk('env_sustain', 'Sustain'), pk('env_release', 'Release')),
      h('div', { class: 'knobs grid4' }, pk('clk_freq', v.clk_wave === 0 ? 'Width' : 'Freq', { title: v.clk_wave === 0 ? 'The pulse lasts one period of this frequency: higher is shorter and brighter' : null }), pk('clk_pitch'), pk('clk_ptime'), pk('clk_level')));
    const c = canvasIn(clickWave); c.id = 'g-click'; clickGraphDrag(c);
    canvasIn(beater).id = 'g-beater';
    // FM, from the noise up into the click
    const fm = h('div', { class: 'fm-link' }, h('div', { class: 'wire' }), h('span', { class: 'fm-box', text: 'FM' }), h('span', { class: 'fm-note', text: 'the noise moves the click’s phase' }), pk('clk_fm', 'Amount', { color: '#9b8cf2', title: 'The noise modulates the click’s phase' }));
    // Noise
    const t = v.nz_type, smp = host.samples[S.sel];
    const noiseWave = h('div', { class: 'graph drop-target', id: 'w-noise', style: 'height:64px', title: 'The noise as grain: its colour is its texture' });
    const sampleRow = t === 5 ? h('div', { class: 'sample-row' },
      h('button', { type: 'button', text: 'Load…', onclick: () => fileIn.click() }),
      h('span', { class: 'name', text: smp ? smp.name : (cur().sampleName ? cur().sampleName + ' (load it again)' : 'Drop an audio file here') }),
      smp ? h('button', { type: 'button', text: 'Clear', onclick: () => { host.clearSample(S.sel); cur().sampleName = ''; buildEditor(); } }) : null) : null;
    const noise = h('div', { class: 'sub drop-target' },
      h('h4', null, 'Noise', seg('nz_type', () => buildEditor(), '#9b8cf2')),
      sampleRow, noiseWave,
      h('div', { class: 'knobs grid6' }, pk('nz_level', 'Level', { color: '#9b8cf2' }), pk('nz_attack', 'Attack', { color: '#9b8cf2' }), pk('nz_decay', 'Decay', { color: '#9b8cf2' }), pk('nz_tone', 'Tone', { color: '#9b8cf2' }), pk('nz_hp', 'Low cut', { color: '#9b8cf2' }),
        t === 3 || t === 4 ? pk('nz_rate', 'Rate', { color: '#9b8cf2' }) : t === 5 ? pk('nz_start', 'Start', { color: '#9b8cf2' }) : null));
    canvasIn(noiseWave).id = 'g-noise';
    const fileIn = h('input', { type: 'file', accept: 'audio/*', hidden: true });
    fileIn.addEventListener('change', () => { if (fileIn.files[0]) loadSampleFile(fileIn.files[0]); });
    noise.append(fileIn);
    dropAudio(noise);
    lane.append(click, fm, noise);
    return lane;
  }
  function dropAudio(el) {
    el.addEventListener('dragover', e => { e.preventDefault(); el.classList.add('dragging'); });
    el.addEventListener('dragleave', () => el.classList.remove('dragging'));
    el.addEventListener('drop', e => {
      e.preventDefault(); el.classList.remove('dragging');
      const f = e.dataTransfer.files[0]; if (f) loadSampleFile(f);
    });
  }
  async function loadSampleFile(file) {
    try {
      status(`Loading ${file.name}…`, true);
      const { data, sr } = await host.decodeAudio(file);
      const name = file.name.replace(/\.[^.]+$/, '');
      host.loadSample(S.sel, data, sr, name);
      change(() => { cur().sampleName = name; setParam(S.sel, 'nz_type', 5, true); });
      buildEditor();
      status(`${name} is the noise source of drawer ${S.sel + 1}. Turn up FM to modulate the click with it.`);
    } catch (e) { status('That file could not be read as audio.'); }
  }

  function buildResonator() {
    const v = cur().values, mode = v.res_mode;
    const lane = h('section', { class: 'lane res-lane' }, h('h3', null, 'Resonator', seg('res_mode', () => buildEditor())));
    if (mode === 0) {
      const head = h('div', { class: 'graph head', id: 'w-head', title: 'The head from above. Drag the white point to strike nearer the edge.' });
      const modes = h('div', { class: 'graph head', id: 'w-modes', title: 'Each mode on its own: lit as strongly as the strike excites it, ringing for its own decay.' });
      lane.append(h('div', { class: 'res-row' }, head, modes));
      const c = canvasIn(head); c.id = 'g-head'; headDrag(c);
      canvasIn(modes).id = 'g-modes';
      lane.append(h('div', { class: 'knobs grid5' }, pk('res_pitch'), pk('res_decay'), pk('res_damp'), pk('res_modes'), pk('res_strike'),
        pk('res_tension', null, { title: 'The head stretches when struck hard: pitch rises with its amplitude' }), pk('res_sweep'), pk('res_stime'), pk('res_dry'), pk('res_level')));
    } else {
      lane.append(h('p', { style: 'margin:2px 0;color:var(--ink-soft)' }, 'No resonator: the click and the noise go straight to the EQ. Useful for synth kicks built from a falling sine.'));
    }
    return lane;
  }
  function buildEq() {
    const lane = h('section', { class: 'lane eq-lane' }, h('h3', null, 'EQ'));
    const g = h('div', { class: 'graph tall', id: 'w-eq', title: 'Drag the bands; scroll for the mid band’s Q. The discs are the head’s modes, lit by what the EQ does to them.' }, h('span', { class: 'hint', text: 'drag · scroll: mid Q' }));
    lane.append(g);
    const c = canvasIn(g); c.id = 'g-eq'; eqDrag(c);
    lane.append(h('div', { class: 'knobs grid3' }, pk('eq_hp', 'Low cut'), pk('eq_ls_gain', 'Low'), pk('eq_ls_freq', 'Low freq'), pk('eq_pk_gain', 'Mid'), pk('eq_pk_freq', 'Mid freq'), pk('eq_pk_q', 'Mid Q'), pk('eq_hs_gain', 'High'), pk('eq_hs_freq', 'High freq'), pk('eq_lp', 'High cut')));
    return lane;
  }
  function buildFx() {
    const lane = h('section', { class: 'lane fx-lane' }, h('h3', null, 'Effects', h('span', { class: 'tag', text: 'in order, left to right' })));
    const row = h('div', { class: 'fx-row' });
    for (let s = 0; s < 4; s++) {
      const v = cur().values, kind = v[`fx${s + 1}_kind`];
      const sel = h('select', { 'aria-label': `Effect ${s + 1}` }, T.fx.map((f, i) => h('option', { value: i, text: i === 0 ? '—' : f.name })));
      sel.value = String(kind);
      sel.addEventListener('change', () => {
        change(() => {
          const vals = cur().values;
          setFxKind(T, vals, s, Number(sel.value));
          for (const k of ['kind', 'a', 'b', 'c', 'd', 'e', 'f']) host.set(S.sel, `fx${s + 1}_${k}`, vals[`fx${s + 1}_${k}`]);
        });
        buildEditor(); drawersDirty();
      });
      const move = dir => () => {
        const o = s + dir; if (o < 0 || o > 3) return;
        change(() => {
          const vals = cur().values;
          for (const k of ['kind', 'a', 'b', 'c', 'd', 'e', 'f']) {
            const a = `fx${s + 1}_${k}`, b = `fx${o + 1}_${k}`, t = vals[a];
            vals[a] = vals[b]; vals[b] = t;
            host.set(S.sel, a, vals[a]); host.set(S.sel, b, vals[b]);
          }
        });
        buildEditor(); drawersDirty();
      };
      const box = h('div', { class: 'fx' + (kind === 0 ? ' off' : '') },
        h('div', { class: 'fx-head' }, h('span', { class: 'n', text: String(s + 1) }), sel,
          h('button', { type: 'button', title: 'Move earlier', 'aria-label': 'Move earlier', disabled: s === 0, onclick: move(-1), text: '‹' }),
          h('button', { type: 'button', title: 'Move later', 'aria-label': 'Move later', disabled: s === 3, onclick: move(1), text: '›' })));
      if (kind === 0) box.append(h('div', { class: 'fx-empty', text: 'Empty slot: pick an effect.' }));
      else {
        const g = h('div', { class: 'graph' });
        box.append(g);
        canvasIn(g).id = 'g-fx' + s;
        const ks = h('div', { class: 'knobs grid3' });
        T.fx[kind].knobs.forEach((k, j) => ks.append(fk(s, j)));
        box.append(ks);
      }
      row.append(box);
    }
    lane.append(row);
    return lane;
  }
  function buildOut() {
    const lane = h('section', { class: 'lane out-lane' }, h('h3', null, 'Output'));
    lane.append(h('div', { class: 'knobs' }, pk('level'), pk('pan'), pk('tune'),
      pk('variation', null, { title: 'Each hit differs a little: pitch, level, timbre, strike point. At 0 every hit is the same.' }),
      pk('vel_amp'), pk('vel_tone', null, { title: 'Harder hits are brighter and sweep further' }), pk('poly')));
    lane.append(h('div', { class: 'knobs', style: 'gap:6px 10px' },
      pick('choke', 'Choke', () => drawersDirty()),
      pick('out', 'Output', () => status('Outputs 1–16 are the plugin’s separate outputs; in the browser everything plays on Main.'))));
    return lane;
  }

  // ---- animation ------------------------------------------------------------------------
  let raf = 0;
  function animate() { if (!raf) raf = requestAnimationFrame(frame); }
  function frame(now) {
    raf = 0;
    let busy = false;
    let master = 0;
    document.querySelectorAll('.drawer').forEach(el => {
      const d = Number(el.dataset.d), t = (now - hitAt[d]) / 1000;
      const glow = Math.max(t >= 0 && t < 0.6 ? Math.exp(-t * 6) : 0, Math.min(1, peaks[d] * 1.6));
      el.querySelector('.glow').style.opacity = glow > 0.01 ? glow.toFixed(3) : '0';
      if (glow > 0.01) busy = true;
      master = Math.max(master, peaks[d]);
    });
    $('#meter i').style.width = Math.min(100, Math.max(0, (20 * Math.log10(master + 1e-6) + 48) / 48 * 100)).toFixed(1) + '%';
    const ts = (now - hitAt[S.sel]) / 1000;
    if (ts >= 0 && ts < 4.5) { busy = true; drawEditor(now); }
    if (master > 0.0005) busy = true;
    if (busy) animate();
  }

  // ---- the page --------------------------------------------------------------------------
  function buildPage(root) {
    root.innerHTML = '';
    const kitSel = h('select', { id: 'kit', 'aria-label': 'Kit' },
      SD_KITS.map((k, i) => h('option', { value: 'f' + i, text: k.name })),
      h('option', { value: 'init', text: 'Empty kit' }));
    kitSel.addEventListener('change', () => {
      change(() => {
        if (kitSel.value === 'init') loadKit({ name: 'Empty kit', drawers: [] });
        else loadKit(SD_KITS[Number(kitSel.value.slice(1))]);
      });
      S.sel = 0; buildCabinet(); buildEditor(); drawersDirty(true);
      status(`Loaded ${S.kitName}.`);
    });
    const about = h('section', { class: 'about', id: 'about', hidden: true },
      h('h3', null, 'How a drawer makes its sound'),
      h('p', null, 'Each drawer is a small physical model. The ', h('b', null, 'exciter'), ' is the strike: a click (a pulse, or an oscillator with its own envelope and pitch drop) and a noise source, which can also frequency-modulate the click. The ', h('b', null, 'resonator'), ' is what rings: a membrane, whose modes follow a real drum head’s and are excited according to where you strike it. Then the ', h('b', null, 'EQ'), ' and four ', h('b', null, 'effects'), '.'),
      h('p', null, 'Velocity strikes harder rather than just louder: brighter, with more pitch drop, and with Tension the head stretches and rises in pitch. Variation makes each hit slightly different, as a player would.'),
      h('p', null, 'Play with the mouse (higher on a drawer is harder), the keys ', h('kbd', null, 'Z X C V'), ' ', h('kbd', null, 'A S D F'), ' ', h('kbd', null, 'Q W E R'), ' ', h('kbd', null, '1 2 3 4'), ' (drawer 1 is bottom left, as on a Drum Rack), or a MIDI controller (notes C1 to D#2). Double-click a knob to type a value; Alt-click returns it to its default. ', h('kbd', null, 'Ctrl/⌘ Z'), ' undoes.'),
      h('p', null, 'Every stage is drawn as the thing it models, moving on each hit (slowed down about fourfold so you can follow it): the beater coming down on the head, the noise as grain, the head from above and each of its modes on its own, the modes sitting on the EQ curve, and the effects as a ribbon squashed between rails, a press on a spring, a speaker cone and a room with its reflections.'),
      h('p', null, 'This is the first prototype: Kick and Impact. Tom, 808, Snare, Clap, Hat, Cymbal and Perc come next, then the VST3 and Audio Unit plugin, with its 16 separate outputs.'));
    const top = h('header', { class: 'top' },
      h('h1', { class: 'logo' }, 'Spice ', h('b', null, 'Drawer')),
      kitSel,
      h('button', { class: 'btn', id: 'undo', type: 'button', text: 'Undo', disabled: true, onclick: () => stepUndo(-1) }),
      h('button', { class: 'btn', id: 'redo', type: 'button', text: 'Redo', disabled: true, onclick: () => stepUndo(1) }),
      h('span', { class: 'status', id: 'status', role: 'status' }),
      h('div', { class: 'meter', id: 'meter', title: 'Output level' }, h('i')),
      h('button', { class: 'btn', type: 'button', text: 'ⓘ', title: 'How it works', 'aria-expanded': 'false', onclick: e => { about.hidden = !about.hidden; e.currentTarget.setAttribute('aria-expanded', String(!about.hidden)); } }));
    const midiBtn = h('button', { class: 'btn', type: 'button', text: 'Connect MIDI' });
    midiBtn.addEventListener('click', async () => {
      try {
        const names = await host.connectMidi((d, vel) => { if (d >= 0 && d < 16) noteHit(d); });
        midiBtn.classList.add('on'); midiBtn.textContent = 'MIDI on';
        status(names.length ? 'MIDI: ' + names.join(', ') : 'MIDI is on; no device is connected yet.');
      } catch (e) { status('MIDI is not available here: ' + e.message); }
    });
    const cab = h('aside', { class: 'cabinet', 'aria-label': 'The drawers' },
      h('div', { class: 'cab-head' }, h('h2', { id: 'kit-name', text: 'Drawers' }), h('span', { text: 'C1–D#2' })),
      h('div', { class: 'drawers', id: 'drawers' }),
      h('div', { class: 'cab-foot' },
        h('span', null, 'Keys ', h('kbd', null, 'Z'), '–', h('kbd', null, '4')),
        midiBtn,
        h('button', { class: 'btn', type: 'button', text: 'Stop', title: 'Silence everything', onclick: () => host.stop() })));
    root.append(h('div', { class: 'app' }, top, about, h('div', { class: 'bench' }, cab, h('main', { class: 'editor', id: 'editor' }))));
  }

  function keyboard() {
    const held = new Set();
    window.addEventListener('keydown', e => {
      if (e.target.closest && e.target.closest('input, select, textarea')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { stepUndo(e.shiftKey ? 1 : -1); e.preventDefault(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') { stepUndo(1); e.preventDefault(); return; }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const d = KEYS.indexOf(e.key.toLowerCase());
      if (d < 0 || held.has(d)) return;
      held.add(d);
      play(d, e.shiftKey ? 0.45 : 0.9);
      e.preventDefault();
    });
    window.addEventListener('keyup', e => { const d = KEYS.indexOf(e.key.toLowerCase()); if (d >= 0) held.delete(d); });
  }

  async function start() {
    const root = document.getElementById('spice-drawer');
    try {
      host = await BrowserHost.create();
    } catch (e) {
      root.innerHTML = '<p class="loading">Spice Drawer could not load its engine: ' + String(e.message).replace(/[<&>]/g, '') + '</p>';
      return;
    }
    T = host.table;
    buildPage(root);
    const saved = loadSaved();
    if (saved && saved.drawers && saved.drawers.length === 16) {
      S.kitName = saved.kitName;
      S.drawers = saved.drawers.map(st => { const full = expandDrawer(T, { gen: st.gen }); Object.assign(full.values, st.values || {}); full.name = st.name; full.notes = st.notes || ''; full.sampleName = st.sampleName || ''; return full; });
      S.drawers.forEach((st, d) => host.load(d, st));
      $('#kit').value = SD_KITS.findIndex(k => k.name === S.kitName) >= 0 ? 'f' + SD_KITS.findIndex(k => k.name === S.kitName) : 'init';
    } else loadKit(SD_KITS[0]);
    host.onMeter(m => { peaks.set(m.peaks); gr = m.gr; animate(); });
    keyboard();
    buildCabinet();
    buildEditor();
    drawersDirty(true);
    updateUndo();
    status('Click a drawer or press Z X C V to play. Audio starts with your first click.');
    window.addEventListener('resize', () => { drawEditor(); for (let d = 0; d < 16; d++) drawMini(d); });
    window.spiceDrawer = { S, host, play, select };   // for the tests
  }
  start();
})();
