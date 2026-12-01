#!/usr/bin/env node
/* Puts Waverunner on the website: the plugin's own window, running in the browser, in the site's
   waverunner-app/ folder (waverunner.html shows it in a frame).

     node tools/publish_site.js /path/to/kevinstabinski.com

   The folder gets the plugin's page (ui/, with browser.js standing in for the plugin), the synth
   (web/), the activities (data/) and the factory presets (presets/, as waverunner-presets.js), all
   side by side, as the plugin serves them. Run it again after any change to those. */
"use strict";
const fs = require("fs");
const path = require("path");

const here = path.join(__dirname, ".."), site = process.argv[2];
if (!site || !fs.existsSync(path.join(site, "waverunner.html"))) {
  console.error("usage: node tools/publish_site.js /path/to/kevinstabinski.com");
  process.exit(2);
}
const app = path.join(site, "waverunner-app");
fs.mkdirSync(path.join(app, "fonts"), { recursive: true });
const written = new Set();
const write = (name, data) => {
  const f = path.join(app, name), old = fs.existsSync(f) ? fs.readFileSync(f) : null;
  written.add(name);
  if (old && Buffer.compare(old, Buffer.from(data)) === 0) return;
  fs.writeFileSync(f, data);
  console.log((old === null ? "added   " : "updated ") + "waverunner-app/" + name);
};
const copy = (from, name = path.basename(from)) => write(name, fs.readFileSync(path.join(here, from)));

// The page: the plugin's, with the factory presets and the stand-in for the plugin before host.js.
const page = fs.readFileSync(path.join(here, "ui/index.html"), "utf8");
const scripts = '<script src="waverunner-presets.js" charset="utf-8"></script>\n<script src="macro-targets.js" charset="utf-8"></script>\n<script src="browser.js" charset="utf-8"></script>\n';
if (!page.includes('<script src="host.js"')) throw new Error("ui/index.html: no host.js script to put the browser's before");
write("index.html", page.replace('<script src="host.js"', scripts + '<script src="host.js"'));

for (const f of ["host.js", "browser.js", "macro-targets.js", "macros.js", "tooltips.js", "route3d.js", "explainer.js", "plugin.css", "base.css", "logo-font.css"]) copy("ui/" + f);
for (const f of fs.readdirSync(path.join(here, "ui/fonts"))) copy("ui/fonts/" + f, "fonts/" + f);
for (const f of fs.readdirSync(path.join(here, "web"))) copy("web/" + f);
copy("data/waverunner.json");

// The version (CMakeLists.txt's project line), shown in the explainer as the plugin shows its own.
const version = (fs.readFileSync(path.join(here, "CMakeLists.txt"), "utf8").match(/^project\(Waverunner VERSION ([0-9.]+)/m) || [])[1] || "";

// The factory presets, in the plugin's menu order: Init, then by category, then by name.
const CATEGORIES = ["", "Keys", "Pads", "Stabs and plucks", "Bass", "Leads", "Textures"];
const rank = (c) => { const i = CATEGORIES.indexOf(c || ""); return i < 0 ? CATEGORIES.length : i; };
const presets = fs.readdirSync(path.join(here, "presets")).filter((f) => f.endsWith(".waverunner"))
  .map((f) => JSON.parse(fs.readFileSync(path.join(here, "presets", f), "utf8")))
  .sort((a, b) => rank(a.category) - rank(b.category) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
write("waverunner-presets.js", "/* Waverunner's factory presets (the plugin's presets/ folder, by tools/publish_site.js). */\n"
  + "window.WaverunnerPresets = " + JSON.stringify(presets) + ";\n"
  + "window.WaverunnerVersion = " + JSON.stringify(version) + ";\n");

// Anything left from an earlier publish that isn't part of the app any more.
for (const dir of ["", "fonts"]) for (const f of fs.readdirSync(path.join(app, dir))) {
  const name = dir ? dir + "/" + f : f;
  if (!fs.statSync(path.join(app, name)).isDirectory() && !written.has(name)) { fs.unlinkSync(path.join(app, name)); console.log("removed waverunner-app/" + name); }
}
