# Waverunner plugin

The Waverunner wavetable synth from [kevinstabinski.com](https://kevinstabinski.com/waverunner.html), as a VST3 and AU instrument.

**Status: phase 3 of 4.** The plugin has the website's interface. Next: testing it in Ableton.

| Phase | What | Where it's built |
| --- | --- | --- |
| 1 ✅ | C++ engine, wavetable builder and route maths, tested against the website | anywhere with CMake |
| 2 ✅ | Plugin: automatable parameters, MIDI, host tempo, saving with the project, GPX loading, share links | Linux (VST3, standalone); Mac (VST3, AU, standalone) |
| 3 ✅ | The website's interface inside the plugin (JUCE 8 web view) | Linux (tested); Mac (WKWebView) |
| 4 | Testing in Ableton | Mac |

## Build it on a Mac

You need:
- Xcode, from the App Store. Open it once so it finishes installing.
- Xcode's command-line tools.
- CMake.
- Node.js, which only the tests need.

With [Homebrew](https://brew.sh), you can install the tools from Terminal:

```bash
xcode-select --install
```

```bash
brew install cmake node
```

Get the code, then build. The first build downloads JUCE (about 110 MB) and takes a few minutes:

```bash
git clone -b claude/amazing-euler-gduubw https://github.com/kstabinski/Strava-API.git
```

```bash
cd Strava-API/waverunner-plugin
```

```bash
cmake -S . -B build -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0
```

```bash
cmake --build build --config Release -j 8
```

The build copies the plugin to where Ableton looks for it:
- `~/Library/Audio/Plug-Ins/VST3/Waverunner.vst3`
- `~/Library/Audio/Plug-Ins/Components/Waverunner.component` (the Audio Unit)

A standalone app is also built, in `build/Waverunner_artefacts/Release/Standalone/`. It's handy for a quick try with a MIDI keyboard.

Check that it works. `auval` is Apple's own Audio Unit validator, and Logic and Ableton rely on it passing:

```bash
ctest --test-dir build -C Release --output-on-failure
```

```bash
auval -v aumu Wvrn Kevk
```

In Ableton:
1. Open **Settings → Plug-Ins**.
2. Turn on **Use VST3 Plug-in System Folders** and/or **Use Audio Units v2**.
3. Click **Rescan**.
4. Waverunner appears under **Plug-Ins → Kev's Kitchen**.

You built it on your own Mac, so macOS doesn't block it. Copying it to someone else's Mac would need Apple code signing and notarization, which needs a paid Apple Developer account.

## Build it on Linux

You need the JUCE dependencies. On Ubuntu, install them with:

```bash
sudo apt install libasound2-dev libxrandr-dev libxinerama-dev libxcursor-dev libxcomposite-dev libxext-dev libfontconfig1-dev libfreetype-dev libwebkit2gtk-4.1-dev libgtk-3-dev
```

Then build and test:

```bash
cmake -S . -B build
```

```bash
cmake --build build -j 8
```

```bash
ctest --test-dir build --output-on-failure
```

To use a JUCE checkout you already have instead of downloading one, add `-DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE` to the first command.

## Using it

**The window is the website's synth.** It's the same interface as kevinstabinski.com/waverunner.html, served from inside the plugin, so it works offline:
- The route map, the six oscillators with their live waves, the filter graph, the envelopes and LFOs with their moving dots, the effects, Randomize, and the 88-key piano.
- The header's title row, left to right: the title (in the site's Nasalization logo face); the activity, as one menu (the built-in activities grouped as Races, Rides and Hikes by their short names, each one's full name as its tooltip, then **Your activities**: your saved ones by name, one a preset brought if it isn't saved, **Load a GPX file…**, and for your own activity **Rename or delete…** or **Save this activity…**); the activity lock; the status line; the patch group (**Preset** menu, Save); **Randomize** on its own; and **ⓘ**.
- **ⓘ** opens **How an activity becomes a wavetable**, the website's explainer, over the synth and under the header, in three columns: **Where in the activity**, the activity in 3D framed on the section Position and Grain pick, lit, with the dashed straight line from its start to its end at their heights (it moves like the header's view, and its Home button frames the section again); the section oscillators (Wander, Heading, Hills) measured over that stretch, stacked; and the activity oscillators (Latitude, Longitude, Elevation) over the whole activity, stacked, each saying what it's made of, under a short caption. It redraws as you turn Position or Grain, or as notes move Position. Escape, Close or ⓘ again closes it. (The oscillator cards don't print what they're made of: hover over a wave to see it.)
- The header is laid out over the oscillators below it: the activity in 3D over Wander, the elevation profile over Heading, Position, Grain, Glide and Voices over Hills, and the meter and Master over Sub & noise.
- **The activity in 3D** sits under the title row on the left: the route at its real elevation over a ground plane, as a shaded wall (height raised for flat activities, at most 10x, so a race shows its rises without inventing hills), turned so its long side runs across. The section Position and Grain pick is lit amber, with a dot where it starts, following the engine's position. Move around it like Google Earth: **drag** moves the ground (the spot you grab stays under the pointer, and a flick glides on a little); **scroll** or pinch moves toward the spot under the pointer; **right-drag**, Option-drag, Shift-drag or Ctrl-drag orbits and tilts around the middle of the view, and so does dragging the **compass** in its corner (its amber needle points north; click it to face north); on a Mac trackpad, a two-finger **rotate** turns it; **double-click** flies in to a spot; the arrow keys move it and Shift + arrows turn and tilt it; + and − zoom. Until you move it, it frames the whole activity (a new activity is framed afresh); once moved, a **Home** button in its corner (or the Home key) frames it again. Its label says what it shows for screen readers. To its right: the activity's **elevation profile** with the section lit, and above it the section in km (e.g. `14.00–16.10 km`) and the height range (`122–164 m`).
- Beside the profile, the knobs that move it (Position, Grain) with Glide and Voices, then a two-channel **peak meter** (0 to -60 dB, with peak hold), and **Master** beside it.
- The activity oscillators sit in the order Latitude, Longitude, Elevation (Elevation under Hills). Only the cards move: patches, links and host parameters keep the website's order.
- **Sub & noise**, with **Analog** (the oscillators' drift), is a column beside the six oscillators.
- **Two mod envelopes:** Mod envelope 1 and Mod envelope 2 (on the website too), each with its own target (anything an LFO can aim at, Macros included). The envelope knobs read A, D, S, R and Vel or Amt, so the filter and three envelopes share one row; each keeps its full name for screen readers. Both count in the reach arcs on Position, Cutoff and Resonance.
- **Oscillator cards:** the name and the wave on the left; beside them two rows of knobs laid out alike: Level and Pan, a hairline, then Oct, Semi and Fine; under them Uni, Detune and Width together, a hairline, then Warp. Their names are 10.5 px, so the four in the lower row stay apart in WebKit too.
- **Filter and envelopes:** one skeleton across the row: each card's graph is the same height at the same level (the filter's frequencies labelled along its top, inside it), over one row of knobs whose dials, names and values all line up from card to card. The filter is exactly as wide as an oscillator above it, with Cutoff a little larger than Res, Drive, Key track and Vel; the envelopes share the rest of the row. Each envelope is drawn across its whole card at a readable height. Every menu has the same flat style.
- **Modulation on the knobs:** Position, Cutoff and Resonance show what the LFOs and the mod envelope can do to them as an outer cream arc, with a dot where the engine has them right now: while a note sounds, its own (Cutoff and Resonance with key tracking, velocity and envelopes); in silence, the knob as it plays (with any macro) plus the free-running LFOs, so an LFO moves the dot without a note. The macros' cyan arc sits just inside it.
- **What's on looks on:** an oscillator's Warp name lights in its color only while it warps (the oscillator on, a kind chosen, its amount as played above 0); with no warp chosen its amount dims; with the oscillator off it goes faint with the card. Each card follows its own oscillator, though the plugin shows Latitude before Longitude. Detune and Width dim with one unison voice (they do nothing then); a filter set to Off dims its knobs; a switched-off effect's title-row menus and chips go faint with its knobs, and EQ's chosen band isn't lit.
- **The pictures follow the modulation, in silence too:** an LFO (or a macro, or the mod wheel) on Position moves the activity's lit section, the elevation profile's window and caption, the readout, the section oscillators' waves, the wave LFOs' pictures and the explainer, whether or not a note sounds; an LFO on Cutoff or Resonance moves the filter's picture. The plugin reports only the modulation, which the window adds to the knobs as they are, so turning a knob still shows at once when the host isn't running the plugin (some hosts rest a silent instrument). Pitch, Volume and Pan have no knob of their own; their LFO cards show it.
- **Menus:** an LFO's shape menu is grouped into Basic shapes, Activity waves (in the cards' order) and Metrics; the LFO and mod envelope target menus into Synth and Macros, after Off.
- **Wander** is the section oscillator that measures how far the route strays from the straight line (it was called Bend, which Warp's Bend mode now uses). Only its name changed: its parameters, presets and saved projects are the same.
- **Colors:** the route's hues (Wander teal, Heading rose, Hills green, Latitude gold, Longitude blue, Elevation orchid, and the metrics' own) are kept for route data; the controls are amber and cream, and the macros cyan. An LFO card is cream whatever it drives (its target menu says what), amber on Position, cyan on a macro, gray when off; a shape that is an activity wave or a metric keeps that wave's or metric's color.
- **LFOs:** Sync and Trig form one switch beside a wide picture of the shape.
- **An LFO as long as the activity** (on the website too): turn Sync on and the Rate knob all the way down to **Activity**. The LFO then takes one cycle over the activity's moving time, as long as it took you (a heart-rate LFO on Activity plays your heart rate back in real time, by distance). An activity without times keeps the LFO's Hz rate. It's the last choice in the host's LFO division parameter, so a project saved before it reopens with its divisions (they come from the patch). Host automation of an LFO's division recorded before it may land one step off, as the parameter's list grew.
- **Effects:** four slots, **Distortion → Chorus → Delay → Reverb** to start with, in the order the sound goes through them. Each slot's name is a menu of ten effects (see **The effects** below); choosing one that's already in another slot swaps the two, and the one chosen switches on. Each effect keeps its own settings wherever it sits, or while it's out of the slots. Drag an effect by its header (between its name and its settings) or its picture to change the order (or press Alt+← / Alt+→ on it); the sound follows and the chevrons between them show it. Each has a small picture that follows its settings: Distortion's wave squares off with Drive and rounds with Tone, Chorus's second voice spreads with Depth, Delay's echoes space out with Time and fade by Feedback (bouncing when Ping-pong is on), Reverb's tail lengthens with Size and falls faster with Damping, EQ and Phaser draw their response from 20 Hz to 20 kHz (the phaser at the middle of its sweep), Flanger its comb, Bitcrush a wave stepped by its Bits and Rate, Tape a wave squashed by Drive and wobbled by Wow, and Compressor its level in against level out. Each effect's switch is a light in front of its name. The compressor's card says Comp (its menu, Compressor) and its Amount reads Amt, as the envelopes' does.
- **Every effect: three knobs, Mix the third** (EQ has none: its bands are its knobs), and **its other settings in its title row**: switches, small menus, and **chips**, compact knobs showing a name and value in a small box. Drag a chip up or down (Shift for fine), scroll on it, or use the arrow keys; double-click it (or press Enter) to type a value. A macro can drive a chip like a knob: in assign mode the chip is ringed, its M1–M4 tag shows, a thin bar along its bottom edge shows the macros' reach with a dot where they have it now, and its value reads as played, in cyan, while a macro moves it (your own setting again while you drag it). Nothing in a title row is ever cut off. Dragging a chip never drags its card, however the pointer wanders.
- **Macros:** four knobs at the end of the bottom row (see below).
- The piano sits alone at the bottom. Notes you play in Ableton light up on it (sustain-pedal notes included), shaded by how hard you played them. Clicking the on-screen piano plays it too.
- **Notes come only from Ableton.** The window doesn't turn your computer keyboard into notes (the website does): with Ableton's Computer MIDI Keyboard switched off, typing plays nothing; switched on, the notes reach the synth through Ableton like any MIDI.
- **Idle modules look idle:** an LFO or mod envelope with no target or 0% amount dims like a switched-off oscillator, all but its Amount knob and target menu (what brings it in). Sub oct dims while Sub is at 0%, Color while Noise is, and a switched-off effect's Sync and Ping-pong dim with its knobs.
- **The meter for screen readers:** about once a second it describes its peaks as its label ("left −6 dB, right −12 dB", or silent or clipping). Its scale reads 0, −12, −24, −48.
- **Tooltips:** rest the pointer on any knob's dial or name for half a second, or move to it with the keyboard, for its full name and what it does. Each tooltip opens above the knob, or below it near the top of the window. The menus and switches whose meaning isn't obvious have one too: the filter menu describes the type it's set to, the LFO shape and target menus, Sync and Trig, Ping-pong, and each effect's on/off light. An oscillator's name says what it's made of. Moving from one knob to the next shows the next tooltip at once; a click, a drag, the scroll wheel or Escape hides it; there are none while a macro is being assigned or the ⓘ panel is open. The same text is each control's accessible description, so screen readers read it too.
- **Undo and Redo:** Randomize, choosing a preset and loading a website link each replace the whole patch at once (in Ableton's own undo, every knob is a step of its own), so the status line says what happened and offers **Undo** for 8 seconds, longer while the pointer is on it. Undo steps back through a run of them (Randomize, Randomize, Randomize…) and **Redo** forward again, putting the preset menu back too. Turning a knob in between keeps what you have: the offer goes rather than undo your change with it. A link's race stays chosen; only its patch is undone. **Deleting one of your presets, or saving over one** with Save, can be undone the same way (there's no "Are you sure?"): Undo puts that preset back as it was, chosen in the menu, and touches nothing else (not the patch, not presets saved since), so a knob turned just after doesn't withdraw it. Saving under a new name loses nothing and offers no Undo.
- **Typed values:** double-click a knob's value (or press Enter on a focused knob) to type one, in the knob's own units. A plain number is in the unit shown, unless that's out of range and the other one fits: on Cutoff `800` is 800 Hz, `3` is 3 kHz, `2.5k` is 2.5 kHz; on a time `250` is 250 ms when it shows ms, `1.5 s` works anywhere; Pan takes `L30`, `R20` or `C`; a decimal comma works. Enter or leaving the field sets it, Esc keeps the knob as it was. Something it can't read keeps the field open with a hint; a value past the knob's range is set to its end, and the status line says so. The macros take typed values too (not while assigning one, when the values show its amounts). The website's knobs don't do this; it's switched on only inside the plugin.
- The status line wraps to two lines rather than cutting messages short; hovering it shows the whole message.
- The synth is 897 px tall at its full width, so the default 1180×900 window shows it unscaled.
- **Window size:** the menu at the end of the title row sizes the window to 75%, 100% or 125% of the synth (1180 x 900 at 100%). Dragging the window's corner gives any size in between (the menu shows its percentage) and keeps the synth's shape, so there are no empty bands. A project reopens at its own size; a new window opens at the size you last chose from the menu, or at the largest step that fits your screen. The whole synth always fits the window, so nothing scrolls. The filter graph's frequency labels are 10.5 px at 100%.

**It stays in sync with Ableton.**
- Turning a knob in the window moves that one host parameter, so Ableton records automation for that knob and nothing else.
- Automation, undo and reopening a project move the knobs in the window.

**Your saved presets** are files, one each, as Serum and Vital keep them: `~/Documents/Waverunner/Presets/<name>.waverunner`. **Save** in the window writes one, with a category (Keys, Pads, Stabs and plucks, Bass, Leads, Textures). A file holds the patch, its macros (what they drive, where they sit, their names) and the activity it was made on. A preset made on your own GPX carries the track itself, so **sending the file sends everything**. Drop a `.waverunner` file on the window to add it to your presets and load it (a different preset with the same name gets a number). **Show in the presets folder…** at the end of the Preset menu shows the chosen preset's file in the Finder (or the folder). Every copy of the plugin on your computer shares the folder. Presets saved before they were files move into the folder the first time the window opens (the old list stays in `storage.json` as a backup). The website's presets live in your browser and don't use files.

**Presets bring their activity.** Loading a preset switches to the activity it was made on (the built-in ones each have one). The **lock** beside the activity menu keeps your activity instead; it starts off and is remembered. Undo switches the activity back too.


**Races.**
- Ten activities from the website are built in, grouped in the activity menu: **Races** (Blossom, Eugene, Marine, Brotherly), **Rides** (District, and Tuscany over three days) and **Hikes** (Nakasendo over two days, Serene, 22, Hiei). Each has heart rate; Blossom, Eugene and Marine also have running power. Hovering a name shows its full name (Cherry Blossom 10 Miler, Philadelphia Marathon…). A trip over several days plays as one journey, each day following the one before with the nights left out.
- **Metric LFO shapes:** Heart rate, Cadence, Speed, Power and Grade, each the whole activity start to finish as one cycle and scaled to its own range. Grade (how steep it is) comes from the elevation, so every activity with elevation has it; a shape the activity doesn't have says so in the menu. Power also comes from GPX files that carry it (`<power>`, or Garmin's `<PowerInWatts>`).
- Heart rate, cadence and pace are each scaled to the route's own range, so an LFO on them sweeps fully on a slow hike as on a marathon.
- **Load a GPX file…** in the activity menu, or dropping a `.gpx` file on the window, plays your own run, including heart rate and cadence if your watch recorded them.
- **Your activities** are kept like presets, one file each, in `~/Documents/Waverunner/Activities`. A GPX you load is saved there under its name (a second one of the same name gets a number; loading the same track again doesn't save it twice), and shows in the activity menu under **Your activities**. A GPX file you put in the folder yourself is listed too. **Rename or delete…** in the menu opens a small panel for the one playing: type a new name and press Enter (or **Rename**), **Delete** it (to the trash; it plays on until you choose another), or **Show the file**. An activity a preset brought (a friend's run) shows as *not saved*, and **Save this activity…** keeps it. A track you've saved is known by its name wherever it comes from (a preset, a project).
- The activity playing is also saved inside your Ableton project, so the project reopens with it on any computer.
- **Randomize** picks another activity too, from the built-in ones and yours, unless the lock beside the menu is on (the lock keeps the activity for presets and Randomize alike). Undo brings the previous activity back with the patch.

**Presets.** The website's presets are in the window's **Preset** menu. They aren't host "programs", because some hosts select program 1 when a project reopens, which would overwrite your sound.

**No Share button.** Presets are files, and sending one sends everything (patch, macros, activity, your GPX). A sound made on the website still comes in: drag its link from the browser onto the window (it can be undone like a preset).

**Automation.** Every setting can be automated, with the four macros: 199 parameters. They're grouped as on the website: Global, the six oscillators, Sub and noise, Filter, the amp envelope, the two mod envelopes, four LFOs, Distortion, Chorus, Delay and Reverb, then Macros, the four Effect slots (where the one "Effects order" parameter was), Warp for each oscillator, then EQ, Phaser, Flanger, Bitcrush, Tape and Compressor, and last the effects' title-row settings (Effect settings: Distortion type, Chorus voices, Reverb pre-delay, the EQ's frequencies and Q, Phaser sync, division and stages, Flanger sync and division, Tape mix, Compressor attack and ratio). Parameters added later go at the end, so those before them keep their places.

**Warp** (on the website too). Each oscillator's Warp knob bends its wave; the menu where the knob's name would be picks how (it shows the kind: WARP when off, SYNC, BEND, FM...). The amount runs 0 to 100%, and a macro, an LFO or automation can move it. The oscillator's wave picture shows the warp as it plays: its knob plus any macro on it (and an LFO or mod envelope on that macro), redrawn as they move (for FM, ring and AM, with the source's wave at its pitch relative to this one). An LFO whose shape is an oscillator's wave plays that wave warped, in both engines, and its picture shows it. FM, Ring mod and AM list their sources in the order the cards are shown (Wander, Heading, Hills, Latitude, Longitude, Elevation), then the sub.
- **Sync**: replays the wave up to 8 times a cycle (hard sync), bright and buzzy.
- **Bend**: squeezes the wave toward the middle of its cycle, reshaping it without changing its pitch.
- **Mirror**: plays the second half as the first, backward and upside down (it stays balanced around zero), for a hollower, more symmetric tone.
- **Quantize**: steps the wave, from 256 steps down to 4, for a stair-stepped, lo-fi edge.
- **FM from…**, **Ring mod from…**, **AM from…**: another oscillator (or the sub) modulates this one, at its own pitch and full level, even if it's switched off: so an oscillator can be a silent modulator. FM bends where in the wave it reads (it brightens the smooth activity waves the most), ring mod multiplies the two, AM swells this one by the other.

The activity waves are smooth, close to sine waves; Sync and FM are what add the most brightness (at 60%, about 20% and 12% of the energy above 2 kHz, against under 2% without). Both engines warp the same way, and the parity test holds them to it. In the plugin, the Warp parameters come after the macros and the effect slots in the host's list, so the parameters before them keep their places.

**Filter types.** Ladder 24, Low-pass 24 and 12, High-pass 12, Band-pass 12, and three more (on the website too):
- **Notch 12** cuts a narrow band at the cutoff.
- **Comb**: a delay one period of the cutoff long, fed back by Resonance through a gentle low-pass. With Key track at 100% it follows the note (plucked, metallic, hollow); with an LFO on Cutoff it flanges.
- **Formant**: two band-passes on a vowel's first two formants. The cutoff picks the vowel, A E I O U from 80 Hz to 4 kHz, so an LFO or envelope on Cutoff makes it talk; Resonance narrows them.

**The effect slots** are part of the patch (on the website too): which effect each of the four holds, in the order they run. Presets and links carry them; a patch from before them gets the usual four. A project saved before them reopens with its effects in the order it had. Dragging the cards is the plugin's (the website has the menus).

**The effects** (on the website too; both engines, held to each other by the parity test):
- **Distortion**: clipping with a little asymmetry, then a tone low-pass (700 Hz to 18 kHz). Drive, Tone, Mix; **Type** in the title row: **Soft** (tanh, warm), **Hard** (clipped flat at full level) or **Fold** (a sine folder: past full level the wave folds back on itself, brighter and more synthetic as Drive goes up).
- **Chorus**: two delay taps (7 ms ± 3.5 ms) swept in opposite directions, Juno-style. Rate, Depth, Mix; **2 or 4 voices** (four adds a second pair, a little later and a quarter cycle on, for a thicker ensemble).
- **Delay**: stereo or ping-pong, free or synced to the tempo, each repeat a little darker. Time, Feedback, Mix; Sync and Ping-pong.
- **Reverb**: eight combs and four allpasses per side (Freeverb). Size, Damp, Mix; **Pre**-delay chip (0 to 200 ms: the tail starts after the sound, so a chord stays clear in front of it).
- **EQ**: a low shelf, a bell and a high shelf, each ±12 dB. Low, Mid, High. **Click a band** (its knob or its name) to show its frequency in the title row: Low 30 to 500 Hz (120 at first), Mid 200 Hz to 8 kHz (1 kHz) with its **Q** (0.3 broad to 4 narrow), High 1.5 to 16 kHz (6 kHz). The chosen band's name is lit. Cut the mids to scoop a chord, lift the highs to open it up.
- **Phaser**: first-order allpasses swept together between 150 Hz and about 4 kHz, the right side a quarter cycle on so it moves across the stereo field. Rate, Color (how much it's fed back: more pronounced and whistly), Mix (100% is the classic half dry, half swept); **Sync** (the rate as a note value at the tempo) and **4, 6 or 8 stages** (more: more notches, a denser sweep).
- **Flanger**: a delay swept between 0.4 and 4 ms, the right side a quarter cycle on, fed back. Rate, Feedback (a metallic jet as it goes up), Mix; **Sync**. (A synced rate is a note value, so a macro can't turn it.)
- **Bitcrush**: holds each sample at a lower rate (500 Hz to 48 kHz) and rounds it to fewer bits (16 down to 2, in between too). Bits, Rate, Mix.
- **Tape**: saturation into a 6 ms delay wobbled by wow (0.55 Hz) and flutter (6.3 Hz), then a low-pass from 18 kHz down to 2.5 kHz. Wow, Drive, Mix; **Tone** chip.
- **Compressor**: follows the louder side's peaks and turns down above a threshold that comes down from 0 to -40 dB as Amount turns up. Amt, **Attack** (0.1 to 100 ms: slower lets the front of each note through before it turns down, which punches; fastest flattens it), Mix (parallel compression); **Ratio** 2:1, 4:1 or 10:1 and **Rel**ease chip (20 ms pumps, 1 s holds steady) in the title row. **Auto gain** is always on: it gives back what it has been taking off lately (catching up within about 50 ms, letting go over about 0.6 s), so a held chord comes out about as loud as it went in, stabs in a row keep their level, and a note after silence isn't blasted. Measured on a held chord with Amount at 70%: about 0 dB after it settles (-14 dB without auto gain), -6 dB in its first 50 ms. Its picture draws the curve without the auto gain, which follows the sound.

Randomize now and then puts one of the new effects in the first two slots (delay and reverb stay last), and its macro recipes include ones for them (Swirl on a phaser, Jet on a flanger, Crunch, Worn, Squash, Tilt).

**Macros** (the plugin's own; the website has none). Each of the four macros can drive any smooth knob (not steps like octave, unison or note values), with its own amount from -100% to +100% of that knob's travel.
- Click a macro's name to assign it: the knobs it can drive get a ring, and the status line says what to do. Drag one up or down to set how far the macro moves it, double-click it (or press Delete) to remove it, and press Esc or click the name again to finish. The knob's own setting doesn't change.
- A macro modulates rather than moves its knobs: the engine hears the knob's position plus each macro's value × amount, stopping at the ends of the knob's range. So you automate one macro in Ableton and the patch keeps its settings. Several macros on one knob add up.
- A knob a macro drives shows the macros' reach as a thin arc outside its own, and a dot where they've taken it right now. The small number on a macro is how many knobs it drives.
- **Randomize builds macros:** besides the patch, it picks two to four macros from a library of recipes (Bloom, Dark, Space, Echo, Grit, Chorus, Drift, Width, Travel, Length, Wobble, Motion), only those that would do something on that patch, names them and sets them partway up. **Alt-click Randomize** re-rolls only the macros (and can be undone).
- **Links** (the website's, dragged onto the window) carry the macros when they have them, and the plugin applies them.
- **Presets and the macros:** a built-in preset can set what the macros drive, where they sit and what they're called (the name replaces "Macro 1" on the card, and shows in the tooltips of the knobs it drives; names are saved with the project); loading one without macros clears them. Your presets saved in the plugin keep the macros as they were when you saved, and set them again when loaded (presets saved before this leave the macros alone). Undo puts the macros back along with the patch.
- **What drives a knob:** outside assign mode, a knob something drives has a small tag by its dial: **M1**–**M4** for a macro (cyan), **L1**–**L4** for an LFO and **E1**/**E2** for a mod envelope (cream). Its tooltip and its screen-reader description end with the amounts, e.g. "Driven by Macro 1 (+50%) and LFO 2 (±30%)." Resting the pointer on a macro, or moving to it with the keyboard, rings the knobs it drives.
- **LFOs and the mod envelope can turn a macro:** choose Macro 1–4 as their target. The macro moves by the LFO's (or envelope's) amount around where its knob is, and everything the macro drives follows, updated every 128 samples. The macro shows a dot where they've taken it. This is how an LFO or the envelope reaches any knob. (The mod envelope follows the newest note.)
- The assignments are saved with the project. Presets and share links are the website's patches, so loading one keeps the macros as they are, and links don't carry them.

**MIDI.**
- Notes play on the exact sample.
- Velocity, pitch bend (±2 semitones, as on the website) and the mod wheel (adds to Position) all work.
- The sustain pedal works too. That's new: the website doesn't have one.
- All Notes Off works.

**Tempo.** Synced LFOs and the delay always follow the project's tempo (120 BPM in a host that doesn't send one), so the plugin has no BPM knob. LFOs follow the tempo but aren't locked to the bar: they free-run as on the website.

**Grain** runs from 1% of the activity to all of it (the website stops at 40%). At 100% every frame of the section oscillators is the whole activity, so Position only moves the activity oscillators. Changing Grain rebuilds the wavetables in the background (about 0.1 s for a short stretch of a marathon, 0.5 s for a long one), and the old ones keep playing until the new ones are ready. When Ableton renders offline (Freeze, Export), each block waits for the right tables, so bounces are exact.

**Distortion** (new, on the website too): soft clipping with a little asymmetry, then a tone low-pass (700 Hz to 18 kHz) and a mix. It comes first in the effects chain.

**Differences from the website.**
- Host parameters are 32-bit, so values can differ from the website's by about one part in a million, which is inaudible.
- MIDI velocity has 127 steps.
- The explainer ("How an activity becomes a wavetable") is behind ⓘ instead of under the synth, and there's no "What do these do?" help.
- **Connect MIDI**, the octave buttons and the velocity meter are hidden, because MIDI comes from Ableton.
- Grain goes up to 100% of the activity (the website's stops at 40%). A share link with Grain above 40% opens on the website at 40%.

## What's here

```
src/core/      the synth, with no dependencies (the same code for the plugin, the tests and wr_render)
  Engine       voices, oscillators, filters, envelopes, LFOs, chorus/delay/reverb
  Tables       the six oscillators' band-limited wavetables, built from a run
  Track        GPS track decoding/encoding, the resampled route, heart rate/cadence/pace curves
  Params       a patch, read and written as the same JSON the website uses
  Json         a small JSON reader/writer
src/plugin/    the JUCE plugin
  PluginProcessor   host parameters, MIDI, tempo, threads, state, races, links
  Macros            the four macros: their host parameters, assignments, and the modulation they add
  ParamTable        every patch field as a host parameter, with the website's ranges and knob curves
  Gpx               GPX reading (port of the website's parseGPX)
  WebEditor         the window: a web view showing ui/, served from inside the plugin
  UiBridge          the messages between the page and the plugin (testable without a web view)
  PluginEditor      a plain interface, used only by builds without a web view
ui/            the window's page
  index.html, host.js, plugin.css   the header's additions, the layout and the bridge (window.WaverunnerHost)
  explainer.js   the ⓘ panel: draws the website's explainer figures, live
  site/          the website's synth interface and explainer markup, unchanged (copied by tools/sync_from_site.js)
  fonts/         Figtree and DM Serif Display (SIL Open Font License, licenses alongside)
data/          the built-in activities and the website's presets (copied by tools/sync_from_site.js)
tests/         parity.cpp (C++ vs the website's engine), plugin_tests.cpp, host_check.cpp, ui/page_test.js
tools/         wr_render (a preset or any patch, on an activity, played as a phrase: chord, pad, keys, bass, lead, pluck, drone, soul chords or swung stabs -> WAV; see the top of render.cpp), sync_from_site.js
```

## Tests

`ctest` runs five suites.

**parity:** the C++ engine against the website's own JavaScript engine (the snapshot in `tests/reference/`).
- It renders 42 scenarios: every preset, plus cases for the run-shape and metric LFOs (warped ones too, and LFOs on Activity), every Warp kind, every effect and every title-row setting (hard and folded distortion, four-voice chorus, synced phaser and flanger with 8 and 4 stages, EQ frequencies and Q, reverb pre-delay, tape mix, compressor attack, ratios, release and auto gain off and on); EQ, phaser, flanger and bitcrush reordered mid-phrase; tape and compressor before delay and reverb; reverb first and distortion last; a type in two slots), the filter types (notch, comb following the note, comb with a cutoff LFO and full drive, formant talking), two mod envelopes at once, sub/noise/velocity, bend and mod wheel, a table crossfade, voice stealing, the ladder at full resonance, distortion, and the other effects.
- Both engines use the same seeded random numbers.
- It also checks the wavetables and the heart rate/pace curves.
- On x86-64 the output is identical to the last bit.
- On Apple Silicon the maths library differs slightly, so the test allows up to 1e-4.
- It needs Node.js.

**plugin:** the processor itself.
- Every preset survives going in and out of the host parameters.
- Audio through the plugin is bit-identical to the engine on its own.
- A note sent at sample 37 starts at sample 37.
- The sustain pedal holds and releases notes.
- Grain changes rebuild the tables, and offline renders wait for them.
- Grain automation while notes play is safe.
- All ten built-in activities (races, rides and hikes) load with heart rate and time, build their tables and play, finite and audible.
- A GPX file's power is read, and power and grade curves are made from it.
- GPX files:
  - It reads watch extensions, namespaces and gaps, plus route files, and refuses bad or tiny files.
  - Saving and reopening a project gives back the same bytes, including a loaded GPX.
  - Grain reaches 100%, and a project saved when Grain stopped at 40% reopens with the same Grain.
  - A project saved before the filter types and the LFO and mod envelope targets grew reopens with its filter type and targets.
- Every filter type plays at full resonance and drive, finite and audible.
- A square LFO on Macro 1 swings it (and, through it, Cutoff) exactly as far as its amount says, the knobs themselves don't move, and the engine modulates nothing else; a held note's mod envelope turns Macro 2 and Resonance up, and mod envelope 2 turns Macro 3 by its amount.
- The effect slots: reverb before distortion sounds different, and so does a phaser and tape in place of distortion and chorus; the slots and the new effects survive the patch's JSON, and slots naming an unknown effect fall back to the usual four; the window sets them through the patch; they reopen with the project, and a preset brings its own; an old project's effects order becomes its slots, and its LFO divisions are still what they were.
- Macros: only smooth knobs can be targets; at 0 they change nothing; Macro 1 at 100% moves Cutoff a quarter of its travel (on its log curve) while the knob stays at 1 kHz; a push past the top stops there; two macros add up; assignments and values reopen with the project, survive loading a preset, and a project without macros clears them.
- Share links round-trip with the website's format.
- The bridge to the window, without a web view:
  - A knob turned in the window changes only that parameter, inside a gesture, and isn't echoed back.
  - Automation reaches the window once.
  - Keys in the window play notes.
  - Activities, GPX files and saved presets work, and a website link loads its patch and activity (a bad one says so).
  - Held notes (and sustain-pedal notes) reach the window with their velocities, and the page sending back the plugin's own patch changes nothing.
  - Turning a macro in the window moves that one host parameter in a gesture; assigning one comes back as the map (only when it changes); the window learns the 103 knobs a macro can drive.
  - The spectrum analysis (4096-point FFT, 96 bands from 20 Hz to 20 kHz) puts a 440 Hz sine in the 440 Hz band, the meter reads its level, and silence shows nothing.
  - Junk messages are ignored.
- The window's files are in the plugin and served as UTF-8, and nothing else is served.

**ui-page** (when Playwright is installed): the window's page in Chromium, with a stand-in for the plugin.
- It builds the website's synth with the plugin's patch and activity, with no BPM knob, Connect MIDI or text around the piano.
- The synth fits 1180×900, 900×640 and 1600×1000 windows without scrolling, and the mouse still lands on the right key and filter position when scaled.
- Notes from the host light the piano.
- The title row runs the header's full width with the activity in 3D under it (no box) and the profile beside it; the 3D view is drawn with its section lit, says what it shows, turns by dragging and the arrow keys, goes back on double-click, and its section follows Position; the profile's grain window and km caption follow the engine's position; a GPX without elevation says so.
- The title is in the logo face, the activities go by their short names (the activity menu says Blossom, Eugene, Marine, Brotherly…, with the full name as a tooltip), the readout is short, Sub & noise (with Analog) sits beside the oscillators, the effects row is Distortion, Chorus, Delay, Reverb, and the spectrogram and meter draw what the plugin sends.
- Keys and knobs send the right messages; the computer keyboard plays nothing.
- The page shows automation (without rebuilding the controls), engine state, activities, GPX and status messages.
- Macros: each of the 103 knobs (and chips) a macro can drive is found exactly once (a synced rate or delay time isn't one, and an effect out of the slots has no card); turning a macro sends its value; assign mode sets amounts by dragging without moving the knob, shows the reach and the amount, refuses stepped knobs, removes on double-click and ends on Escape; the plugin's assignments and values show; the knobs are found again after the synth rebuilds its controls.
- The filter menu has Notch, Comb and Formant and the graph draws each; LFOs and the mod envelope can target Macro 1–4, an LFO on a macro takes the macro color, and a macro being moved shows its dot.
- Amp envelope, Mod envelope 1 and Mod envelope 2 share the filter's row with knobs reading A D S R Vel / Amt (full names for screen readers), and Mod envelope 2's target reaches the plugin.
- The shape menus are grouped (Basic shapes, Activity waves, Metrics) and the target menus (Synth, Macros), and still set the patch; LFO and mod envelope reach shows on Cutoff and Position with a live dot while a note sounds, and goes when the modulation does.
- Dragging Reverb to the front moves it there and sends the new slots in the patch; a drag from the header doesn't switch the effect; the chevrons follow; Alt+Left moves an effect and keeps the focus on it; the slots from the plugin place the cards.
- Each slot's title is a menu of the ten effects; choosing Phaser puts it there, switched on, with its own knobs, and the menu keeps the focus; choosing one that's in another slot swaps the two; EQ, Flanger, Bitcrush, Tape and Compressor each show their knobs and a picture, and each knob is one a macro can drive; Bits reads in bits, and EQ's bands read and type in dB.
- Effect title rows: each effect shows its three knobs (Mix third, but for EQ) and its title-row settings, in one line, nothing cut off, each knob and chip one a macro can drive; Compressor's Ratio goes to the plugin (auto gain stays on); double-clicking a chip types a value, dragging it up turns it up; EQ shows the Mid band's frequency and Q at first, clicking Low shows its frequency instead and lights it, and typing 250 sets it; Phaser's Sync makes its Rate a note value, which a macro can't turn. The plugin tests check the 15 settings come last (nothing before them moved), 199 parameters in all, and 103 knobs a macro can drive.
- Dragging a chip up with the pointer wandering sideways turns it and doesn't move its card; an effect dragged by its picture moves too. A chip a macro drives shows its value as played (in cyan), the macro's reach as a bar with a dot and its M1 tag, and its own value again with the macro at 0; in assign mode it's ringed. Lighting: Latitude's Warp (its card moved) follows its own oscillator; a Warp that's off dims its amount; one chosen at 0% isn't lit; a switched-off oscillator's Warp name goes faint; Detune and Width dim with one unison voice; a filter set to Off dims its knobs.
- Lit keys are shaded by velocity, and no computer-keyboard range is marked.
- Each effect has a picture, and all four redraw when their settings change, by automation or by turning a knob.
- The title row: the activity menu has Load a GPX file… (no separate button) and is as wide as the activity it shows; Preset and Save form one group (no Share); Randomize stands apart, then ⓘ.
- The 3D view, profile, knobs and meter each line up with their oscillator below.
- Filter layout: the graph over one row of five knobs (Cutoff a little larger), as wide as an oscillator, level with the envelopes (graphs, dials and values on the same lines), with no empty band at the bottom; its frequencies (100, 1k, 10k) labelled at 10 px or more along the top inside the graph.
- Warp: each oscillator has a Warp knob, off and dimmed at first; a macro can drive each one and it has a tooltip; its menu has the five kinds and FM, Ring mod and AM from each oscillator and the sub, listed in the cards' order; the oscillator's wave picture shows the warp; choosing FM from Heading sends it to the plugin, shows FM and wakes the knob; an LFO on Wander's wave shows it warped; a macro (with an LFO on it) on Warp moves the wave picture and the LFO's picture with the knob at 0, and the amount as played is the knob plus the macro's reach; a synced LFO's slowest rate is Activity, then 4 bars. The plugin tests check the Warp parameters come after the macros and the effects order, that a warp survives the patch's JSON, and the parameter counts; the parity test covers every kind, including FM from an oscillator that's off while Position moves, warped oscillator waves as LFO shapes (all seven kinds, with Position moving), and LFOs on Activity.
- Turning the 3D views: a compass is always there with its needle pointing north; dragging it turns the view and the needle follows; clicking it faces north; Option-drag orbits; a trackpad rotate gesture turns it.
- Moving around the 3D views: framed at first with no Home button; dragging moves the ground with the spot grabbed staying under the pointer; the wheel zooms toward the spot under the pointer, which stays put; + zooms further; Shift-drag orbits and tilts without moving the target; a right-click doesn't move it; the arrow keys move it and Shift + arrows turn it; double-click flies in to a spot; zooming stops at a nearest and a farthest distance; the Home button frames it again and goes; the explainer's view moves the same way.
- ⓘ opens the explainer under the header with the 3D map (section lit, flat map hidden) and all six oscillators' figures drawn, the activity oscillators saying what they're made of, nothing scrolling; moving Position redraws it, and Escape closes it and returns focus to ⓘ.
- The activity menu groups Races, Rides and Hikes; choosing Nakasendo Trail asks the plugin for it and draws it, with heart rate.
- The activity menu, Load a GPX file… and Save reach the plugin; there's no Share button; a website link dropped on the window goes to the plugin (any other link doesn't), and its patch can be undone.
- Your activities: the menu lists the saved ones, Load a GPX file…, and Rename or delete for the one playing; choosing one loads it; its panel renames it on Enter (typing plays no notes), shows the file, and deletes it; one a preset brought shows as not saved, and its panel saves it under its name; Randomize picks another activity, and Undo goes back to the one before; with the lock on, Randomize keeps it. The plugin tests check a loaded GPX is saved under its name (once), renaming (the file and the one playing, even only capitals), loading, deleting (it plays on, unsaved), saving one a preset brought (a taken name refused), a saved track known by its name from anywhere, a built-in one refused, a GPX put in the folder by hand, numbered names, and the window told of a rename.
- Master sits beside the level meter.
- Idle modules: an LFO at 0% dims but one with an amount doesn't; its Amount stays bright while Rate dims; Mod envelope 2 with no target dims; Sub oct dims with Sub at 0, Color doesn't while Noise plays; the meter's scale is in negative dB; the meter describes its levels; the synth is at most 900 px tall; the macro assign instruction fits the status line.
- Tooltips: all knobs have one and an accessible description; hover shows one after a moment (not at once), inside the window; moving to the next knob shows its tooltip straight away; a click hides it; the short envelope labels give full names; tabbing shows one and Escape hides it; the filter menu describes its type; an LFO's knobs, menus and switches all have one; an oscillator's name says what it's made of; none while assigning a macro; all come back after a preset rebuilds the controls.
- Undo and Redo: nothing to undo at first; Randomize offers Undo; Undo goes back one Randomize at a time (on the page and in the plugin), then offers Redo; Redo goes forward again; turning a knob withdraws the offer; a preset and a pasted link can be undone, and the preset menu goes back too; the offer stays while the pointer is on it and goes 8 seconds after it leaves; "Undid Randomize." shows in full beside the buttons.
- Presets as files: saving writes one file with the patch, macros, activity and category; a built-in preset switches to its activity, but not with the lock on (which starts off and is remembered); a dropped preset file is added and loaded with its own GPX activity; Show in the presets folder shows its file, and the menu stays on it; Randomize builds two to four named macros, and Alt-click re-rolls only the macros, with Undo. The plugin tests check old presets moving into files (with a backup), saving, deleting, importing (numbered on a name clash, loaded if the same), a preset's GPX activity, and a link's macros.
- Presets and macros: a built-in preset with macros sends them to the plugin and the window shows them; one without clears them; Undo puts them back; saving one of yours keeps the macros, and loading it sets them again.
- What drives a knob: a macro's knobs are tagged (M1 M3) and described ("Driven by Macro 1 (+50%) and Macro 3 (−20%)."), in the tooltip too; a knob nothing drives has no tag; resting on a macro rings its knobs and only those; assign mode hides the tags; an LFO on Cutoff adds L1 and its amount, and the tag goes when the LFO moves elsewhere.
- Window size: the title row ends with a 75% / 100% / 125% menu showing 100% at full size; choosing 75% asks the plugin for that size; a size in between shows its percentage; the filter graph's frequency labels are at least 10 px. The plugin tests check the size is saved with the project.
- Your presets: saving under a new name offers no Undo; saving over one says so and Undo gives it its old settings (and the plugin keeps them); deleting one offers Undo, which survives a knob turned just after, brings it back chosen in the menu with Delete beside it and leaves the knob as turned; Redo deletes it again.
- Typed values: Cutoff reads `800`, `2.5k`, `3` (as 3 kHz) and `1,5 kHz`; `90000` sets 20 kHz and says the range; nonsense keeps the field open, marked, with a hint; Escape changes nothing and returns focus to the knob; Enter on a knob opens it; typing there plays no notes; Attack reads `250` (ms) and `1.5 s`; Pan reads `L30`, `C` and `R20` (set by Tab); Semi rounds `+7.4` to +7; a macro takes `40%`; nothing opens while assigning a macro.
- There are no errors in the page.

**host-vst3** (plus **host-au** on a Mac): loads the built plugin through JUCE's plugin hosting, as a DAW does.
- It's an instrument with stereo out and 199 automatable parameters (the patch's, the 4 macros, the 4 effect slots, Warp, the new effects and their title-row settings), each with a name and readable values.
- It plays at 44.1/48/96 kHz with blocks from 1 to 4096 samples: finite, audible, and silent once everything has rung out.
- Parameters can be changed from another thread while it plays.
- State restores exactly into a new instance.
- It survives 20 create/delete cycles.
- `wr_host_check <plugin> --show-editor 20` also opens the plugin's window for 20 seconds with a chord playing, and reports how many parameters changed while it was open. Click **Randomize** to see the window drive the plugin.

On Linux, the window needs a display with a window manager. `xvfb-run` alone isn't enough for the plugin's window, but it is for the standalone app.

## Keeping it in step with the website

When the website's synth changes:
1. Run `node tools/sync_from_site.js ../kevinstabinski.com` to copy the new engine snapshot, presets, activities and interface.
2. Make the same change in `src/core/`.
3. Run the tests.

The website's `waverunner-synth-ui.js` has a small optional hook for the plugin (`window.WaverunnerHost`). On the website nothing sets it, and the synth behaves exactly as before.

## Numbers

Measured in a Linux container. The worst case is 8 voices × 6 oscillators × 8 unison, with the ladder filter and all effects on:
- About 15% of one core at 48 kHz.
- About 29% at 96 kHz.

Building an activity's tables takes 50–80 ms, on a background thread.
