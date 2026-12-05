#!/usr/bin/env node
/* Puts Waverunner on the website: the plugin's own window, running in the browser, in the site's
   waverunner-app/ folder (waverunner.html shows it in a frame).

     node tools/publish_site.js /path/to/kevinstabinski.com

   The folder gets the plugin's page (ui/, with browser.js standing in for the plugin), the synth
   (web/), the activities (data/) and the factory presets (presets/, as waverunner-presets.js), all
   side by side, as the plugin serves them. Run it again after any change to those.

   Every file the app loads is asked for with the release's stamp (?v=<hash of what's published>),
   and so is the app in waverunner.html's frame: a browser that kept the last release's files never
   mixes them with this one's. */
"use strict";
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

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
// The release's stamp: a hash of everything published, so it changes whenever any file does.
const hash = crypto.createHash("sha256");
for (const name of [...written].sort()) hash.update(name).update(fs.readFileSync(path.join(app, name)));
hash.update(JSON.stringify(presets)).update(version);
const stamp = "?v=" + hash.digest("hex").slice(0, 10);
write("waverunner-presets.js", "/* Waverunner's factory presets (the plugin's presets/ folder, by tools/publish_site.js). */\n"
  + "window.WaverunnerPresets = " + JSON.stringify(presets) + ";\n"
  + "window.WaverunnerVersion = " + JSON.stringify(version) + ";\n"
  + "window.WaverunnerStamp = " + JSON.stringify(stamp) + ";\n");

// The page: the plugin's, with the factory presets and the stand-in for the plugin before host.js,
// and every stylesheet and script stamped.
const page = fs.readFileSync(path.join(here, "ui/index.html"), "utf8");
const scripts = '<script src="waverunner-presets.js" charset="utf-8"></script>\n<script src="macro-targets.js" charset="utf-8"></script>\n<script src="browser.js" charset="utf-8"></script>\n';
if (!page.includes('<script src="host.js"')) throw new Error("ui/index.html: no host.js script to put the browser's before");
write("index.html", page.replace('<script src="host.js"', scripts + '<script src="host.js"')
  .replace(/(<link rel="stylesheet" href="|<script src=")([^"?:]+)"/g, (m, a, f) => a + f + stamp + '"'));

// The website's page opens this release in its frame.
const sitePage = path.join(site, "waverunner.html"), html = fs.readFileSync(sitePage, "utf8");
const framed = html.replace(/src="waverunner-app\/(\?v=[0-9a-f]*)?"/, 'src="waverunner-app/' + stamp + '"');
if (framed === html && !html.includes('src="waverunner-app/' + stamp + '"')) throw new Error("waverunner.html: no frame with src=\"waverunner-app/\"");
if (framed !== html) { fs.writeFileSync(sitePage, framed); console.log("updated waverunner.html (the frame opens " + stamp + ")"); }

// Anything left from an earlier publish that isn't part of the app any more.
for (const dir of ["", "fonts"]) for (const f of fs.readdirSync(path.join(app, dir))) {
  const name = dir ? dir + "/" + f : f;
  if (!fs.statSync(path.join(app, name)).isDirectory() && !written.has(name)) { fs.unlinkSync(path.join(app, name)); console.log("removed waverunner-app/" + name); }
}
