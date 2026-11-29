#!/usr/bin/env node
/* Copies what the plugin shares with the website (kevinstabinski.com) into this folder:

     tests/reference/   the website's engine, table builder and route maths, unchanged. The
                        parity test renders with these and checks the C++ engine matches.
     data/waverunner.json  the built-in races
     data/presets.json     the website's Init patch and presets, as plain JSON
     ui/site/           the website's synth interface, which the plugin window shows:
                          waverunner-synth-ui.js, waverunner-core.js, waverunner-tables.js (unchanged)
                          synth-section.html  the synth's markup from waverunner.html
                          explainer.html      "How a race becomes a wavetable": the map, the road
                                              oscillators and the route oscillators, from
                                              waverunner.html (the plugin's ⓘ panel draws them)
                          waverunner.css      waverunner.html's own styles
                          base.css            the site's colours and body style, from styles.css
                          logo-font.css       the site's logo face (Nasalization), from styles.css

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

// The interface.
const siteUi = path.join(here, "ui/site");
fs.mkdirSync(siteUi, { recursive: true });
for (const f of ["waverunner-synth-ui.js", "waverunner-core.js", "waverunner-tables.js"]) fs.writeFileSync(path.join(siteUi, f), read(f));
const page = read("waverunner.html");
const between = (text, a, b, from = 0) => {
  const i = text.indexOf(a, from); if (i < 0) throw new Error("couldn't find " + a);
  const j = text.indexOf(b, i); if (j < 0) throw new Error("couldn't find " + b);
  return [i, j + b.length];
};
const [s0, s1] = between(page, '<section class="panel synth" id="synth"', "</section>");
const synth = page.slice(s0, s1);
if (!synth.includes('id="syn-keys"')) throw new Error("the synth section looks incomplete");
fs.writeFileSync(path.join(siteUi, "synth-section.html"), synth + "\n");
// The explainer's figures and captions: from the map and road oscillators to the route
// oscillators' panel.
const [e0] = between(page, '<div class="pair">', ">");
const axes = page.indexOf('aria-labelledby="axes-h"', e0);
if (axes < 0) throw new Error("couldn't find the route oscillators' panel");
const e1 = page.indexOf("</section>", axes) + "</section>".length;
const explainer = page.slice(e0, e1);
for (const id of ["map", "ing-bend", "ing-turn", "ing-hill", "axis-lon", "axis-ele", "axis-lat", "ele-note"])
  if (!explainer.includes(`id="${id}"`)) throw new Error("the explainer has no #" + id);
fs.writeFileSync(path.join(siteUi, "explainer.html"), explainer + "\n");
const [c0, c1] = between(page, "<style>", "</style>");
fs.writeFileSync(path.join(siteUi, "waverunner.css"), '@charset "utf-8";\n' + page.slice(c0 + 7, c1 - 8).trim() + "\n");
const css = read("styles.css");
const rule = (sel) => { const [a, b] = between(css, sel + "{", "\n  }"); return css.slice(a, b); };
// The site's logo face (Nasalization, embedded in styles.css), for the plugin's title.
const nasal = css.indexOf('font-family:"Nasalization"');
if (nasal < 0) throw new Error("couldn't find the Nasalization font in styles.css");
const faceStart = css.lastIndexOf("@font-face{", nasal), faceEnd = css.indexOf("}", nasal) + 1;
fs.writeFileSync(path.join(siteUi, "logo-font.css"), '@charset "utf-8";\n/* The kevinstabinski.com logo face, from styles.css. */\n' + css.slice(faceStart, faceEnd) + "\n");
fs.writeFileSync(path.join(siteUi, "base.css"), '@charset "utf-8";\n' + "/* From kevinstabinski.com styles.css: the colours and the body style. */\n" + rule(":root") + "\n" + rule("body") + "\n");

// The presets live inside the page script; evaluate just the patch section.
const ui = read("waverunner-synth-ui.js");
const start = ui.indexOf("  const osc = (on");
const end = ui.indexOf("  // Anything loaded from the browser");
if (start < 0 || end < 0) throw new Error("couldn't find the patch section in waverunner-synth-ui.js");
const { INIT, PRESETS } = new Function(ui.slice(start, end) + "\nreturn { INIT, PRESETS };")();
fs.writeFileSync(path.join(here, "data/presets.json"), JSON.stringify({ init: INIT, presets: Object.entries(PRESETS).map(([name, patch]) => ({ name, patch })) }, null, 1) + "\n");
console.log(`Synced from ${site}: ${Object.keys(PRESETS).length} presets, engine snapshot in tests/reference/, interface in ui/site/`);
