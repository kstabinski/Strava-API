/* Waverunner in a web browser: the plugin's own window (index.html and host.js), with this script
   in the plugin's place. It answers the window's messages as the plugin does (src/plugin/UiBridge.cpp
   lists them; so does the top of host.js), so the website shows exactly the plugin:

     the sound        the plugin's C++ engine, compiled to WebAssembly (web/waverunner-engine.wasm), in an AudioWorklet,
                      with the macros applied in it, block by block, as the plugin applies them;
     your presets     kept in this browser (the plugin keeps them as files);
     your activities  GPX files you load, kept in this browser;
     the sound now    the patch, macros and activity, kept so a reload brings them back.

   Load it before host.js. It needs WaverunnerPresets (the factory presets) and
   WaverunnerMacroTargets (macro-targets.js). The sound starts with the first click or key press,
   as browsers require. */
(() => {
  "use strict";
  // The website stamps its files with the release (?v=…, tools/publish_site.js sets it), so a new
  // release never mixes with old files a browser kept. Empty in the plugin.
  const V = (typeof window !== "undefined" && window.WaverunnerStamp) || "";
  const T = window.WaverunnerMacroTargets;
  const FACTORY = window.WaverunnerPresets || [];
  const INIT = (FACTORY.find((f) => f.name === "Init") || FACTORY[0] || {}).patch || null;

  // ---- storage ----------------------------------------------------------------------------------
  const LS = (() => { try { localStorage.setItem("wr-probe", "1"); localStorage.removeItem("wr-probe"); return localStorage; } catch (e) { return null; } })();
  const KEY = { patch: "waverunner-app-patch", macros: "waverunner-app-macros", activity: "waverunner-app-activity",
    presets: "waverunner-app-presets", activities: "waverunner-app-activities", store: "waverunner-app-store", presetShown: "waverunner-app-preset-shown" };
  const load = (k, fallback) => { try { const v = LS && LS.getItem(KEY[k]); return v == null ? fallback : JSON.parse(v) ?? fallback; } catch (e) { return fallback; } };
  const keep = (k, v) => { try { if (!LS) return false; LS.setItem(KEY[k], JSON.stringify(v)); return true; } catch (e) { return false; } };
  const later = {};   // writes that can wait a moment (the patch changes as a knob turns)
  const keepSoon = (k, get) => { clearTimeout(later[k]); later[k] = setTimeout(() => keep(k, get()), 400); };

  let knobs = load("patch", null) || INIT;
  const NO_MACROS = () => ({ map: [[], [], [], []], values: [0, 0, 0, 0], names: ["", "", "", ""] });
  let mac = load("macros", null) || NO_MACROS();
  const presets = load("presets", {});        // {name: preset file}
  const activities = load("activities", {});  // {name: {label, km, track}}
  const store = load("store", {});            // the window's own settings
  let activity = load("activity", null);      // {id} or {label, km, track, saved}

  const cleanName = (n, max = 40) => String(n || "").trim().slice(0, max);
  const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

  // ---- talking to the window --------------------------------------------------------------------
  const listeners = [];
  const emit = (m) => { for (const fn of listeners) fn(m); };
  const say = (text, error = false) => emit({ type: "status", text, error });

  // ---- the engine ---------------------------------------------------------------------------------
  const engine = { ctx: null, node: null, latest: {}, notes: [], ready: null };
  const held = new Map();   // notes held now: note -> velocity
  function toEngine(m) {
    if (engine.node) engine.node.port.postMessage(m);
    else if (m.type === "params" || m.type === "macros" || m.type === "tables" || m.type === "curves") engine.latest[m.type] = m;   // sent once it starts
    else engine.notes.push(m);   // the key that starts the sound plays too
  }
  function startEngine() {
    if (engine.ready) return engine.ready;
    engine.ready = (async () => {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC || !("audioWorklet" in AC.prototype)) throw new Error("This browser can't run the synth (it needs AudioWorklet).");
      const ctx = new AC({ latencyHint: "interactive" });
      // The engine is the plugin's own, compiled to WebAssembly (waverunner-engine.wasm).
      const [wasm] = await Promise.all([fetch("waverunner-engine.wasm" + V).then((r) => {
        if (!r.ok) throw new Error("Couldn't load the synth engine.");
        return r.arrayBuffer();
      }), ctx.audioWorklet.addModule("waverunner-engine.js" + V)]);
      await ctx.audioWorklet.addModule("waverunner-synth-worklet.js" + V);
      const node = new AudioWorkletNode(ctx, "waverunner-synth", { numberOfInputs: 0, outputChannelCount: [2], processorOptions: { wasm } });
      node.connect(ctx.destination);
      node.port.onmessage = ({ data }) => { if (data && data.type === "state") stateFrom(data); };
      engine.ctx = ctx; engine.node = node;
      for (const t of ["params", "macros", "curves", "tables"]) if (engine.latest[t]) node.port.postMessage(engine.latest[t]);
      for (const m of engine.notes) node.port.postMessage(m);
      engine.latest = {}; engine.notes = [];
    })();
    engine.ready.catch((e) => { engine.ready = null; say(e.message, true); });
    return engine.ready;
  }
  // Browsers start sound only after a click or a key press.
  const wake = () => { startEngine().then(() => { if (engine.ctx.state !== "running") engine.ctx.resume(); }).catch(() => {}); };
  for (const ev of ["pointerdown", "keydown", "touchstart"]) window.addEventListener(ev, wake, { capture: true });

  // What the engine is doing, as the plugin reports it (30 times a second). Until the sound starts,
  // a quieter report keeps the macros and the meter showing.
  let heard = 0;
  function stateFrom(s) {
    heard = performance.now();
    const notes = [...held.keys()].sort((a, b) => a - b);
    emit({ ...s, notes, vels: notes.map((n) => held.get(n)), peak: s.peak || [0, 0], macros: mac.values.slice(), macrosNow: s.macrosNow || mac.values.slice() });
  }
  setInterval(() => {
    if (performance.now() - heard < 500 || !knobs) return;
    emit({ type: "state", pos: knobs.pos, voices: 0, cut: 0, res: 0, posMod: 0, cutMod: 0, resMod: 0, lfos: [], env1: [0, 0], env2: [0, 0], env3: [0, 0],
      notes: [], vels: [], peak: [0, 0], macros: mac.values.slice(), macrosNow: mac.values.slice() });
  }, 100);

  // ---- macros: what each drives, as the engine applies them ---------------------------------------
  function sendMacros() {
    const amounts = {};
    mac.map.forEach((list, m) => (list || []).forEach(({ id, amt }) => { if (T[id] && T.path(id)) (amounts[id] = amounts[id] || [0, 0, 0, 0])[m] = +amt || 0; }));
    const targets = Object.entries(amounts).map(([id, amts]) => ({ id, lo: T[id][0], hi: T[id][1], curve: T[id][2], amts }));
    toEngine({ type: "macros", mac: { values: mac.values.slice(), targets } });
    keepSoon("macros", () => mac);
  }
  const macroMap = () => ({ type: "macroMap", map: JSON.stringify(mac.map), names: JSON.stringify(mac.names) });
  function setAmount(m, id, amt) {
    if (!(m >= 0 && m < 4) || !T[id]) return;
    const list = mac.map[m].filter((t) => t.id !== id);
    if (Math.abs(amt) > 1e-6) list.push({ id, amt: Math.max(-1, Math.min(1, amt)) });
    mac.map[m] = list;
  }

  // ---- activities ---------------------------------------------------------------------------------
  let runs = [];
  const runsReady = fetch("waverunner.json" + V).then((r) => r.json()).then((d) => { runs = d.runs || []; }).catch(() => {});
  const delta = (v, scale) => { let prev = 0; return v.map((x) => { const q = Math.round(x * scale), d = q - prev; prev = q; return d; }); };
  function encodeTrack(t) {
    const o = { lat: delta(t.lat, 1e6), lng: delta(t.lng, 1e6), alt: delta(t.alt, 10) };
    if (t.hasEle === false) o.hasEle = false;
    if (t.secs) o.time = delta(t.secs, 1);
    for (const k of ["hr", "cad", "pwr"]) if (t[k]) o[k] = delta(t[k], 1);
    return o;
  }
  const sameTrack = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const savedName = (track) => Object.keys(activities).find((n) => sameTrack(activities[n].track, track)) || "";
  function freeName(name) {
    const base = cleanName(name, 60) || "My activity";
    if (!activities[base]) return base;
    for (let i = 2; ; i++) if (!activities[`${base} ${i}`]) return `${base} ${i}`;
  }
  function activityMessage() {
    const a = activity;
    if (!a || a.id) {
      const r = runs.find((x) => a && x.id === a.id) || runs[0];
      return { type: "activity", id: r ? r.id : (a && a.id) || "", label: r ? r.fullName || r.day : "", km: r ? r.km : 0, saved: "" };
    }
    return { type: "activity", id: "", label: a.saved || a.label, km: a.km, saved: a.saved || "", track: JSON.stringify(a.track) };
  }
  function setActivity(a) {
    activity = a;
    keep("activity", activity);
    emit(activityMessage());
  }
  const listActivities = () => emit({ type: "activities", list: Object.keys(activities).sort(byName) });
  function keepActivities() {
    if (keep("activities", activities)) return "";
    return "This browser has no room left for more activities. Delete one you don't need.";
  }
  function loadGpxText(text, fallback) {
    const W = window.WaverunnerCore;
    let g;
    try { g = W.parseGPX(text); } catch (e) { return "That file isn't valid GPX."; }
    if (!g || g.lat.length < 2) return "That file has no track in it.";
    const r = W.resample(g.lat, g.lng, g.alt);
    if (!(r.total >= 50)) return "That track is too short (under 50 m).";
    const track = encodeTrack(g), label = cleanName(g.name, 60) || cleanName(fallback, 60) || "My activity", km = Math.round(r.total / 10) / 100;
    let saved = savedName(track), err = "";
    if (!saved) { saved = freeName(label); activities[saved] = { label, km, track }; err = keepActivities(); if (err) { delete activities[saved]; saved = ""; } }
    setActivity({ label, km, track, saved });
    listActivities();
    say(saved ? `Loaded “${saved}”, saved in your activities.` : err || "Loaded.", !!err);
    return "";
  }
  function chooseGpx() {
    const input = document.createElement("input");
    input.type = "file"; input.accept = ".gpx,application/gpx+xml";
    input.addEventListener("change", async () => {
      const f = input.files && input.files[0];
      if (!f) return;
      const err = loadGpxText(await f.text(), f.name.replace(/\.gpx$/i, ""));
      if (err) say(err, true);
    });
    input.click();
  }

  // ---- presets ------------------------------------------------------------------------------------
  const keepPresets = () => keep("presets", presets) || (say("This browser has no room left to save presets.", true), false);
  function presetFile(name, p) { return { format: "waverunner-preset", version: 1, ...p, name }; }

  // ---- the window's messages ----------------------------------------------------------------------
  function handle(m) {
    if (!m || typeof m !== "object") return;
    const t = m.type;
    if (t === "params") {
      try { knobs = JSON.parse(m.json); } catch (e) { return; }
      toEngine({ type: "params", p: knobs });
      keepSoon("patch", () => { const { cap, ...p } = knobs; return p; });
    } else if (t === "tables" || t === "curves") toEngine(m);
    else if (t === "noteOn") { held.set(m.note, Math.round((+m.vel || 0) * 100) / 100); wake(); toEngine(m); }
    else if (t === "noteOff") { held.delete(m.note); toEngine(m); }
    else if (t === "allOff") { held.clear(); toEngine(m); }
    else if (t === "bend" || t === "wheel") toEngine(m);
    else if (t === "macro") { if (m.i >= 0 && m.i < 4) { mac.values[m.i] = Math.max(0, Math.min(1, +m.value || 0)); sendMacros(); } }
    else if (t === "macroSet") {
      try { const map = JSON.parse(m.map); if (Array.isArray(map)) mac.map = [0, 1, 2, 3].map((i) => (Array.isArray(map[i]) ? map[i].filter((x) => x && T[x.id]) : [])); } catch (e) {}
      if (Array.isArray(m.names)) mac.names = [0, 1, 2, 3].map((i) => cleanName(m.names[i], 24));
      if (Array.isArray(m.values)) mac.values = [0, 1, 2, 3].map((i) => Math.max(0, Math.min(1, +m.values[i] || 0)));
      sendMacros(); emit(macroMap());
    } else if (t === "macroAmt") { setAmount(+m.i, m.id, +m.amt || 0); sendMacros(); emit(macroMap()); }
    else if (t === "activity") { runsReady.then(() => { if (runs.some((r) => r.id === m.id)) setActivity({ id: m.id }); }); }
    else if (t === "activityTrack") {
      let track; try { track = JSON.parse(m.track); } catch (e) { say("That preset's activity couldn't be read.", true); return; }
      setActivity({ label: m.label || "Your activity", km: +m.km || 0, track, saved: savedName(track) });
    } else if (t === "chooseGpx") chooseGpx();
    else if (t === "gpxText") { const err = loadGpxText(m.text || "", m.name || ""); if (err) say(err, true); }
    else if (t === "activities") listActivities();
    else if (t === "activityLoad") {
      const a = activities[m.name];
      if (!a) { say(`There's no activity called “${m.name}” any more.`, true); listActivities(); return; }
      setActivity({ label: a.label, km: a.km, track: a.track, saved: m.name });
    } else if (t === "activitySave") {
      if (!activity || activity.id || !activity.track) { say("Only your own activities can be saved (the built-in ones are always here).", true); return; }
      const name = cleanName(m.name, 60);
      if (!name) return;
      if (activities[name]) { say(`You already have an activity called “${name}”.`, true); return; }
      activities[name] = { label: activity.label, km: activity.km, track: activity.track };
      const err = keepActivities();
      if (err) { delete activities[name]; say(err, true); return; }
      setActivity({ ...activity, saved: name }); listActivities();
      say(`Saved to your activities as “${name}”.`);
    } else if (t === "activityRename") {
      const from = m.name, to = cleanName(m.to, 60);
      if (!activities[from] || !to) return;
      if (to !== from && activities[to] && to.toLowerCase() !== from.toLowerCase()) { say(`You already have an activity called “${to}”.`, true); return; }
      const a = activities[from]; delete activities[from]; activities[to] = a; keepActivities();
      if (activity && activity.saved === from) setActivity({ ...activity, saved: to });
      listActivities(); say(`Renamed to “${to}”.`);
    } else if (t === "activityDelete") {
      if (!activities[m.name]) return;
      delete activities[m.name]; keepActivities();
      if (activity && activity.saved === m.name) setActivity({ ...activity, saved: "" });
      listActivities(); say(`Deleted “${m.name}”. It plays on until you choose another.`);
    } else if (t === "presetSave") {
      const name = cleanName(m.name);
      let p; try { p = JSON.parse(m.preset); } catch (e) { say("Couldn't save that preset.", true); return; }
      if (!name || !p || typeof p.patch !== "object") { say("Couldn't save that preset.", true); return; }
      presets[name] = presetFile(name, p); keepPresets();
    } else if (t === "presetDelete") { delete presets[m.name]; keepPresets(); }
    else if (t === "presetImport") {
      let p; try { p = JSON.parse(m.text); } catch (e) { p = null; }
      if (!p || typeof p !== "object" || typeof p.patch !== "object") { say("That file isn't a Waverunner preset.", true); return; }
      const base = cleanName(p.name || m.name) || "Imported";
      const content = (x) => { const { name, format, version, ...rest } = x; return JSON.stringify(rest); };
      let name = base;
      for (let i = 2; presets[name] && content(presets[name]) !== content(p); i++) name = `${cleanName(base, 36)} ${i}`;
      presets[name] = presetFile(name, p);
      if (keepPresets()) emit({ type: "presetImported", name, preset: JSON.stringify(presets[name]) });
    } else if (t === "store") { store[m.key] = String(m.value); keep("store", store); }
    else if (t === "presetShown") keep("presetShown", String(m.value || ""));   // the preset menu, shown again next visit
    else if (t === "ready") {
      emit({ type: "presetShown", value: load("presetShown", "") });
      emit({ type: "about", version: window.WaverunnerVersion || "", format: "Web" });
      emit({ type: "patch", json: JSON.stringify(knobs) });
      listActivities();
      runsReady.then(() => emit(activityMessage()));
      const targets = {};
      for (const id of Object.keys(T)) targets[id] = T[id];
      emit({ type: "macroInfo", targets });
      emit(macroMap());
      sendMacros();
    }
    // activityReveal, presetReveal and uiSize are the plugin's alone (Finder, window size).
  }

  // The plugin's web view gives the window these; here they come from this browser.
  const presetsForWindow = () => JSON.stringify(Object.fromEntries(Object.entries(presets).sort(([a], [b]) => byName(a, b))));
  window.__JUCE__ = {
    browser: true,
    backend: {
      emitEvent: (id, m) => { if (id === "waverunner") handle(m); },
      addEventListener: (id, fn) => { if (id === "waverunner") listeners.push(fn); },
    },
    initialisationData: {
      patch: [knobs ? JSON.stringify(knobs) : null],
      factory: [JSON.stringify(FACTORY)],
      presets: [presetsForWindow()],
      storage: [JSON.stringify(store)],
      activity: [],   // sent once the activities have loaded (see "ready")
    },
  };
  if (knobs) toEngine({ type: "params", p: knobs });
  sendMacros();
})();
