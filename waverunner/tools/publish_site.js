#!/usr/bin/env node
/* Puts the synth on the website: the plugin's web/ folder is the one source of the synth's
   interface and engine, and this copies it into kevinstabinski.com.

     node tools/publish_site.js /path/to/kevinstabinski.com

   Writes, in the site's folder:
     waverunner-core.js, -synth-ui.js, -synth-worklet.js, -tables.js   (copies of web/)
     waverunner.css                  (web/waverunner.css: the page's own <style> becomes a link to it)
     waverunner.json                 (data/: the built-in activities)
     waverunner-presets.js           (presets/*.waverunner, in the plugin's menu order)
   and in waverunner.html, the synth's section (web/synth-section.html) and the explainer's
   figures (web/explainer.html). The rest of the page (its run picker, notes and links) is the
   website's own. Run it again after any change to web/, data/ or presets/. */
"use strict";
const fs = require("fs");
const path = require("path");

const here = path.join(__dirname, ".."), site = process.argv[2];
if (!site || !fs.existsSync(path.join(site, "waverunner.html"))) {
  console.error("usage: node tools/publish_site.js /path/to/kevinstabinski.com");
  process.exit(2);
}
const read = (...p) => fs.readFileSync(path.join(here, ...p), "utf8");
const write = (name, text) => {
  const f = path.join(site, name), old = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
  if (old === text) return;
  fs.writeFileSync(f, text);
  console.log((old === null ? "added   " : "updated ") + name);
};

for (const f of ["waverunner-core.js", "waverunner-synth-ui.js", "waverunner-synth-worklet.js", "waverunner-tables.js", "waverunner.css"]) write(f, read("web", f));
write("waverunner.json", read("data", "waverunner.json"));

// The factory presets, in the plugin's menu order: Init, then by category, then by name.
const CATEGORIES = ["", "Keys", "Pads", "Stabs and plucks", "Bass", "Leads", "Textures"];
const rank = (c) => { const i = CATEGORIES.indexOf(c || ""); return i < 0 ? CATEGORIES.length : i; };
const presets = fs.readdirSync(path.join(here, "presets")).filter((f) => f.endsWith(".waverunner"))
  .map((f) => JSON.parse(read("presets", f)))
  .sort((a, b) => rank(a.category) - rank(b.category) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
write("waverunner-presets.js", "/* The synth's factory presets (from the plugin's presets/ folder, by tools/publish_site.js). */\n"
  + "window.WaverunnerPresets = " + JSON.stringify(presets.map(({ name, category, patch, activity, macros }) => ({ name, category, patch, activity, macros }))) + ";\n");

// The page: its parts that are the synth's.
let html = fs.readFileSync(path.join(site, "waverunner.html"), "utf8");
const between = (startMark, endMark, text, what) => {
  const i = html.indexOf(startMark), j = i < 0 ? -1 : html.indexOf(endMark, i);
  if (i < 0 || j < 0) throw new Error(`waverunner.html: couldn't find the ${what}`);
  html = html.slice(0, i) + text + html.slice(j);
};
// Styles: the page's <style> (the synth's styles) becomes the shared stylesheet.
const style = /<style>[\s\S]*?<\/style>\n/.exec(html);
if (style) html = html.replace(style[0], '<link rel="stylesheet" href="waverunner.css">\n');
else if (!html.includes('href="waverunner.css"')) throw new Error("waverunner.html: no <style> or waverunner.css link");
between('  <section class="panel synth" id="synth"', '\n\n  <h2 class="explain-h"', "  " + read("web", "synth-section.html").trim(), "synth section");
between('<div class="pair">', '\n\n  <section class="notes"', read("web", "explainer.html").trim(), "explainer's figures");
if (!html.includes('<script src="waverunner-presets.js"></script>'))
  html = html.replace('<script src="waverunner-synth-ui.js"></script>', '<script src="waverunner-presets.js"></script>\n<script src="waverunner-synth-ui.js"></script>');
if (!html.includes('<script src="waverunner-presets.js"></script>')) throw new Error("waverunner.html: no synth script to put the presets before");
write("waverunner.html", html);
