// Spice Drawer's window: the cabinet of sixteen drawers, and the open drawer's signal flow
// (exciter, resonator, EQ, effects), each stage drawn from the engine itself. It talks to the
// plugin through `host` (host-browser.js stands in for it in a browser).
/* global BrowserHost, SD_KITS, expandDrawer, setFxKind, norm, denorm */
(function () {
  'use strict';

  const GEN_COLORS = { Empty: '#937c66', Kick: '#FF8A3D', Tom: '#E8A87C', 808: '#FCC419', Snare: '#F06595', Clap: '#CC5DE8', Hat: '#3BC9DB', Cymbal: '#74C0FC', Perc: '#51CF66' };
  const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const noteName = n => NOTE_NAMES[n % 12] + (Math.floor(n / 12) - 2);
  // Keys of the computer keyboard, drawer 1 to 16: the bottom row first, as the cabinet is laid out.
  const KEYS = ['z', 'x', 'c', 'v', 'a', 's', 'd', 'f', 'q', 'w', 'e', 'r', '1', '2', '3', '4'];
  const SAVE_KEY = 'spicedrawer.kit.v1';
  const FX_LETTERS = 'abcdef';
  const dpr = () => Math.min(2, window.devicePixelRatio || 1);
  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  let host, T;
  const S = { kitName: '', drawers: [], sel: 0, selPeak: 0 };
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
  function initDrawer(gen) { return expandDrawer(T, { gen, name: gen === 'Empty' ? '' : gen }); }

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
  // Magnitude spectrum of a signal, in dB, on n log-spaced points.
  function spectrum(sig, sr, n) {
    const N = 8192, re = new Float32Array(N), im = new Float32Array(N);
    const len = Math.min(sig.length, N);
    for (let i = 0; i < len; i++) re[i] = sig[i] * (len > N / 2 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (len - 1)) : 1);
    for (let i = 1, j = 0; i < N; i++) { let b = N >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = -2 * Math.PI / size;
      for (let i = 0; i < N; i += size) for (let k = 0; k < half; k++) {
        const c = Math.cos(step * k), s = Math.sin(step * k), a = i + k, b = a + half;
        const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const f0 = FMIN * Math.pow(FMAX / FMIN, i / n), f1 = FMIN * Math.pow(FMAX / FMIN, (i + 1) / n);
      let b0 = Math.floor(f0 / sr * N), b1 = Math.max(b0 + 1, Math.ceil(f1 / sr * N));
      let m = 0;
      for (let b = b0; b < Math.min(b1, N / 2); b++) m = Math.max(m, Math.hypot(re[b], im[b]));
      out[i] = 20 * Math.log10(m + 1e-9);
    }
    return out;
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

  // ---- drawing the open drawer -----------------------------------------------------------
  const V = {};   // the selected drawer's renders, recomputed when its settings change
  let edT = 0;
  function editorDirty() { clearTimeout(edT); edT = setTimeout(computeEditor, 40); }
  function computeEditor() {
    const d = S.sel, st = cur();
    if (st.gen === 'Empty') return;
    const v = st.values;
    V.full = host.render(d, 1, 2, 6);
    V.exc = host.render(d, 1, 0, 2);
    V.res = host.render(d, 1, 1, 6);
    // the click and the noise on their own (the drawing copy only)
    host.draw.set(d, 'nz_level', 0); V.click = host.draw.render(d, 1, 0, 2); host.draw.set(d, 'nz_level', v.nz_level);
    host.draw.set(d, 'clk_level', 0); host.draw.set(d, 'nz_level', Math.max(v.nz_level, 0.5));
    V.noise = host.draw.render(d, 1, 0, 2);
    host.draw.set(d, 'clk_level', v.clk_level); host.draw.set(d, 'nz_level', v.nz_level);
    V.env = host.envelope(d, 0, 400);
    V.nenv = host.envelope(d, 1, 400);
    V.modes = host.modes(d);
    V.excSpec = spectrum(V.exc.L, V.exc.sr, 220);
    V.resSpec = spectrum(V.res.L, V.res.sr, 220);
    const freqs = new Float32Array(220); for (let i = 0; i < 220; i++) freqs[i] = FMIN * Math.pow(FMAX / FMIN, i / 219);
    V.eq = host.eq(d, freqs);
    let pkv = 0; for (const x of V.full.L) pkv = Math.max(pkv, Math.abs(x)); for (const x of V.full.R) pkv = Math.max(pkv, Math.abs(x));
    V.peak = pkv;
    drawEditor();
  }
  function drawEditor(now) {
    if (cur().gen === 'Empty' || !V.full) return;
    now = now || performance.now();
    const t = (now - hitAt[S.sel]) / 1000;
    drawClick(t); drawNoise(t); drawResonator(t); drawHead(t); drawEq(); drawFx(); drawHit(t);
  }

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
    const total = env.dragging ? env.T : Math.max(times[4] * 1.08, (V.click.L.length / V.click.sr) * 1000, 8);
    if (!env.dragging) env.T = total;
    const X = ms => ms / env.T * w;
    const top = 8, base = hh - 14;
    // the click's waveform behind
    const n = Math.min(V.click.L.length, Math.ceil(env.T / 1000 * V.click.sr));
    let m = 1e-6; for (let i = 0; i < n; i++) m = Math.max(m, Math.abs(V.click.L[i]));
    const sig = V.click.L.subarray(0, n).map(x => x / m);
    wave(g, sig, 0, top, X(n / V.click.sr * 1000), base - top, 'rgba(224,138,60,.45)');
    // the envelope, as in a DAHDSR display
    const e = V.env.v, len = V.env.ms;
    g.beginPath(); g.moveTo(0, base);
    for (let i = 0; i < e.length; i++) g.lineTo(X(i / (e.length - 1) * len), base - e[i] * (base - top));
    g.lineTo(X(len), base); g.closePath();
    g.fillStyle = 'rgba(127,182,179,.22)'; g.fill();
    g.beginPath();
    for (let i = 0; i < e.length; i++) { const x = X(i / (e.length - 1) * len), y = base - e[i] * (base - top); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.strokeStyle = '#7fb6b3'; g.lineWidth = 1.6; g.stroke();
    // handles: delay, attack, hold, decay (and sustain), release
    const v = cur().values;
    const hy = [base, top, top, base - v.env_sustain * (base - top), base];
    g.fillStyle = '#f3e6d6'; g.strokeStyle = '#7fb6b3';
    times.forEach((ms, i) => { g.beginPath(); g.arc(X(ms), hy[i], 3.5, 0, 7); g.fill(); g.stroke(); });
    // time axis
    g.fillStyle = 'rgba(147,124,102,.8)'; g.font = '9px ui-monospace, Menlo, monospace';
    g.fillText(fmt('ms', env.T), w - 44, hh - 3); g.fillText('0', 2, hh - 3);
    // playhead
    if (t >= 0 && t * 1000 < env.T) { g.fillStyle = 'rgba(243,230,214,.8)'; g.fillRect(X(t * 1000), 0, 1, hh); }
  }
  function clickGraphDrag(c) {
    const ids = ['env_delay', 'env_attack', 'env_hold', 'env_decay', 'env_release'];
    let i = -1, x0 = 0, v0 = 0, s0 = 0, y0 = 0;
    c.addEventListener('pointerdown', e => {
      const r = c.getBoundingClientRect(), x = e.clientX - r.left;
      const times = envTimes(), y = e.clientY - r.top, top = 8, base = r.height - 14;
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
      const dms = (e.clientX - x0) / r.width * env.T;
      setParam(S.sel, ids[i], Math.min(p.max, Math.max(p.min, v0 + dms)));
      if (i === 3) setParam(S.sel, 'env_sustain', Math.min(1, Math.max(0, s0 - (e.clientY - y0) / (r.height - 22))));
      refreshKnobs();
    });
    const up = () => { if (i >= 0) { env.dragging = false; i = -1; endChange(); editorDirty(); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
  }
  function drawNoise() {
    const c = $('#g-noise'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const s = V.noise.L, len = Math.min(s.length, Math.ceil(0.25 * V.noise.sr));
    let m = 1e-6; for (let i = 0; i < len; i++) m = Math.max(m, Math.abs(s[i]));
    const span = Math.max(len, Math.ceil(V.nenv.ms / 1000 * V.noise.sr * 1.05));
    wave(g, s.subarray(0, len).map(x => x / m * 0.9), 0, 4, len / span * w, hh - 8, '#9b8cf2');
    const e = V.nenv.v;
    g.beginPath();
    for (let i = 0; i < e.length; i++) { const x = (i / (e.length - 1)) * (V.nenv.ms / 1000 * V.noise.sr) / span * w, y = hh / 2 - e[i] * (hh / 2 - 4) * 0.9; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.strokeStyle = 'rgba(243,230,214,.55)'; g.lineWidth = 1; g.stroke();
    if (cur().values.nz_level < 0.001) { g.fillStyle = 'rgba(147,124,102,.9)'; g.font = '10px Figtree, sans-serif'; g.fillText(cur().values.clk_fm > 0 ? 'level 0: FM only' : 'level 0', 6, 12); }
  }

  // The resonator: every mode as a resonance (height its strength, width its decay), with the
  // spectrum of what the exciter feeds it behind. On a hit, each mode glows as it rings.
  function modeDb(m) { return 20 * Math.log10(m.amp + 1e-6) + cur().values.res_level; }
  function drawResonator(t) {
    const c = $('#g-res'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    freqGrid(g, w, hh);
    const v = cur().values;
    const top = 6, bot = hh - 14, DBT = 24, DBB = -48;
    const Y = db => top + (DBT - Math.max(DBB, Math.min(DBT, db))) / (DBT - DBB) * (bot - top);
    // exciter spectrum
    const sp = V.excSpec; let mx = -200; for (const x of sp) mx = Math.max(mx, x);
    g.beginPath(); g.moveTo(0, bot);
    for (let i = 0; i < sp.length; i++) g.lineTo(i / (sp.length - 1) * w, Y(sp[i] - mx + 6));
    g.lineTo(w, bot); g.closePath(); g.fillStyle = 'rgba(155,140,242,.13)'; g.fill();
    if (v.res_mode === 2) {
      g.fillStyle = 'rgba(194,171,148,.85)'; g.font = '12px Figtree, sans-serif';
      g.fillText('Off: the exciter is the sound (its spectrum is shown).', 10, 22);
      return;
    }
    // the modes' sum
    const N = 240, sum = new Float32Array(N);
    const modes = V.modes;
    for (const m of modes) {
      const q = Math.PI * m.freq * m.t60 / 6.9, a = Math.pow(10, modeDb(m) / 20);
      for (let i = 0; i < N; i++) { const f = x2f(i / (N - 1) * w, w), r = f / m.freq - m.freq / f; sum[i] += a / Math.sqrt(1 + q * q * r * r); }
    }
    g.beginPath(); g.moveTo(0, bot);
    for (let i = 0; i < N; i++) g.lineTo(i / (N - 1) * w, Y(20 * Math.log10(sum[i] + 1e-9)));
    g.lineTo(w, bot); g.closePath(); g.fillStyle = 'rgba(127,182,179,.16)'; g.fill();
    g.beginPath();
    for (let i = 0; i < N; i++) { const x = i / (N - 1) * w, y = Y(20 * Math.log10(sum[i] + 1e-9)); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.strokeStyle = '#7fb6b3'; g.lineWidth = 1.6; g.stroke();
    // each mode: a stem that glows while it rings, and a handle
    const peaksMode = v.res_mode === 1;
    let idx = 0;
    const live = [];
    for (let k = 0; k < 6; k++) if (v[`pk${k + 1}_gain`] > -35.9) live.push(k);
    modes.forEach((m, i) => {
      const x = fx2x(m.freq, w), y = Y(modeDb(m));
      const glow = t >= 0 ? Math.exp(-6.9 * t / Math.max(0.01, m.t60)) : 0;
      if (glow > 0.01) { g.fillStyle = `rgba(224,138,60,${(0.85 * glow).toFixed(3)})`; g.fillRect(x - 1.5, y, 3, bot - y); }
      g.beginPath(); g.arc(x, y, peaksMode ? 6.5 : 3.5, 0, 7);
      const k = peaksMode ? live[idx++] : -1;
      g.fillStyle = peaksMode && k === S.selPeak ? '#e08a3c' : glow > 0.05 ? '#ffd2a6' : '#c27b3c';
      g.fill();
      if (peaksMode) { g.fillStyle = '#1a0f07'; g.font = 'bold 9px Figtree, sans-serif'; g.fillText(String(k + 1), x - 2.6, y + 3.2); }
    });
    if (peaksMode) {   // switched-off peaks, faint, at the bottom, to drag back in
      for (let k = 0; k < 6; k++) if (!live.includes(k)) {
        const x = fx2x(v[`pk${k + 1}_freq`], w);
        g.strokeStyle = 'rgba(147,124,102,.7)'; g.beginPath(); g.arc(x, bot - 6, 5.5, 0, 7); g.stroke();
        g.fillStyle = 'rgba(147,124,102,.9)'; g.font = '9px Figtree, sans-serif'; g.fillText(String(k + 1), x - 2.6, bot - 3);
      }
    }
  }
  function resGraphDrag(c) {
    let k = -1, x0 = 0, y0 = 0, f0 = 0, g0 = 0;
    c.addEventListener('pointerdown', e => {
      const v = cur().values, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const top = 6, bot = r.height - 14, Y = db => top + (24 - Math.max(-48, Math.min(24, db))) / 72 * (bot - top);
      if (v.res_mode === 0) {   // membrane: drag the fundamental to retune it
        const m = V.modes[0]; if (!m) return;
        if (Math.abs(fx2x(m.freq, r.width) - x) > 16) return;
        k = 99; x0 = e.clientX; f0 = v.res_pitch;
      } else if (v.res_mode === 1) {
        let best = 1e9;
        for (let i = 0; i < 6; i++) {
          const on = v[`pk${i + 1}_gain`] > -35.9;
          const px = fx2x(v[`pk${i + 1}_freq`], r.width), py = on ? Y(v[`pk${i + 1}_gain`] + v.res_level) : bot - 6;
          const d = Math.hypot(px - x, py - y);
          if (d < best) { best = d; k = i; }
        }
        if (best > 16) { k = -1; return; }
        S.selPeak = k; x0 = e.clientX; y0 = e.clientY; f0 = v[`pk${k + 1}_freq`];
        g0 = v[`pk${k + 1}_gain`] > -35.9 ? v[`pk${k + 1}_gain`] : -20;
        buildResonatorKnobs();
      } else return;
      c.setPointerCapture(e.pointerId); beginChange(); e.preventDefault();
    });
    c.addEventListener('pointermove', e => {
      if (k < 0) return;
      const r = c.getBoundingClientRect();
      const f = Math.min(16000, Math.max(20, f0 * Math.pow(FMAX / FMIN, (e.clientX - x0) / r.width)));
      if (k === 99) setParam(S.sel, 'res_pitch', Math.min(1000, f));
      else {
        setParam(S.sel, `pk${k + 1}_freq`, f);
        setParam(S.sel, `pk${k + 1}_gain`, Math.min(24, Math.max(-35, g0 - (e.clientY - y0) / (r.height - 20) * 72)));
      }
      refreshKnobs();
    });
    const up = () => { if (k >= 0) { k = -1; endChange(); } };
    c.addEventListener('pointerup', up); c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', e => {   // a peak's decay
      const v = cur().values; if (v.res_mode !== 1) return;
      e.preventDefault();
      const id = `pk${S.selPeak + 1}_decay`, p = P(id);
      change(() => setParam(S.sel, id, Math.min(p.max, Math.max(p.min, v[id] * (e.deltaY < 0 ? 1.12 : 1 / 1.12)))));
      refreshKnobs();
    }, { passive: false });
    c.addEventListener('dblclick', e => {   // a peak on or off
      const v = cur().values; if (v.res_mode !== 1) return;
      const id = `pk${S.selPeak + 1}_gain`;
      change(() => setParam(S.sel, id, v[id] > -35.9 ? -36 : 0));
      refreshKnobs();
    });
  }

  // The drum head from above: the modes' shapes, ringing after a hit (slowed down to be seen).
  function drawHead(t) {
    const c = $('#g-head'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const v = cur().values;
    if (!headBasis) buildHeadBasis();
    const size = Math.min(w, hh), ox = (w - size) / 2, oy = (hh - size) / 2;
    const img = g.createImageData(HEAD, HEAD), px = img.data;
    const count = Math.min(V.modes.length, 12);
    const ringing = t >= 0 && t < 4;
    // The field at the strike sets the scale; after a hit each mode rings, slowed down about
    // fourfold so it can be seen, and settles back to a faint picture of the modes.
    const field = new Float32Array(HEAD * HEAD), still = new Float32Array(HEAD * HEAD);
    for (let k = 0; k < count; k++) {
      const m = V.modes[k], ratio = MEMBRANE[k][1] / MEMBRANE[0][1], b = headBasis[k];
      const ring = ringing ? Math.exp(-6.9 * t / Math.max(0.05, m.t60 * 4)) * Math.cos(2 * Math.PI * 1.4 * ratio * t) : 0;
      for (let i = 0; i < field.length; i++) { still[i] += m.amp * b[i]; field[i] += m.amp * b[i] * ring; }
    }
    // full contrast in every frame; how strongly it still rings sets the brightness
    const energy = ringing && V.modes[0] ? Math.exp(-6.9 * t / Math.max(0.05, V.modes[0].t60 * 4)) : 0;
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
    // the rim and the strike point (drag it)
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

  // EQ: the curve over the resonator's spectrum, with a handle per band.
  const EQ_BANDS = [
    { f: 'eq_hp', label: 'HP' }, { f: 'eq_ls_freq', g: 'eq_ls_gain', label: 'L' }, { f: 'eq_pk_freq', g: 'eq_pk_gain', q: 'eq_pk_q', label: 'M' },
    { f: 'eq_hs_freq', g: 'eq_hs_gain', label: 'H' }, { f: 'eq_lp', label: 'LP' },
  ];
  function eqY(db, top, bot) { return top + (24 - Math.max(-24, Math.min(24, db))) / 48 * (bot - top); }
  function drawEq() {
    const c = $('#g-eq'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    freqGrid(g, w, hh);
    const top = 6, bot = hh - 14, v = cur().values;
    g.strokeStyle = 'rgba(147,124,102,.35)'; g.beginPath(); g.moveTo(0, eqY(0, top, bot) + 0.5); g.lineTo(w, eqY(0, top, bot) + 0.5); g.stroke();
    const sp = V.resSpec; let mx = -200; for (const x of sp) mx = Math.max(mx, x);
    g.beginPath(); g.moveTo(0, bot);
    for (let i = 0; i < sp.length; i++) g.lineTo(i / (sp.length - 1) * w, top + (6 - Math.max(-60, sp[i] - mx)) / 66 * (bot - top));
    g.lineTo(w, bot); g.closePath(); g.fillStyle = 'rgba(127,182,179,.12)'; g.fill();
    g.beginPath();
    for (let i = 0; i < V.eq.length; i++) { const x = i / (V.eq.length - 1) * w, y = eqY(V.eq[i], top, bot); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.strokeStyle = '#e08a3c'; g.lineWidth = 1.8; g.stroke();
    for (const b of EQ_BANDS) {
      const x = fx2x(v[b.f], w), y = b.g ? eqY(v[b.g], top, bot) : eqY(0, top, bot);
      const off = (b.f === 'eq_hp' && v.eq_hp <= 20.5) || (b.f === 'eq_lp' && v.eq_lp >= 19900);
      g.fillStyle = off ? 'rgba(147,124,102,.6)' : '#f3e6d6'; g.strokeStyle = '#e08a3c'; g.lineWidth = 1.5;
      g.beginPath(); g.arc(Math.min(w - 7, Math.max(7, x)), y, 7, 0, 7); g.fill(); if (!off) g.stroke();
      g.fillStyle = '#1a0f07'; g.font = 'bold 8px Figtree, sans-serif'; g.textAlign = 'center';
      g.fillText(b.label, Math.min(w - 7, Math.max(7, x)), y + 3); g.textAlign = 'left';
    }
  }
  function eqDrag(c) {
    let b = null, x0 = 0, y0 = 0, f0 = 0, g0 = 0;
    c.addEventListener('pointerdown', e => {
      const v = cur().values, r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      const top = 6, bot = r.height - 14;
      let best = 1e9;
      for (const band of EQ_BANDS) {
        const px = Math.min(r.width - 7, Math.max(7, fx2x(v[band.f], r.width))), py = band.g ? eqY(v[band.g], top, bot) : eqY(0, top, bot);
        const d = Math.hypot(px - x, py - y); if (d < best) { best = d; b = band; }
      }
      if (best > 16) { b = null; return; }
      x0 = e.clientX; y0 = e.clientY; f0 = v[b.f]; g0 = b.g ? v[b.g] : 0;
      c.setPointerCapture(e.pointerId); beginChange(); e.preventDefault();
    });
    c.addEventListener('pointermove', e => {
      if (!b) return;
      const r = c.getBoundingClientRect(), p = P(b.f);
      setParam(S.sel, b.f, Math.min(p.max, Math.max(p.min, f0 * Math.pow(FMAX / FMIN, (e.clientX - x0) / r.width))));
      if (b.g) setParam(S.sel, b.g, Math.min(18, Math.max(-18, g0 - (e.clientY - y0) / (r.height - 20) * 48)));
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

  // The effects' small pictures.
  function fxValues(s) {
    const v = cur().values, kind = v[`fx${s + 1}_kind`], def = T.fx[kind];
    return { kind, name: def.id, k: def.knobs.map((k, j) => denorm(k, v[`fx${s + 1}_${FX_LETTERS[j]}`])) };
  }
  function drawFx() {
    for (let s = 0; s < 4; s++) {
      const c = document.getElementById('g-fx' + s); if (!c) continue;
      const { g, w, h: hh } = ctxFor(c);
      const f = fxValues(s), k = f.k;
      g.strokeStyle = 'rgba(147,124,102,.3)'; g.beginPath(); g.moveTo(0, hh / 2 + 0.5); g.lineTo(w, hh / 2 + 0.5); g.stroke();
      g.strokeStyle = '#7fb6b3'; g.lineWidth = 1.6; g.beginPath();
      const curve = fn => { for (let i = 0; i <= 60; i++) { const x = i / 60 * 2 - 1, y = Math.max(-1.2, Math.min(1.2, fn(x))); const X = (x + 1) / 2 * w, Y = hh / 2 - y * (hh / 2 - 4); i ? g.lineTo(X, Y) : g.moveTo(X, Y); } };
      if (f.name === 'saturate') {
        const gn = Math.pow(10, k[0] / 20), b = k[2] * 0.6, tb = Math.tanh(b), out = Math.pow(10, k[3] / 20);
        curve(x => { const xx = x * gn + b, y = (Math.tanh(xx) - tb) * (1 - k[1]) + (Math.max(-1, Math.min(1, xx)) - Math.max(-1, Math.min(1, b))) * k[1]; return (x * (1 - k[4]) + y * out * k[4]); });
      } else if (f.name === 'drive') {
        const d = 1 + k[0] * k[0] * 60, out = Math.pow(10, k[4] / 20);
        curve(x => { const xx = x * d, y = xx > 0 ? Math.tanh(xx) : Math.tanh(xx * 0.7) / 0.7 * 0.9; return x * (1 - k[5]) + y * out * k[5]; });
      } else if (f.name === 'glue') {   // the gain curve, and the gain reduction now
        const thr = k[0], ratio = k[1];
        for (let i = 0; i <= 60; i++) {
          const inDb = -60 + i, over = inDb - thr, outDb = over > 0 ? thr + over / ratio : inDb;
          const X = i / 60 * w, Y = hh - 2 - (outDb + 60) / 60 * (hh - 4);
          i ? g.lineTo(X, Y) : g.moveTo(X, Y);
        }
        g.stroke();
        const r = Math.min(24, gr[S.sel * 4 + s] || 0);
        g.fillStyle = '#e08a3c'; g.fillRect(w - 8, 2, 6, r / 24 * (hh - 4));
        g.fillStyle = 'rgba(147,124,102,.9)'; g.font = '9px ui-monospace, Menlo, monospace'; g.fillText('GR', w - 22, hh - 4);
        continue;
      } else if (f.name === 'punch') {   // the boom ringing, the transient shaping its attack
        const dec = k[3] / 1000, fr = k[2];
        for (let i = 0; i <= 120; i++) {
          const tt = i / 120 * 0.4, y = Math.sin(2 * Math.PI * fr * tt) * Math.exp(-6.9 * tt / dec) * (0.2 + k[1] * 0.8) * (1 + Math.max(0, k[4]) * Math.exp(-tt * 60));
          const X = i / 120 * w, Y = hh / 2 - y * (hh / 2 - 4) * 0.9;
          i ? g.lineTo(X, Y) : g.moveTo(X, Y);
        }
      } else if (f.name === 'room') {   // decay over two seconds, after the predelay
        const pre = k[3] / 1000, t60 = k[1];
        for (let i = 0; i <= 120; i++) {
          const tt = i / 120 * 2, y = tt < pre ? 0 : Math.exp(-6.9 * (tt - pre) / t60);
          const X = i / 120 * w, Y = hh - 3 - y * (hh - 6) * (0.3 + 0.7 * k[5]);
          i ? g.lineTo(X, Y) : g.moveTo(X, Y);
        }
      }
      g.stroke();
    }
  }
  function drawHit(t) {
    const c = $('#g-hit'); if (!c) return;
    const { g, w, h: hh } = ctxFor(c);
    const L = V.full.L, R = V.full.R, len = L.length;
    const span = Math.max(len, 0.25 * V.full.sr);
    const cw = len / span * w;
    g.strokeStyle = 'rgba(147,124,102,.25)'; g.beginPath(); g.moveTo(0, hh / 2 + 0.5); g.lineTo(w, hh / 2 + 0.5); g.stroke();
    wave(g, R, 0, 2, cw, hh - 4, 'rgba(127,182,179,.55)');
    wave(g, L, 0, 2, cw, hh - 4, 'rgba(224,138,60,.8)');
    g.fillStyle = 'rgba(147,124,102,.9)'; g.font = '9px ui-monospace, Menlo, monospace';
    for (let ms = 100; ms < span / V.full.sr * 1000; ms += ms < 1000 ? 100 : 500) {
      const x = ms / 1000 * V.full.sr / span * w;
      if (ms % (span / V.full.sr > 2 ? 500 : 100) === 0) { g.fillRect(x, hh - 4, 1, 4); }
    }
    if (t >= 0 && t * V.full.sr < len) { g.fillStyle = '#f3e6d6'; g.fillRect(t * V.full.sr / span * w, 0, 1.5, hh); }
    $('#hit-facts').textContent = `${fmt('ms', len / V.full.sr * 1000)} · peak ${(20 * Math.log10(V.peak + 1e-9)).toFixed(1)} dBFS · velocity 1`;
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
    S.sel = d; S.selPeak = 0;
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
        h('p', { style: 'margin:0;color:var(--ink-soft)' }, 'Pick a generator for it. Kick is built; Tom, 808, Snare, Clap, Hat, Cymbal and Perc follow, one at a time.'),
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
    const clickWave = h('div', { class: 'graph', id: 'w-click' }, h('span', { class: 'hint', text: 'drag the points' }));
    const click = h('div', { class: 'sub fm-target' },
      h('h4', null, 'Click', seg('clk_wave', () => buildEditor())),
      clickWave,
      h('div', { class: 'knobs grid6' }, pk('env_delay', 'Delay'), pk('env_attack', 'Attack'), pk('env_hold', 'Hold'), pk('env_decay', 'Decay'), pk('env_sustain', 'Sustain'), pk('env_release', 'Release')),
      h('div', { class: 'knobs grid4' }, pk('clk_freq', v.clk_wave === 0 ? 'Width' : 'Freq', { title: v.clk_wave === 0 ? 'The pulse lasts one period of this frequency: higher is shorter and brighter' : null }), pk('clk_pitch'), pk('clk_ptime'), pk('clk_level')));
    const c = canvasIn(clickWave); c.id = 'g-click'; clickGraphDrag(c);
    // FM, from the noise up into the click
    const fm = h('div', { class: 'fm-link' }, h('div', { class: 'wire' }), h('span', { class: 'fm-box', text: 'FM' }), h('span', { class: 'fm-note', text: 'the noise moves the click’s phase' }), pk('clk_fm', 'Amount', { color: '#9b8cf2', title: 'The noise modulates the click’s phase' }));
    // Noise
    const t = v.nz_type, smp = host.samples[S.sel];
    const noiseWave = h('div', { class: 'graph drop-target', id: 'w-noise', style: 'height:64px' });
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
    const lane = h('section', { class: 'lane res-lane' }, h('h3', null, 'Resonator', seg('res_mode', () => buildEditor()), h('span', { class: 'tag', id: 'res-tag' })));
    const row = h('div', { style: 'display:grid;grid-template-columns:' + (mode === 0 ? '150px minmax(0,1fr)' : 'minmax(0,1fr)') + ';gap:6px' });
    if (mode === 0) {
      const head = h('div', { class: 'graph tall', id: 'w-head', title: 'The head from above. Drag the white point to strike nearer the edge.' });
      row.append(head);
      const c = canvasIn(head); c.id = 'g-head'; headDrag(c);
    }
    const g = h('div', { class: 'graph tall', id: 'w-res' }, h('span', { class: 'hint', text: mode === 1 ? 'drag peaks · scroll: decay · double-click: on/off' : mode === 0 ? 'drag the lowest mode to tune' : '' }));
    row.append(g);
    const c = canvasIn(g); c.id = 'g-res'; resGraphDrag(c);
    lane.append(row);
    const box = h('div', { id: 'res-knobs' });
    lane.append(box);
    buildResonatorKnobs(box);
    return lane;
  }
  function buildResonatorKnobs(box) {
    const inPlace = !box;
    box = box || $('#res-knobs'); if (!box) return;
    box.innerHTML = '';
    const v = cur().values, mode = v.res_mode;
    // rebuilt in place: forget the knobs that just went
    if (inPlace) for (let i = knobs.length - 1; i >= 0; i--) if (!knobs[i].el.isConnected) knobs.splice(i, 1);
    if (mode === 0) {
      box.append(h('div', { class: 'knobs grid5' }, pk('res_pitch'), pk('res_decay'), pk('res_damp'), pk('res_modes'), pk('res_strike'),
        pk('res_tension', null, { title: 'The head stretches when struck hard: pitch rises with its amplitude' }), pk('res_sweep'), pk('res_stime'), pk('res_dry'), pk('res_level')));
    } else if (mode === 1) {
      const k = S.selPeak;
      const tabs = h('div', { class: 'seg', style: 'margin-bottom:4px' });
      for (let i = 0; i < 6; i++) {
        const b = h('button', { type: 'button', 'aria-pressed': String(i === k), text: 'Peak ' + (i + 1) + (v[`pk${i + 1}_gain`] > -35.9 ? '' : ' ·off') });
        b.addEventListener('click', () => { S.selPeak = i; buildResonatorKnobs(); drawEditor(); });
        tabs.append(b);
      }
      box.append(tabs, h('div', { class: 'knobs grid5' },
        pk(`pk${k + 1}_freq`, 'Freq'), pk(`pk${k + 1}_gain`, 'Gain', { title: 'At the bottom (−36 dB) the peak is off' }), pk(`pk${k + 1}_decay`, 'Decay'),
        pk('res_tension'), pk('res_sweep'), pk('res_stime'), pk('res_dry'), pk('res_level')));
    } else {
      box.append(h('p', { style: 'margin:2px 0;color:var(--ink-soft)' }, 'No resonator: the click and the noise go straight to the EQ. Useful for synth kicks built from a falling sine.'));
    }
  }
  function buildEq() {
    const lane = h('section', { class: 'lane eq-lane' }, h('h3', null, 'EQ'));
    const g = h('div', { class: 'graph tall', id: 'w-eq' }, h('span', { class: 'hint', text: 'drag · scroll: mid Q' }));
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
      h('p', null, 'Each drawer is a small physical model. The ', h('b', null, 'exciter'), ' is the strike: a click (a pulse, or an oscillator with its own envelope and pitch drop) and a noise source, which can also frequency-modulate the click. The ', h('b', null, 'resonator'), ' is what rings: a membrane, whose modes follow a real drum head’s and are excited according to where you strike it, or up to six peaks you place yourself, like resonant EQ bands. Then the ', h('b', null, 'EQ'), ' and four ', h('b', null, 'effects'), '.'),
      h('p', null, 'Velocity strikes harder rather than just louder: brighter, with more pitch drop, and with Tension the head stretches and rises in pitch. Variation makes each hit slightly different, as a player would.'),
      h('p', null, 'Play with the mouse (higher on a drawer is harder), the keys ', h('kbd', null, 'Z X C V'), ' ', h('kbd', null, 'A S D F'), ' ', h('kbd', null, 'Q W E R'), ' ', h('kbd', null, '1 2 3 4'), ' (drawer 1 is bottom left, as on a Drum Rack), or a MIDI controller (notes C1 to D#2). Double-click a knob to type a value; Alt-click returns it to its default. ', h('kbd', null, 'Ctrl/⌘ Z'), ' undoes.'),
      h('p', null, 'This is the first prototype: the Kick generator. Tom, 808, Snare, Clap, Hat, Cymbal and Perc come next, then the VST3 and Audio Unit plugin, with its 16 separate outputs.'));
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
