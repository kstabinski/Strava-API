/* The ⓘ panel: "How a race becomes a wavetable", the website's explainer (its figures and captions
   are synced from waverunner.html into site/explainer.html). It draws what the website's explainer
   script draws, the same way, but at the panel's own size so the type stays the size it is on the
   site, and only while the panel is open:

     the map:           the whole route, the stretch Position and Grain pick, and the straight line
                        from its start to its end that Bend and Heading are measured against;
     Bend, Heading, Hills  that stretch measured exactly as the synth builds them;
     Latitude, Longitude, Elevation  the whole run as one cycle, Position as a dashed line.

   It follows the synth: the run comes from "waverunner:run", Position and Grain (after modulation)
   from "waverunner:synth". */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const W = () => window.WaverunnerCore;
  const NS = "http://www.w3.org/2000/svg", POINTS = 90;
  let run = null, view = window.waverunnerSynthView || { pos: 0.35, grain: 0.05 }, open = false;

  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const pathOf = (pts) => { let d = "", pen = false; for (const p of pts) { if (!p) { pen = false; continue; } d += (pen ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); pen = true; } return d; };
  // An empty figure the size it's drawn at (1 unit = 1 CSS pixel).
  const canvas = (svg) => {
    const w = Math.max(1, svg.clientWidth), h = Math.max(1, svg.clientHeight);
    svg.replaceChildren();
    svg.setAttribute("viewBox", `0 0 ${w} ${h}`);
    return [w, h];
  };
  // The stretch the road oscillators read: it starts pos * (1 - grain) along the run.
  const stretch = () => { const w = Math.min(1, Math.max(0.001, view.grain)); const s = Math.min(1, Math.max(0, view.pos)) * (1 - w); return [s, s + w]; };

  // The map: the activity in 3D (route3d.js), framed on the section with some of the route either
  // side, the section lit and the dashed straight line from its start to its end, at their
  // heights, that Bend, Heading and Hills are measured against. Drag to turn it; double-click puts
  // it back.
  // Seen from higher than the header's view: the panel is tall.
  const MAP3D_YAW = 0, MAP3D_PITCH = 0.85;
  const map3d = { model: null, run: null, yaw: MAP3D_YAW, pitch: MAP3D_PITCH };
  function drawMap() {
    const R3 = window.WaverunnerRoute3D, cv = $("map3d");
    if (R3 && cv) {
      if (map3d.run !== run) { map3d.run = run; map3d.model = R3.prepare(run.track); }
      const [s0, s1] = stretch(), w = s1 - s0, m = Math.max(0.01, w * 0.3);
      R3.render(cv, map3d.model, { look: "ridge", yaw: map3d.yaw, pitch: map3d.pitch, s0, s1, chord: true, focus: [s0 - m, s1 + m], pad: 14, colors: window.WaverunnerHost && window.WaverunnerHost.sectionRGB ? { hi: window.WaverunnerHost.sectionRGB() } : undefined });
      const km = (v) => (v * run.km).toFixed(1);
      cv.setAttribute("aria-label", `The section from ${km(s0)} to ${km(s1)} km in 3D, lit, with the dashed straight line from its start to its end. Drag to turn it.`);
      return;
    }
    const svg = $("map"), [Wd, H] = canvas(svg), pad = 14, route = run.route;
    const shown = route.filter(Boolean), xs = shown.map((p) => p[0]), ys = shown.map((p) => p[1]);
    const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
    const sc = Math.min((Wd - 2 * pad) / (maxX - minX || 1), (H - 2 * pad) / (maxY - minY || 1));
    const ox = (Wd - (maxX - minX) * sc) / 2, oy = (H - (maxY - minY) * sc) / 2;
    const P = (p) => (p ? [ox + (p[0] - minX) * sc, H - oy - (p[1] - minY) * sc] : null);
    el("path", { d: pathOf(route.map(P)), fill: "none", stroke: "var(--route)", "stroke-width": 4, "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);
    const N = route.length - 1, [s0, s1] = stretch(), a = Math.round(s0 * N), b = Math.max(a + 1, Math.round(s1 * N));
    el("path", { d: pathOf(route.slice(a, b + 1).map(P)), fill: "none", stroke: "var(--accent)", "stroke-width": 5, "stroke-linecap": "round", "stroke-linejoin": "round" }, svg);
    const c0 = P(route[a]), c1 = P(route[b]);
    if (c0 && c1) {
      el("line", { x1: c0[0], y1: c0[1], x2: c1[0], y2: c1[1], stroke: "var(--muted)", "stroke-width": 1.4, "stroke-dasharray": "5 4" }, svg);
      el("circle", { cx: c0[0], cy: c0[1], r: 3.5, fill: "var(--fg)" }, svg);
    }
    const st = P(route[0]);
    if (!st) return;
    el("circle", { cx: st[0], cy: st[1], r: 6, fill: "var(--panel)", stroke: "var(--fg)", "stroke-width": 2 }, svg);
    const right = st[0] > Wd - 60;
    el("text", { x: st[0] + (right ? -10 : 10), y: st[1] + 4, "text-anchor": right ? "end" : "start" }, svg).textContent = "start";
  }

  function lineChart(svg, xs, ys, color, opts = {}) {
    const [Wd, H] = canvas(svg), L = 40, R = 8, T = 8, B = 20;
    const lo = Math.min(...ys, opts.zero ? 0 : Infinity), hi = Math.max(...ys, opts.zero ? 0 : -Infinity);
    const span = hi - lo || 1, xmax = xs[xs.length - 1] || 1;
    const X = (x) => L + (x / xmax) * (Wd - L - R), Y = (y) => T + (1 - (y - lo) / span) * (H - T - B);
    [lo, hi].forEach((v) => {
      el("line", { x1: L, y1: Y(v), x2: Wd - R, y2: Y(v), stroke: "var(--grid)" }, svg);
      el("text", { x: L - 6, y: Y(v) + 4, "text-anchor": "end" }, svg).textContent = Math.round(v);
    });
    if (opts.zero) el("line", { x1: L, y1: Y(0), x2: Wd - R, y2: Y(0), stroke: "var(--muted)", "stroke-dasharray": "4 3" }, svg);
    if (opts.slope) {
      const a = ys[0], b = ys[ys.length - 1], line = xs.map((x) => a + (b - a) * (x / xmax));
      const area = xs.map((x, k) => [X(x), Y(ys[k])]).concat(xs.slice().reverse().map((x, k) => [X(x), Y(line[xs.length - 1 - k])]));
      el("path", { d: pathOf(area) + "Z", fill: "var(--hill-fill)", stroke: "none" }, svg);
      el("line", { x1: X(0), y1: Y(a), x2: X(xmax), y2: Y(b), stroke: "var(--muted)", "stroke-dasharray": "4 3" }, svg);
    }
    el("path", { d: pathOf(xs.map((x, k) => [X(x), Y(ys[k])])), fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round" }, svg);
    el("text", { x: L, y: H - 5 }, svg).textContent = "0 m";
    el("text", { x: Wd - R, y: H - 5, "text-anchor": "end" }, svg).textContent = Math.round(xmax) + " m along";
  }

  // Bend, Heading and Hills for the current stretch, measured exactly as the synth builds them.
  function drawIngredients() {
    if (!run.raw) run.raw = W().resample(run.track.lat, run.track.lng, run.track.alt);
    const r = run.raw, n = r.n, [s0, s1] = stretch();
    let a = Math.floor(s0 * n), b = Math.min(Math.floor(s1 * n), n);
    if (b - a < 4) { b = Math.min(n, a + 4); a = b - 4; }
    const side = W().sideOf(r.X, r.Y, a, b), turn = W().detrend(r.heading.subarray(a, b));
    const k = Array.from({ length: POINTS }, (_, i) => Math.floor(i * (b - a - 1) / (POINTS - 1)));
    const along = k.map((i) => r.u[a + i] - r.u[a]);
    lineChart($("ing-bend"), along, k.map((i) => side[i]), "var(--bend)", { zero: true });
    lineChart($("ing-turn"), along, k.map((i) => turn[i] * 180 / Math.PI), "var(--turn)", { zero: true });
    lineChart($("ing-hill"), along, k.map((i) => r.A[a + i]), "var(--hill)", { slope: true });
  }

  function drawAxis(svg, f, color) {
    const [Wd, H] = canvas(svg), mid = H / 2, amp = H / 2 - 8, x = view.pos * Wd;
    el("line", { x1: 0, y1: mid, x2: Wd, y2: mid, stroke: "var(--grid)", "stroke-width": 1 }, svg);
    el("path", { d: pathOf(f.map((v, j) => [(j / (f.length - 1)) * Wd, mid - v * amp])), fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round" }, svg);
    el("line", { x1: x, y1: 4, x2: x, y2: H - 4, stroke: "var(--ink-soft)", "stroke-width": 1.2, "stroke-dasharray": "3 3" }, svg);
  }

  function render() {
    if (!open || !run || !run.route) return;
    drawMap();
    drawIngredients();
    drawAxis($("axis-lon"), run.axes.lon, "var(--lon)");
    drawAxis($("axis-ele"), run.axes.ele, "var(--ele)");
    drawAxis($("axis-lat"), run.axes.lat, "var(--lat)");
    $("ele-note").hidden = run.hasEle !== false;
  }
  let queued = false;
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; render(); }); } };
  window.addEventListener("waverunner:synth", (e) => { view = e.detail; schedule(); });
  window.addEventListener("waverunner:run", (e) => { run = e.detail; schedule(); });

  // ---- the panel ------------------------------------------------------------------------------
  const panel = $("explain"), button = $("explain-open");
  // Each figure sits in a frame the layout sizes, and fills it. (A figure sized by its own viewBox,
  // which is set from its size, feeds back in WebKit and grows without end.)
  for (const id of ["map", "ing-bend", "ing-turn", "ing-hill", "axis-lon", "axis-ele", "axis-lat"]) {
    const svg = $(id), frame = document.createElement("div");
    frame.className = "fig fig-" + id;
    svg.before(frame); frame.append(svg);
    svg.setAttribute("preserveAspectRatio", "none");
  }
  // The flat map gives way to the 3D one (the website keeps its flat map).
  if (window.WaverunnerRoute3D) {
    const cv = document.createElement("canvas");
    cv.id = "map3d"; cv.setAttribute("role", "img"); cv.tabIndex = 0;
    $("map").hidden = true; $("map").after(cv);
    let drag = null;
    cv.addEventListener("pointerdown", (e) => { cv.setPointerCapture(e.pointerId); drag = { x: e.clientX, y: e.clientY }; e.preventDefault(); });
    cv.addEventListener("pointermove", (e) => { if (!drag) return; map3d.yaw += (e.clientX - drag.x) * 0.012; map3d.pitch = Math.min(1.3, Math.max(0.15, map3d.pitch + (e.clientY - drag.y) * 0.006)); drag = { x: e.clientX, y: e.clientY }; schedule(); });
    const end = () => { drag = null; };
    cv.addEventListener("pointerup", end); cv.addEventListener("pointercancel", end); cv.addEventListener("lostpointercapture", end);
    cv.addEventListener("dblclick", () => { map3d.yaw = MAP3D_YAW; map3d.pitch = MAP3D_PITCH; schedule(); });
    cv.addEventListener("keydown", (e) => {
      const d = { ArrowLeft: -0.15, ArrowRight: 0.15 }[e.key];
      if (d) { map3d.yaw += d; schedule(); e.preventDefault(); e.stopPropagation(); }
    });
  }
  // The activity oscillators' captions are just their names on the site (the figure explains them):
  // here they also say what each is, as the oscillator cards used to.
  function describe() {
    const what = {};
    document.querySelectorAll("#syn-oscs > .osc").forEach((o) => {
      const name = o.querySelector(".pow")?.textContent.trim(), sub = o.querySelector(".osc-sub")?.textContent;
      if (name && sub) what[name] = sub;
    });
    panel.querySelectorAll(".trio .cap").forEach((cap) => {
      const name = cap.querySelector("b")?.textContent;
      if (!name || !what[name] || cap.querySelector(".cap-what")) return;
      const s = document.createElement("span"); s.className = "cap-what";
      s.textContent = ": " + what[name].charAt(0).toLowerCase() + what[name].slice(1);
      cap.append(s);
    });
  }
  function show(on) {
    open = on;
    panel.hidden = !on;
    button.setAttribute("aria-expanded", String(on));
    document.querySelector("main").classList.toggle("explaining", on);
    if (on) {
      // Below the header, so Position and Grain stay in reach while you watch.
      const head = document.querySelector(".syn-head"), main = document.querySelector("main");
      let top = 0;
      for (let n = head; n && n !== main; n = n.offsetParent) top += n.offsetTop;
      panel.style.top = top + head.offsetHeight + 6 + "px";
      describe();
      run = run || window.waverunnerRun || null;
      view = window.waverunnerSynthView || view;
      render();
      $("explain-close").focus();
    }
  }
  window.WaverunnerExplainer = {
    toggle: () => show(!open),
    close: () => { if (open) { show(false); button.focus(); } },
    get open() { return open; },
  };
  button.addEventListener("click", () => show(!open));
  $("explain-close").addEventListener("click", () => window.WaverunnerExplainer.close());
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); window.WaverunnerExplainer.close(); } });
  new ResizeObserver(schedule).observe(panel);
})();
