/* The plugin window: the synth interface shared with the website (web/), driven by the plugin.

   The synth's code (waverunner-synth-ui.js) looks for window.WaverunnerHost. When it's there, the
   synth sends its engine messages to the plugin instead of the browser's audio, keeps its patch
   and presets in the plugin, and takes patches from the host (automation, undo, a reopened
   project). This file adds what only the plugin has: the activity menu and your activity files,
   the 3D header, the elevation profile, the level meter, the effects' pictures and order, presets
   as files with their macros and activity, Undo, and the window's size.

   Messages, all on the event "waverunner" (src/plugin/UiBridge.cpp):
     page -> plugin   ready, params {json}, noteOn {note, vel}, noteOff {note}, allOff,
                      bend {value}, wheel {value}, macro {i, value}, macroSet {map, values, names},
                      macroAmt {i, id, amt}, activity {id}, activityTrack {label, km, track},
                      activities, activityLoad/Save/Delete {name}, activityRename {name, to},
                      activityReveal {name}, chooseGpx, gpxText {name, text}, presetSave {name,
                      preset}, presetDelete {name}, presetImport {name, text}, presetReveal {name},
                      store {key, value}, uiSize {scale}
     plugin -> page   state {pos, voices, lfos, envs, notes, vels, peak, macros, macrosNow, ...},
                      patch {json}, activity {id, label, km, saved, track?}, activities {list},
                      macroInfo {targets}, macroMap {map, names}, presetImported {name, preset},
                      status {text, error}, uiSize {scale}
*/
(() => {
  "use strict";
  const J = window.__JUCE__ || null;
  const backend = J && J.backend;
  const init = (J && J.initialisationData) || {};
  const first = (k) => (Array.isArray(init[k]) ? init[k][0] : undefined);
  const toPlugin = (msg) => { if (backend) backend.emitEvent("waverunner", msg); };
  const $ = (id) => document.getElementById(id);
  // In a web browser (the website), browser.js stands in for the plugin: the sound is the
  // JavaScript engine, and the computer keyboard, MIDI and a BPM knob play and time it.
  const BROWSER = !!(J && J.browser);
  if (BROWSER) document.documentElement.classList.add("browser");

  const STORE = "waverunner-synth-v1";   // the website's key for the current patch
  let stored = {};                       // user presets, kept by the plugin in a file
  try { stored = JSON.parse(first("storage") || "{}") || {}; } catch (e) { stored = {}; }
  let patchJson = first("patch") || null;   // the plugin's current patch
  let lastPatch = null;                      // the patch as the knobs last set it
  let wholePatch = false;                    // Randomize or a preset is replacing the patch (for Undo)
  try { lastPatch = JSON.parse(patchJson); } catch (e) { lastPatch = null; }

  // ---- your presets: files (src/plugin/PresetFiles.cpp) -------------------------------------------
  // The website keeps your presets as one JSON object in its storage ({name: patch}); here each is a
  // file in Documents/Waverunner/Presets, holding the patch, its macros, its activity and a category.
  // The synth's own code is left as it is: reading that object reads the files, and writing it
  // saves (or deletes) the ones that changed.
  const USER_PRESETS = "waverunner-user-presets";
  const PRESET_EXTRAS = ["macros", "activity", "author", "category", "notes"];
  const parsed = (k, fallback) => { try { return JSON.parse(first(k) || "null") || fallback; } catch (e) { return fallback; } };
  const presetFiles = parsed("presets", {});
  const flatPreset = (f) => { const o = { ...(f.patch || {}) }; for (const k of PRESET_EXTRAS) if (f[k] !== undefined) o[k] = f[k]; return o; };
  const filePreset = (name, o) => { const f = { format: "waverunner-preset", version: 1, name, patch: {} }; for (const [k, v] of Object.entries(o || {})) (PRESET_EXTRAS.includes(k) ? f : f.patch)[k] = v; return f; };
  const userPresetsJson = () => JSON.stringify(Object.fromEntries(Object.entries(presetFiles).map(([n, f]) => [n, flatPreset(f)])));
  function setUserPresets(json) {
    let next; try { next = JSON.parse(json) || {}; } catch (e) { return; }
    const prev = JSON.parse(userPresetsJson());
    for (const [n, o] of Object.entries(next)) if (JSON.stringify(prev[n]) !== JSON.stringify(o)) {
      presetFiles[n] = filePreset(n, o);
      toPlugin({ type: "presetSave", name: n, preset: JSON.stringify(presetFiles[n]) });
    }
    for (const n of Object.keys(prev)) if (!(n in next)) { delete presetFiles[n]; toPlugin({ type: "presetDelete", name: n }); }
  }

  // The section's color (the lit stretch in the 3D view, the profile and the explainer's map), from
  // the stylesheet's --section-rgb ("r,g,b").
  const sectionRGB = () => getComputedStyle(document.documentElement).getPropertyValue("--section-rgb").trim() || "224,138,60";
  const host = (window.WaverunnerHost = {
    sectionRGB,
    factoryPresets: parsed("factory", []),   // presets/*.waverunner, in menu order
    grainMax: 1,   // Grain goes up to the whole run here (the website stops at 40%)
    macroDests: true,   // the LFOs and the mod envelope can turn the macros
    typedValues: true,  // double-click a knob's value to type one
    oscOrder: [0, 1, 2, 5, 3, 4],   // the cards as shown here: Latitude before Longitude (lists follow it)
    computerKeyboard: BROWSER,   // in the plugin, notes come only from the host (Ableton's own computer keyboard included)
    midi: BROWSER,               // Connect MIDI (the plugin gets MIDI from the host)
    bpmKnob: BROWSER,            // the plugin follows the host's tempo
    // A parameter as the engine plays it, with the macros (and any LFO on them): the wave pictures use it.
    modulated: (id, base) => (window.WaverunnerMacros ? window.WaverunnerMacros.modulated(id, base) : base),
    send(m) {
      if (m.type === "params") {
        const { cap, ...p } = m.p, edited = !wholePatch && lastPatch && JSON.stringify(p) !== JSON.stringify(lastPatch);
        lastPatch = p; queuePictures(); toPlugin({ type: "params", json: JSON.stringify(m.p) });
        if (edited) undo.forget();   // a knob turned since: Undo would lose it, so it's withdrawn
      }
      else if (BROWSER || (m.type !== "tables" && m.type !== "curves")) toPlugin(m);   // the plugin builds its own
    },
    storage: {
      getItem: (k) => (k === STORE ? patchJson : k === USER_PRESETS ? userPresetsJson() : Object.prototype.hasOwnProperty.call(stored, k) ? stored[k] : null),
      setItem: (k, v) => {
        if (k === STORE) { patchJson = String(v); return; }   // the patch lives in the plugin's parameters
        if (k === USER_PRESETS) { setUserPresets(String(v)); return; }   // your presets are files
        stored[k] = String(v);
        toPlugin({ type: "store", key: k, value: String(v) });
      },
    },
    onState: null,   // set by the synth
    setPatch: null,  // set by the synth
  });

  // The synth builds wavetables for its oscillator displays in a Worker. Web views in plugins
  // can't always start workers from the plugin's own pages, so run the same script on the page.
  class InlineWorker {
    constructor(url) {
      this.onmessage = null;
      this.ready = fetch(String(url).split("/").pop()).then((r) => {
        if (!r.ok) throw new Error("couldn't load " + url);
        return r.text();
      }).then((src) => {
        const scope = { WaverunnerCore: window.WaverunnerCore };
        const reply = (m) => setTimeout(() => this.onmessage && this.onmessage({ data: m }), 0);
        // eslint-disable-next-line no-new-func
        const make = new Function("self", "importScripts", "postMessage", "let onmessage;\n" + src + "\nreturn (data) => onmessage({ data });");
        this.deliver = make(scope, () => {}, reply);
      });
    }
    postMessage(data) { this.ready.then(() => setTimeout(() => this.deliver(data), 0)); }
    terminate() {}
  }
  if (!BROWSER) window.Worker = InlineWorker;

  // ---- the activity --------------------------------------------------------------------------------
  // current: "id:<built-in id>", or "gpx" for your own (saved: its name among your activities).
  let runs = [], gpx = null, gpxCount = 0, current = "", saved = "", activities = [];
  const W = () => window.WaverunnerCore;
  // One menu for the activity: the built-in ones, then yours (saved in Documents/Waverunner/
  // Activities: any GPX you load goes there), one playing that isn't saved (from a preset), loading
  // a GPX, and naming, saving or deleting the one playing.
  const LOAD = "load-gpx", MANAGE = "manage-activity";
  const actKey = (name) => "act:" + name;
  const KINDS = [["race", "Races"], ["ride", "Rides"], ["hike", "Hikes"]];
  function fillActivities() {
    const sel = $("activity");
    sel.textContent = "";
    const group = (label) => { const g = document.createElement("optgroup"); g.label = label; sel.appendChild(g); return g; };
    const option = (parent, value, text) => { const o = document.createElement("option"); o.value = value; o.textContent = text; parent.appendChild(o); };
    // The built-in runs, grouped by kind as on the website (races, rides, hikes), each alphabetical.
    for (const [kind, label] of KINDS) {
      const mine = runs.filter((r) => (KINDS.some(([k]) => k === r.kind) ? r.kind : "race") === kind)
        .sort((a, b) => a.day.localeCompare(b.day, undefined, { numeric: true }));
      if (!mine.length) continue;
      const g = group(label);
      for (const r of mine) { option(g, "id:" + r.id, r.day); g.lastChild.title = r.fullName || r.day; }
    }
    const yours = group("Your activities");
    for (const name of activities) option(yours, actKey(name), name);
    if (gpx && current === "gpx" && !saved) option(yours, "gpx", `${gpx.day} (not saved)`);
    option(yours, LOAD, "Load a GPX file\u2026");
    if (current === "gpx") option(yours, MANAGE, saved ? `Rename or delete \u201c${saved}\u201d\u2026` : "Save this activity\u2026");
    sel.value = current === "gpx" && saved ? actKey(saved) : current;
    fitActivityMenu();
  }
  // A menu is as wide as its longest choice; this one is as wide as the run it shows, so the
  // chevron sits right after the name.
  const measure = document.createElement("canvas").getContext("2d");
  function fitActivityMenu() {
    const sel = $("activity"), o = sel.options[sel.selectedIndex];
    if (!o) return;
    const c = getComputedStyle(sel);
    measure.font = `${c.fontWeight} ${c.fontSize} ${c.fontFamily}`;
    const pad = parseFloat(c.paddingLeft) + parseFloat(c.paddingRight) + parseFloat(c.borderLeftWidth) + parseFloat(c.borderRightWidth);
    sel.style.width = Math.ceil(measure.measureText(o.textContent).width + pad + 2) + "px";
  }
  if (document.fonts) document.fonts.ready.then(fitActivityMenu);
  function showActivity(m) {
    let run;
    if (!m.id && m.track) {
      const track = W().decodeTrack(JSON.parse(m.track));
      run = W().buildRun(track, "gpx-" + ++gpxCount, m.label || "Your activity", "your file");
      run.track = track;
      gpx = run;
    } else {
      run = runs.find((r) => r.id === m.id);
      if (!run) return;
      if (!run.route) Object.assign(run, W().buildRun(run.track, run.id, run.day, run.where));
    }
    current = m.id ? "id:" + m.id : "gpx";
    saved = m.id ? "" : m.saved || "";
    if (!m.id && m.track) activity.noteGpx(m);
    window.waverunnerRun = run;
    fillActivities();
    say("");
    window.dispatchEvent(new CustomEvent("waverunner:run", { detail: run }));
    setProfile(run);
  }
  function say(text, error) {
    const s = $("status-text");
    s.textContent = text;
    s.title = text;
    s.classList.toggle("err", !!error);
  }

  // ---- notes from Ableton on the piano --------------------------------------------------------
  let lit = new Set();
  function showKeys(notes, vels) {
    // How hard each was played shades it (the website's --v, as for keys played in the window).
    notes.forEach((n, i) => { const k = document.querySelector(`.key[data-note="${n}"]`); if (k) k.style.setProperty("--v", vels && vels[i] != null ? vels[i] : 1); });
    const now = new Set(notes);
    for (const n of lit) if (!now.has(n)) { const k = document.querySelector(`.key[data-note="${n}"]`); if (k) k.classList.remove("midi"); }
    for (const n of now) if (!lit.has(n)) { const k = document.querySelector(`.key[data-note="${n}"]`); if (k) k.classList.add("midi"); }
    lit = now;
  }

  // ---- the route band: the run's elevation profile with the grain window --------------------------
  // The whole run, start to finish, as height over distance. The stretch the road oscillators are
  // built from (Position and Grain, after modulation) is lit amber, and the dot marks Position, the
  // same spot as the dot on the map. Redrawn whenever the synth reports a new position or grain.
  const profile = { run: null, d: null, a: null, lo: 0, hi: 1, total: 0, flat: false };
  function setProfile(run) {
    if (!run.raw) run.raw = W().resample(run.track.lat, run.track.lng, run.track.alt);
    const r = run.raw, N = 600, d = new Float64Array(N), a = new Float64Array(N);
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < N; i++) {
      const j = Math.round((i / (N - 1)) * (r.n - 1));
      d[i] = r.u[j] / r.total; a[i] = r.A[j];
      lo = Math.min(lo, a[i]); hi = Math.max(hi, a[i]);
    }
    const flat = run.track.hasEle === false || hi - lo < 0.5;
    if (hi - lo < 8) { const mid = (hi + lo) / 2; lo = mid - 4; hi = mid + 4; }   // don't blow up GPS noise on a flat run
    Object.assign(profile, { run, d, a, lo, hi, total: r.total, flat });
    $("elev-range").textContent = flat ? "no elevation in this file" : `${Math.round(Math.min(...a))}\u2013${Math.round(Math.max(...a))} m`;
    drawProfile();
  }
  function niceStep(km) {
    for (const s of [0.5, 1, 2, 5, 10, 20, 50, 100]) if (km / s <= 6) return s;
    return 200;
  }
  function drawProfile() {
    const cv = $("profile"), p = profile;
    if (!cv || !p.run) return;
    const box = cv.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const W = Math.max(1, Math.round(box.width * dpr)), H = Math.max(1, Math.round(box.height * dpr));
    if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const g = cv.getContext("2d"), k = W / cv.clientWidth;   // canvas pixels per CSS pixel
    g.setTransform(k, 0, 0, k, 0, 0);
    const w = cv.clientWidth, h = cv.clientHeight, top = 8, axis = 15, base = h - axis;
    const view = window.waverunnerSynthView || { pos: 0.35, grain: 0.05 };
    const gw = Math.min(1, view.grain), s = view.pos * (1 - gw), e = s + gw;
    const km = p.total / 1000;
    $("stretch-km").textContent = `${(s * km).toFixed(2)}\u2013${(e * km).toFixed(2)} km`;
    const x = (f) => f * w, y = (v) => (p.flat ? base - (base - top) * 0.18 : base - ((v - p.lo) / (p.hi - p.lo)) * (base - top));
    g.clearRect(0, 0, w, h);
    const curve = () => { g.beginPath(); for (let i = 0; i < p.d.length; i++) { const X = x(p.d[i]), Y = y(p.a[i]); i ? g.lineTo(X, Y) : g.moveTo(X, Y); } };
    const area = () => { curve(); g.lineTo(w, base); g.lineTo(0, base); g.closePath(); };
    // The whole run, quietly.
    area(); g.fillStyle = "rgba(194,171,148,0.10)"; g.fill();
    curve(); g.strokeStyle = "rgba(194,171,148,0.5)"; g.lineWidth = 1.25; g.stroke();
    // The grain window: a lit column, and the stretch of road inside it in amber.
    g.save();
    g.beginPath(); g.rect(x(s), 0, Math.max(1, x(e) - x(s)), base); g.clip();
    const sec = sectionRGB();
    g.fillStyle = `rgba(${sec},0.07)`; g.fillRect(0, 0, w, base);
    area(); g.fillStyle = `rgba(${sec},0.32)`; g.fill();
    curve(); g.strokeStyle = `rgb(${sec})`; g.lineWidth = 2; g.stroke();
    g.restore();
    g.strokeStyle = `rgba(${sec},0.55)`; g.lineWidth = 1;
    for (const f of [s, e]) { g.beginPath(); g.moveTo(Math.round(x(f)) + 0.5, top - 4); g.lineTo(Math.round(x(f)) + 0.5, base); g.stroke(); }
    // The dot: where the stretch starts (where the road oscillators start reading), the same spot
    // as the dot on the map.
    let i = 0; while (i < p.d.length - 1 && p.d[i] < s) i++;
    g.fillStyle = "#f3e6d6"; g.beginPath(); g.arc(x(s), y(p.a[i]), 3.2, 0, Math.PI * 2); g.fill();
    // Distance along the bottom.
    const step = niceStep(km);
    g.fillStyle = "#937c66"; g.strokeStyle = "rgba(147,124,102,0.45)"; g.font = "11px ui-monospace, 'SF Mono', Menlo, Consolas, monospace"; g.textBaseline = "alphabetic";
    g.beginPath(); g.moveTo(0, base + 0.5); g.lineTo(w, base + 0.5); g.stroke();
    for (let t = step; t < km - step * 0.3; t += step) {
      const X = Math.round(x(t / km)) + 0.5;
      g.beginPath(); g.moveTo(X, base); g.lineTo(X, base + 3); g.stroke();
      const label = (step < 1 ? t.toFixed(1) : String(t)) + (t === step ? " km" : "");
      g.textAlign = "center"; g.fillText(label, X, h - 2);
    }
  }
  window.addEventListener("waverunner:synth", () => drawProfile());

  // ---- the output: level meter -----------------------------------------------------------------
  // Each channel's peak (top: 0 dB, bottom: -60 dB), with a peak marker that falls back.
  const meter = { hold: [-60, -60], shown: [-60, -60] };
  function showOutput(peak) {
    for (let c = 0; c < 2; c++) {
      const db = Math.max(-60, 20 * Math.log10(Math.max(peak[c], 1e-6)));
      meter.shown[c] = Math.max(db, meter.shown[c] - 1.5);          // falls about 45 dB a second
      meter.hold[c] = db >= meter.hold[c] ? db : meter.hold[c] - 0.4;
      const bar = $(c ? "meter-r" : "meter-l");
      bar.style.setProperty("--lvl", ((meter.shown[c] + 60) / 60).toFixed(3));
      bar.style.setProperty("--hold", ((Math.max(-60, meter.hold[c]) + 60) / 60).toFixed(3));
      bar.classList.toggle("clip", meter.hold[c] > -0.5);
    }
    describeOutput();
  }
  // A text equivalent, for screen readers: about once a second the meter's peaks become its label
  // (read when someone reaches it, never announced).
  let described = 0;
  const dbText = (db) => (db <= -59.5 ? "silent" : db > -0.5 ? "clipping" : "\u2212" + Math.round(-db) + " dB");
  function describeOutput() {
    const now = performance.now();
    if (now - described < 1000) return;
    described = now;
    const [l, r] = meter.hold.map((v) => Math.max(-60, v));
    const lvl = l <= -59.5 && r <= -59.5 ? "silent" : `left ${dbText(l)}, right ${dbText(r)}`;
    document.querySelector(".output .meter").setAttribute("aria-label", "Output level, peak: " + lvl);
  }

  // Puts a menu's options into labeled groups, in the order given (options in no group, like Off,
  // stay first). The selection is kept: it's by value.
  function groupOptions(sel, groups) {
    if (sel.querySelector("optgroup")) return;
    const value = sel.value, byValue = new Map([...sel.options].map((o) => [o.value, o]));
    for (const [label, values] of groups) {
      const g = document.createElement("optgroup");
      g.label = label;
      for (const v of values) if (byValue.has(v)) g.appendChild(byValue.get(v));
      if (g.children.length) sel.appendChild(g);
    }
    sel.value = value;
  }

  // ---- the header map's marks ----------------------------------------------------------------
  // As in the explainer: the dot sits where the stretch starts (where the road oscillators start
  // reading), and a dashed line joins the stretch's ends (what Wander and Heading are measured
  // against). Both are taken from the stretch the synth highlights, whenever it moves.
  const SVG = "http://www.w3.org/2000/svg";
  function markMap() {
    const svg = $("syn-map"), hi = svg && svg.querySelector(".m-hi");
    if (!hi) return;
    let chord = svg.querySelector(".m-chord"), dot = svg.querySelector(".m-pdot");
    if (!chord) { chord = document.createElementNS(SVG, "line"); chord.setAttribute("class", "m-chord"); svg.appendChild(chord); }
    if (!dot) { dot = document.createElementNS(SVG, "circle"); dot.setAttribute("class", "m-pdot"); svg.appendChild(dot); }
    const n = (hi.getAttribute("d") || "").match(/-?\d+(?:\.\d+)?/g);
    if (!n || n.length < 4) return;
    const [x0, y0, x1, y1] = [n[0], n[1], n[n.length - 2], n[n.length - 1]];
    chord.setAttribute("x1", x0); chord.setAttribute("y1", y0); chord.setAttribute("x2", x1); chord.setAttribute("y2", y1);
    dot.setAttribute("cx", x0); dot.setAttribute("cy", y0);
  }

  // ---- the activity in 3D ----------------------------------------------------------------------
  // The header's picture: the route at its real elevation (drawn by route3d.js), with the section
  // Position and Grain pick lit and a dot where it starts, following the engine's position. Drag to
  // turn it (left and right) or tilt it (up and down); double-click puts it back; arrow keys turn
  // and tilt it too. Its label says what it shows, for screen readers.
  const view3d = (() => {
    const canvas = document.createElement("canvas");
    canvas.id = "route3d"; canvas.tabIndex = 0; canvas.setAttribute("role", "img");
    canvas.dataset.tip = "route3d";
    const st = { model: null, run: null, view: { user: false }, s0: 0, s1: 0.05, queued: false };
    const R3 = () => window.WaverunnerRoute3D;
    const km = (v) => (st.run ? (v * st.run.km).toFixed(1) : "0");
    function draw() {
      st.queued = false;
      if (!st.model || !R3() || !canvas.isConnected) return;
      R3().render(canvas, st.model, { look: "ridge", view: st.view, homeTilt: 0.95, s0: st.s0, s1: st.s1, pad: 6, colors: { hi: sectionRGB() } });
      const a = st.run && st.run.track && st.run.track.alt, lo = a ? Math.round(Math.min(...a)) : 0, hi = a ? Math.round(Math.max(...a)) : 0;
      canvas.setAttribute("aria-label", `${st.run ? st.run.day : "The activity"} in 3D: ${st.run ? st.run.km.toFixed(1) : "?"} km, ${lo} to ${hi} m high; the section from ${km(st.s0)} to ${km(st.s1)} km is lit. Drag to move over it, scroll to zoom toward a spot, right-drag or Shift-drag to turn and tilt it; the arrow keys move it, Home puts it back.`);
    }
    const queue = () => { if (!st.queued) { st.queued = true; requestAnimationFrame(draw); } };
    const useRun = (run) => { if (!run || !run.track || !R3()) return; st.run = run; st.model = R3().prepare(run.track); st.view.user = false; queue(); };   // a new activity: framed again
    const useView = (v) => { if (!v) return; const w = Math.min(1, Math.max(0.001, v.grain)), s = Math.min(1, Math.max(0, v.pos)) * (1 - w); st.s0 = s; st.s1 = s + w; queue(); };
    window.addEventListener("waverunner:run", (e) => useRun(e.detail));
    window.addEventListener("waverunner:synth", (e) => useView(e.detail));
    // Drag to turn, Shift-drag to pan, scroll or pinch to zoom, double-click to put it back
    // (attached once route3d.js has loaded: see start).
    let wired = false;
    if (window.ResizeObserver) new ResizeObserver(queue).observe(canvas);
    return { canvas, queue, start() {
      if (!wired && R3()) { wired = true; R3().controls(canvas, st.view, queue); }
      useRun(window.waverunnerRun); useView(window.waverunnerSynthView);
    }, state: st };
  })();
  host.view3d = () => ({ ...view3d.state.view });   // for the tests

  // Small pictures of the effects (44 x 32), drawn from their own settings, so they change as the
  // knobs turn: Distortion's wave squares off with Drive and rounds again as Tone comes down, with
  // the clean wave faint behind and Mix blending the two; Chorus's second voice spreads from the
  // first with Depth, drifts with Rate and strengthens with Mix; Delay's echoes are spaced by Time
  // (or the synced note value, at 120 BPM), fade by Feedback and start at Mix, bouncing above and
  // below the line when Ping-pong is on; Reverb's tail lengthens with Size, falls faster with
  // Damping and rises with Mix. EQ and Phaser draw their response across 20 Hz to 20 kHz, Flanger its comb to 5 kHz
  // (Phaser at the middle of its sweep, Flanger at 1 ms); Bitcrush steps a wave by its Bits and Rate;
  // Tape wobbles and squashes one; Compressor draws level in against level out.
  const line = (pts) => pts.map(([x, y], i) => (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1)).join("");
  const N = 64, X = (i) => 2 + (40 * i) / (N - 1), clamp01 = (v) => Math.min(1, Math.max(0, +v || 0));
  const DIV_BEATS = (d) => { const m = /^1\/(\d+)([DT]?)$/.exec(d || ""); if (!m) return 0.5; return (4 / +m[1]) * (m[2] === "D" ? 1.5 : m[2] === "T" ? 2 / 3 : 1); };
  // A response in dB from 20 Hz up (to 20 kHz unless said), from a function of the frequency giving [re, im].
  const response = (H, top = 12, bottom = -24, hiHz = 20000, linear = false, n = 160) => {
    const pts = Array.from({ length: n }, (_, i) => {
      const [re, im] = H(linear ? 20 + ((hiHz - 20) * i) / (n - 1) : 20 * Math.pow(hiHz / 20, i / (n - 1))), db = 20 * Math.log10(Math.max(1e-6, Math.hypot(re, im)));
      return [2 + (40 * i) / (n - 1), 16 - (Math.max(bottom, Math.min(top, db)) / Math.max(top, -bottom)) * 12];
    });
    return `<path class="fx-faint" d="M2 16H42"/><path d="${line(pts)}"/>`;
  };
  const cdiv = ([a, b], [c, d]) => { const q = c * c + d * d; return [(a * c + b * d) / q, (b * c - a * d) / q]; };
  const cmul = ([a, b], [c, d]) => [a * c - b * d, a * d + b * c];
  // Mixed as the engine does: dry plus Mix x half the way to the wet (wet = G), so 100% is half and half.
  const halfWet = (G, mix) => [1 + mix * 0.5 * (G[0] - 1), mix * 0.5 * G[1]];
  const eqBand = (kind, f0, gain, f, q = 0.7) => {   // the engine's biquads (Engine.cpp eqCoeffs), at 48 kHz
    const A = Math.pow(10, gain / 40), w = (2 * Math.PI * f0) / 48000, cs = Math.cos(w), sn = Math.sin(w);
    let b0, b1, b2, a0, a1, a2;
    if (kind === 1) { const al = sn / (2 * q); b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; }
    else {
      const al = sn / Math.SQRT2, sq = 2 * Math.sqrt(A) * al, ap = A + 1, am = A - 1;
      if (kind === 0) { b0 = A * (ap - am * cs + sq); b1 = 2 * A * (am - ap * cs); b2 = A * (ap - am * cs - sq); a0 = ap + am * cs + sq; a1 = -2 * (am + ap * cs); a2 = ap + am * cs - sq; }
      else { b0 = A * (ap + am * cs + sq); b1 = -2 * A * (am + ap * cs); b2 = A * (ap + am * cs - sq); a0 = ap - am * cs + sq; a1 = 2 * (am - ap * cs); a2 = ap - am * cs - sq; }
    }
    const om = (2 * Math.PI * f) / 48000, z1 = [Math.cos(om), -Math.sin(om)], z2 = [Math.cos(2 * om), -Math.sin(2 * om)];
    const num = [b0 + b1 * z1[0] + b2 * z2[0], b1 * z1[1] + b2 * z2[1]], den = [a0 + a1 * z1[0] + a2 * z2[0], a1 * z1[1] + a2 * z2[1]];
    return cdiv(num, den);
  };
  const FX_PICTURES = {
    eq: (f) => response((fr) => [[0, +f.lowFreq || 120, +f.low || 0], [1, +f.midFreq || 1000, +f.mid || 0], [2, +f.highFreq || 6000, +f.high || 0]]
      .reduce((h, [k, f0, g]) => (g ? cmul(h, eqBand(k, f0, g, fr, +f.midQ || 0.7)) : h), [1, 0])),
    phaser: (f) => response((fr) => {
      // Six allpasses at the middle of the sweep (about 775 Hz), fed back by Color.
      const fc = 150 * Math.pow(2, 2.35), t = Math.tan((Math.PI * fc) / 48000), a = (t - 1) / (t + 1), om = (2 * Math.PI * fr) / 48000;
      const z = [Math.cos(om), -Math.sin(om)], one = cdiv([a + z[0], z[1]], [1 + a * z[0], a * z[1]]);
      let A = [1, 0];
      const stages = f.stages === 4 || f.stages === 8 ? f.stages : 6;
      for (let k = 0; k < stages; k++) A = cmul(A, one);
      const fb = clamp01(f.color) * 0.85;
      return halfWet(cdiv(A, [1 - fb * A[0], -fb * A[1]]), clamp01(f.mix));
    }),
    flanger: (f) => response((fr) => {
      const om = 2 * Math.PI * fr * 0.001, E = [Math.cos(om), -Math.sin(om)], fb = Math.min(0.9, Math.max(0, +f.fb || 0));   // 2.2 ms
      return halfWet(cdiv(E, [1 - fb * E[0], -fb * E[1]]), clamp01(f.mix));
    }, 12, -24, 5000, true),   // (a 1 ms delay, to 5 kHz on an even scale: a comb of five teeth)
    crush: (f) => {
      // One cycle of a 440 Hz sine, held at the Rate and rounded to the Bits.
      const holds = Math.max(1, (+f.rate || 12000) / 440), lv = Math.pow(2, (+f.bits || 8) - 1), mix = clamp01(f.mix);
      const at = (u) => { const h = Math.floor(u * holds) / holds, s = Math.sin(2 * Math.PI * h) * 0.9; return Math.floor(s * lv + 0.5) / lv; };
      const dry = [], out = [];
      for (let i = 0; i <= 2 * N; i++) { const u = i / (2 * N), x = Math.sin(2 * Math.PI * u) * 0.9; dry.push([2 + 40 * u, 16 - 12 * x]); out.push([2 + 40 * u, 16 - 12 * (x + mix * (at(u) - x))]); }
      return `<path class="fx-faint" d="${line(dry)}"/><path d="${line(out)}"/>`;
    },
    tape: (f) => {
      // Two cycles, squashed by Drive (as the engine's tanh, made up) and wobbled in time by Wow.
      const g = 1 + 3 * clamp01(f.drive), mk = (1 + 0.5 * clamp01(f.drive)) / g, w = clamp01(f.wow);
      const mix = f.mix === undefined ? 1 : clamp01(f.mix);   // (Mix blends it with the clean wave)
      const pts = Array.from({ length: N }, (_, i) => {
        const u = i / (N - 1), ph = 2 * u + w * 0.18 * Math.sin(2 * Math.PI * u * 1.5), dry = 0.95 * Math.sin(4 * Math.PI * u);
        return [X(i), 16 - 12 * (dry + mix * (Math.tanh(0.95 * Math.sin(2 * Math.PI * ph) * g) * mk - dry))];
      });
      const dry = Array.from({ length: N }, (_, i) => [X(i), 16 - 12 * 0.95 * Math.sin((4 * Math.PI * i) / (N - 1))]);
      return `<path class="fx-faint" d="${line(dry)}"/><path d="${line(pts)}" style="opacity:${(0.45 + 0.55 * clamp01(f.tone)).toFixed(2)}"/>`;
    },
    comp: (f) => {
      // Level in (-48 to 0 dB, across) against level out (up): 1:1 below the threshold, its Ratio
      // above; Mix blends it with the dry line. (Auto gain follows the sound, so it isn't drawn.)
      const thr = -40 * clamp01(f.amount), ratio = f.ratio === 2 || f.ratio === 10 ? f.ratio : 4, make = 0, mix = clamp01(f.mix);
      const y = (db) => 28 - ((Math.max(-48, Math.min(6, db)) + 48) / 54) * 24;
      const pts = Array.from({ length: N }, (_, i) => {
        const x = -48 + (48 * i) / (N - 1), wet = (x > thr ? thr + (x - thr) / ratio : x) + make;
        return [X(i), y(20 * Math.log10((1 - mix) * Math.pow(10, x / 20) + mix * Math.pow(10, wet / 20)))];
      });
      return `<path class="fx-faint" d="M2 ${y(-48).toFixed(1)}L42 ${y(0).toFixed(1)}"/><path d="${line(pts)}"/>`;
    },
    dist: (f) => {
      // The engine's own distortion (src/core/Engine.cpp effects()), run on a 220 Hz sine at a
      // typical level for a few cycles and drawn once it has settled: the drive into a tanh with a
      // small bias (0.15 x Drive, so it growls; the bottom clips a little later than the top), level
      // made up, the Tone low-pass, then Mix.
      const drive = clamp01(f.drive), mix = clamp01(f.mix), sr = 48000, per = Math.round(sr / 220), A = 0.5;
      const shape = f.type === "hard" ? (u) => Math.max(-1, Math.min(1, u)) : f.type === "fold" ? (u) => Math.sin(1.5707963267948966 * u) : Math.tanh;
      const g = 1 + drive * 24, bias = 0.15 * drive, tb = shape(bias), mk = 1 / (1 + drive * 2.5);
      const fc = Math.min(sr * 0.45, 700 * Math.pow(18000 / 700, clamp01(f.tone))), a = 1 - Math.exp((-2 * Math.PI * fc) / sr);
      let ds = 0;
      const dry = [], out = [];
      for (let i = 0; i < per * 4; i++) {
        const x = A * Math.sin((2 * Math.PI * i) / per);
        ds += a * ((shape(x * g + bias) - tb) * mk - ds);
        if (i >= per * 3) { dry.push(x); out.push(x + mix * (ds - x)); }
      }
      const peak = Math.max(...dry.map(Math.abs), ...out.map(Math.abs)) || 1;
      const pts = (v) => Array.from({ length: N }, (_, i) => { const j = Math.round((i / (N - 1)) * (per - 1)); return [X(i), 16 - (v[j] / peak) * 12]; });
      return `<path class="fx-faint" d="${line(pts(dry))}"/><path d="${line(pts(out))}"/>`;
    },
    chorus: (f) => {
      const ph = 0.25 + clamp01(f.depth) * 1.6, drift = 1 + Math.log(Math.max(0.05, +f.rate || 0.5) / 0.05) / Math.log(100) * 0.35, mix = clamp01(f.mix);
      const a = Array.from({ length: N }, (_, i) => [X(i), 16 - 11 * Math.sin((2 * Math.PI * i) / (N - 1))]);
      const b = Array.from({ length: N }, (_, i) => [X(i), 16 - 11 * Math.sin((2 * Math.PI * i * drift) / (N - 1) + ph)]);
      return `<path class="fx-faint" d="${line(a)}"/><path d="${line(b)}" style="opacity:${(0.3 + 0.7 * mix).toFixed(2)}"/><path d="${line(a)}" style="opacity:.55"/>`;
    },
    delay: (f) => {
      const sec = f.sync ? DIV_BEATS(f.div) * 0.5 : Math.max(0.02, +f.time || 0.35);
      const gap = 3 + 11 * clamp01(Math.log(sec / 0.02) / Math.log(2.4 / 0.02)), fb = Math.min(0.95, Math.max(0, +f.fb || 0)), mix = clamp01(f.mix);
      const pp = !!f.pingpong, mid = pp ? 16 : 28, full = pp ? 12 : 23;
      let d = `<path d="M4 ${pp ? 4 : 28}V${pp ? 28 : 5}"/>`, h = full * Math.max(0.12, mix), k = 0;
      for (let x = 4 + gap; x <= 42 && h > 0.8; x += gap, h *= fb, k++) {
        const up = !pp || k % 2 === 0;
        d += `<path d="M${x.toFixed(1)} ${mid}V${(up ? mid - h : mid + h).toFixed(1)}" style="opacity:${Math.max(0.25, 1 - k * 0.12).toFixed(2)}"/>`;
        if (fb < 0.02) break;
      }
      return d + `<path class="fx-faint" d="M2 ${mid}H42"/>`;
    },
    reverb: (f) => {
      const len = 8 + clamp01(f.size) * 30, fall = 1.6 + clamp01(f.damp) * 4, top = 3 + clamp01(f.mix) * 17;
      let tail = "";
      for (let x = 7; x <= Math.min(42, 6 + len); x += 2) tail += `M${x} 28V${(28 - top * Math.exp((-fall * (x - 7)) / len)).toFixed(1)}`;
      return `<path d="M4 28V5"/>${tail ? `<path class="fx-faint" d="${tail}"/>` : ""}<path class="fx-faint" d="M2 28H42"/>`;
    },
  };

  // ---- the effects' order: drag a card by its header (or Alt+Left/Right) --------------------------
  // The cards are the patch's four slots, in the order the sound goes through them. While a card is
  // dragged the others make room (CSS order); letting go sets the slots in the patch (the website's
  // hook rebuilds the cards in that order). The chevrons between them follow.
  const fxCards = () => [...document.querySelectorAll("#syn-fx > .syn-card.fx[data-fx]")];
  let fxOrder = [];
  function placeFx() {
    fxCards().forEach((c) => { const place = fxOrder.indexOf(c.dataset.fx); c.style.order = String(place); c.dataset.place = String(place); });
  }
  const slotsNow = () => fxCards().sort((a, b) => +a.dataset.slot - +b.dataset.slot).map((c) => c.dataset.fx);
  let fxDrag = null, swallowClick = false;
  document.addEventListener("pointerdown", (e) => {
    // A card is dragged by its header or its picture.
    const head = e.target.closest && e.target.closest("#syn-fx > .syn-card.fx > .card-head, #syn-fx > .syn-card.fx .fx-pic");
    // The switches still just switch, the menus open, and a chip turns: none of them drags the card,
    // however the pointer wanders.
    if (!head || e.target.closest("button, select, input, .knob, .fx-menu")) return;
    const card = head.closest(".syn-card.fx");
    fxDrag = { card, x: e.clientX, id: e.pointerId, moving: false };
    fxOrder = slotsNow();
  });
  document.addEventListener("pointermove", (e) => {
    if (!fxDrag || e.pointerId !== fxDrag.id) return;
    const main = document.querySelector("main"), scale = main.getBoundingClientRect().width / main.offsetWidth || 1;
    if (!fxDrag.moving) {
      if (Math.abs(e.clientX - fxDrag.x) < 5) return;
      fxDrag.moving = true;
      fxDrag.card.classList.add("dragging");
      fxDrag.card.setPointerCapture(e.pointerId);
      document.body.classList.add("reordering");
    }
    // Where the pointer is among the other cards decides the slot; the card follows the pointer.
    const key = fxDrag.card.dataset.fx;
    const others = fxCards().filter((c) => c !== fxDrag.card).sort((a, b) => fxOrder.indexOf(a.dataset.fx) - fxOrder.indexOf(b.dataset.fx));
    let slot = others.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientX < r.left + r.width / 2; });
    if (slot < 0) slot = others.length;
    const order = others.map((c) => c.dataset.fx);
    order.splice(slot, 0, key);
    if (order.join() !== fxOrder.join()) { fxOrder = order; placeFx(); }
    fxDrag.card.style.transform = "";
    const home = fxDrag.card.getBoundingClientRect();
    fxDrag.card.style.transform = `translateX(${((e.clientX - fxDrag.x) - (home.left - (fxDrag.left ?? (fxDrag.left = home.left)))) / scale}px)`;
  });
  const endFxDrag = (e) => {
    if (!fxDrag || (e.pointerId !== undefined && e.pointerId !== fxDrag.id)) return;
    if (fxDrag.moving) {
      fxDrag.card.classList.remove("dragging");
      fxDrag.card.style.transform = "";
      document.body.classList.remove("reordering");
      swallowClick = true;
      setTimeout(() => { swallowClick = false; }, 0);
      if (!(host.moveFx && host.moveFx(fxOrder))) { fxOrder = slotsNow(); placeFx(); }
    }
    fxDrag = null;
  };
  document.addEventListener("pointerup", endFxDrag);
  document.addEventListener("pointercancel", endFxDrag);
  document.addEventListener("click", (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); swallowClick = false; } }, true);
  document.addEventListener("keydown", (e) => {
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    const card = document.activeElement && document.activeElement.closest && document.activeElement.closest("#syn-fx > .syn-card.fx[data-fx]");
    if (!card) return;
    e.preventDefault(); e.stopPropagation();
    const order = slotsNow(), key = card.dataset.fx, i = order.indexOf(key), j = i + (e.key === "ArrowLeft" ? -1 : 1);
    if (j < 0 || j > 3) return;
    const onMenu = document.activeElement.classList.contains("fx-type");
    order.splice(i, 1); order.splice(j, 0, key);
    if (host.moveFx && host.moveFx(order)) {
      // Back to the same control on the rebuilt card (its switch is restyled a moment after it's built).
      setTimeout(() => document.querySelector(`#syn-fx > .syn-card.fx[data-fx="${key}"]`)?.querySelector(onMenu ? ".fx-type" : ".fx-pow")?.focus(), 0);
    }
  }, true);
  let picsQueued = false;
  function drawFxPictures() {
    picsQueued = false;
    const fx = lastPatch && lastPatch.fx;
    if (!fx) return;
    document.querySelectorAll("#syn-fx > .syn-card.fx[data-fx]").forEach((c) => {
      const svg = c.querySelector(".fx-pic"), draw = FX_PICTURES[c.dataset.fx], f = fx[c.dataset.fx];
      if (svg && draw && f) svg.innerHTML = draw(f);
    });
  }
  const queuePictures = () => {
    if (window.WaverunnerMacros) window.WaverunnerMacros.live(lastPatch, null);   // the LFOs' reach follows the patch too
    if (!picsQueued) { picsQueued = true; requestAnimationFrame(() => { drawFxPictures(); markInert(); }); }
  };
  // Modules that do nothing right now look it, like a switched-off oscillator: an LFO or mod
  // envelope with no target or no amount, and Sub oct or Color while Sub or Noise is at 0. Their
  // Amount knob and target menu stay bright: they're what brings the module in.
  function markInert() {
    const p = lastPatch;
    if (!p) return;
    // Idle by the amount as it plays: a macro (perhaps moved by an LFO) can bring a modulator in.
    const idle = (m, id) => !!m && (m.dest === "none" || Math.abs(host.modulated ? host.modulated(id, +m.amt || 0) : +m.amt || 0) < 1e-6);
    const nameOf = (k) => { const l = k.querySelector(".k-label"); return l ? (l.dataset.full || l.textContent).trim() : ""; };
    const mark = (card, on) => {
      card.classList.toggle("inert", on);
      card.querySelectorAll(".knob").forEach((k) => k.classList.toggle("lead", on && /^(Amount|Amt)$/.test(nameOf(k))));
    };
    document.querySelectorAll("#synth .syn-card.lfo").forEach((c, i) => mark(c, idle(p.lfo && p.lfo[i], `lfo${i + 1}Amt`)));
    document.querySelectorAll("#synth .syn-card.env").forEach((c) => {
      const t = c.querySelector("h3")?.textContent.trim();
      mark(c, t === "Mod envelope 1" ? idle(p.env2, "env2Amt") : t === "Mod envelope 2" ? idle(p.env3, "env3Amt") : false);
    });
    // Each oscillator card by its oscillator (the cards aren't in the patch's order here).
    document.querySelectorAll("#synth .osc[data-osc]").forEach((card) => {
      const i = +card.dataset.osc, o = p.osc && p.osc[i];
      if (!o) return;
      // Warp's amount dims while there's no warp (its menu stays readable: it's what brings it in);
      // its name lights in the oscillator's color only while it warps: the oscillator on, a kind
      // chosen and the amount as it plays (with any macro) above 0.
      const wk = card.querySelector(".knob.warp"), chosen = !!o.warp && o.warp !== "off";
      const amt = host.modulated ? host.modulated(`osc${i + 1}WarpAmt`, +o.warpAmt || 0) : +o.warpAmt || 0;
      if (wk) { wk.classList.toggle("inert", !chosen); wk.dataset.live = o.on && chosen && amt > 1e-4 ? "1" : "0"; }
      // Detune and Width spread the unison voices: with one voice they do nothing.
      card.querySelectorAll(".knob").forEach((k) => { const l = nameOf(k); if (l === "Detune" || l === "Width") k.classList.toggle("inert", (+o.uni || 1) <= 1); });
    });
    // A filter set to Off: its knobs do nothing (its menu brings it back).
    document.querySelectorAll("#synth .syn-card.filter").forEach((c) => mark(c, !!(p.filter && p.filter.type === "off")));
    document.querySelectorAll("#synth .syn-card.subnoise .knob").forEach((k) => {
      const l = nameOf(k);
      k.classList.toggle("inert", (l === "Sub oct" && !(p.sub && p.sub.level > 0)) || (l === "Color" && !(p.noise && p.noise.level > 0)));
    });
  }

  // ---- the plugin's layout of the website's synth ---------------------------------------------
  // Sub & noise sits beside the oscillators as a column, with Analog (oscillator drift) in it,
  // which leaves the bottom row for the four effects. The synth rebuilds its controls whenever a
  // patch changes their layout, so this runs again after every rebuild.
  function relayout() {
    const sub = document.querySelector("#syn-fx > .subnoise");
    if (sub) $("syn-oscs").appendChild(sub);
    const card = document.querySelector("#syn-oscs > .subnoise");
    // Drift and Stagger (how the voices differ) join it, side by side.
    const knobNamed = (name) => [...document.querySelectorAll("#syn-global-knobs .knob")].find((k) => k.querySelector(".k-label")?.textContent === name);
    for (const name of ["Drift", "Stagger"]) { const k = knobNamed(name); if (card && k) card.querySelector(".knobs").appendChild(k); }
    // Each card's main control is drawn a size up.
    const primary = (scope, label) => document.querySelectorAll(scope).forEach((card) => {
      const k = [...card.querySelectorAll(".knob")].find((x) => x.querySelector(".k-label")?.textContent === label);
      if (k) k.classList.add("primary");
    });
    primary("#syn-oscs > .osc", "Level");
    // The route oscillators read Latitude, Longitude, Elevation, so each sits under the road
    // oscillator it's closest to (Elevation under Hills). Only the cards move: the patch and the
    // host parameters keep the website's order.
    const oscCard = (name) => [...document.querySelectorAll("#syn-oscs > .osc")].find((o) => o.querySelector(".pow")?.textContent.trim() === name);
    const lat = oscCard("Latitude"), lon = oscCard("Longitude");
    if (lat && lon && lat.nextElementSibling !== lon) lon.before(lat);
    // The cards don't print what each oscillator is made of (plugin.css): it's the wave's hover
    // text instead, and read out with it.
    document.querySelectorAll("#syn-oscs > .osc").forEach((o) => {
      const what = o.querySelector(".osc-sub")?.textContent, cv = o.querySelector(".scope");
      if (what && cv) { cv.title = what; cv.setAttribute("aria-description", what); }
    });
    primary("#syn-mods .syn-card.filter", "Cutoff");
    primary("#syn-mods .syn-card.env", "Amount");
    primary("#syn-mods .syn-card.lfo", "Amount");
    primary("#syn-fx > .syn-card.fx", "Mix");
    // The effects, in the order the sound goes through them: each card's switch is a light in front
    // of its name (the name switches it too), and a small picture of what it does sits before its
    // knobs. (Chevrons between the cards, in plugin.css, show the chain.)
    document.querySelectorAll("#syn-fx > .syn-card.fx").forEach((c) => {
      const head = c.querySelector(".card-head"), h = head && head.querySelector("h3"), on = head && head.querySelector(".picks .tog");
      if (!h || !on || c.dataset.hosted) return;
      c.dataset.hosted = "1";
      // The compressor's card says Comp (its menu, Compressor), so its Ratio and Release fit beside it.
      if (c.dataset.fx === "comp") { const n = c.querySelector(".fx-name"); if (n) n.textContent = "Comp"; }
      c.dataset.place = c.dataset.slot;   // where it shows (while a card is dragged, the others make room)
      on.classList.add("fx-pow");
      h.before(on);
      head.title = "Drag to change the order of the effects (or Alt+Left/Right)";
      if (FX_PICTURES[c.dataset.fx]) c.querySelector(".knobs").insertAdjacentHTML("afterbegin", `<svg class="fx-pic" viewBox="0 0 44 32" aria-hidden="true"></svg>`);
    });
    queuePictures();
    // The envelopes and LFO shapes stretch to their card's width: the dot is scaled back to a circle.
    const stretch = (sel, vw, vh) => document.querySelectorAll(sel).forEach((g) => {
      g.setAttribute("preserveAspectRatio", "none");
      const w = g.clientWidth, h = g.clientHeight;
      if (w && h) { const sx = w / vw, sy = h / vh; g.style.setProperty("--dot-x", (Math.min(sx, sy) / sx).toFixed(3)); g.style.setProperty("--dot-y", (Math.min(sx, sy) / sy).toFixed(3)); }
    });
    stretch("#synth .envg", 200, 52);
    stretch("#synth .lfog", 120, 44);
    stretch("#synth .fgraph", 400, 120);   // its labels and handle are scaled back the same way (plugin.css)
    // The filter graph's frequencies, under it (its own labels would sit on the curve in a graph
    // this short): 100 Hz, 1 kHz and 10 kHz where the graph puts them (20 Hz to 20 kHz, log).
    document.querySelectorAll("#synth .fgraph").forEach((g) => {
      if (g.nextElementSibling && g.nextElementSibling.matches(".fg-axis")) return;
      const axis = document.createElement("div");
      axis.className = "fg-axis"; axis.setAttribute("aria-hidden", "true");
      for (const [f, t] of [[100, "100"], [1000, "1k"], [10000, "10k"]]) {
        const s = document.createElement("span");
        s.textContent = t; s.style.left = ((Math.log(f / 20) / Math.log(1000)) * 100).toFixed(2) + "%";
        axis.appendChild(s);
      }
      g.after(axis);
    });
    // The envelopes' knobs read A, D, S, R and Vel or Amt, so three envelopes fit beside the filter;
    // each dial keeps its full name for screen readers.
    const SHORT = { Attack: "A", Decay: "D", Sustain: "S", Release: "R", Amount: "Amt" };
    document.querySelectorAll("#synth .syn-card.env").forEach((c) => {
      const title = c.querySelector("h3")?.textContent.trim() || "";
      c.querySelectorAll(".knob").forEach((k) => {
        const lab = k.querySelector(".k-label"), dial = k.querySelector(".k-dial"), full = lab && (lab.dataset.full || lab.textContent.trim());
        if (!lab || !dial || !full) return;
        lab.dataset.full = full;
        if (SHORT[full]) lab.textContent = SHORT[full];
        dial.removeAttribute("aria-labelledby");
        dial.setAttribute("aria-label", `${title}: ${full === "Vel" ? "velocity" : full.toLowerCase()}`);
      });
    });
    // The compressor's Amount reads Amt too (beside Release it wouldn't fit), its full name kept.
    document.querySelectorAll('#synth .syn-card.fx[data-fx="comp"] .knob').forEach((k) => {
      const lab = k.querySelector(".k-label"), dial = k.querySelector(".k-dial");
      if (!lab || !dial || lab.textContent.trim() !== "Amount") return;
      lab.dataset.full = "Amount"; lab.textContent = "Amt";
      dial.removeAttribute("aria-labelledby"); dial.setAttribute("aria-label", "Compressor: amount");
    });
    // The LFO shape and target menus, in labeled groups: shapes as Basic shapes, Section (the
    // section oscillators' waves and the section's metrics) and Activity (the activity oscillators'
    // waves, in the cards' order, and the whole activity's metrics); targets as Synth and Macros.
    document.querySelectorAll("#synth .syn-card.lfo .card-head select, #synth .syn-card.env .card-head select").forEach((sel) => {
      const has = (v) => [...sel.options].some((o) => o.value === v);
      if (has("sine")) groupOptions(sel, [["Basic shapes", ["sine", "tri", "saw", "square", "sh"]],
        ["Section", ["w0", "w1", "w2", "s:hr", "s:cad", "s:pace", "s:pwr", "s:grade"]],
        ["Activity", ["w5", "w3", "w4", "m:hr", "m:cad", "m:pace", "m:pwr", "m:grade"]]]);
      else if (has("cutoff")) groupOptions(sel, [["Synth", ["pos", "cutoff", "res", "pitch", "vol", "pan"]], ["Macros", ["m1", "m2", "m3", "m4"]]]);
    });
    // Each LFO card wears the color of what it modulates.
    document.querySelectorAll("#synth .syn-card.lfo").forEach((c) => {
      const sel = [...c.querySelectorAll(".card-head select")].find((x) => [...x.options].some((o) => o.value === "cutoff"));
      if (sel) c.dataset.dest = sel.value;
    });
    // The macros: a card at the end of the effects row, and which knob is which parameter.
    if (window.WaverunnerMacros) { window.WaverunnerMacros.mount($("syn-fx")); window.WaverunnerMacros.map(); }
    // Master sits with the output: beside the level meter.
    const master = [...document.querySelectorAll("#syn-global-knobs .knob")].find((k) => k.querySelector(".k-label")?.textContent === "Master");
    if (master) $("master-slot").replaceChildren(master);
  }

  // An LFO's target changing recolors its card (the synth doesn't rebuild for that).
  document.addEventListener("change", (e) => { const c = e.target.closest && e.target.closest(".syn-card.lfo"); if (c && e.target.tagName === "SELECT") relayout(); });
  window.addEventListener("resize", () => requestAnimationFrame(relayout));

  // ---- presets bring their activity ---------------------------------------------------------------
  // A preset says which activity it was made on: a built-in one ({id}), or your own GPX, carried in
  // the preset ({label, km, track}). Loading it switches to that activity, unless the lock beside
  // the activity menu is on (off at first). Undo puts the activity back too.
  const activity = (() => {
    let lastGpx = null;
    let locked = stored["activity-lock"] === "1";
    const lock = document.createElement("button");
    lock.type = "button"; lock.id = "activity-lock"; lock.className = "lock-btn";
    lock.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="3" y="7" width="10" height="7" rx="1.5"/><path class="shackle" d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/></svg>';
    const show = () => {
      lock.setAttribute("aria-pressed", String(locked));
      lock.setAttribute("aria-label", "Keep this activity when loading presets or randomizing");
      lock.title = locked ? "Locked: presets and Randomize keep this activity. Click to let them change it." : "Presets bring their own activity, and Randomize picks one. Click to keep this one.";
    };
    lock.addEventListener("click", () => {
      locked = !locked; show();
      host.storage.setItem("activity-lock", locked ? "1" : "0");
      say(locked ? "Presets and Randomize keep this activity now." : "Presets bring their own activity, and Randomize picks one, now.");
    });
    show();
    const parseTrack = (t) => { try { return typeof t === "string" ? JSON.parse(t) : t; } catch (e) { return null; } };
    return {
      lock,
      get locked() { return locked; },
      noteGpx(m) { lastGpx = { label: m.label || "Your activity", km: m.km || 0, track: parseTrack(m.track) }; },
      // The activity showing now, as a preset stores it.
      // (One of your saved activities also says its name, for Undo; a preset keeps only the track.)
      current() { return current.startsWith("id:") ? { id: current.slice(3) } : current === "gpx" && lastGpx && lastGpx.track ? { ...lastGpx, ...(saved ? { saved } : {}) } : null; },
      // Switch to a preset's activity (force: even when locked, for Undo).
      apply(a, force) {
        if (!a || (locked && !force)) return false;
        if (a.id) { if (current !== "id:" + a.id && runs.some((r) => r.id === a.id)) { toPlugin({ type: "activity", id: a.id }); return true; } return false; }
        if (a.saved && activities.includes(a.saved)) { if (saved !== a.saved) { toPlugin({ type: "activityLoad", name: a.saved }); return true; } return false; }
        if (a.track) {
          const t = JSON.stringify(parseTrack(a.track));
          if (current === "gpx" && lastGpx && JSON.stringify(lastGpx.track) === t) return false;
          toPlugin({ type: "activityTrack", label: a.label || "Your activity", km: +a.km || 0, track: t });
          return true;
        }
        return false;
      },
      // Randomize: another activity, from the built-in ones and yours (unless it's locked).
      randomize() {
        if (locked) return false;
        const pool = [...runs.map((r) => ({ id: r.id })), ...activities.map((n) => ({ saved: n }))]
          .filter((a) => (a.id ? current !== "id:" + a.id : !(current === "gpx" && saved === a.saved)));
        return pool.length ? this.apply(pool[Math.floor(Math.random() * pool.length)]) : false;
      },
    };
  })();

  // ---- fit the window -------------------------------------------------------------------------
  // The synth is laid out at the website's desktop width (1180 px, plugin.css) and scaled to fill
  // the window: down when the window is smaller, up when it's bigger, so nothing ever scrolls.
  // A transform scales text and boxes together in every web view (CSS zoom doesn't in WebKit,
  // which keeps small text from shrinking, so labels overlap).
  let fitQueued = false;
  function fit() {
    fitQueued = false;
    const main = document.querySelector("main"), w = main.offsetWidth, h = main.offsetHeight;
    if (BROWSER) {
      // On a web page the synth fills the frame's width, and the page sizes the frame to its height.
      const z = Math.min(2, (window.innerWidth - 2) / w);
      main.style.transform = `scale(${z.toFixed(4)})`;
      if (window.parent !== window) window.parent.postMessage({ type: "waverunner-height", height: Math.ceil(h * z) + 2 }, "*");
      return;
    }
    const z = Math.max(0.4, Math.min(2, (window.innerWidth - 2) / w, (window.innerHeight - 2) / h));
    main.style.transform = `translate(${Math.max(0, (window.innerWidth - w * z) / 2).toFixed(1)}px, 0) scale(${z.toFixed(4)})`;
    uiSize.show(Math.round(z * 100) / 100);
  }
  const queueFit = () => { if (!fitQueued) { fitQueued = true; requestAnimationFrame(fit); } };

  // The window's size, in steps: 75%, 100% and 125% of the synth's own (the plugin resizes the
  // window; dragging its corner gives any size in between, shown as its percentage).
  const uiSize = (() => {
    const STEPS = [0.75, 1, 1.25];
    const select = document.createElement("select");
    select.id = "ui-size"; select.setAttribute("aria-label", "Window size"); select.title = "Window size";
    const custom = document.createElement("option");
    custom.hidden = true; custom.disabled = true;
    select.append(...STEPS.map((s) => { const o = document.createElement("option"); o.value = String(s); o.textContent = Math.round(s * 100) + "%"; return o; }), custom);
    function show(scale) {
      const step = STEPS.find((s) => Math.abs(s - scale) < 0.01);
      if (step !== undefined) select.value = String(step);
      else { custom.value = String(scale); custom.textContent = Math.round(scale * 100) + "%"; select.value = custom.value; }
    }
    select.addEventListener("change", () => { const s = +select.value; if (s > 0) toPlugin({ type: "uiSize", scale: s }); });
    return { select, show };
  })();
  window.addEventListener("resize", queueFit);

  // ---- messages from the plugin ---------------------------------------------------------------
  let pendingActivity = first("activity") || null;
  function fromPlugin(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "state") {
      if (host.onState) host.onState(m);
      showKeys(m.notes || [], m.vels);
      if (m.peak) showOutput(m.peak);
      if (m.macros) presetMacros.valuesAre(m.macros);
      if (m.macros && window.WaverunnerMacros) window.WaverunnerMacros.values(m.macros, m.macrosNow);
      if (window.WaverunnerMacros) window.WaverunnerMacros.live(lastPatch, m);
    }
    else if (m.type === "activities") { activities = Array.isArray(m.list) ? m.list.map(String) : []; fillActivities(); }
    else if (m.type === "macroInfo") { if (window.WaverunnerMacros) window.WaverunnerMacros.info(m.targets); }
    else if (m.type === "macroMap") {
      let names = null; try { names = m.names ? JSON.parse(m.names) : null; } catch (e) { names = null; }
      presetMacros.mapIs(m.map, names);
      if (window.WaverunnerMacros) { window.WaverunnerMacros.assignments(m.map); if (names) window.WaverunnerMacros.names(names); }
    }
    else if (m.type === "presetImported") {
      try { presetFiles[m.name] = JSON.parse(m.preset); } catch (e) { return; }
      if (host.refreshPresets) host.refreshPresets("u:" + m.name);
      const sel = $("syn-preset");
      sel.value = "u:" + m.name;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
      say(`Imported \u201c${m.name}\u201d into your presets.`);
    }
    else if (m.type === "patch") { patchJson = m.json; lastPatch = JSON.parse(m.json); if (host.setPatch) host.setPatch(JSON.parse(m.json)); queuePictures(); }
    else if (m.type === "activity") { if (runs.length) showActivity(m); else pendingActivity = m; }
    else if (m.type === "presetShown") {   // the preset the menu showed when the project was saved or the window closed
      const sel = $("syn-preset"), v = String(m.value || "");
      if (v && [...sel.options].some((o) => o.value === v)) { sel.value = v; $("syn-del").hidden = !v.startsWith("u:"); undo.menuIs(v); }
      presetReported = sel.value; presetRestored = true;
    }
    else if (m.type === "status") say(m.text, m.error);
    else if (m.type === "about") {   // which Waverunner, in which host, on what: shown in the explainer, for bug reports
      const el = $("explain-about"), text = ["Waverunner " + m.version, m.format, m.host, m.os].filter(Boolean).join(" \u00b7 ");
      if (el) { el.textContent = text; el.title = "Include this line when you report a problem"; el.hidden = !m.version; }
    }
  }
  if (backend) backend.addEventListener("waverunner", fromPlugin);
  host.receive = fromPlugin;   // for tests without the plugin

  // ---- controls -------------------------------------------------------------------------------
  // A menu chosen with the pointer gives the keyboard back once it has changed, so the next key
  // plays a note (Ableton's computer keyboard, or the website's) instead of jumping the menu to a
  // name with that letter. A menu changed from the keyboard keeps its focus, for the next arrow.
  let pointerMenu = null;
  document.addEventListener("pointerdown", (e) => { pointerMenu = e.target && e.target.closest ? e.target.closest("select") : null; }, true);
  document.addEventListener("keydown", (e) => { if (e.target && e.target.tagName === "SELECT") pointerMenu = null; }, true);
  document.addEventListener("change", (e) => {
    const s = e.target;
    if (!s || s.tagName !== "SELECT" || s !== pointerMenu) return;
    pointerMenu = null;
    setTimeout(() => { if (document.activeElement === s) s.blur(); }, 0);   // after the menu's own handlers
  });
  // A picker: ‹ the menu ›. The arrows step to the previous or next entry of the kind it lists
  // (presets: yours and the built-in ones; activities: the built-in ones and yours), in the menu's
  // order and round the ends, as if chosen from the menu (so a preset offers Undo). Clicking the
  // name opens the whole menu.
  function stepMenu(sel, kinds, dir) {
    const opts = [...sel.options].filter((o) => !o.disabled && !o.hidden && kinds.test(o.value));
    if (!opts.length) return;
    const i = opts.findIndex((o) => o.value === sel.value);
    const next = opts[i < 0 ? (dir > 0 ? 0 : opts.length - 1) : (i + dir + opts.length) % opts.length];
    if (next.value === sel.value) return;
    sel.value = next.value;
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  }
  function picker(sel, kinds, what, id) {
    const box = document.createElement("div");
    box.className = "picker"; box.id = id;
    const arrow = (dir) => {
      const b = document.createElement("button");
      b.type = "button"; b.className = "step"; b.id = `${id}-${dir < 0 ? "prev" : "next"}`;
      b.setAttribute("aria-label", `${dir < 0 ? "Previous" : "Next"} ${what}`); b.title = b.getAttribute("aria-label");
      b.innerHTML = `<svg viewBox="0 0 10 10" aria-hidden="true"><path d="${dir < 0 ? "M6.2 1.8 3 5l3.2 3.2" : "M3.8 1.8 7 5 3.8 8.2"}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      b.addEventListener("click", () => stepMenu(sel, kinds, dir));
      return b;
    };
    sel.before(box);
    box.append(arrow(-1), sel, arrow(1));
    return box;
  }
  // The preset menu is kept with the project (the plugin sends it back when the window opens):
  // say what it shows once that has arrived, and whenever it changes after.
  let presetReported = "", presetRestored = false;
  setInterval(() => {
    const v = $("syn-preset") ? $("syn-preset").value : "";
    if (!presetRestored || v === presetReported) return;
    presetReported = v; toPlugin({ type: "presetShown", value: v });
  }, 300);

  $("activity").addEventListener("change", (e) => {
    const v = e.target.value, back = () => { e.target.value = current === "gpx" && saved ? actKey(saved) : current; fitActivityMenu(); };
    if (v === LOAD) { back(); toPlugin({ type: "chooseGpx" }); }   // stays on this activity until a file loads
    else if (v === MANAGE) { back(); actPanel.open(); }
    else if (v.startsWith("id:")) toPlugin({ type: "activity", id: v.slice(3) });
    else if (v.startsWith("act:")) toPlugin({ type: "activityLoad", name: v.slice(4) });
  });
  // The folder may have changed (a GPX put there by hand): ask again whenever the menu opens.
  $("activity").addEventListener("pointerdown", () => toPlugin({ type: "activities" }));
  $("activity").addEventListener("focus", () => toPlugin({ type: "activities" }));

  // Your activity's panel: its name (to rename it, or to save one a preset brought), Delete, and
  // its file in the Finder.
  const actPanel = (() => {
    const pop = $("act-pop"), name = $("act-name"), go = $("act-go"), del = $("act-del"), show = $("act-show");
    function open() {
      pop.hidden = false;
      name.value = saved || (gpx ? gpx.day : "");
      go.textContent = saved ? "Rename" : "Save";
      del.hidden = !saved;
      show.textContent = saved ? "Show the file" : "Show the folder";
      show.hidden = BROWSER;   // there are no files to show in a browser
      $("act-note").textContent = BROWSER
        ? (saved ? "Saved in this browser, with the GPX files you load." : "This activity came with a preset. Save it to keep it in your activities.")
        : saved
          ? "Saved in Documents/Waverunner/Activities, with the GPX files you load. A preset made on it carries the track, so sending the preset sends it too."
          : "This activity came with a preset or a project. Save it to keep it in your activities.";
      name.focus(); name.select();
    }
    const close = (refocus) => { pop.hidden = true; if (refocus) $("activity").focus(); };
    function submit() {
      const n = name.value.trim().slice(0, 60);
      if (!n) { name.focus(); return; }
      if (saved && n === saved) { close(true); return; }
      toPlugin(saved ? { type: "activityRename", name: saved, to: n } : { type: "activitySave", name: n });
      close(true);
    }
    go.addEventListener("click", submit);
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    del.addEventListener("click", () => { if (saved) toPlugin({ type: "activityDelete", name: saved }); close(true); });
    show.addEventListener("click", () => toPlugin({ type: "activityReveal", name: saved }));
    // Typing in the box mustn't play notes (the synth plays the computer keyboard).
    pop.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") close(true); });
    pop.addEventListener("keyup", (e) => e.stopPropagation());
    document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !pop.contains(e.target)) close(false); });
    return { open, close };
  })();

  // The preset menu ends with the presets' folder (or the chosen preset's file) in the Finder.
  const REVEAL = "x:reveal";
  if (!BROWSER) host.presetMenuExtras = (sel) => {
    const g = document.createElement("optgroup"); g.label = "Files";
    const o = document.createElement("option"); o.value = REVEAL; o.textContent = "Show in the presets folder\u2026";
    g.appendChild(o); sel.appendChild(g);
  };
  let presetBefore = "";
  document.addEventListener("focusin", (e) => { if (e.target && e.target.id === "syn-preset") presetBefore = e.target.value; });
  document.addEventListener("change", (e) => {
    if (!e.target || e.target.id !== "syn-preset" || e.target.value !== REVEAL) { if (e.target && e.target.id === "syn-preset") presetBefore = e.target.value; return; }
    e.stopImmediatePropagation();   // not a preset: the synth and Undo don't see it
    e.target.value = presetBefore;
    toPlugin({ type: "presetReveal", name: presetBefore.startsWith("u:") ? presetBefore.slice(2) : "" });
  }, true);

  // ---- Macros in presets ------------------------------------------------------------------------
  // A preset can say what the macros drive, where they sit and what they're called ({map: [[{id,
  // amt}], ...], values: [m1..m4], names: ["Wobble", ...]}). Loading a factory preset sets the
  // macros (none, if it has none); loading one of yours sets them if it was saved with them.
  const presetMacros = (() => {
    const NONE = { map: [[], [], [], []], values: [0, 0, 0, 0], names: ["", "", "", ""] };
    const now = { map: "[[],[],[],[]]", values: [0, 0, 0, 0], names: ["", "", "", ""] };
    const mine = () => { try { const u = JSON.parse(host.storage.getItem(USER_PRESETS) || "{}"); return u && typeof u === "object" ? u : {}; } catch (e) { return {}; } };
    function set(mac) {
      const map = typeof mac.map === "string" ? mac.map : JSON.stringify(mac.map || NONE.map);
      const values = [0, 1, 2, 3].map((i) => Math.min(1, Math.max(0, +((mac.values || [])[i]) || 0)));
      const names = [0, 1, 2, 3].map((i) => (mac.names && typeof mac.names[i] === "string" ? mac.names[i].trim().slice(0, 24) : ""));
      toPlugin({ type: "macroSet", map, values, names });
      now.map = map; now.values = values.slice(); now.names = names.slice();
      if (window.WaverunnerMacros) { window.WaverunnerMacros.assignments(map); window.WaverunnerMacros.values(values, values); window.WaverunnerMacros.names(names); }
    }
    const current = () => { let map; try { map = JSON.parse(now.map); } catch (e) { map = NONE.map; } return { map, values: now.values.slice(), names: now.names.slice() }; };
    // Macros for any patch, from a library of recipes: each moves a few knobs together (amounts in
    // each knob's travel). Only recipes that would do something here are used (Space needs the
    // reverb on, Wobble an LFO on pitch...); two to four are picked, named and set partway up.
    function random(p) {
      if (!p) return NONE;
      const on = (p.osc || []).map((o, i) => (o && o.on ? i + 1 : 0)).filter(Boolean);
      const lfoOn = (dest) => (p.lfo || []).map((l, i) => (l && l.dest === dest ? i + 1 : 0)).filter(Boolean);
      const fx = p.fx || {}, slots = Array.isArray(fx.slots) ? fx.slots : ["dist", "chorus", "delay", "reverb"];
      const live = (t) => slots.includes(t) && fx[t] && fx[t].on;   // an effect in a slot, switched on
      const RECIPES = [
        ["Bloom", { cutoff: 0.25, env2Amt: 0.12, drive: 0.2 }],
        ["Dark", { cutoff: -0.3, res: 0.1 }],
        ["Space", { reverbMix: 0.35, reverbSize: 0.25 }, live("reverb")],
        ["Echo", { delayMix: 0.3, delayFb: 0.25 }, live("delay")],
        ["Grit", { distDrive: 0.4, distMix: 0.35, drive: 0.25 }, live("dist")],
        ["Chorus", { chorusMix: 0.35, chorusDepth: 0.3 }, live("chorus")],
        ["Swirl", { phaserMix: 0.3, phaserColor: 0.3 }, live("phaser")],
        ["Jet", { flangerFb: 0.3, flangerMix: 0.3 }, live("flanger")],
        ["Crunch", { crushBits: -0.25, crushMix: 0.3 }, live("crush")],
        ["Worn", { tapeWow: 0.35, tapeTone: -0.25 }, live("tape")],
        ["Squash", { compAmount: 0.35 }, live("comp")],
        ["Tilt", { eqLow: -0.2, eqHigh: 0.2 }, live("eq")],
        ["Drift", Object.assign({ analog: 0.5 }, ...on.slice(0, 3).map((k) => ({ [`osc${k}Detune`]: 0.2 })))],
        ["Width", Object.assign({}, ...on.slice(0, 3).map((k) => ({ [`osc${k}Width`]: 0.4 }))), on.length > 0],
        ["Travel", { pos: 0.35 }],
        ["Length", { env1D: 0.25, env1S: 0.2, env1R: 0.25 }],
        ["Wobble", Object.assign({}, ...lfoOn("pitch").map((i) => ({ [`lfo${i}Amt`]: 0.04 }))), lfoOn("pitch").length > 0],
        ["Motion", Object.assign({}, ...lfoOn("cutoff").map((i) => ({ [`lfo${i}Amt`]: 0.2 }))), lfoOn("cutoff").length > 0],
      ].filter((r) => r[2] === undefined || r[2]);
      for (let i = RECIPES.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [RECIPES[i], RECIPES[j]] = [RECIPES[j], RECIPES[i]]; }
      // Two to four, in that shuffled order; "Bloom" and "Dark" pull Cutoff opposite ways, so not both.
      const n = 2 + Math.floor(Math.random() * 3), chosen = [];
      for (const r of RECIPES) {
        if (chosen.length >= n) break;
        if ((r[0] === "Dark" && chosen.some((q) => q[0] === "Bloom")) || (r[0] === "Bloom" && chosen.some((q) => q[0] === "Dark"))) continue;
        chosen.push(r);
      }
      const out = { map: [[], [], [], []], values: [0, 0, 0, 0], names: ["", "", "", ""] };
      chosen.slice(0, 4).forEach(([name, to], m) => {
        out.map[m] = Object.entries(to).map(([id, amt]) => ({ id, amt }));
        out.values[m] = Math.round(Math.random() * 40) / 100;
        out.names[m] = name;
      });
      return out;
    }
    return {
      set, current, NONE,
      mapIs(map, names) { now.map = map; if (Array.isArray(names)) now.names = names.slice(0, 4); },
      valuesAre(v) { if (Array.isArray(v)) now.values = v.slice(0, 4); },
      watch() {
        const sel = $("syn-preset");
        sel.addEventListener("change", () => {
          const v = sel.value, name = v.slice(2);
          if (v.startsWith("b:")) { set((host.presetMacros && host.presetMacros(name)) || NONE); activity.apply(host.presetActivity && host.presetActivity(name)); }
          else if (v.startsWith("u:")) { const e = mine()[name]; if (e && e.macros) set(e.macros); if (e) activity.apply(e.activity); }
        });
        // The save form gets a category menu (the built-in presets' categories, or none).
        const cat = document.createElement("select");
        cat.id = "syn-save-category"; cat.setAttribute("aria-label", "Category");
        for (const c of ["", "Keys", "Pads", "Stabs and plucks", "Bass", "Leads", "Textures"]) { const o = document.createElement("option"); o.value = c; o.textContent = c || "No category"; cat.appendChild(o); }
        $("syn-save-name").after(cat);
        $("syn-save").addEventListener("click", () => { const v = sel.value, e = v.startsWith("u:") ? mine()[v.slice(2)] : null; cat.value = (e && e.category) || ""; });
        // Saving one of yours keeps the macros, the activity and the category with it (in its file).
        document.addEventListener("submit", (e) => {
          if (e.target.id !== "syn-save-form") return;
          const name = $("syn-save-name").value.trim().slice(0, 40), u = mine();
          if (!name || !u[name]) return;
          u[name].macros = current();
          const a = activity.current();
          if (a) delete a.saved;   // the track goes in the file, so it travels with it
          if (a) u[name].activity = a; else delete u[name].activity;
          if (cat.value) u[name].category = cat.value; else delete u[name].category;
          host.storage.setItem(USER_PRESETS, JSON.stringify(u));
        });
        // Randomize builds macros for the new patch too; Alt-click re-rolls only the macros.
        document.addEventListener("click", (e) => {
          if (!e.target.closest || !e.target.closest("#syn-random") || !e.altKey) return;
          e.stopPropagation(); e.preventDefault();
          undo.record("Randomize macros", () => set(random(lastPatch)));
          say("New macros for this patch.");
        }, true);
        document.addEventListener("click", (e) => { if (e.target.closest && e.target.closest("#syn-random") && !e.altKey && lastPatch) { set(random(lastPatch)); activity.randomize(); } });
      },
      random(p) { return random(p); },
    };
  })();

  // ---- Undo: Randomize, a preset; deleting or saving over your preset -----------------------------
  // Each replaces the whole patch at once (in Ableton's own undo every knob is a step of its own),
  // so the status line offers Undo for a few seconds after. Undo steps back through a run of them
  // (Randomize, Randomize, Randomize...) and Redo forward again. Turning a knob in between means
  // you're keeping what you have: the offer goes, rather than undo your change with it.
  // Deleting one of your presets, or saving over one, can be undone the same way. Those steps
  // touch only that one preset (never the patch, or presets saved since), so a knob turned later
  // leaves them in place.
  const undo = (() => {
    const back = [], fwd = [], SHOW_MS = 8000, MAX = 30, USER = "waverunner-user-presets";
    const sel = () => $("syn-preset");
    let presetNow = "", timer = 0, held = false;
    const snap = (what) => ({ patch: JSON.parse(JSON.stringify(lastPatch)), preset: presetNow, macros: presetMacros.current(), activity: activity.current(), what });
    const mine = () => { try { const u = JSON.parse(host.storage.getItem(USER) || "{}"); return u && typeof u === "object" ? u : {}; } catch (e) { return {}; } };
    // One of your presets as it is now (null: there's none of that name), to put back later.
    const snapPreset = (name, what) => { const u = mine(); return { name, value: Object.prototype.hasOwnProperty.call(u, name) ? JSON.stringify(u[name]) : null, preset: sel().value, what }; };
    function show() {
      $("undo").hidden = !back.length; $("redo").hidden = !fwd.length;
      clearTimeout(timer);
      if (back.length || fwd.length) timer = setTimeout(() => { if (held) return; hide(); }, SHOW_MS);
    }
    function hide() {
      clearTimeout(timer);
      if ($("status-line").contains(document.activeElement) && document.activeElement.matches(".undo-btn")) sel().focus();
      $("undo").hidden = $("redo").hidden = true;
    }
    function forget() {
      // A preset deleted or saved over just now stays undoable; older steps go with the rest.
      const keep = (a) => { const k = a.filter((s) => s.name !== undefined && Date.now() - s.at < SHOW_MS); a.length = 0; a.push(...k); };
      keep(back); keep(fwd);
      if (back.length || fwd.length) show(); else hide();
    }
    function did(before) { before.at = Date.now(); back.push(before); if (back.length > MAX) back.shift(); fwd.length = 0; show(); }
    function apply(s) {
      if (s.name !== undefined) {   // one of your presets: put it back as it was (or take it away again)
        const u = mine();
        if (s.value === null) delete u[s.name]; else u[s.name] = JSON.parse(s.value);
        host.storage.setItem(USER, JSON.stringify(u));
        if (host.refreshPresets) host.refreshPresets(s.preset);
        const p = sel(); if (p.value !== s.preset) p.value = "";
        presetNow = p.value; $("syn-del").hidden = !presetNow.startsWith("u:");
        return;
      }
      lastPatch = s.patch; patchJson = JSON.stringify(s.patch);
      wholePatch = true;
      try { if (host.setPatch) host.setPatch(JSON.parse(patchJson)); } finally { wholePatch = false; }
      toPlugin({ type: "params", json: patchJson });
      if (s.macros) presetMacros.set(s.macros);
      if (s.activity) activity.apply(s.activity, true);
      const p = sel(); p.value = s.preset; if (p.value !== s.preset) p.value = "";
      presetNow = p.value; $("syn-del").hidden = !presetNow.startsWith("u:");
      queuePictures();
      if (window.WaverunnerMacros) window.WaverunnerMacros.live(lastPatch, null);
    }
    function step(from, to, verb) {
      const s = from.pop(); if (!s) return;
      const other = s.name !== undefined ? snapPreset(s.name, s.what) : snap(s.what);
      other.at = Date.now(); to.push(other); apply(s);
      say(`${verb} ${s.what}.`);
      show();
    }
    return {
      menuIs(v) { presetNow = v; },   // the menu was set from outside (a reopened project)
      // The synth's controls are on the page: watch Randomize and the preset menu, before and after
      // the synth's own handlers (capture runs first, bubbling after).
      watch() {
        presetNow = sel().value;
        let before = null;
        document.addEventListener("click", (e) => { if (e.target.closest("#syn-random") && lastPatch) { before = snap("Randomize"); wholePatch = true; } }, true);
        document.addEventListener("click", (e) => {
          if (!e.target.closest("#syn-random") || !before) return;
          wholePatch = false; presetNow = sel().value; did(before); before = null; say("Randomized.");
        });
        sel().addEventListener("focus", () => { presetNow = sel().value; });
        document.addEventListener("change", (e) => {
          if (e.target === sel() && lastPatch) { before = snap(""); wholePatch = true; }
        }, true);
        sel().addEventListener("change", () => {
          wholePatch = false;
          const o = sel().selectedOptions[0], name = o && o.value ? o.textContent : "";
          if (before && name) {
            // A preset's notes (what it is, what its macros do) show in the status line as it loads.
            const v = sel().value, mineNow = v.startsWith("u:") ? mine()[v.slice(2)] : null;
            const note = String((v.startsWith("b:") && host.presetNotes ? host.presetNotes(v.slice(2)) : mineNow && mineNow.notes) || "").trim();
            before.what = `loading \u201c${name}\u201d`; did(before); say(note ? `\u201c${name}\u201d: ${note}` : `Loaded \u201c${name}\u201d.`);
          }
          before = null; presetNow = sel().value;
        });
        // Delete, and Save under a name you already have: note the preset first, offer Undo after.
        let gone = null;
        document.addEventListener("click", (e) => {
          if (e.target.closest("#syn-del") && sel().value.startsWith("u:")) { const n = sel().value.slice(2); gone = snapPreset(n, `deleting \u201c${n}\u201d`); }
        }, true);
        document.addEventListener("click", (e) => {
          if (!e.target.closest("#syn-del") || !gone) return;
          const g = gone; gone = null;
          if (g.value !== null && !Object.prototype.hasOwnProperty.call(mine(), g.name)) { did(g); presetNow = sel().value; say(`Deleted \u201c${g.name}\u201d.`); }
        });
        let over = null;
        document.addEventListener("submit", (e) => {
          if (e.target.id !== "syn-save-form") return;
          const n = $("syn-save-name").value.trim().slice(0, 40);
          over = n ? snapPreset(n, `saving over \u201c${n}\u201d`) : null;
          if (over && over.value === null) over = null;   // a new name: nothing is lost
        }, true);
        document.addEventListener("submit", (e) => {
          if (e.target.id !== "syn-save-form" || !over) return;
          const o = over; over = null;
          const now = mine()[o.name];
          if (now && JSON.stringify(now) !== o.value) { did(o); say(`Saved over \u201c${o.name}\u201d.`); }
          presetNow = sel().value;
        });
        $("undo").addEventListener("click", () => step(back, fwd, "Undid"));
        $("redo").addEventListener("click", () => step(fwd, back, "Redid"));
        // Not while you're reaching for it.
        const bar = $("status-line");
        bar.addEventListener("pointerenter", () => { held = true; });
        bar.addEventListener("pointerleave", () => { held = false; show(); });
        bar.addEventListener("focusin", () => { held = true; });
        bar.addEventListener("focusout", () => { held = false; show(); });
      },
      // Something that isn't a patch replacing itself (new macros): undoable the same way.
      record(what, change) { if (!lastPatch) { change(); return; } const before = snap(what); change(); did(before); },
      forget,
      get canUndo() { return back.length > 0; },
    };
  })();

  // Drop a GPX file or a preset file anywhere on the window.
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes("Files");
  window.addEventListener("dragenter", (e) => { if (hasFiles(e)) { dragDepth++; $("drop-hint").hidden = false; } });
  window.addEventListener("dragleave", () => { if (dragDepth && --dragDepth === 0) $("drop-hint").hidden = true; });
  window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener("drop", async (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    $("drop-hint").hidden = true;
    const pf = [...e.dataTransfer.files].find((x) => /\.waverunner$/i.test(x.name));
    if (pf) { toPlugin({ type: "presetImport", name: pf.name.replace(/\.waverunner$/i, ""), text: await pf.text() }); return; }
    const f = [...e.dataTransfer.files].find((x) => /\.gpx$/i.test(x.name));
    if (!f) { say("That isn't a GPX file or a Waverunner preset.", true); return; }
    say("Reading " + f.name + "…");
    toPlugin({ type: "gpxText", name: f.name.replace(/\.gpx$/i, ""), text: await f.text() });
  });

  // ---- start ----------------------------------------------------------------------------------
  const load = (src) => new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.charset = "utf-8";   // some web views read scripts as Latin-1 otherwise
    s.src = src;
    s.onload = ok;
    s.onerror = () => fail(new Error("couldn't load " + src));
    document.body.appendChild(s);
  });
  (async () => {
    try {
      const section = await (await fetch("synth-section.html")).text();
      $("synth-slot").outerHTML = section;
      document.querySelector(".syn-title-row h2").after($("activity-tools"));
      // The header: the 3D route as tall as the header on the left; the title row (with the activity
      // menu and the status line) and, under it, the elevation profile, the global knobs and the
      // output's level meter. The website's own readout and "What do these do?" aren't shown (the
      // profile's caption gives the stretch in km).
      const head = document.querySelector(".syn-head");
      // The header's picture is the activity in 3D (route3d.js); the website's flat map is kept out
      // of sight (the synth still draws it).
      $("hidden-parts").appendChild($("syn-map"));
      $("rb-map").appendChild(view3d.canvas);
      head.prepend($("rb-map"));
      head.appendChild($("rb-profile"));
      head.appendChild($("output"));
      $("activity-tools").after($("status-line"));
      picker($("activity"), /^(id|act):/, "activity", "act-picker").after(activity.lock);
      activity.lock.after($("act-pop"));
      // The preset menu, Delete and Save form one group (the patch); Randomize stands on its own,
      // then the explainer's ⓘ.
      const patch = document.createElement("div");
      patch.className = "patch-group"; patch.setAttribute("role", "group"); patch.setAttribute("aria-label", "Patch");
      $("syn-preset").before(patch);
      patch.append(picker($("syn-preset"), /^[bu]:/, "preset", "preset"), $("syn-del"), $("syn-save"));
      document.querySelector(".syn-title-row").append($("explain-open"));
      if (!BROWSER) document.querySelector(".syn-title-row").append(uiSize.select);   // a web page sizes itself
      $("explain-body").innerHTML = await (await fetch("explainer.html")).text();
      $("hidden-parts").append($("syn-readout"));
      document.querySelector(".syn-info")?.remove();
      $("output").hidden = false;
      await load("waverunner-core.js");
      await load("waverunner-synth-ui.js");
      await load("route3d.js");
      await load("explainer.js");
      await load("macros.js");
      await load("tooltips.js");
      window.WaverunnerMacros.setSend(toPlugin);
      window.WaverunnerMacros.onChange = () => { if (host.redraw) host.redraw(); queuePictures(); };   // (and the lighting: a macro may bring a warp in)
      view3d.start();
      presetMacros.watch();   // before Undo's own listeners, so a save with new macros counts as a change
      undo.watch();
      host.say = say;
      const data = await (await fetch("waverunner.json")).json();
      runs = data.runs.map((r) => ({ ...r, track: W().decodeTrack(r.track) }));
      fillActivities();
      if (pendingActivity) showActivity(pendingActivity);
      pendingActivity = null;
      toPlugin({ type: "ready" });
      // The synth's own messages (preset saved...) show in the same status line.
      const synStatus = $("syn-status");
      let fromSynth = "";
      new MutationObserver(() => {
        const t = synStatus.textContent;
        if (t) { say(t); fromSynth = t; }
        else if (fromSynth && $("status-text").textContent === fromSynth) { say(""); fromSynth = ""; }   // its message is done
      }).observe(synStatus, { childList: true, characterData: true, subtree: true });
      new ResizeObserver(queueFit).observe(document.querySelector("main"));
      new ResizeObserver(() => drawProfile()).observe($("profile"));
      relayout();
      new MutationObserver(relayout).observe($("syn-fx"), { childList: true });
      markMap();
      new MutationObserver(markMap).observe($("syn-map"), { childList: true, subtree: true, attributeFilter: ["d"] });
      queueFit();
    } catch (err) {
      say("The interface didn't load: " + err.message, true);
    }
  })();
})();
