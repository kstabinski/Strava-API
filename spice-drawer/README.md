# Spice Drawer

A drum instrument of sixteen drawers, one per key from C1. Each drawer holds a generator, and each generator is a small physical model you design stage by stage:

- **Exciter**, the strike: a click (a pulse, or an oscillator with a DAHDSR envelope and a pitch drop) and a noise source (white, pink, brown, crackle, glitch, or your own audio file), which can also frequency-modulate the click.
- **Resonator**, what rings: a membrane whose modes follow an ideal drum head's, excited according to where you strike it, or up to six peaks you place yourself like resonant EQ bands. Tension raises the pitch with the amplitude, as a struck head stretches.
- **EQ**, then four **effects** in order (Saturate, Punch, Glue, Drive, Room), then the drawer's level, pan, choke group and output.

Velocity strikes harder rather than only louder, and Variation makes each hit a little different, seeded, so a bounce always comes out the same.

**Status: phase 0, a browser prototype.** The Kick generator is built; Tom, 808, Snare, Clap, Hat, Cymbal and Perc come next, then the VST3 and Audio Unit plugin with sixteen separate outputs.

## What's here

```
src/core/    the engine, with no dependencies (the plugin, the tests and the website share it)
  Voice        one hit: the exciter and the resonator, with velocity and variation
  Fx           the effects
  Kit          a drawer (voices, EQ, effects, output) and the kit of sixteen, with MIDI timing,
               choke groups and the output buses
  Params       every setting in one table, which the window reads
src/wasm/    the engine's interface for the browser (WebAssembly)
ui/          the window: app.js, spice.css, kits.js (the factory kits), engine.js (the engine from
             JavaScript), host-browser.js and worklet.js (the browser's stand-in for the plugin)
tests/       core_tests.cpp, kits_test.js, ui/page_test.js
tools/       build_wasm.sh
```

The engine is C++ only. The website plays the same code compiled to WebAssembly, so there is no second engine to keep in step.

## Build and test

You need CMake, a C++ compiler and Node.js. For the WebAssembly build, clang with the WASI libraries (see the top of `tools/build_wasm.sh`); for the window's test, Playwright.

```bash
tools/build_wasm.sh
```

```bash
cmake -S . -B build && cmake --build build -j 8
```

```bash
ctest --test-dir build --output-on-failure
```

- **core**: any settings stay finite and every hit ends (300 random drawers), hits repeat exactly, notes land on their sample, choke groups and output buses, every effect at its extremes, and the CPU a full kit takes.
- **kits**: every factory drawer through the WebAssembly engine at 44.1, 48 and 96 kHz.
- **ui-page**: the window in Chromium: it plays through the AudioWorklet, knobs and Undo, an empty drawer, every effect, and no sideways scroll at phone width.

To try the window, serve `ui/` (for example `python3 -m http.server` inside it) and open `index.html`.

Free software under the [GNU AGPLv3](../LICENSE).
