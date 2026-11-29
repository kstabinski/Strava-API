/* The bridge between the plugin (C++) and the website's synth interface (site/).

   The website's synth code (waverunner-synth-ui.js) looks for window.WaverunnerHost. When it's
   there, the synth sends its engine messages here instead of to the browser's audio, keeps its
   patch and presets here instead of in the browser, and accepts patches from the host (Ableton's
   automation, undo, a reopened project). Everything else is the website's own code.

   Messages, all on the event "waverunner":
     page -> plugin   params {json}, noteOn {note, vel}, noteOff {note}, allOff, bend {value},
                      wheel {value}, race {id}, chooseGpx, gpxText {name, text}, pasteLink,
                      copy {text}, store {key, value}, ready
     plugin -> page   state {..., notes: [held keys]}, patch {json}, race {key, label, km, track?},
                      status {text, error?}
*/
(() => {
  "use strict";
  const J = window.__JUCE__ || null;
  const backend = J && J.backend;
  const init = (J && J.initialisationData) || {};
  const first = (k) => (Array.isArray(init[k]) ? init[k][0] : undefined);
  const toPlugin = (msg) => { if (backend) backend.emitEvent("waverunner", msg); };
  const $ = (id) => document.getElementById(id);

  const STORE = "waverunner-synth-v1";   // the website's key for the current patch
  let stored = {};                       // user presets, kept by the plugin in a file
  try { stored = JSON.parse(first("storage") || "{}") || {}; } catch (e) { stored = {}; }
  let patchJson = first("patch") || null;   // the plugin's current patch

  const host = (window.WaverunnerHost = {
    siteUrl: "https://kevinstabinski.com/waverunner.html",
    send(m) {
      if (m.type === "params") toPlugin({ type: "params", json: JSON.stringify(m.p) });
      else if (m.type !== "tables" && m.type !== "curves") toPlugin(m);   // the plugin builds its own
    },
    storage: {
      getItem: (k) => (k === STORE ? patchJson : Object.prototype.hasOwnProperty.call(stored, k) ? stored[k] : null),
      setItem: (k, v) => {
        if (k === STORE) { patchJson = String(v); return; }   // the patch lives in the plugin's parameters
        stored[k] = String(v);
        toPlugin({ type: "store", key: k, value: String(v) });
      },
    },
    copyText(text) { toPlugin({ type: "copy", text }); return Promise.resolve(); },
    onState: null,   // set by the synth
    setPatch: null,  // set by the synth
  });

  // The synth builds wavetables for its oscillator displays in a Worker. Web views in plugins
  // can't always start workers from the plugin's own pages, so run the same script on the page.
  class InlineWorker {
    constructor(url) {
      this.onmessage = null;
      // The website asks for "waverunner-tables.js" next to the page; here it's in site/.
      this.ready = fetch("site/" + String(url).split("/").pop()).then((r) => {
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
  window.Worker = InlineWorker;

  // ---- races --------------------------------------------------------------------------------
  let runs = [], gpx = null, gpxCount = 0, current = "";
  const W = () => window.WaverunnerCore;
  function fillRaces() {
    const sel = $("race");
    sel.textContent = "";
    for (const r of runs) {
      const o = document.createElement("option");
      o.value = "race:" + r.id;
      o.textContent = `${r.day} (${r.km.toFixed(1)} km)`;
      sel.appendChild(o);
    }
    if (gpx) {
      const o = document.createElement("option");
      o.value = "gpx";
      o.textContent = `Your GPX: ${gpx.day} (${gpx.km.toFixed(1)} km)`;
      sel.appendChild(o);
    }
    sel.value = current;
  }
  function showRace(m) {
    let run;
    if (m.key === "gpx" && m.track) {
      const track = W().decodeTrack(JSON.parse(m.track));
      run = W().buildRun(track, "gpx-" + ++gpxCount, m.label || "Your run", "your file");
      run.track = track;
      gpx = run;
    } else {
      run = runs.find((r) => "race:" + r.id === m.key);
      if (!run) return;
      if (!run.route) Object.assign(run, W().buildRun(run.track, run.id, run.day, run.where));
    }
    current = m.key;
    fillRaces();
    say("");
    window.dispatchEvent(new CustomEvent("waverunner:run", { detail: run }));
  }
  function say(text, error) {
    const s = $("race-status");
    s.textContent = text;
    s.classList.toggle("err", !!error);
  }

  // ---- notes from Ableton on the piano --------------------------------------------------------
  let lit = new Set();
  function showKeys(notes) {
    const now = new Set(notes);
    for (const n of lit) if (!now.has(n)) { const k = document.querySelector(`.key[data-note="${n}"]`); if (k) k.classList.remove("midi"); }
    for (const n of now) if (!lit.has(n)) { const k = document.querySelector(`.key[data-note="${n}"]`); if (k) k.classList.add("midi"); }
    lit = now;
  }

  // ---- fit the window -------------------------------------------------------------------------
  // The synth is laid out at the website's desktop width (1180 px, plugin.css) and scaled to fill
  // the window: down when the window is smaller, up when it's bigger, so nothing ever scrolls.
  // A transform scales text and boxes together in every web view (CSS zoom doesn't in WebKit,
  // which keeps small text from shrinking, so labels overlap).
  let fitQueued = false;
  function fit() {
    fitQueued = false;
    const main = document.querySelector("main"), w = main.offsetWidth, h = main.offsetHeight;
    const z = Math.max(0.4, Math.min(2, (window.innerWidth - 2) / w, (window.innerHeight - 2) / h));
    main.style.transform = `translate(${Math.max(0, (window.innerWidth - w * z) / 2).toFixed(1)}px, 0) scale(${z.toFixed(4)})`;
  }
  const queueFit = () => { if (!fitQueued) { fitQueued = true; requestAnimationFrame(fit); } };
  window.addEventListener("resize", queueFit);

  // ---- messages from the plugin ---------------------------------------------------------------
  let pendingRace = first("race") || null;
  function fromPlugin(m) {
    if (!m || typeof m !== "object") return;
    if (m.type === "state") { if (host.onState) host.onState(m); showKeys(m.notes || []); }
    else if (m.type === "patch") { patchJson = m.json; if (host.setPatch) host.setPatch(JSON.parse(m.json)); }
    else if (m.type === "race") { if (runs.length) showRace(m); else pendingRace = m; }
    else if (m.type === "status") say(m.text, m.error);
  }
  if (backend) backend.addEventListener("waverunner", fromPlugin);
  host.receive = fromPlugin;   // for tests without the plugin

  // ---- controls -------------------------------------------------------------------------------
  $("race").addEventListener("change", (e) => {
    const v = e.target.value;
    if (v.startsWith("race:")) toPlugin({ type: "race", id: v.slice(5) });
  });
  $("gpx").addEventListener("click", () => toPlugin({ type: "chooseGpx" }));
  $("paste").addEventListener("click", () => toPlugin({ type: "pasteLink" }));

  // Drop a GPX file anywhere on the window.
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
    const f = [...e.dataTransfer.files].find((x) => /\.gpx$/i.test(x.name));
    if (!f) { say("That isn't a GPX file.", true); return; }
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
      const section = await (await fetch("site/synth-section.html")).text();
      $("synth-slot").outerHTML = section;
      // The race controls go in the synth's header, beside the position readout (instead of the
      // website's "What do these do?"), and the status beside its title.
      const info = document.querySelector(".syn-info");
      if (info) info.replaceWith($("race-tools")); else document.querySelector(".syn-sub-row").appendChild($("race-tools"));
      document.querySelector(".syn-title-row h2").after($("race-status"));
      await load("site/waverunner-core.js");
      await load("site/waverunner-synth-ui.js");
      const data = await (await fetch("waverunner.json")).json();
      runs = data.runs.map((r) => ({ ...r, track: W().decodeTrack(r.track) }));
      fillRaces();
      if (pendingRace) showRace(pendingRace);
      pendingRace = null;
      toPlugin({ type: "ready" });
      // The synth's own messages (preset saved, link copied...) show in the same status line.
      const synStatus = $("syn-status");
      new MutationObserver(() => { if (synStatus.textContent) say(synStatus.textContent); }).observe(synStatus, { childList: true, characterData: true, subtree: true });
      new ResizeObserver(queueFit).observe(document.querySelector("main"));
      queueFit();
    } catch (err) {
      say("The interface didn't load: " + err.message, true);
    }
  })();
})();
