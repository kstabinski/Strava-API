# Waverunner plugin

The Waverunner wavetable synth from [kevinstabinski.com](https://kevinstabinski.com/waverunner.html), heading for a VST3/AU plugin.

**Status: phase 1 of 4. The C++ engine is done, and there's no plugin yet.**

| Phase | What | Where it's built |
| --- | --- | --- |
| 1 ✅ | C++ engine, wavetable builder and route maths, tested against the website | anywhere with CMake |
| 2 | JUCE plugin wrapper: automatable parameters, MIDI, host tempo, saving with the project, GPX loading | Linux here; Mac with Xcode |
| 3 | The website's interface inside the plugin (JUCE 8 WebView) | Mac |
| 4 | Testing in Ableton | Mac |

## What's here

```
src/core/      the synth, with no dependencies
  Engine       voices, oscillators, filters, envelopes, LFOs, chorus/delay/reverb
  Tables       the six oscillators' band-limited wavetables, built from a run
  Track        GPS track decoding, the resampled route, heart rate/cadence/pace curves
  Params       a patch, read and written as the same JSON the website uses
  Json         a small JSON reader/writer
data/          the built-in races and the website's presets (copied by tools/sync_from_site.js)
tests/         parity test against the website's engine
tools/         wr_render (preset + race -> WAV), sync_from_site.js
```

The engine is a line-for-line port of `waverunner-synth-worklet.js`, `waverunner-tables.js` and `waverunner-core.js`, so a patch sounds the same in the plugin as on the website.

## Build and test

```bash
cmake -S . -B build
```

```bash
cmake --build build
```

```bash
cd build && ctest --output-on-failure
```

The test needs Node.js. It renders 20 scenarios with the website's own JavaScript engine (the snapshot in `tests/reference/`), then renders them again in C++ and compares them sample by sample. The scenarios are every preset plus cases for the run-shape and metric LFOs, the filter types, sub/noise/velocity, bend and mod wheel, a table crossfade, voice stealing, the ladder at full resonance, and the effects. Both engines use the same seeded random numbers, so the analog drift, random LFOs and noise line up too. It also checks the wavetables and the heart rate/pace curves.

On x86-64 with GCC or Clang the C++ output matches the website's bit for bit. Other machines (Apple Silicon) have slightly different maths libraries, so expect tiny differences there: the test allows up to 1e-4.

To hear it:

```bash
build/wr_render --list
```

```bash
build/wr_render --preset "Warm Poly Pad" --run eugene out.wav
```

## Keeping it in step with the website

When the website's synth changes, copy the new engine snapshot, presets and races, make the same change in `src/core/`, and run the test:

```bash
node tools/sync_from_site.js ../kevinstabinski.com
```

## Numbers

Measured in a Linux container. The worst case is 8 voices × 6 oscillators × 8 unison, with the ladder filter, all LFOs and all effects on:

- At 48 kHz that takes about 15% of one core.
- At 96 kHz it takes about 29%.
- The browser version manages about 1.8× real time.

Building a race's tables takes 50–80 ms and has to run off the audio thread.

## Notes for phase 2

- `Engine` runs on the audio thread and doesn't allocate in `process()`. `setTables()` only swaps pointers; free the replaced tables with `takeRetired()` from another thread.
- `setCurves()` copies vectors, so call it between blocks, or hand it over the same way as the tables.
- The engine runs its block-rate maths (LFOs, the mod envelope, glide, drift) every 128 samples, as the browser does. For sample-accurate MIDI, the wrapper should split the host buffer at each event and call `process()` on each piece.
- GPX loading isn't ported yet. The website reads GPX with the browser's XML parser, and the plugin will use JUCE's.
