# Waverunner plugin

The Waverunner wavetable synth from [kevinstabinski.com](https://kevinstabinski.com/waverunner.html), as a VST3 and AU instrument.

**Status: phase 2 of 4.** The plugin works, with a plain interface for now.

| Phase | What | Where it's built |
| --- | --- | --- |
| 1 ✅ | C++ engine, wavetable builder and route maths, tested against the website | anywhere with CMake |
| 2 ✅ | Plugin: automatable parameters, MIDI, host tempo, saving with the project, GPX loading, share links | Linux (VST3, standalone); Mac (VST3, AU, standalone) |
| 3 | The website's interface inside the plugin (JUCE 8 WebView) | Mac |
| 4 | Testing in Ableton | Mac |

## Build it on a Mac

You need:
- Xcode, from the App Store. Open it once so it finishes installing.
- Xcode's command-line tools.
- CMake.
- Node.js, which only the parity test needs.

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
sudo apt install libasound2-dev libxrandr-dev libxinerama-dev libxcursor-dev libxcomposite-dev libxext-dev libfontconfig1-dev libfreetype-dev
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

**Races.**
- The four races from the website are built in.
- **Load GPX...**, or dropping a `.gpx` file on the window, plays your own run, including heart rate and cadence if your watch recorded them.
- A loaded GPX is saved inside your Ableton project, so the project reopens with it on any computer.

**Presets.** The website's presets are in the **Preset** menu. They aren't host "programs", because some hosts select program 1 when a project reopens, which would overwrite your sound.

**Share links work both ways.**
- **Copy link** makes a kevinstabinski.com link with the current patch, and the race if it's a built-in one.
- **Paste link** loads a link copied from the website, or a patch's JSON.

**Automation.** All 126 settings can be automated. They're grouped as on the website: Global, the six oscillators, Sub and noise, Filter, the two envelopes, four LFOs, Chorus, Delay and Reverb.

**MIDI.**
- Notes play on the exact sample.
- Velocity, pitch bend (±2 semitones, as on the website) and the mod wheel (adds to Position) all work.
- The sustain pedal works too. That's new: the website doesn't have one.
- All Notes Off works.

**Tempo.** Synced LFOs and the delay follow Ableton's tempo. To use the BPM knob instead, turn off **Use host tempo**. LFOs follow the tempo but aren't locked to the bar: they free-run as on the website.

**Grain.** Changing Grain rebuilds the wavetables in the background (50–80 ms), and the old ones keep playing until the new ones are ready. When Ableton renders offline (Freeze, Export), each block waits for the right tables, so bounces are exact.

**Differences from the website.**
- Host parameters are 32-bit, so values can differ from the website's by about one part in a million, which is inaudible.
- MIDI velocity has 127 steps.
- There's no piano and no explainer.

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
  ParamTable        every patch field as a host parameter, with the website's ranges and knob curves
  Gpx               GPX reading (port of the website's parseGPX)
  PluginEditor      the phase 2 interface
data/          the built-in races and the website's presets (copied by tools/sync_from_site.js)
tests/         parity.cpp (C++ vs the website's engine), plugin_tests.cpp, host_check.cpp
tools/         wr_render (preset + race -> WAV), sync_from_site.js
```

## Tests

`ctest` runs four suites.

**parity:** the C++ engine against the website's own JavaScript engine (the snapshot in `tests/reference/`).
- It renders 20 scenarios: every preset, plus cases for the run-shape and metric LFOs, the filter types, sub/noise/velocity, bend and mod wheel, a table crossfade, voice stealing, the ladder at full resonance, and the effects.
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
- GPX files:
  - It reads watch extensions, namespaces and gaps, plus route files, and refuses bad or tiny files.
  - Saving and reopening a project gives back the same bytes, including a loaded GPX.
- Share links round-trip with the website's format.
- The editor opens.

**host-vst3** (plus **host-au** on a Mac): loads the built plugin through JUCE's plugin hosting, as a DAW does.
- It's an instrument with stereo out and 126 automatable parameters, each with a name and readable values.
- It plays at 44.1/48/96 kHz with blocks from 1 to 4096 samples: finite, audible, and silent once everything has rung out.
- Parameters can be changed from another thread while it plays.
- State restores exactly into a new instance.
- It survives 20 create/delete cycles.

For a picture of the interface, run `wr_plugin_tests --snapshot editor.png`. On Linux it needs a display, for example through `xvfb-run`.

## Keeping it in step with the website

When the website's synth changes:
1. Run `node tools/sync_from_site.js ../kevinstabinski.com` to copy the new engine snapshot, presets and races.
2. Make the same change in `src/core/`.
3. Run the tests.

## Numbers

Measured in a Linux container. The worst case is 8 voices × 6 oscillators × 8 unison, with the ladder filter and all effects on:
- About 15% of one core at 48 kHz.
- About 29% at 96 kHz.

Building a race's tables takes 50–80 ms, on a background thread.
