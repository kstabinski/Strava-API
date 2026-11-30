/* The activity in 3D: the route drawn at its real elevation as a shaded wall over the ground, with
   the section Position and Grain pick lit and a dot where it starts, seen through a perspective
   camera you move around like Google Earth's.

   prepare(track) turns a decoded track (lat, lng, alt in degrees and meters) into an evenly spaced
   model. Elevation is exaggerated per activity so a flat race still shows its rises and a mountain
   hike doesn't tower over everything: the height range is drawn as a fixed share of the route's
   footprint, between 1x and 10x real.

   render(canvas, model, opts) draws it. opts.view is the camera: {user, tx, ty, tz, dist, heading,
   tilt}, a target point the camera orbits, its distance, the direction it faces (radians, 0 =
   north) and how far it tilts from looking straight down (0) toward the horizon. While view.user
   is false (nobody has moved it) the camera frames the activity itself: all of it, or just
   opts.focus ([a, b], 0..1 along it) with the rest running off the edges, from opts.homeTilt.
   Other opts: s0 and s1 (the section, 0..1 along the activity), look ("ridge", "curtain" or
   "fence"), chord (the straight line from the section's start to its end, at their heights, and
   its shadow), pad, and colors.

   controls(canvas, view, redraw) moves the camera:
     drag                       move the ground (the spot you grabbed stays under the pointer)
     scroll, or pinch           move toward the spot under the pointer, or away
     right-, Option-, Shift- or Ctrl-drag  orbit around the target (left-right) and tilt (up-down)
     the compass (bottom right) drag it to turn and tilt; click it to face north. Its needle
                                points north.
     two-finger rotate          turn (a Mac trackpad, in Safari's web view)
     double-click               fly in to that spot
     arrow keys                 move; Shift + arrows orbit and tilt; + and - zoom
     Home (button, key or 0)    back to the framed view
   A Home button appears in the corner once the camera has been moved. */
(() => {
  "use strict";
  const N = 420;          // points along the route, evenly spaced by distance
  const MAX_EXAG = 10;    // a flat activity's height is drawn at most 10x real
  const FOV = 0.62;       // the camera's vertical field of view (radians, about 36 degrees)
  const MAX_TILT = 1.35;  // about 77 degrees from straight down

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
    // The route's long axis (principal component): the framed view looks across it.
    let sxx = 0, syy = 0, sxy = 0;
    for (let k = 0; k < N; k++) { sxx += x[k] * x[k]; syy += y[k] * y[k]; sxy += x[k] * y[k]; }
    const axis = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    return { x, y, z: zs, n: N, ext, exag, hasEle, total, heading: -axis + 0.3 };
  }

  // ---- the camera ---------------------------------------------------------------------------------
  // From the view, in a canvas W x H (any units): project a point to the screen (x, y, depth), and
  // cast the ray under a screen point down to the horizontal plane through the target.
  function camera(v, W, H) {
    const sh = Math.sin(v.heading), ch = Math.cos(v.heading), st = Math.sin(v.tilt), ct = Math.cos(v.tilt);
    const C = [v.tx - v.dist * st * sh, v.ty - v.dist * st * ch, v.tz + v.dist * ct];
    const F = [st * sh, st * ch, -ct], R = [ch, -sh, 0], U = [sh * ct, ch * ct, st];
    const focal = H / 2 / Math.tan(FOV / 2);
    return {
      C, F, R, U, focal, W, H,
      project(px, py, pz) {
        const a = px - C[0], b = py - C[1], c = pz - C[2];
        const zc = a * F[0] + b * F[1] + c * F[2];
        const xc = a * R[0] + b * R[1], yc = a * U[0] + b * U[1] + c * U[2];
        return [W / 2 + (focal * xc) / zc, H / 2 - (focal * yc) / zc, zc];
      },
      ground(sx, sy, gz = v.tz) {
        const u = (sx - W / 2) / focal, w = -(sy - H / 2) / focal;
        const d = [F[0] + R[0] * u + U[0] * w, F[1] + R[1] * u + U[1] * w, F[2] + U[2] * w];
        if (d[2] > -1e-4) return null;   // at or above the horizon
        const t = (gz - C[2]) / d[2];
        return [C[0] + d[0] * t, C[1] + d[1] * t];
      },
    };
  }

  // The framed view: the whole activity (or the part in focus) filling the canvas, facing across
  // its long side, from tilt.
  function home(m, W, H, opts = {}) {
    const fa = opts.focus ? Math.max(0, Math.floor(opts.focus[0] * (m.n - 1))) : 0;
    const fb = opts.focus ? Math.min(m.n - 1, Math.ceil(opts.focus[1] * (m.n - 1))) : m.n - 1;
    let cx = 0, cy = 0, zlo = Infinity, zhi = -Infinity, r = 1;
    for (let k = fa; k <= fb; k++) { cx += m.x[k]; cy += m.y[k]; zlo = Math.min(zlo, m.z[k]); zhi = Math.max(zhi, m.z[k]); }
    cx /= fb - fa + 1; cy /= fb - fa + 1;
    for (let k = fa; k <= fb; k++) r = Math.max(r, Math.hypot(m.x[k] - cx, m.y[k] - cy));
    const v = { user: false, tx: cx, ty: cy, tz: (zlo + zhi) / 2, heading: m.heading, tilt: opts.homeTilt ?? 0.95, dist: r * 3 };
    const pad = opts.pad ?? 10;
    // Fit the distance, then center: a few rounds, as perspective isn't linear.
    for (let round = 0; round < 6; round++) {
      const cam = camera(v, W, H);
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (let k = fa; k <= fb; k++) for (const pz of [m.z[k], 0]) {
        const [sx, sy, zc] = cam.project(m.x[k], m.y[k], pz);
        if (zc <= 0) continue;
        x0 = Math.min(x0, sx); x1 = Math.max(x1, sx); y0 = Math.min(y0, sy); y1 = Math.max(y1, sy);
      }
      if (!isFinite(x0)) { v.dist *= 2; continue; }
      const s = Math.max((x1 - x0) / (W - 2 * pad), (y1 - y0) / (H - 2 * pad));
      // Center: the ground point under the middle of what's drawn goes to the middle of the canvas.
      const g0 = cam.ground((x0 + x1) / 2, (y0 + y1) / 2), g1 = cam.ground(W / 2, H / 2);
      if (g0 && g1) { v.tx += g0[0] - g1[0]; v.ty += g0[1] - g1[1]; }
      v.dist *= Math.max(0.3, Math.min(3, s));
    }
    return v;
  }

  function render(cv, m, opts = {}) {
    const look = opts.look || "ridge";
    const s0 = opts.s0 ?? 0, s1 = opts.s1 ?? 0;
    const col = Object.assign({ route: "194,171,148", hi: "224,138,60", ground: "0,0,0", ink: "243,230,214" }, opts.colors || {});
    const box = cv.getBoundingClientRect(), dpr = opts.dpr || window.devicePixelRatio || 1;
    const cw = opts.width || cv.offsetWidth || box.width, chh = opts.height || cv.offsetHeight || box.height;
    const W = Math.max(1, Math.round(cw * dpr)), H = Math.max(1, Math.round(chh * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d");
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, W, H);
    // The camera: the one you moved, or the framed view (kept for when you start moving it).
    let view = opts.view && opts.view.user ? opts.view : home(m, cw, chh, opts);
    if (opts.view && !opts.view.user) Object.assign(opts.view, view);
    cv._wr3d = { model: m, view, width: cw, height: chh };
    if (cv._wr3dDrawn) cv._wr3dDrawn(view);
    const cam = camera(view, W, H);
    const near = view.dist * 0.02;
    const TX = new Float64Array(m.n), TY = new Float64Array(m.n), GX = new Float64Array(m.n), GY = new Float64Array(m.n), DEP = new Float64Array(m.n);
    const ok = new Uint8Array(m.n);
    for (let k = 0; k < m.n; k++) {
      const t = cam.project(m.x[k], m.y[k], m.z[k]), gnd = cam.project(m.x[k], m.y[k], 0);
      TX[k] = t[0]; TY[k] = t[1]; GX[k] = gnd[0]; GY[k] = gnd[1]; DEP[k] = t[2];
      ok[k] = t[2] > near && gnd[2] > near ? 1 : 0;
    }
    const k0 = Math.round(s0 * (m.n - 1)), k1 = Math.max(k0 + 1, Math.round(s1 * (m.n - 1)));
    const inSec = (k) => k >= k0 && k < k1;
    // Far things fade a little, as in haze.
    const fade = (k) => Math.max(0.35, Math.min(1, 1.6 - DEP[k] / (view.dist * 1.6)));
    const path = (from, to, X, Y) => {
      g.beginPath(); let pen = false;
      for (let k = from; k <= to; k++) { if (!ok[k]) { pen = false; continue; } if (pen) g.lineTo(X[k], Y[k]); else { g.moveTo(X[k], Y[k]); pen = true; } }
    };

    // The ground shadow: the route's footprint.
    g.lineJoin = "round"; g.lineCap = "round";
    path(0, m.n - 1, GX, GY);
    g.strokeStyle = `rgba(${col.ground},0.55)`; g.lineWidth = 3 * dpr; g.stroke();
    g.strokeStyle = `rgba(${col.route},0.14)`; g.lineWidth = 1 * dpr; g.stroke();

    // The wall from the ground up to the route, painted far to near.
    const order = [];
    for (let k = 0; k < m.n - 1; k++) if (ok[k] && ok[k + 1]) order.push(k);
    order.sort((a, b) => DEP[b] + DEP[b + 1] - (DEP[a] + DEP[a + 1]));
    for (const k of order) {
      if (look === "fence") break;
      const a = k, b = k + 1, hi = inSec(k);
      let alpha = hi ? 0.34 : 0.16;
      if (look === "ridge") {
        // Shade each panel by which way it faces the camera.
        const dx = m.x[b] - m.x[a], dy = m.y[b] - m.y[a], len = Math.hypot(dx, dy) || 1;
        const lit = 0.45 + 0.55 * Math.abs((dy * cam.R[0] - dx * cam.R[1]) / len);
        alpha = (hi ? 0.62 : 0.34) * lit + 0.08;
      }
      g.beginPath();
      g.moveTo(GX[a], GY[a]); g.lineTo(GX[b], GY[b]); g.lineTo(TX[b], TY[b]); g.lineTo(TX[a], TY[a]); g.closePath();
      g.fillStyle = `rgba(${hi ? col.hi : col.route},${(alpha * fade(k)).toFixed(3)})`;
      g.fill();
    }
    if (look === "fence") {
      g.lineWidth = 1 * dpr;
      for (let k = 0; k < m.n; k += 4) {
        if (!ok[k]) continue;
        g.beginPath(); g.moveTo(GX[k], GY[k]); g.lineTo(TX[k], TY[k]);
        g.strokeStyle = inSec(k) ? `rgba(${col.hi},0.55)` : `rgba(${col.route},0.22)`;
        g.stroke();
      }
    }

    // The route itself, and the section over it.
    path(0, m.n - 1, TX, TY);
    g.strokeStyle = `rgba(${col.route},0.85)`; g.lineWidth = 2 * dpr; g.stroke();
    path(k0, Math.min(m.n - 1, k1), TX, TY);
    g.strokeStyle = `rgb(${col.hi})`; g.lineWidth = 3.4 * dpr; g.stroke();

    // The straight line the section is measured against, from its start to its end, and its shadow.
    const kb = Math.min(m.n - 1, k1);
    if (opts.chord && ok[k0] && ok[kb]) {
      g.setLineDash([5 * dpr, 4 * dpr]); g.lineWidth = 1.4 * dpr;
      g.beginPath(); g.moveTo(GX[k0], GY[k0]); g.lineTo(GX[kb], GY[kb]); g.strokeStyle = `rgba(${col.ink},0.28)`; g.stroke();
      g.beginPath(); g.moveTo(TX[k0], TY[k0]); g.lineTo(TX[kb], TY[kb]); g.strokeStyle = `rgba(${col.ink},0.9)`; g.stroke();
      g.setLineDash([]);
      g.beginPath(); g.arc(TX[kb], TY[kb], 2.6 * dpr, 0, Math.PI * 2); g.fillStyle = `rgba(${col.ink},0.75)`; g.fill();
    }

    // Where the section starts: a dot on the route, with a line down to the ground.
    if (ok[k0]) {
      g.beginPath(); g.moveTo(GX[k0], GY[k0]); g.lineTo(TX[k0], TY[k0]);
      g.strokeStyle = `rgba(${col.ink},0.5)`; g.lineWidth = 1 * dpr; g.setLineDash([2 * dpr, 2 * dpr]); g.stroke(); g.setLineDash([]);
      g.beginPath(); g.arc(TX[k0], TY[k0], 3.6 * dpr, 0, Math.PI * 2);
      g.fillStyle = `rgb(${col.ink})`; g.fill();
    }
    return { exag: m.exag, view };
  }

  // ---- moving the camera --------------------------------------------------------------------------
  function controls(cv, view, redraw) {
    const clampTilt = (t) => Math.min(MAX_TILT, Math.max(0, t));
    // The window may be scaled to fit (host.js): pointer positions in the canvas's own pixels.
    const at = (e) => { const r = cv.getBoundingClientRect(), s = r.width / (cv.offsetWidth || 1) || 1; return [(e.clientX - r.left) / s, (e.clientY - r.top) / s]; };
    const state = () => cv._wr3d;
    // The first move starts from the framed view as drawn.
    const take = () => { const s = state(); if (!s) return false; if (!view.user) Object.assign(view, s.view, { user: true }); showHome(); return true; };
    const cam = () => camera(view, cv.offsetWidth, cv.offsetHeight);
    const limits = () => {
      const s = state(), ext = s ? s.model.ext : 1;
      view.dist = Math.min(ext * 10, Math.max(ext * 0.015, view.dist));
      view.tx = Math.min(ext * 1.5, Math.max(-ext * 1.5, view.tx));
      view.ty = Math.min(ext * 1.5, Math.max(-ext * 1.5, view.ty));
      view.tilt = clampTilt(view.tilt);
    };
    // Zoom by k toward (or away from) the ground point under (x, y): it stays under the pointer.
    function zoomAt(x, y, k) {
      if (!take()) return;
      const gp = cam().ground(x, y) || [view.tx, view.ty];
      const s = state(), ext = s ? s.model.ext : 1;
      const d2 = Math.min(ext * 10, Math.max(ext * 0.015, view.dist * k)), kk = d2 / view.dist;
      view.tx = gp[0] + (view.tx - gp[0]) * kk; view.ty = gp[1] + (view.ty - gp[1]) * kk; view.dist = d2;
      limits(); redraw();
    }
    // Home: back to the framed view (and it follows the activity again).
    const homeBtn = document.createElement("button");
    homeBtn.type = "button"; homeBtn.className = "view-home"; homeBtn.hidden = true;
    homeBtn.title = "Back to the whole view (Home)"; homeBtn.setAttribute("aria-label", "Back to the whole view");
    homeBtn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3V9.5h2V13h3V6.5"/></svg>';
    if (cv.parentElement) cv.parentElement.appendChild(homeBtn);
    function showHome() { homeBtn.hidden = !view.user; }

    // The compass: its needle points north (it turns as the view does). Drag it to turn and tilt
    // the view; click it (or Enter) to face north.
    const compass = document.createElement("div");
    compass.className = "view-compass"; compass.tabIndex = 0; compass.setAttribute("role", "button");
    compass.title = "Drag to turn and tilt the view; click to face north";
    compass.setAttribute("aria-label", "Compass: drag to turn and tilt the view, or press to face north");
    compass.innerHTML = '<svg viewBox="-10 -10 20 20" aria-hidden="true"><circle r="9"/><g class="needle"><path class="n" d="M0 -7 L2.4 0 L-2.4 0Z"/><path class="s" d="M0 7 L2.4 0 L-2.4 0Z"/></g></svg>';
    if (cv.parentElement) cv.parentElement.appendChild(compass);
    const needle = compass.querySelector(".needle");
    const showNorth = (v) => needle.setAttribute("transform", `rotate(${((-v.heading * 180) / Math.PI).toFixed(2)})`);
    cv._wr3dDrawn = showNorth;
    function faceNorth() {
      if (!take()) return;
      stopGlide();
      const h0 = view.heading, target = Math.round(h0 / (2 * Math.PI)) * 2 * Math.PI, t0 = performance.now();
      const step = (t) => { const u = Math.min(1, (t - t0) / 300), e = 1 - Math.pow(1 - u, 3); view.heading = h0 + (target - h0) * e; redraw(); glide = u < 1 ? requestAnimationFrame(step) : 0; };
      glide = requestAnimationFrame(step);
    }
    let cdrag = null;
    compass.addEventListener("pointerdown", (e) => { e.stopPropagation(); e.preventDefault(); if (!take()) return; stopGlide(); compass.setPointerCapture(e.pointerId); cdrag = { x: e.clientX, y: e.clientY, moved: 0 }; });
    compass.addEventListener("pointermove", (e) => {
      if (!cdrag) return;
      const dx = e.clientX - cdrag.x, dy = e.clientY - cdrag.y;
      cdrag.moved += Math.abs(dx) + Math.abs(dy); cdrag.x = e.clientX; cdrag.y = e.clientY;
      view.heading += dx * 0.012; view.tilt = clampTilt(view.tilt - dy * 0.008);
      redraw();
    });
    compass.addEventListener("pointerup", () => { if (cdrag && cdrag.moved < 3) faceNorth(); cdrag = null; });
    compass.addEventListener("pointercancel", () => { cdrag = null; });
    compass.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { faceNorth(); e.preventDefault(); e.stopPropagation(); } });

    // A Mac trackpad in Safari's web view (WKWebView) sends gesture events: two-finger rotate turns
    // the view, and pinch zooms toward the fingers (other browsers send a pinch as Ctrl + scroll).
    let gest = null;
    cv.addEventListener("gesturestart", (e) => { e.preventDefault(); if (!take()) return; stopGlide(); gest = { rotation: e.rotation || 0, scale: e.scale || 1 }; });
    cv.addEventListener("gesturechange", (e) => {
      e.preventDefault();
      if (!gest && !take()) return;
      gest = gest || { rotation: 0, scale: 1 };
      view.heading -= (((e.rotation || 0) - gest.rotation) * Math.PI) / 180;
      const k = gest.scale / (e.scale || 1);
      gest.rotation = e.rotation || 0; gest.scale = e.scale || 1;
      if (Math.abs(k - 1) > 1e-4 && e.clientX !== undefined) zoomAt(...at(e), k); else { limits(); redraw(); }
    });
    cv.addEventListener("gestureend", (e) => { e.preventDefault(); gest = null; });
    function reset() { stopGlide(); view.user = false; showHome(); redraw(); }
    homeBtn.addEventListener("click", () => { reset(); cv.focus(); });
    homeBtn.addEventListener("pointerdown", (e) => e.stopPropagation());

    // Gliding: a pan let go while moving carries on and slows; double-click flies in.
    let glide = 0;
    const stopGlide = () => { cancelAnimationFrame(glide); glide = 0; };
    function fly(to, ms) {
      stopGlide();
      const from = { tx: view.tx, ty: view.ty, dist: view.dist }, t0 = performance.now();
      const step = (t) => {
        const u = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - u, 3);
        view.tx = from.tx + (to.tx - from.tx) * e; view.ty = from.ty + (to.ty - from.ty) * e; view.dist = from.dist + (to.dist - from.dist) * e;
        limits(); redraw();
        glide = u < 1 ? requestAnimationFrame(step) : 0;
      };
      glide = requestAnimationFrame(step);
    }

    let drag = null;
    cv.addEventListener("pointerdown", (e) => {
      if (!take()) return;
      stopGlide();
      cv.setPointerCapture(e.pointerId);
      cv.classList.add("pointer-focus"); cv.focus({ preventScroll: true });   // for the keys, without the keyboard's focus ring
      const orbit = e.button === 2 || e.button === 1 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey;
      const [x, y] = at(e);
      drag = { orbit, x, y, grab: orbit ? null : cam().ground(x, y), trail: [[performance.now(), view.tx, view.ty]] };
      cv.classList.add(orbit ? "orbiting" : "panning"); e.preventDefault();
    });
    cv.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const [x, y] = at(e);
      if (drag.orbit) {
        view.heading += (x - drag.x) * 0.008;
        view.tilt = clampTilt(view.tilt - (y - drag.y) * 0.006);
      } else if (drag.grab) {
        const now = cam().ground(x, y);
        if (now) {
          view.tx += drag.grab[0] - now[0]; view.ty += drag.grab[1] - now[1];
          const t = performance.now();
          drag.trail.push([t, view.tx, view.ty]);
          while (drag.trail.length > 2 && t - drag.trail[0][0] > 100) drag.trail.shift();
        }
      }
      drag.x = x; drag.y = y;
      limits(); redraw();
    });
    const end = () => {
      // Let go while moving: it glides on, slowing. The speed is the average over the last 100 ms
      // (at least 30 ms of it), capped, so a quick flick doesn't throw it away.
      const tr = drag && !drag.orbit ? drag.trail : null, now = performance.now();
      const span = tr && tr.length > 1 ? now - tr[0][0] : 0;
      if (tr && span > 0 && now - tr[tr.length - 1][0] < 60) {
        const dt = Math.max(30, span), cap = view.dist * 0.0015;
        let v = [(tr[tr.length - 1][1] - tr[0][1]) / dt, (tr[tr.length - 1][2] - tr[0][2]) / dt];
        const sp = Math.hypot(v[0], v[1]);
        if (sp > cap) v = [(v[0] * cap) / sp, (v[1] * cap) / sp];
        let last = now;
        const step = (t) => {
          const dt = t - last; last = t;
          view.tx += v[0] * dt; view.ty += v[1] * dt; v = [v[0] * Math.pow(0.992, dt), v[1] * Math.pow(0.992, dt)];
          limits(); redraw();
          glide = Math.hypot(v[0], v[1]) * 16 > view.dist * 0.0005 ? requestAnimationFrame(step) : 0;
        };
        glide = requestAnimationFrame(step);
      }
      drag = null; cv.classList.remove("panning", "orbiting");
    };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end); cv.addEventListener("lostpointercapture", () => { if (drag) end(); });
    cv.addEventListener("contextmenu", (e) => e.preventDefault());
    cv.addEventListener("wheel", (e) => {
      e.preventDefault(); e.stopPropagation(); stopGlide();
      if (gest && e.ctrlKey) return;   // the pinch is already being handled as a gesture
      const dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const [x, y] = at(e);
      zoomAt(x, y, Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0015)));   // ctrl: a trackpad pinch
    }, { passive: false });
    cv.addEventListener("dblclick", (e) => {
      if (!take()) return;
      const gp = cam().ground(...at(e));
      if (gp) fly({ tx: gp[0], ty: gp[1], dist: view.dist * 0.45 }, 380);
    });
    cv.addEventListener("blur", () => cv.classList.remove("pointer-focus"));
    cv.addEventListener("keydown", (e) => {
      if (e.key === "Tab") cv.classList.remove("pointer-focus");
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] }[e.key];
      const centre = () => [cv.offsetWidth / 2, cv.offsetHeight / 2];
      if (e.key === "Home" || e.key === "0") reset();
      else if (arrows && take()) {
        stopGlide();
        if (e.shiftKey) { view.heading += arrows[0] * 0.12; view.tilt = clampTilt(view.tilt - arrows[1] * 0.08); }
        else {
          // Move along the ground: across the screen, or toward where the camera looks.
          const step = view.dist * 0.08, sh = Math.sin(view.heading), ch = Math.cos(view.heading);
          view.tx += (arrows[0] * ch + arrows[1] * sh) * step; view.ty += (-arrows[0] * sh + arrows[1] * ch) * step;
        }
        limits(); redraw();
      } else if (e.key === "+" || e.key === "=") zoomAt(...centre(), 0.8);
      else if (e.key === "-" || e.key === "_") zoomAt(...centre(), 1.25);
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    return { reset, zoomAt, home: homeBtn, compass, faceNorth };
  }

  window.WaverunnerRoute3D = { prepare, render, controls, camera, home };
})();
