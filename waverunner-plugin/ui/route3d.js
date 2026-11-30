/* The activity in 3D: the route drawn at its real elevation over a ground plane, seen from above
   at an angle, with the section Position and Grain pick lit amber and a dot where it starts.

   prepare(track) turns a decoded track (lat, lng, alt in degrees and meters) into an evenly spaced
   model; render(canvas, model, opts) draws it. Elevation is exaggerated per activity so a flat
   race still shows its rises and a mountain hike doesn't tower over everything: the height range
   is drawn as a fixed share of the route's footprint, between 1x and 10x real (a mountain hike
   stays close to true proportion; a flat race shows its rises without inventing hills). By default the view
   is turned so the route's long side runs across the (wide) frame.

   opts: yaw and pitch (radians: turn around the vertical, and the camera's angle above the
   ground), s0 and s1 (the section, 0..1 along the activity), look ("curtain", "fence" or
   "ridge"), focus ([a, b], 0..1: frame just that part of the activity; the rest runs off the
   edges), chord (draw the straight line from the section's start to its end, at their heights,
   and its shadow on the ground), zoom (1 = fitted, up to 12) and pan ([x, y] in CSS pixels),
   and colors.

   controls(canvas, view, redraw, home) makes a canvas turnable: drag turns (left-right) and tilts
   (up-down) it, Shift-drag (or the middle or right button) pans it, the scroll wheel or a trackpad
   pinch zooms toward the pointer, + and - zoom, the arrow keys turn and tilt, and double-click or
   Home puts it back. view holds {yaw, pitch, zoom, panX, panY}; home is its {yaw, pitch}. */
(() => {
  "use strict";
  const N = 420;   // points along the route, evenly spaced by distance
  const MAX_EXAG = 10;   // a flat activity's height is drawn at most 10x real

  function prepare(track) {
    const lat = track.lat, lng = track.lng, alt = track.alt || [];
    const n = lat.length;
    let mlat = 0;
    for (let i = 0; i < n; i++) mlat += lat[i];
    mlat /= n;
    const R = 6371000, kx = Math.cos((mlat * Math.PI) / 180) * (Math.PI / 180) * R, ky = (Math.PI / 180) * R;
    const X = new Float64Array(n), Y = new Float64Array(n), D = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      X[i] = lng[i] * kx; Y[i] = lat[i] * ky;
      if (i) D[i] = D[i - 1] + Math.hypot(X[i] - X[i - 1], Y[i] - Y[i - 1]);
    }
    const total = D[n - 1] || 1;
    const x = new Float64Array(N), y = new Float64Array(N), z = new Float64Array(N);
    let j = 0;
    for (let k = 0; k < N; k++) {
      const d = (k / (N - 1)) * total;
      while (j < n - 2 && D[j + 1] < d) j++;
      const t = D[j + 1] > D[j] ? Math.min(1, Math.max(0, (d - D[j]) / (D[j + 1] - D[j]))) : 0;
      x[k] = X[j] + t * (X[j + 1] - X[j]);
      y[k] = Y[j] + t * (Y[j + 1] - Y[j]);
      const a0 = isFinite(alt[j]) ? alt[j] : 0, a1 = isFinite(alt[j + 1]) ? alt[j + 1] : a0;
      z[k] = a0 + t * (a1 - a0);
    }
    // A little smoothing of the height: GPS elevation is noisy.
    const zs = new Float64Array(N);
    for (let k = 0; k < N; k++) { let s = 0, c = 0; for (let m = Math.max(0, k - 2); m <= Math.min(N - 1, k + 2); m++) { s += z[m]; c++; } zs[k] = s / c; }
    let cx = 0, cy = 0, zmin = Infinity, zmax = -Infinity;
    for (let k = 0; k < N; k++) { cx += x[k]; cy += y[k]; zmin = Math.min(zmin, zs[k]); zmax = Math.max(zmax, zs[k]); }
    cx /= N; cy /= N;
    let ext = 1;
    for (let k = 0; k < N; k++) { x[k] -= cx; y[k] -= cy; ext = Math.max(ext, Math.abs(x[k]), Math.abs(y[k])); }
    const range = Math.max(1e-6, zmax - zmin), hasEle = track.hasEle !== false && range > 0.5;
    const exag = hasEle ? Math.min(MAX_EXAG, Math.max(1, (0.3 * ext) / range)) : 1;
    for (let k = 0; k < N; k++) zs[k] = hasEle ? (zs[k] - zmin) * exag : 0;
    // The route's long axis (principal component), to face the camera across it.
    let sxx = 0, syy = 0, sxy = 0;
    for (let k = 0; k < N; k++) { sxx += x[k] * x[k]; syy += y[k] * y[k]; sxy += x[k] * y[k]; }
    const axis = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { x, y, z: zs, n: N, ext, exag, hasEle, total, yaw: -axis - 0.35 };
  }

  // Projects the model for a camera turned by yaw and raised by pitch: screen x, screen y (down),
  // and depth (larger = farther), for the route (top) and its foot on the ground.
  function project(m, yaw, pitch) {
    const c = Math.cos(yaw), s = Math.sin(yaw), sp = Math.sin(pitch), cp = Math.cos(pitch);
    const tx = new Float64Array(m.n), ty = new Float64Array(m.n), gy = new Float64Array(m.n), dep = new Float64Array(m.n);
    for (let k = 0; k < m.n; k++) {
      const xr = m.x[k] * c - m.y[k] * s, yr = m.x[k] * s + m.y[k] * c;
      tx[k] = xr; dep[k] = yr;
      gy[k] = -(yr * sp);
      ty[k] = -(yr * sp + m.z[k] * cp);
    }
    return { tx, ty, gy, dep };
  }

  function render(cv, m, opts = {}) {
    const yaw = (opts.yaw ?? 0) + m.yaw, pitch = opts.pitch ?? 0.55, look = opts.look || "curtain";
    const s0 = opts.s0 ?? 0, s1 = opts.s1 ?? 0;
    const col = Object.assign({ route: "194,171,148", hi: "224,138,60", ground: "0,0,0", ink: "243,230,214" }, opts.colors || {});
    const box = cv.getBoundingClientRect(), dpr = opts.dpr || window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round((opts.width || box.width) * dpr)), H = Math.max(1, Math.round((opts.height || box.height) * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    const p = project(m, yaw, pitch);
    // Fit the route and its feet into the canvas, centered (or just the part in focus).
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const fa = opts.focus ? Math.max(0, Math.floor(opts.focus[0] * (m.n - 1))) : 0;
    const fb = opts.focus ? Math.min(m.n - 1, Math.ceil(opts.focus[1] * (m.n - 1))) : m.n - 1;
    for (let k = fa; k <= fb; k++) {
      x0 = Math.min(x0, p.tx[k]); x1 = Math.max(x1, p.tx[k]);
      y0 = Math.min(y0, p.ty[k], p.gy[k]); y1 = Math.max(y1, p.ty[k], p.gy[k]);
    }
    const pad = (opts.pad ?? 10) * dpr, fit = Math.min((W - 2 * pad) / (x1 - x0 || 1), (H - 2 * pad) / (y1 - y0 || 1));
    // Zoomed: scaled about the canvas's center, then moved by the pan.
    const z = Math.max(1, opts.zoom || 1), pan = opts.pan || [0, 0];
    const sc = fit * z;
    const ox = ((W - (x1 - x0) * fit) / 2 - x0 * fit - W / 2) * z + W / 2 + pan[0] * dpr;
    const oy = ((H - (y1 - y0) * fit) / 2 - y0 * fit - H / 2) * z + H / 2 + pan[1] * dpr;
    const SX = (k) => ox + p.tx[k] * sc, TY = (k) => oy + p.ty[k] * sc, GY = (k) => oy + p.gy[k] * sc;
    const k0 = Math.round(s0 * (m.n - 1)), k1 = Math.max(k0 + 1, Math.round(s1 * (m.n - 1)));
    const inSec = (k) => k >= k0 && k < k1;

    // The ground shadow: the route's footprint.
    g.lineJoin = "round"; g.lineCap = "round";
    g.beginPath();
    for (let k = 0; k < m.n; k++) (k ? g.lineTo : g.moveTo).call(g, SX(k), GY(k));
    g.strokeStyle = `rgba(${col.ground},0.55)`; g.lineWidth = 3 * dpr; g.stroke();
    g.strokeStyle = `rgba(${col.route},0.14)`; g.lineWidth = 1 * dpr; g.stroke();

    // The wall from the ground up to the route, painted far to near.
    const order = Array.from({ length: m.n - 1 }, (_, k) => k).sort((a, b) => (p.dep[b] + p.dep[b + 1]) - (p.dep[a] + p.dep[a + 1]));
    const c = Math.cos(yaw), s = Math.sin(yaw);
    for (const k of order) {
      const a = k, b = k + 1;
      if (look === "fence") continue;
      const hi = inSec(k);
      let alpha = hi ? 0.34 : 0.16, rgb = hi ? col.hi : col.route;
      if (look === "ridge") {
        // Shade each panel by which way it faces: lit from the upper left.
        const dx = m.x[b] - m.x[a], dy = m.y[b] - m.y[a], len = Math.hypot(dx, dy) || 1;
        const nx = (dy / len) * c - (-dx / len) * s;          // the panel's normal, turned with the view
        const lit = 0.45 + 0.55 * Math.abs(nx);
        alpha = (hi ? 0.62 : 0.34) * lit + 0.08;
      }
      g.beginPath();
      g.moveTo(SX(a), GY(a)); g.lineTo(SX(b), GY(b)); g.lineTo(SX(b), TY(b)); g.lineTo(SX(a), TY(a)); g.closePath();
      g.fillStyle = `rgba(${rgb},${alpha.toFixed(3)})`;
      g.fill();
    }
    if (look === "fence") {
      g.lineWidth = 1 * dpr;
      for (let k = 0; k < m.n; k += 4) {
        g.beginPath(); g.moveTo(SX(k), GY(k)); g.lineTo(SX(k), TY(k));
        g.strokeStyle = inSec(k) ? `rgba(${col.hi},0.55)` : `rgba(${col.route},0.22)`;
        g.stroke();
      }
    }

    // The route itself, and the section over it.
    g.beginPath();
    for (let k = 0; k < m.n; k++) (k ? g.lineTo : g.moveTo).call(g, SX(k), TY(k));
    g.strokeStyle = `rgba(${col.route},0.85)`; g.lineWidth = 2 * dpr; g.stroke();
    g.beginPath();
    for (let k = k0; k <= Math.min(m.n - 1, k1); k++) (k > k0 ? g.lineTo : g.moveTo).call(g, SX(k), TY(k));
    g.strokeStyle = `rgb(${col.hi})`; g.lineWidth = 3.4 * dpr; g.stroke();

    // The straight line the section is measured against, from its start to its end, and its shadow.
    if (opts.chord) {
      const kb = Math.min(m.n - 1, k1);
      g.setLineDash([5 * dpr, 4 * dpr]); g.lineWidth = 1.4 * dpr;
      g.beginPath(); g.moveTo(SX(k0), GY(k0)); g.lineTo(SX(kb), GY(kb)); g.strokeStyle = `rgba(${col.ink},0.28)`; g.stroke();
      g.beginPath(); g.moveTo(SX(k0), TY(k0)); g.lineTo(SX(kb), TY(kb)); g.strokeStyle = `rgba(${col.ink},0.9)`; g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.arc(SX(kb), TY(kb), 2.6 * dpr, 0, Math.PI * 2); g.fillStyle = `rgba(${col.ink},0.75)`; g.fill();
    }

    // Where the section starts: a dot on the route, with a line down to the ground.
    g.beginPath(); g.moveTo(SX(k0), GY(k0)); g.lineTo(SX(k0), TY(k0));
    g.strokeStyle = `rgba(${col.ink},0.5)`; g.lineWidth = 1 * dpr; g.setLineDash([2 * dpr, 2 * dpr]); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.arc(SX(k0), TY(k0), 3.6 * dpr, 0, Math.PI * 2);
    g.fillStyle = `rgb(${col.ink})`; g.fill();
    return { exag: m.exag };
  }

  const MAX_ZOOM = 12;
  function controls(cv, view, redraw, home) {
    const clampPitch = (p) => Math.min(1.3, Math.max(0.12, p));
    // The window may be scaled to fit (host.js): pointer distances in the canvas's own pixels.
    const scale = () => { const r = cv.getBoundingClientRect(); return r.width / (cv.offsetWidth || 1) || 1; };
    const reset = () => { view.yaw = home.yaw; view.pitch = home.pitch; view.zoom = 1; view.panX = view.panY = 0; redraw(); };
    // Zoom by k, keeping the point (x, y) (canvas pixels from its top left) where it is.
    function zoomAt(x, y, k) {
      const z = view.zoom || 1, z2 = Math.min(MAX_ZOOM, Math.max(1, z * k));
      if (z2 === z) return;
      const cx = cv.offsetWidth / 2, cy = cv.offsetHeight / 2;
      view.panX = x - cx - (x - cx - (view.panX || 0)) * (z2 / z);
      view.panY = y - cy - (y - cy - (view.panY || 0)) * (z2 / z);
      view.zoom = z2;
      if (z2 === 1) view.panX = view.panY = 0;
      redraw();
    }
    let drag = null;
    cv.addEventListener("pointerdown", (e) => {
      cv.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY, pan: e.shiftKey || e.button === 1 || e.button === 2 };
      cv.classList.add(drag.pan ? "panning" : "turning"); e.preventDefault();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (drag.pan) { const s = scale(); view.panX = (view.panX || 0) + dx / s; view.panY = (view.panY || 0) + dy / s; }
      else { view.yaw += dx * 0.012; view.pitch = clampPitch(view.pitch + dy * 0.006); }
      drag.x = e.clientX; drag.y = e.clientY; redraw();
    });
    const end = () => { drag = null; cv.classList.remove("turning", "panning"); };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end); cv.addEventListener("lostpointercapture", end);
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    cv.addEventListener("wheel", (e) => {
      e.preventDefault(); e.stopPropagation();
      const r = cv.getBoundingClientRect(), s = scale();
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      zoomAt((e.clientX - r.left) / s, (e.clientY - r.top) / s, Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0015)));   // ctrl: a trackpad pinch
    }, { passive: false });
    cv.addEventListener("dblclick", reset);
    cv.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: [-0.15, 0], ArrowRight: [0.15, 0], ArrowUp: [0, -0.08], ArrowDown: [0, 0.08] }[e.key];
      const centre = () => [cv.offsetWidth / 2, cv.offsetHeight / 2];
      if (d) { view.yaw += d[0]; view.pitch = clampPitch(view.pitch + d[1]); redraw(); }
      else if (e.key === "+" || e.key === "=") zoomAt(...centre(), 1.25);
      else if (e.key === "-" || e.key === "_") zoomAt(...centre(), 0.8);
      else if (e.key === "Home" || e.key === "0") reset();
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    return { reset, zoomAt };
  }

  window.WaverunnerRoute3D = { prepare, render, controls };
})();
