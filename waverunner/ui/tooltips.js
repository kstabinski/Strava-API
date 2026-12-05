/* Tooltips: a short explanation of every knob, and of the menus and switches whose meaning isn't
   obvious, at the point of use. Hover a knob's dial or name for a moment, or move to it with the
   keyboard; the same text is each control's accessible description, so screen readers read it too.

   They stay out of the way: none while a knob is being dragged, a macro assigned or the ⓘ panel
   is open, and Escape or a click hides one. Knobs are recognized by their card and their name (as
   macros.js does), and found again whenever the synth rebuilds its controls. */
(() => {
  "use strict";
  const MIX = "How much of the effect you hear against the dry sound.";
  const SYNC_RATE = "How fast it cycles, as a note length at the tempo. Turn Sync off for a rate in Hz.";
  const LFO_SYNC_RATE = "How fast it cycles, as a note length at the tempo, or all the way down, Activity: one cycle over the activity's moving time, as long as it took you. Turn Sync off for a rate in Hz.";
  const TIPS = {
    // The header
    "g.Position": "Where along the activity the section starts, from the start (0%) to the finish (100%), and the phase of the activity oscillators. Turn it while a note plays to travel the route.",
    "g.Grain": "How long the section is, from 1% of the activity up to all of it. The section oscillators turn it into one wave cycle.",
    "g.Stagger": "Unison copies, and the notes of a chord, each read the route a little apart, like runners at a staggered start: the same sound from neighbouring stretches. 0% plays them all at Position.",
    "g.Glide": "How long each note takes to slide from the last one's pitch. Off plays every note at its own pitch straight away.",
    "g.Voices": "How many notes play at once. Mono plays one at a time; Legato also slides between overlapping notes without restarting the envelopes.",
    "g.Master": "The output level, after the effects.",
    "g.Drift": "Small random differences between voices in pitch and filter, drifting slowly, like an analog synth. At 0% every voice is exactly in tune.",
    // Each oscillator
    "o.Level": "How loud this oscillator is in the mix.",
    "o.Pan": "Where this oscillator sits, from left to right.",
    "o.Oct": "Shifts this oscillator by octaves.",
    "o.Semi": "Shifts it by semitones, for intervals such as a fifth (+7).",
    "o.Fine": "Fine tuning in cents. 100 cents make a semitone.",
    "o.Uni": "Unison: how many copies of this oscillator play together, tuned slightly apart.",
    "o.Detune": "How far apart the unison copies are tuned. It needs Uni above 1.",
    "o.Width": "How widely the unison copies spread across the stereo field. It needs Uni above 1.",
    "o.Warp": "Bends the wave; its menu picks how. Sync replays it up to 8 times a cycle, Bend squeezes it toward the middle, Mirror plays its first half forward, then backward and upside down, Quantize steps it. FM, Ring mod and AM let another oscillator, the sub or the noise modulate it, even one that's switched off.",
    // Sub and noise
    "s.Sub": "A sine one or two octaves below the note, for weight.",
    "s.Sub oct": "How far below the note the sub plays: one octave (−1) or two (−2).",
    "s.Noise": "White noise mixed in, for breath and air.",
    "s.Color": "The noise's tone, from dark (0%) to bright (100%).",
    // The filter
    "f.Cutoff": "Where the filter starts to act. You can also drag the graph.",
    "f.Res": "Resonance: a peak at the cutoff. Turned up high, the filter rings.",
    "f.Drive": "Pushes the sound into the filter harder, for grit and saturation.",
    "f.Key track": "How far the cutoff follows the note you play. At 100% it rises an octave with each octave.",
    "f.Vel": "How much further harder-played notes open the filter.",
    // The envelopes
    "a.Attack": "How long a note takes to reach full volume.",
    "a.Decay": "How long it then takes to fall to the sustain level.",
    "a.Sustain": "The level a note holds while the key is down.",
    "a.Release": "How long a note takes to fade after you let go.",
    "a.Vel": "How much softer quietly played notes are. At 0% every note plays at full volume.",
    "m.Attack": "How long the envelope takes to rise when a note starts.",
    "m.Decay": "How long it then takes to fall to the sustain level.",
    "m.Sustain": "The level it holds while the key is down.",
    "m.Release": "How long it takes to return after you let go.",
    "m.Amount": "How far the envelope moves its target, and which way. On Pitch it's in semitones, on Cutoff in octaves.",
    "m.target": "What this envelope moves. Choose a macro to reach any knob through it.",
    // The LFOs
    "l.Rate": "How fast the LFO cycles, in Hz. Turn Sync on to lock it to the tempo.",
    "l.RateSync": LFO_SYNC_RATE,
    "l.Amount": "How far the LFO moves its target either way. On Pitch it's in semitones, on Cutoff in octaves.",
    "l.shape": "The LFO's wave. Section shapes follow the stretch of the activity Position is on: Wander, Heading and Hills, and your heart rate, cadence, speed, power and grade over it (five times Grain long), so they move with Position and loop without a jump. Activity shapes follow the whole activity: Latitude, Longitude and Elevation, and the same metrics from start to finish.",
    "l.target": "What this LFO moves. Choose a macro to reach any knob through it.",
    "l.Sync": "Locks the rate to the tempo, as a note length.",
    "l.Trig": "Restarts the LFO from the beginning of its wave at each new note.",
    "l.OutBack": "Out and back: plays the shape forward one cycle and backward the next, like a course that turns round, so it never jumps from the end back to the start. A saw becomes a smooth rise and fall; an activity shape runs to the finish and back.",
    // The effects
    "x.dist.Drive": "How hard the sound is pushed, from warm to nearly square.",
    "x.dist.Tone": "How bright the distorted sound is.",
    "x.dist.Mix": MIX,
    "x.chorus.Rate": "How fast the chorus voices sway.",
    "x.chorus.Depth": "How far they sway, from a subtle shimmer to a warble.",
    "x.chorus.Mix": MIX,
    "x.delay.Time": "The time between echoes. Turn Sync on to set it as a note length.",
    "x.delay.TimeSync": "The time between echoes, as a note length at the tempo.",
    "x.delay.Feedback": "How many echoes you hear: low gives one or two, high keeps them repeating.",
    "x.delay.Mix": MIX,
    "x.delay.Sync": "Sets the delay time as a note length at the tempo.",
    "x.delay.Ping-pong": "Bounces the echoes between left and right.",
    "x.reverb.Size": "How big the space is: larger rooms have longer tails.",
    "x.reverb.Damp": "How quickly the high frequencies die away in the tail.",
    "x.reverb.Mix": MIX,
    "x.eq.Low": "Boosts or cuts the lows, below the band's frequency (120 Hz to start; click Low to change it).",
    "x.eq.Mid": "Boosts or cuts the middle, around the band's frequency (1 kHz to start; click Mid to change it): cut it to scoop chords, boost it to push them forward.",
    "x.eq.High": "Boosts or cuts the highs, above the band's frequency (6 kHz to start; click High to change it).",
    "x.phaser.Rate": "How fast the phaser sweeps.",
    "x.phaser.Color": "Feeds the phaser back on itself: higher is more pronounced and whistly.",
    "x.phaser.Mix": "How much phaser: at 100% it's the classic half-and-half sweep.",
    "x.flanger.Rate": "How fast the flanger sweeps.",
    "x.flanger.Feedback": "Feeds the flanger back on itself: higher is a metallic jet.",
    "x.flanger.Mix": "How much flanger: at 100% it's the classic half-and-half sweep.",
    "x.crush.Bits": "How many bits each sample keeps: fewer is grittier, 2 is a buzz.",
    "x.crush.Rate": "The sample rate it holds the sound at: lower sounds older and aliased.",
    "x.crush.Mix": MIX,
    "x.tape.Wow": "How much the tape's speed wavers: slow wow and a faster flutter, bending the pitch.",
    "x.tape.Drive": "How hard the tape is driven: rounder and more squashed as it goes up.",
    "x.tape.Tone": "How bright the tape is: lower is duller and older. Drag it up or down; double-click to type a value.",
    "x.tape.Mix": MIX,
    "x.comp.Amount": "How much it evens out the level: the threshold comes down as it turns up, and the level is made up.",
    "x.comp.Rel": "Release: how quickly it lets go after a peak (20 ms pumps, 1 s holds steady). Drag it up or down; double-click to type a value.",
    "x.comp.Attack": "How quickly it catches a peak: slower lets the front of each note through before it turns down, which punches; fastest flattens it.",
    "x.comp.Ratio": "How hard it turns down above the threshold: 2:1 gently, 4:1 firmly, 10:1 nearly flat.",
    "x.dist.Type": "Soft rounds the wave off warmly; Hard clips it flat; Fold folds it back on itself past full level, brighter and more synthetic as Drive goes up.",
    "x.chorus.Voices": "Two voices, Juno-style, or four for a thicker ensemble.",
    "x.reverb.Pre": "Pre-delay: how long after the sound the tail starts (up to 200 ms), so the chord stays clear in front of it. Drag it up or down; double-click to type a value.",
    "x.eq.Freq": "The chosen band's frequency (click Low, Mid or High below to choose). Drag it up or down; double-click to type a value.",
    "x.eq.Q": "How wide the middle band is: low is broad, high is narrow.",
    "x.phaser.Sync": "Sets the phaser's rate as a note length at the tempo.",
    "x.phaser.Stages": "How many allpass stages: more gives more notches, a denser sweep.",
    "x.phaser.RateSync": "How fast it sweeps, as a note length at the tempo.",
    "x.flanger.Sync": "Sets the flanger's rate as a note length at the tempo.",
    "x.flanger.RateSync": "How fast it sweeps, as a note length at the tempo.",
    "x.comp.Mix": "Blends the compressed sound with the dry one (parallel compression).",
    "x.type": "Which effect this slot holds. Choosing one that's in another slot swaps the two; each effect keeps its own settings.",
    "x.pow": "Switches this effect on or off. Drag the card by its header to change where it sits in the chain.",
    // The header
    route3d: "The activity in 3D, at its real elevation (flat ones raised up to 10x), with the section Position and Grain pick lit. Like a map: drag to move over it, scroll or pinch to zoom toward a spot, right-drag or Shift-drag to turn and tilt it, double-click to fly in. The Home button (or the Home key) puts it back.",
    // Macros
    macro: "Turns every knob this macro is assigned to, by the amount set for each. Click its name to assign: drag a ringed knob to set how far it moves, double-click one to remove it.",
  };
  // The filter menu explains the type it's set to.
  const FILTERS = {
    ladder: "Ladder 24: a warm four-pole low-pass that rings richly at high resonance, like a classic analog synth.",
    lp24: "Low-pass 24: removes everything above the cutoff, steeply.",
    lp12: "Low-pass 12: a gentler low-pass.",
    hp12: "High-pass 12: removes everything below the cutoff.",
    bp12: "Band-pass 12: keeps a band around the cutoff.",
    notch: "Notch 12: cuts a narrow band at the cutoff.",
    comb: "Comb: a short echo tuned to the cutoff, fed back by Resonance, for metallic, plucked or hollow tones. With Key track at 100% it follows the note.",
    formant: "Formant: a vowel. The cutoff picks it, A E I O U from low to high, and Resonance sharpens it.",
    off: "Off: the sound passes unfiltered.",
  };

  const $ = (id) => document.getElementById(id);
  const nameOf = (lab) => (lab.dataset.full || lab.textContent).trim();
  // The tooltip key of a knob, from its card and its name.
  function knobKey(k) {
    if (k.closest(".macros")) return "macro";
    const lab = k.querySelector(".k-label");
    if (!lab) return null;
    const label = nameOf(lab), dial = k.querySelector(".k-dial");
    if (k.closest("#syn-global-knobs, #master-slot") || label === "Drift" || label === "Stagger") return "g." + label;
    if (k.closest(".osc")) return "o." + label;
    const card = k.closest(".syn-card");
    if (!card) return null;
    const title = card.querySelector("h3")?.textContent.trim() || "";
    if (card.classList.contains("subnoise")) return "s." + label;
    if (card.classList.contains("filter")) return "f." + label;
    if (card.classList.contains("env")) return (title === "Amp envelope" ? "a." : "m.") + label;
    // A synced rate or delay time steps through note values (its knob tops out elsewhere).
    const top = dial && dial.getAttribute("aria-valuemax");
    if (card.classList.contains("lfo")) return "l." + label + (label === "Rate" && top !== "20" ? "Sync" : "");
    if (card.classList.contains("fx")) return "x." + card.dataset.fx + "." + label + (k.dataset.notevalue ? "Sync" : "");
    return null;
  }
  function controlKey(el) {
    const card = el.closest(".syn-card");
    if (el.matches("select")) {
      if (el.closest("#syn-global-knobs")) return "g.Voices";
      if (card && card.classList.contains("filter")) return "f.type";
      if (card && card.classList.contains("lfo")) return [...el.options].some((o) => o.value === "sine") ? "l.shape" : "l.target";
      if (card && card.classList.contains("env")) return "m.target";
      if (el.matches(".fx-type")) return "x.type";
      if (card && card.classList.contains("fx") && el.closest(".fx-menu")) return "x." + card.dataset.fx + "." + (el.closest(".fx-menu").querySelector(".k-label")?.textContent.trim() || "");
      return null;
    }
    const text = el.textContent.trim();
    if (el.matches(".osc .pow")) return "o.name";
    if (el.matches(".fx-pow")) return "x.pow";
    if (card && card.classList.contains("lfo") && (text === "Sync" || text === "Trig")) return "l." + text;
    if (card && card.classList.contains("lfo") && text === "O+B") return "l.OutBack";
    if (card && card.classList.contains("fx") && el.matches(".tog")) return "x." + card.dataset.fx + "." + text;   // Sync, Ping-pong, Auto
    return null;
  }
  function textOf(key, el) {
    if (key === "f.type") return FILTERS[el.value] || "";
    // An oscillator's name says what it's made of (the card's own description), and switches it.
    if (key === "o.name") { const what = el.closest(".osc")?.querySelector(".osc-sub")?.textContent.trim(); return what ? what.replace(/([^.!?])$/, "$1.") + " Click the name to switch it on or off." : ""; }
    return TIPS[key] || "";
  }
  const titleOf = (key, el) => {
    if (key === "f.type") return "Filter type";
    if (key === "g.Voices") return "Voices";
    if (key === "l.shape") return "LFO shape";
    if (key.endsWith(".target")) return "Target";
    if (key === "x.pow") { const sel = el.closest(".syn-card")?.querySelector(".fx-type"); return (sel && sel.selectedOptions[0]?.textContent) || "Effect"; }
    if (key === "route3d") return "The activity";
    const lab = el.closest(".knob")?.querySelector(".k-label");
    return lab ? nameOf(lab) : el.textContent.trim();
  };

  // Label every control, and give it the text as its accessible description.
  function scan() {
    document.querySelectorAll("#synth .knob, #master-slot .knob").forEach((k) => {
      const key = knobKey(k), text = key && TIPS[key];
      for (const el of [k.querySelector(".k-dial"), k.querySelector(".k-label")]) {
        if (!el) continue;
        if (text) { el.dataset.tip = key; el.removeAttribute("title"); } else delete el.dataset.tip;
      }
      const dial = k.querySelector(".k-dial");
      const by = dial && window.WaverunnerMacros && window.WaverunnerMacros.drivenBy ? window.WaverunnerMacros.drivenBy(dial.dataset.param) : "";
      const desc = [text, by].filter(Boolean).join(" ");
      if (dial) { if (desc) dial.setAttribute("aria-description", desc); else dial.removeAttribute("aria-description"); }
    });
    document.querySelectorAll("#synth select, #synth .syn-card button.tog, #synth .osc button.pow").forEach((el) => {
      const key = controlKey(el), text = key && textOf(key, el);
      if (text) { el.dataset.tip = key; el.setAttribute("aria-description", text); el.removeAttribute("title"); }
      else { delete el.dataset.tip; el.removeAttribute("aria-description"); }
    });
  }

  // ---- the tooltip ------------------------------------------------------------------------------
  const tip = document.createElement("div");
  tip.className = "tip"; tip.id = "tip"; tip.setAttribute("role", "tooltip"); tip.hidden = true;
  tip.innerHTML = '<b class="tip-name"></b><span class="tip-text"></span><span class="tip-by"></span>';
  let timer = 0, shownAt = 0, current = null;
  const quiet = () => {
    const main = document.querySelector("main");
    return !main || main.classList.contains("assigning") || main.classList.contains("explaining") || dragging;
  };
  function show(el) {
    const key = el.dataset.tip, text = key && textOf(key, el);
    if (!text || quiet()) return;
    const main = document.querySelector("main");
    if (tip.parentElement !== main) main.appendChild(tip);
    tip.querySelector(".tip-name").textContent = titleOf(key, el);
    tip.querySelector(".tip-text").textContent = text;
    // What drives it (a macro, an LFO, a mod envelope), from macros.js.
    const M = window.WaverunnerMacros, id = el.closest(".knob")?.querySelector(".k-dial")?.dataset.param;
    const by = tip.querySelector(".tip-by");
    by.textContent = M && M.drivenBy && id ? M.drivenBy(id) : ""; by.hidden = !by.textContent;
    // The window is scaled to fit (host.js): place it in the synth's own pixels.
    const anchor = el.closest(".knob")?.querySelector(".k-dial") || el;
    const m = main.getBoundingClientRect(), scale = m.width / main.offsetWidth || 1, r = anchor.getBoundingClientRect();
    tip.hidden = false;
    tip.style.left = "0px"; tip.style.top = "0px";
    const w = tip.offsetWidth, h = tip.offsetHeight, gap = 8;
    const cx = (r.left + r.width / 2 - m.left) / scale, top = (r.top - m.top) / scale, bottom = (r.bottom - m.top) / scale;
    const below = top - h - gap < 4;
    tip.classList.toggle("below", below);
    const left = Math.max(6, Math.min(main.offsetWidth - w - 6, cx - w / 2));
    tip.style.left = left + "px";
    tip.style.top = (below ? bottom + gap : top - h - gap) + "px";
    tip.style.setProperty("--arrow", cx - left + "px");
    current = el; shownAt = performance.now();
  }
  function hide() {
    clearTimeout(timer);
    if (!tip.hidden) { tip.hidden = true; shownAt = performance.now(); }
    current = null;
  }
  // Hover: after a short pause, or straight away when moving on from another tooltip.
  document.addEventListener("pointerover", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (!el || el === current) return;
    clearTimeout(timer);
    const warm = !tip.hidden || performance.now() - shownAt < 400;
    if (warm) show(el); else timer = setTimeout(() => show(el), 500);
  });
  document.addEventListener("pointerout", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el && !(e.relatedTarget && el.contains(e.relatedTarget))) hide();
  });
  // Keyboard: straight away on focus (not when a click focuses it).
  document.addEventListener("focusin", (e) => {
    const el = e.target.closest?.("[data-tip]");
    if (el && el.matches(":focus-visible")) show(el);
  });
  document.addEventListener("focusout", () => hide());
  let dragging = false;
  document.addEventListener("pointerdown", () => { dragging = true; hide(); }, true);
  document.addEventListener("pointerup", () => { dragging = false; }, true);
  document.addEventListener("pointercancel", () => { dragging = false; }, true);
  document.addEventListener("wheel", hide, { capture: true, passive: true });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !tip.hidden) hide(); }, true);
  window.addEventListener("blur", hide);

  // The synth rebuilds its controls (a preset, a filter type): label them again.
  let queued = false;
  const rescan = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; scan(); }); } };
  // (Only when elements come or go: a value's text changing all the time isn't a rebuild.)
  new MutationObserver((list) => {
    if (list.some((r) => [...r.addedNodes].some((n) => n.nodeType === 1 && (n.matches(".knob, select, button") || n.querySelector?.(".knob, select, button"))))) rescan();
  }).observe(document.getElementById("synth"), { childList: true, subtree: true });
  document.addEventListener("change", (e) => { if (e.target.matches?.("[data-tip]")) rescan(); });
  scan();
  window.WaverunnerTips = { scan, TIPS, FILTERS };
})();
