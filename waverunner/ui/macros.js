/* The plugin's four macros (the website has none): a card of four knobs, and assign mode.

   A macro drives any continuous knob it's assigned to, by its own amount (-100% to +100% of the
   knob's travel), on top of where the knob is set. The plugin applies it (src/plugin/Macros.cpp);
   this page only shows it and edits the assignments:

     - Each macro knob is a host parameter: turning it here sends {type: "macro", i, value}.
     - "Assign" puts a macro in assign mode. Every knob it can drive gets a ring; dragging one sets
       how far the macro moves it ({type: "macroAmt", i, id, amt}), double-clicking or Delete
       removes it, and Esc or Assign again finishes. Knobs keep their own settings meanwhile.
     - A knob a macro drives shows the macro's reach as a thin arc outside its own, and a dot
       where the macros have taken it right now.
     - Outside assign mode, a knob that something drives says what, in a small tag by its dial
       (M1 for Macro 1, L2 for LFO 2, E1 for Mod envelope 1), and its tooltip spells it out with
       the amounts. Resting the pointer on a macro (or moving to it with the keyboard) lights up
       the knobs it drives.

   To know which parameter a knob is, it's found by its card and its label (knobId below); the
   page test checks every parameter a macro can drive is found exactly once. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const NS = "http://www.w3.org/2000/svg", COUNT = 4;
  const A0 = Math.PI * 0.75, SPAN = Math.PI * 1.5;
  const arc = (r, a0, a1) => {
    const p = (a) => [24 + r * Math.cos(a), 24 + r * Math.sin(a)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
  };
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

  let send = () => {};
  let targets = {};                               // id -> [min, max, curve (0 linear, 1 log, 2 squared)]
  let amounts = {};                               // id -> [a0, a1, a2, a3]
  const values = [0, 0, 0, 0];                   // the macro knobs
  const now = [0, 0, 0, 0];                      // and where LFOs or the mod envelope have taken them
  let assigning = -1;
  let names = ["", "", "", ""];                  // a preset's names for the macros ("" = "Macro N")
  const nameOf = (m) => names[m] || "Macro " + (m + 1);

  // ---- which parameter a knob is -------------------------------------------------------------
  const OSC_NAMES = ["Wander", "Heading", "Hills", "Longitude", "Elevation", "Latitude"];
  const SIMPLE = {
    global: { Position: "pos", Grain: "grain", Stagger: "pack", Glide: "glide", Master: "master", Drift: "analog" },
    osc: { Level: "Level", Pan: "Pan", Detune: "Detune", Width: "Width", Warp: "WarpAmt" },
    subnoise: { Sub: "sub", Noise: "noise", Color: "noiseColour" },
    filter: { Cutoff: "cutoff", Res: "res", Drive: "drive", "Key track": "keytrack", Vel: "velCut" },
    // The envelopes' knobs read A D S R Vel / Amt in the plugin (host.js); the website's names work too.
    "Amp envelope": { Attack: "env1A", Decay: "env1D", Sustain: "env1S", Release: "env1R", Vel: "velAmp", A: "env1A", D: "env1D", S: "env1S", R: "env1R" },
    "Mod envelope 1": { Attack: "env2A", Decay: "env2D", Sustain: "env2S", Release: "env2R", Amount: "env2Amt", A: "env2A", D: "env2D", S: "env2S", R: "env2R", Amt: "env2Amt" },
    "Mod envelope 2": { Attack: "env3A", Decay: "env3D", Sustain: "env3S", Release: "env3R", Amount: "env3Amt", A: "env3A", D: "env3D", S: "env3S", R: "env3R", Amt: "env3Amt" },
    lfo: { Rate: "Rate", Amount: "Amt" },
    // The effects, by the effect a card holds (its data-fx).
    "fx:dist": { Drive: "distDrive", Tone: "distTone", Mix: "distMix" },
    "fx:chorus": { Rate: "chorusRate", Depth: "chorusDepth", Mix: "chorusMix" },
    "fx:delay": { Time: "delayTime", Feedback: "delayFb", Mix: "delayMix" },
    "fx:reverb": { Size: "reverbSize", Damp: "reverbDamp", Mix: "reverbMix" },
    "fx:eq": { Low: "eqLow", Mid: "eqMid", High: "eqHigh" },
    "fx:phaser": { Rate: "phaserRate", Color: "phaserColor", Mix: "phaserMix" },
    "fx:flanger": { Rate: "flangerRate", Feedback: "flangerFb", Mix: "flangerMix" },
    "fx:crush": { Bits: "crushBits", Rate: "crushRate", Mix: "crushMix" },
    "fx:tape": { Wow: "tapeWow", Drive: "tapeDrive", Mix: "tapeMix" },
    "fx:comp": { Amount: "compAmount", Amt: "compAmount", Attack: "compAttack", Mix: "compMix" },
  };
  const isMacroKnob = (k) => !!k.closest(".macros");
  function knobId(k) {
    const label = k.querySelector(".k-label")?.textContent.trim();
    if (!label || isMacroKnob(k)) return null;
    if (k.dataset.pid) return k.dataset.pid;   // a chip in a title row says which it is
    if (k.dataset.notevalue) return null;      // a synced rate or time: a note value, not a smooth knob
    // A synced LFO rate or delay time is a note value, not a continuous knob.
    const top = k.querySelector(".k-dial")?.getAttribute("aria-valuemax");
    if (label === "Rate" && k.closest(".lfo") && top !== "20" || label === "Time" && k.closest(".fx") && top !== "2.4") return null;
    if (SIMPLE.global[label] && (k.closest("#syn-global-knobs, #master-slot") || label === "Drift" || label === "Stagger")) return SIMPLE.global[label];
    const osc = k.closest(".osc");
    if (osc) {
      const i = OSC_NAMES.indexOf(osc.querySelector(".pow")?.textContent.trim());
      return i >= 0 && SIMPLE.osc[label] ? "osc" + (i + 1) + SIMPLE.osc[label] : null;
    }
    const card = k.closest(".syn-card");
    if (!card) return null;
    const title = card.querySelector("h3")?.textContent.trim();
    if (card.classList.contains("subnoise")) return SIMPLE.subnoise[label] || null;
    if (card.classList.contains("filter")) return SIMPLE.filter[label] || null;
    if (card.classList.contains("lfo")) {
      const i = [...document.querySelectorAll("#syn-mods .syn-card.lfo, #syn-lfos .syn-card.lfo")].indexOf(card);
      return i >= 0 && SIMPLE.lfo[label] ? "lfo" + (i + 1) + SIMPLE.lfo[label] : null;
    }
    if (card.dataset.fx) return (SIMPLE["fx:" + card.dataset.fx] || {})[label] || null;
    return (SIMPLE[title] && SIMPLE[title][label]) || null;
  }
  function mapKnobs() {
    document.querySelectorAll("#synth .knob, #master-slot .knob").forEach((k) => {
      const dial = k.querySelector(".k-dial");
      if (!dial) return;
      const id = knobId(k);
      if (id && targets[id]) dial.dataset.param = id; else delete dial.dataset.param;
      k.classList.toggle("mappable", !!dial.dataset.param);
    });
    redrawAll();
  }

  // ---- a target's reach ------------------------------------------------------------------------
  const toN = (id, x) => {
    const [mn, mx, curve] = targets[id];
    if (curve === 1) return Math.log(x / mn) / Math.log(mx / mn);
    if (curve === 2) return 0.5 + 0.5 * Math.sign(x) * Math.sqrt(Math.abs(x) / mx);
    return (x - mn) / (mx - mn);
  };
  const fromN = (id, n) => {
    const [mn, mx, curve] = targets[id];
    if (curve === 1) return mn * Math.pow(mx / mn, n);
    if (curve === 2) { const s = 2 * n - 1; return Math.sign(s) * s * s * mx; }
    return mn + n * (mx - mn);
  };
  // A parameter where the macros (with any LFO or mod envelope on them) have it now, as the
  // engine plays it: the knob's place plus each macro's amount times its value, within the range.
  function modulated(id, base) {
    const a = amounts[id];
    if (!a || !targets[id]) return base;
    let sum = 0;
    for (let m = 0; m < COUNT; m++) sum += now[m] * (a[m] || 0);
    if (!sum) return base;
    const [mn, mx] = targets[id];
    return fromN(id, clamp(toN(id, clamp(base, Math.min(mn, mx), Math.max(mn, mx))) + sum, 0, 1));
  }
  // Something a macro drives may have moved: the page redraws what shows it (the wave pictures).
  const changed = () => { if (typeof window.WaverunnerMacros.onChange === "function") window.WaverunnerMacros.onChange(); };
  // A chip (a compact knob in an effect's title row) has no dial to draw on: a thin bar along its
  // bottom edge shows the macros' reach, with a dot where they have it now.
  function redrawChip(dial, kn) {
    const id = dial.dataset.param, a = id && amounts[id];
    const shown = a && (assigning >= 0 ? [assigning] : [0, 1, 2, 3]).filter((m) => a[m]);
    let bar = kn.querySelector(".k-chipbar");
    dial.classList.toggle("modded", !!(shown && shown.length));
    if (!shown || !shown.length) { if (bar) bar.remove(); return; }
    if (!bar) { bar = document.createElement("span"); bar.className = "k-chipbar"; bar.setAttribute("aria-hidden", "true"); bar.innerHTML = "<i></i><b></b>"; kn.appendChild(bar); }
    const n0 = clamp(toN(id, parseFloat(dial.getAttribute("aria-valuenow"))), 0, 1);
    let lo = n0, hi = n0, at = n0;
    for (const m of shown) { lo += Math.min(0, a[m]); hi += Math.max(0, a[m]); }
    for (let m = 0; m < COUNT; m++) at += now[m] * (a[m] || 0);
    lo = clamp(lo, 0, 1); hi = clamp(hi, 0, 1); at = clamp(assigning >= 0 ? n0 + a[assigning] : at, 0, 1);
    bar.firstChild.style.left = (lo * 100).toFixed(1) + "%"; bar.firstChild.style.width = ((hi - lo) * 100).toFixed(1) + "%";
    bar.lastChild.style.left = (at * 100).toFixed(1) + "%";
  }
  function redraw(dial) {
    const kn = dial.closest(".knob");
    if (kn && kn.classList.contains("chip")) { redrawChip(dial, kn); return; }
    const id = dial.dataset.param, svg = dial.querySelector("svg");
    if (!svg) return;
    let path = svg.querySelector(".k-mod"), dot = svg.querySelector(".k-moddot");
    const a = id && amounts[id];
    const shown = a && (assigning >= 0 ? [assigning] : [0, 1, 2, 3]).filter((m) => a[m]);
    dial.classList.toggle("modded", !!(shown && shown.length));
    if (!shown || !shown.length) { if (path) { path.remove(); dot.remove(); } return; }
    if (!path) {
      path = document.createElementNS(NS, "path"); path.setAttribute("class", "k-mod");
      dot = document.createElementNS(NS, "circle"); dot.setAttribute("class", "k-moddot"); dot.setAttribute("r", "2.6");
      svg.append(path, dot);
    }
    const n0 = clamp(toN(id, parseFloat(dial.getAttribute("aria-valuenow"))), 0, 1);
    let lo = n0, hi = n0, at = n0;
    for (const m of shown) { lo += Math.min(0, a[m]); hi += Math.max(0, a[m]); }
    for (let m = 0; m < COUNT; m++) at += now[m] * (a[m] || 0);
    lo = clamp(lo, 0, 1); hi = clamp(hi, 0, 1); at = clamp(at, 0, 1);
    path.setAttribute("d", hi - lo < 1e-3 ? "" : arc(23, A0 + SPAN * lo, A0 + SPAN * hi));
    const t = A0 + SPAN * (assigning >= 0 ? clamp(n0 + a[assigning], 0, 1) : at);
    dot.setAttribute("cx", (24 + 23 * Math.cos(t)).toFixed(2)); dot.setAttribute("cy", (24 + 23 * Math.sin(t)).toFixed(2));
  }
  function redrawAll() { document.querySelectorAll(".k-dial[data-param], .k-dial.modded").forEach(redraw); updateCounts(); updateTags(); }

  // ---- what drives a knob ----------------------------------------------------------------------
  const pct = (x) => Math.round(Math.abs(x) * 100) + "%";
  const signed = (x) => (x > 0 ? "+" : "\u2212") + pct(x);
  // Everything driving the parameter id: the macros (by their amounts), the LFOs (either way by
  // theirs) and the mod envelopes (one way), each with a short tag and a phrase for the tooltip.
  function drivers(id) {
    const out = [], a = amounts[id];
    if (a) for (let m = 0; m < COUNT; m++) if (a[m]) out.push({ kind: "macro", tag: "M" + (m + 1), text: names[m] ? `${names[m]} (Macro ${m + 1}, ${signed(a[m])})` : `Macro ${m + 1} (${signed(a[m])})` });
    if (srcPatch && PER_UNIT[id] !== undefined) {
      (srcPatch.lfo || []).forEach((L, i) => { if (L && L.dest === id && L.amt) out.push({ kind: "src", tag: "L" + (i + 1), text: `LFO ${i + 1} (\u00b1${pct(L.amt * PER_UNIT[id])})` }); });
      [srcPatch.env2, srcPatch.env3].forEach((E, i) => { if (E && E.dest === id && E.amt) out.push({ kind: "src", tag: "E" + (i + 1), text: `Mod envelope ${i + 1} (${signed(E.amt * PER_UNIT[id])})` }); });
    }
    return out;
  }
  const list = (xs) => (xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);
  // "Driven by Macro 1 (+35%) and LFO 2 (±40%)." for the tooltip and screen readers; "" if nothing.
  function drivenBy(id) { const d = id ? drivers(id) : []; return d.length ? `Driven by ${list(d.map((x) => x.text))}.` : ""; }
  function updateTags() {
    document.querySelectorAll("#synth .knob, #master-slot .knob").forEach((k) => {
      if (k.classList.contains("macro")) return;
      const dial = k.querySelector(".k-dial"), id = dial && dial.dataset.param, d = id ? drivers(id) : [];
      const key = d.map((x) => x.text).join(" ");
      let tag = k.querySelector(".k-by");
      if ((tag ? tag.dataset.key : "") === key) return;
      if (!d.length) { tag.remove(); k.classList.remove("driven"); }
      else {
        if (!tag) { tag = document.createElement("span"); tag.className = "k-by"; tag.setAttribute("aria-hidden", "true"); k.appendChild(tag); }
        tag.dataset.key = key;
        tag.replaceChildren(...d.map((x) => { const s = document.createElement("span"); s.className = "k-by-" + x.kind; s.textContent = x.tag; return s; }));
        k.classList.add("driven");
      }
      // Screen readers hear it with the knob's description.
      const tips = window.WaverunnerTips, base = (tips && dial.dataset.tip && tips.TIPS[dial.dataset.tip]) || "";
      const desc = [base, drivenBy(id)].filter(Boolean).join(" ");
      if (desc) dial.setAttribute("aria-description", desc); else dial.removeAttribute("aria-description");
    });
  }
  // A macro's knobs light up while the pointer rests on the macro, or it has the keyboard focus.
  let lit = -1;
  function light(m) {
    if (m === lit) return;
    lit = m;
    document.querySelectorAll(".knob.lit").forEach((k) => k.classList.remove("lit"));
    if (m < 0) return;
    for (const [id, a] of Object.entries(amounts)) if (a[m]) document.querySelectorAll(`.k-dial[data-param="${id}"]`).forEach((d) => d.closest(".knob")?.classList.add("lit"));
  }

  // ---- the LFOs and the mod envelope on Position, Cutoff and Resonance -------------------------
  // Their reach is a second, outer cream arc (the macros' is the cyan one inside it), and a dot
  // shows where the engine has the knob right now (the newest note's cutoff and resonance, which
  // also include key tracking and velocity). An LFO moves its target either way by its amount; the
  // mod envelope one way. Pitch, Volume and Pan have no knob of their own: their LFO cards show it.
  const PER_UNIT = { pos: 1, cutoff: 6 / Math.log2(1000), res: 1 };   // knob travel per unit (cutoff: 6 octaves of 10)
  let srcPatch = null, srcState = null;
  function drawSources() {
    if (!srcPatch) return;
    for (const dest of Object.keys(PER_UNIT)) {
      const dial = document.querySelector(`.k-dial[data-param="${dest}"]`), svg = dial && dial.querySelector("svg");
      if (!svg || !targets[dest]) continue;
      let lo = 0, hi = 0;
      for (const L of srcPatch.lfo || []) if (L && L.dest === dest && L.amt) { const a = Math.abs(L.amt) * PER_UNIT[dest]; lo -= a; hi += a; }
      for (const E of [srcPatch.env2, srcPatch.env3]) if (E && E.dest === dest && E.amt) { const a = E.amt * PER_UNIT[dest]; lo += Math.min(0, a); hi += Math.max(0, a); }
      let ring = svg.querySelector(".k-src"), dot = svg.querySelector(".k-srcdot");
      dial.classList.toggle("lfo-modded", hi - lo > 1e-3);
      if (hi - lo <= 1e-3) { if (ring) { ring.remove(); dot.remove(); } continue; }
      if (!ring) {
        ring = document.createElementNS(NS, "path"); ring.setAttribute("class", "k-src");
        dot = document.createElementNS(NS, "circle"); dot.setAttribute("class", "k-srcdot"); dot.setAttribute("r", "2.6");
        svg.append(ring, dot);
      }
      const n0 = clamp(toN(dest, parseFloat(dial.getAttribute("aria-valuenow"))), 0, 1), a0 = clamp(n0 + lo, 0, 1), a1 = clamp(n0 + hi, 0, 1);
      ring.setAttribute("d", a1 - a0 < 1e-3 ? "" : arc(26.5, A0 + SPAN * a0, A0 + SPAN * a1));
      // Where it is now: the newest note's (with key tracking and envelopes); in silence, the knob
      // as it plays (with any macro) and the modulation the plugin reports (the free-running LFOs),
      // so the dot moves with an LFO without a note, and with the knob while the host rests.
      const st = srcState, knob = parseFloat(dial.getAttribute("aria-valuenow"));
      const silent = (v) => (dest === "pos" ? v + (+st.posMod || 0) : dest === "cutoff" ? toN("cutoff", Math.max(targets.cutoff[0], modulated("cutoff", knob) * Math.pow(2, (+st.cutMod || 0) * 6))) : v + (+st.resMod || 0));
      const live = !st ? null : dest === "pos" ? silent(modulated("pos", knob))
        : st.voices ? (dest === "cutoff" ? (st.cut > 0 ? toN("cutoff", st.cut) : null) : st.res)
        : dest === "cutoff" ? silent() : silent(modulated("res", knob));
      dot.setAttribute("visibility", live == null ? "hidden" : "visible");
      if (live != null) { const t = A0 + SPAN * clamp(live, 0, 1); dot.setAttribute("cx", (24 + 26.5 * Math.cos(t)).toFixed(2)); dot.setAttribute("cy", (24 + 26.5 * Math.sin(t)).toFixed(2)); }
    }
  }

  // ---- the card --------------------------------------------------------------------------------
  const card = document.createElement("section");
  card.className = "syn-card macros";
  card.innerHTML = `<div class="card-head"><h3>Macros</h3><span class="m-hint">Click a name to assign</span></div><div class="knobs"></div>`;
  const knobs = [];
  for (let m = 0; m < COUNT; m++) {
    const wrap = document.createElement("div"); wrap.className = "knob macro";
    const dial = document.createElement("div");
    dial.className = "k-dial"; dial.tabIndex = 0; dial.setAttribute("role", "slider"); dial.id = "macro-" + (m + 1);
    dial.setAttribute("aria-valuemin", "0"); dial.setAttribute("aria-valuemax", "1"); dial.setAttribute("aria-labelledby", dial.id + "-l");
    dial.innerHTML = `<svg viewBox="0 0 48 48" aria-hidden="true"><path class="k-track" d="${arc(19, A0, A0 + SPAN)}"/><path class="k-val"/><line class="k-tick"/><circle class="k-moddot" r="2.6" visibility="hidden"/></svg>`;
    // The name is the macro's Assign button.
    const assign = document.createElement("button"); assign.type = "button"; assign.className = "k-label m-assign"; assign.id = dial.id + "-l";
    assign.setAttribute("aria-pressed", "false");
    assign.textContent = "Macro " + (m + 1);
    const out = document.createElement("span"); out.className = "k-out";
    const count = document.createElement("span"); count.className = "m-count"; count.setAttribute("aria-hidden", "true");
    assign.addEventListener("click", () => setAssigning(assigning === m ? -1 : m));
    wrap.append(dial, count, assign, out);
    card.querySelector(".knobs").appendChild(wrap);
    const show = () => {
      const v = values[m], a = A0 + SPAN * v;
      dial.querySelector(".k-val").setAttribute("d", v < 1e-3 ? "" : arc(19, A0, a));
      const tick = dial.querySelector(".k-tick");
      tick.setAttribute("x1", (24 + 9 * Math.cos(a)).toFixed(2)); tick.setAttribute("y1", (24 + 9 * Math.sin(a)).toFixed(2));
      tick.setAttribute("x2", (24 + 17 * Math.cos(a)).toFixed(2)); tick.setAttribute("y2", (24 + 17 * Math.sin(a)).toFixed(2));
      out.textContent = Math.round(v * 100) + "%";
      // An LFO or the mod envelope on this macro: a dot where it has taken it.
      const dot = dial.querySelector(".k-moddot"), moved = Math.abs(now[m] - v) > 0.003, t = A0 + SPAN * now[m];
      dot.setAttribute("visibility", moved ? "visible" : "hidden");
      dot.setAttribute("cx", (24 + 23 * Math.cos(t)).toFixed(2)); dot.setAttribute("cy", (24 + 23 * Math.sin(t)).toFixed(2));
      dial.setAttribute("aria-valuenow", v.toFixed(3)); dial.setAttribute("aria-valuetext", out.textContent);
    };
    const put = (v) => { values[m] = clamp(v, 0, 1); now[m] = values[m]; show(); send({ type: "macro", i: m, value: values[m] }); redrawAll(); changed(); };
    let drag = null;
    dial.addEventListener("pointerdown", (e) => { dial.setPointerCapture(e.pointerId); drag = { y: e.clientY, v: values[m] }; dial.focus(); e.preventDefault(); });
    dial.addEventListener("pointermove", (e) => { if (drag) put(drag.v + (drag.y - e.clientY) / (e.shiftKey ? 1000 : 180)); });
    const end = () => { drag = null; };
    dial.addEventListener("pointerup", end); dial.addEventListener("pointercancel", end);
    dial.addEventListener("dblclick", () => put(0));
    // Its value can be typed, like the synth's knobs.
    const typeIn = () => window.WaverunnerHost.editValue && window.WaverunnerHost.editValue(out, {
      name: "Macro " + (m + 1), min: 0, max: 1, fmt: (v) => Math.round(v * 100) + "%", put, back: () => dial.focus(),
      read: (t) => (t && !t.side && (t.unit === "" || t.unit === "%") ? [t.n / 100] : []) });
    out.classList.add("typable"); out.title = "Double-click to type a value";
    out.addEventListener("dblclick", (e) => { e.preventDefault(); typeIn(); });
    dial.addEventListener("wheel", (e) => { e.preventDefault(); put(values[m] - Math.sign(e.deltaY) * (e.shiftKey ? 0.002 : 0.02)); }, { passive: false });
    dial.addEventListener("keydown", (e) => {
      const d = { ArrowUp: 0.01, ArrowRight: 0.01, ArrowDown: -0.01, ArrowLeft: -0.01, PageUp: 0.1, PageDown: -0.1 }[e.key];
      if (d !== undefined) { put(values[m] + d * (e.shiftKey ? 0.2 : 1)); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === "Home" || e.key === "End") { put(e.key === "End" ? 1 : 0); e.preventDefault(); e.stopPropagation(); }
      else if (e.key === "Enter") { typeIn(); e.preventDefault(); e.stopPropagation(); }
    });
    wrap.addEventListener("pointerenter", () => { if (assigning < 0) light(m); });
    wrap.addEventListener("pointerleave", () => light(-1));
    wrap.addEventListener("focusin", () => { if (assigning < 0) light(m); });
    wrap.addEventListener("focusout", () => light(-1));
    knobs.push({ wrap, dial, show, assign, count, dragging: () => !!drag });
    show();
  }
  function updateCounts() {
    knobs.forEach((k, m) => {
      const n = Object.values(amounts).filter((a) => a[m]).length;
      k.count.textContent = n ? String(n) : "";
      k.assign.title = `Assign Macro ${m + 1}` + (names[m] ? `, ${names[m]}` : "") + (n ? ` (it drives ${n} knob${n > 1 ? "s" : ""})` : "");
    });
  }

  // ---- assign mode ------------------------------------------------------------------------------
  const say = (text) => window.WaverunnerHost && window.WaverunnerHost.say && window.WaverunnerHost.say(text);
  function setAssigning(m) {
    if (assigning >= 0) document.querySelectorAll(".k-dial[data-param]").forEach((d) => d.closest(".knob")?.refresh?.());
    assigning = m;
    light(-1);
    const main = document.querySelector("main");
    main.classList.toggle("assigning", m >= 0);
    knobs.forEach((k, i) => { k.assign.setAttribute("aria-pressed", String(i === m)); k.wrap.classList.toggle("active", i === m); });
    if (m >= 0) say(`${nameOf(m)}: drag a ringed knob to set its amount. Esc ends.`);
    else say("");
    redrawAll();
  }
  const amountText = (a) => `M${assigning + 1} ${a > 0 ? "+" : a < 0 ? "−" : ""}${Math.abs(Math.round(a * 100))}%`;
  function setAmount(dial, a) {
    const id = dial.dataset.param;
    a = Math.abs(a) < 0.005 ? 0 : clamp(a, -1, 1);
    amounts[id] = amounts[id] || [0, 0, 0, 0];
    amounts[id][assigning] = a;
    send({ type: "macroAmt", i: assigning, id, amt: a });
    changed();
    const out = dial.closest(".knob").querySelector(".k-out");
    if (out) out.textContent = amountText(a);
    redraw(dial);
    updateCounts();
  }
  const targetOf = (e) => (assigning >= 0 ? e.target.closest?.(".k-dial") : null);
  let adrag = null;
  document.addEventListener("pointerdown", (e) => {
    const dial = targetOf(e);
    if (!dial || dial.closest(".macros")) return;
    e.stopPropagation(); e.preventDefault();
    if (!dial.dataset.param) { say("A macro can only drive smooth knobs (not steps like octave, or note values)."); return; }
    adrag = { dial, y: e.clientY, a: (amounts[dial.dataset.param] || [])[assigning] || 0 };
    dial.setPointerCapture(e.pointerId);
    dial.focus();
  }, true);
  document.addEventListener("pointermove", (e) => {
    if (!adrag) return;
    e.stopPropagation();
    setAmount(adrag.dial, adrag.a + (adrag.y - e.clientY) / (e.shiftKey ? 1000 : 180));
  }, true);
  const endAssignDrag = (e) => { if (adrag) { e.stopPropagation(); adrag = null; } };
  document.addEventListener("pointerup", endAssignDrag, true);
  document.addEventListener("pointercancel", endAssignDrag, true);
  document.addEventListener("dblclick", (e) => {
    // While assigning, a knob's value shows the macro's amount on it: it isn't typed into.
    if (assigning >= 0 && e.target.closest?.(".k-out") && !e.target.closest(".macros")) { e.stopPropagation(); e.preventDefault(); return; }
    const dial = targetOf(e);
    if (!dial || dial.closest(".macros")) return;
    e.stopPropagation(); e.preventDefault();
    if (dial.dataset.param) setAmount(dial, 0);
  }, true);
  document.addEventListener("wheel", (e) => {
    const dial = targetOf(e);
    if (!dial || dial.closest(".macros") || !dial.dataset.param) return;
    e.stopPropagation(); e.preventDefault();
    setAmount(dial, ((amounts[dial.dataset.param] || [])[assigning] || 0) - Math.sign(e.deltaY) * 0.02);
  }, { capture: true, passive: false });
  document.addEventListener("keydown", (e) => {
    if (assigning < 0) return;
    if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); setAssigning(-1); return; }
    const dial = document.activeElement?.closest?.(".k-dial[data-param]");
    if (!dial || dial.closest(".macros")) return;
    const cur = (amounts[dial.dataset.param] || [])[assigning] || 0;
    const d = { ArrowUp: 0.01, ArrowRight: 0.01, ArrowDown: -0.01, ArrowLeft: -0.01, PageUp: 0.1, PageDown: -0.1 }[e.key];
    if (d !== undefined) { e.stopPropagation(); e.preventDefault(); setAmount(dial, cur + d); }
    else if (e.key === "Enter") { e.stopPropagation(); e.preventDefault(); }   // no typing a value while assigning
    else if (e.key === "Delete" || e.key === "Backspace") { e.stopPropagation(); e.preventDefault(); setAmount(dial, 0); }
  }, true);

  // A knob's own setting moving (automation, a preset, dragging it) moves its reach with it.
  new MutationObserver((list) => {
    let sources = false;
    for (const r of list) {
      if (!(r.target.classList && r.target.classList.contains("k-dial") && r.target.dataset.param)) continue;
      if (amounts[r.target.dataset.param]) redraw(r.target);
      if (PER_UNIT[r.target.dataset.param] !== undefined) sources = true;
    }
    if (sources) drawSources();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["aria-valuenow"] });

  // ---- from the plugin -------------------------------------------------------------------------
  window.WaverunnerMacros = {
    card,
    setSend(fn) { send = fn; },
    mount(where) { if (card.parentElement !== where) where.appendChild(card); },
    map() { mapKnobs(); drawSources(); },
    // The patch (for the LFOs' and the mod envelope's targets and amounts) and the engine's state.
    live(patch, state) { if (patch) srcPatch = patch; if (state) srcState = state; drawSources(); if (patch) updateTags(); },
    drivenBy,
    modulated,
    info(t) { targets = t || {}; mapKnobs(); },
    assignments(json) {
      amounts = {};
      let list = [];
      try { list = JSON.parse(json); } catch (err) { list = []; }
      (Array.isArray(list) ? list : []).forEach((ts, m) => (ts || []).forEach((t) => { (amounts[t.id] = amounts[t.id] || [0, 0, 0, 0])[m] = t.amt; }));
      if (assigning < 0 || !adrag) redrawAll();
      changed();
    },
    // The macro knobs' values, and the macros' values with any LFO or mod envelope on them.
    values(v, withMod) {
      if (!Array.isArray(v)) return;
      let moved = false;
      for (let m = 0; m < COUNT && m < v.length; m++) {
        const nowM = Array.isArray(withMod) && withMod[m] != null ? withMod[m] : v[m];
        if (knobs[m].dragging()) continue;
        if (Math.abs(values[m] - v[m]) > 1e-4 || Math.abs(now[m] - nowM) > 1e-4) { values[m] = v[m]; now[m] = nowM; knobs[m].show(); moved = true; }
      }
      if (moved) { redrawAll(); changed(); }
    },
    // Names for the macros (from a preset, or the project): shown as their labels.
    names(list) {
      names = [0, 1, 2, 3].map((m) => (Array.isArray(list) && typeof list[m] === "string" ? list[m].trim().slice(0, 24) : ""));
      knobs.forEach((k, m) => { k.assign.textContent = nameOf(m); k.assign.classList.toggle("named", !!names[m]); k.dial.setAttribute("aria-label", names[m] ? `Macro ${m + 1}, ${names[m]}` : `Macro ${m + 1}`); });
      updateCounts(); updateTags();
    },
    get nameList() { return names.slice(); },
    get assigning() { return assigning; },
    stop() { if (assigning >= 0) setAssigning(-1); },
  };
})();
