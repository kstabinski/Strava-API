# Waverunner

A wavetable synth built on movement data, as a VST3 and Audio Unit instrument. The route of a run, ride or hike shapes the waves, and its heart rate, cadence, speed and power can move them: a synth with human imperfections built in. The same synth plays in the browser on [kevinstabinski.com](https://kevinstabinski.com/waverunner.html).

- **Waves from the real world.** No two routes make the same wavetable, and a heart rate on pitch or level drifts the way a body does, not the way a sine LFO does.
- **Controlled chaos.** A section oscillator can be an LFO's shape, and that LFO can move Position, which changes the section, which changes the LFO: a loop that behaves like a double pendulum. At slow rates the sound keeps changing without repeating. (The Marine Layer preset does this.)

**Download:** [Mac](https://github.com/kstabinski/kevs-kitchen/releases/latest/download/Waverunner-mac.zip) (VST3 and AU, macOS 11+) or [Windows](https://github.com/kstabinski/kevs-kitchen/releases/latest/download/Waverunner-windows.zip) (VST3), with install notes in each zip. Free software under the [GNU AGPLv3](../LICENSE).

Six oscillators are built from an activity's GPS track. Three (Wander, Heading, Hills) measure a section of the route against the straight line between its ends: how far it strays, how it turns, how it climbs. Three (Latitude, Longitude, Elevation) play the whole activity as one cycle. **Position** picks where the section is and **Grain** how long it is, so turning Position sweeps through the activity.

## Releases

`.github/workflows/waverunner.yml` builds and tests Waverunner on Mac, Windows and Linux for every push and pull request. When main has a version (the `project(... VERSION ...)` line in `CMakeLists.txt`) with no release yet, it publishes `waverunner-v<version>` with `Waverunner-mac.zip` and `Waverunner-windows.zip`. So to release an update: raise the version and merge to main.

The Mac build isn't signed by Apple, so its install notes give the Terminal command that lets macOS load it (`packaging/INSTALL-mac.txt`). The Windows build has the C++ runtime and WebView2's loader built in; it uses the WebView2 runtime that comes with Windows 11 and up-to-date Windows 10.

## Build it on a Mac

You need Xcode's command-line tools, CMake and Node.js (Node only for the tests). With [Homebrew](https://brew.sh):

```bash
xcode-select --install
```

```bash
brew install cmake node
```

Get the code and build. The first build downloads JUCE (about 110 MB) and takes a few minutes:

```bash
git clone https://github.com/kstabinski/kevs-kitchen.git
```

```bash
cd kevs-kitchen/waverunner
```

```bash
cmake -S . -B build -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" -DCMAKE_OSX_DEPLOYMENT_TARGET=11.0
```

```bash
cmake --build build --config Release -j 8
```

The build copies the plugin to `~/Library/Audio/Plug-Ins/VST3/Waverunner.vst3` and `~/Library/Audio/Plug-Ins/Components/Waverunner.component`. Check it:

```bash
ctest --test-dir build -C Release --output-on-failure
```

```bash
auval -v aumu Wvrn Kevk
```

In Ableton, open **Settings → Plug-Ins**, turn on **Use VST3 Plug-in System Folders** and/or **Use Audio Units v2**, and click **Rescan**. Waverunner is under **Plug-Ins → Kev's Kitchen**. (A build from your own Mac runs there; copying it to another Mac needs Apple code signing.)

## Build it on Linux

Install JUCE's dependencies (Ubuntu):

```bash
sudo apt install libasound2-dev libxrandr-dev libxinerama-dev libxcursor-dev libxcomposite-dev libxext-dev libfontconfig1-dev libfreetype-dev libwebkit2gtk-4.1-dev libgtk-3-dev
```

Then build and test the same way:

```bash
cmake -S . -B build
```

```bash
cmake --build build -j 8
```

```bash
ctest --test-dir build --output-on-failure
```

To use a JUCE checkout you already have, add `-DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE` to the first command.

## Using it

**The window** is the synth's interface, served from inside the plugin (it works offline). Every knob has a tooltip, and so do the menus and switches that need one; rest the pointer on it. From the top:
- **The title row:** the activity menu and its lock, the status line, the presets, **Randomize** (Alt-click: new macros only), **ⓘ** (how an activity becomes a wavetable, and which version, format, host and OS this is: include that line in a bug report) and the window's size.
- **The header:** the activity in 3D with the section lit (drag to move, scroll to zoom, right-drag to turn and tilt), its elevation profile, Position, Grain, Glide, Voices, the output meter and Master.
- **Six oscillators**, each with Level, Pan, Oct, Semi, Fine, Uni, Detune, Width and **Warp** (Sync, Bend, Mirror, Quantize, or FM, ring mod or AM from another oscillator or the sub). Beside them, Sub & noise, with **Drift** (small, slow differences between voices in pitch and filter, as on an analog synth) and **Stagger** (unison copies and the notes of a chord each read the route a little apart, like runners at a staggered start).
- **Filter** (Ladder 24, Low-pass 24/12, High-pass 12, Band-pass 12, Notch 12, Comb, Formant, Off), the amp envelope and two mod envelopes, and four LFOs. An LFO's shape can be a basic one, an oscillator's wave, or the activity's heart rate, cadence, speed, power or grade; synced, its slowest rate is **Activity**, one cycle over the activity's moving time.
  - **Section metrics** are those metrics over the stretch Position is on (five times Grain long, at least 5% of the activity), with the line between its ends taken out, as Wander, Heading and Hills are: each cycle loops without a jump, and the shape moves with Position (so an LFO on Position feeds back on itself). They're scaled across the whole activity, so a calm stretch stays calm and a surge moves a lot.
  - **Surge** is the same, of each metric's quick changes only (the metric minus its average over a quarter of the window): surges and recoveries, with slow drifts left out.
  - **Out & Back** (a switch on each LFO) plays a whole-activity shape (Longitude, Elevation, Latitude or a whole-activity metric) forward one cycle and backward the next, so it never jumps from the finish back to the start.
- **Four effect slots**, in the order the sound goes through them. Each slot's name is a menu of ten effects: Distortion, Chorus, Delay, Reverb, EQ, Phaser, Flanger, Bitcrush, Tape and Compressor (with auto gain). Drag an effect by its header or picture to reorder. Mix is always the third knob (the EQ has none), and each effect's other settings sit in its title row as switches, menus and chips (small knobs: drag, scroll, or double-click to type).
- **Four macros.** Click a macro's name, then drag any smooth knob or chip to set how far the macro moves it (double-click removes it). Macros add to the knobs rather than move them, so automating one macro leaves the patch as it is. LFOs and the mod envelopes can drive a macro.
- **The piano** lights up with the notes Ableton plays. Notes come only from the host.

Double-click a knob's value to type one. After Randomize or a preset, **Undo** and **Redo** show in the status line for a few seconds.

**Presets** are files, one each: `~/Documents/Waverunner/Presets/<name>.waverunner`. A preset holds the patch, its macros (what they drive, where they sit, their names), its category and its activity; a preset made on your own GPX carries the track, so sending the file sends everything. Drop a `.waverunner` file on the window to add it. Loading a preset shows its notes in the status line. The factory presets are built in (`presets/`).

**Activities.** Ten are built in: four races, two rides and four hikes. **Load a GPX file…** in the activity menu (or drop a `.gpx` on the window) plays your own and saves it to `~/Documents/Waverunner/Activities`, where you can rename or delete it from the menu. Loading a preset switches to its activity, and Randomize picks one, unless the lock beside the menu is on.

**In Ableton:**
- Every setting is a host parameter (204, the four macros first), so turning a knob records automation for that knob alone, and automation moves the knobs in the window.
- Synced LFOs and the delay follow the project's tempo.
- MIDI plays on the exact sample, with velocity, pitch bend (±2 semitones), the mod wheel (adds to Position) and the sustain pedal.
- The project keeps the patch, the macros, the activity (your own GPX included) and the window's size.
- Changing Grain or the activity rebuilds the wavetables in the background (about a tenth of a second); offline renders (Freeze, Export) wait for them, so bounces are exact.

## What's here

```
src/core/     the synth, with no dependencies (the plugin, the tests and wr_render share it)
  Engine        voices, oscillators, warp, filters, envelopes, LFOs, effects
  Tables        the six oscillators' band-limited wavetables, built from a track
  Track         GPS tracks, the resampled route, the heart rate / cadence / pace / power / grade curves
  Params        a patch, read and written as JSON
  Json          a small JSON reader and writer
  PatchFields   the knobs by id, and the macros applied to a patch (the website's engine uses it)
src/plugin/   the JUCE plugin
  PluginProcessor   audio, MIDI, threads, the activity, presets, the project's state
  ParamTable        every patch setting as a host parameter, with the knobs' ranges and curves
  Macros            the four macros: parameters, assignments and the modulation they add
  ActivityFiles     your saved activities;  PresetFiles: your saved presets;  Gpx: GPX reading
  WebEditor         the window: a web view of ui/ and web/, served from inside the plugin
  UiBridge          the messages between the window and the plugin (testable without a web view)
web/          the synth interface, and the engine for the website: src/core compiled to WebAssembly
              (waverunner-engine.wasm), its wrapper (waverunner-engine.js), the audio worklet and the table worker
src/wasm/     the WebAssembly interface (api.cpp); tools/build_wasm.sh builds it
ui/           the plugin's own page around it: host.js (the bridge, header, effects' pictures and
              order, presets as files, Undo), macros.js, tooltips.js, route3d.js, explainer.js, plugin.css;
              browser.js stands in for the plugin when the page runs in a browser (the website);
              macro-targets.js lists what a macro can drive
data/         the built-in activities (waverunner.json)
presets/      the factory presets
tests/        parity.cpp, plugin_tests.cpp, host_check.cpp, ui/page_test.js (see Tests)
packaging/    the install notes that go in the downloads
tools/        render.cpp (wr_render), publish_site.js, make_waverunner_data.py
```

## Tests

`ctest` runs them all:
- **parity**: the native core against the same core compiled to WebAssembly, as the website plays it (run in Node through the website's own worklet and table worker): the wavetables, the metric curves, and the audio of every factory preset and of scenarios covering the rest of the engine, sample for sample. It fails if `src/core/` changed and the `.wasm` wasn't rebuilt.
- **plugin**: the plugin layer with the real processor: presets through the host parameters, the processor against the engine alone, MIDI timing, Grain rebuilds, every built-in activity, GPX files, your activities and presets, saving and reopening a project, macros, the effect slots, and the window's messages.
- **host-vst3** (and **host-au** on a Mac): `wr_host_check` loads the built plugin as a host does and plays it at several sample rates and block sizes, restores its state into a new instance, and creates and deletes it 20 times. `wr_host_check <plugin> --show-editor 20` also opens its window for 20 seconds (on Linux, that needs a display with a window manager).
- **ui-page** (with Playwright): the window's page in Chromium, with a stand-in for the plugin.

## The website

kevinstabinski.com shows the plugin's own window, running in the browser: `ui/index.html` and `host.js` as in the plugin, with `ui/browser.js` in the plugin's place. It answers the window's messages as the plugin does, plays the plugin's own engine compiled to WebAssembly (`web/waverunner-engine.wasm`), with the macros applied in it, and keeps presets and your activities in the browser. In a browser the window also has the computer keyboard, Connect MIDI and a BPM knob. After changing `ui/`, `web/`, `data/` or `presets/`:

```bash
node tools/publish_site.js ../../kevinstabinski.com
```

It writes the whole app into the site's `waverunner-app/` folder; `waverunner.html` shows it in a frame.

There is one engine. A change to the sound goes in `src/core/` only; then rebuild the website's copy and commit it with the change:

```bash
tools/build_wasm.sh
```

It needs clang with the WebAssembly target and the WASI libraries (see the top of the script). The parity test fails until the `.wasm` matches the C++.

To rebuild `data/waverunner.json` from Strava, see the top of `tools/make_waverunner_data.py`.

`wr_render` plays a factory preset (or any patch) on an activity into a WAV file, for listening without a host; see the top of `tools/render.cpp`.
