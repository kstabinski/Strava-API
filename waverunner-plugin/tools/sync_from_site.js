#!/usr/bin/env node
/* Copies what the plugin shares with the website (kevinstabinski.com) into this folder:

     tests/reference/   the website's engine, table builder and route maths, unchanged. The
                        parity test renders with these and checks the C++ engine matches.
     data/waverunner.json  the built-in races
     data/presets.json     the website's Init patch and presets, as plain JSON

   Run it again whenever the website's synth changes:  node tools/sync_from_site.js ../kevinstabinski.com */
"use strict";
const fs = require("fs");
const path = require("path");

const site = process.argv[2];
if (!site) { console.error("usage: node tools/sync_from_site.js <path to kevinstabinski.com>"); process.exit(2); }
const here = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(site, f), "utf8");

fs.mkdirSync(path.join(here, "tests/reference"), { recursive: true });
fs.mkdirSync(path.join(here, "data"), { recursive: true });
for (const f of ["waverunner-core.js", "waverunner-tables.js", "waverunner-synth-worklet.js"]) {
  fs.writeFileSync(path.join(here, "tests/reference", f), read(f));
}
fs.writeFileSync(path.join(here, "data/waverunner.json"), read("waverunner.json"));

// The presets live inside the page script; evaluate just the patch section.
const ui = read("waverunner-synth-ui.js");
const start = ui.indexOf("  const osc = (on");
const end = ui.indexOf("  // Anything loaded from the browser");
if (start < 0 || end < 0) throw new Error("couldn't find the patch section in waverunner-synth-ui.js");
const { INIT, PRESETS } = new Function(ui.slice(start, end) + "\nreturn { INIT, PRESETS };")();
fs.writeFileSync(path.join(here, "data/presets.json"), JSON.stringify({ init: INIT, presets: Object.entries(PRESETS).map(([name, patch]) => ({ name, patch })) }, null, 1) + "\n");
console.log(`Synced from ${site}: ${Object.keys(PRESETS).length} presets, engine snapshot in tests/reference/`);
