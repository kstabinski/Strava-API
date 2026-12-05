/* The plugin page in a browser, with a stand-in for the plugin (window.__JUCE__):

     node tests/ui/page_test.js [screenshot.png]

   Serves ui/, web/ and data/ the way the plugin's resource provider does (every file by its name),
   then checks the page builds the synth, sends the right messages to the plugin, and shows what
   the plugin sends back (engine state, host automation, the activity). Needs Playwright with
   Chromium. */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
const { chromium } = require("playwright");

const root = path.join(__dirname, "../..");
const files = (p) => {
  if (p === "/") return path.join(root, "ui/index.html");
  const name = path.basename(p);
  return ["ui", "ui/fonts", "web", "data"].map((d) => path.join(root, d, name)).find((f) => fs.existsSync(f)) || "";
};
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".woff2": "font/woff2" };
const server = http.createServer((req, res) => {
  const f = files(decodeURIComponent(req.url.split("?")[0]));
  if (!f) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": types[path.extname(f)] || "application/octet-stream" });
  fs.createReadStream(f).pipe(res);
});

let failures = 0, checks = 0;
const check = (ok, what) => { checks++; if (!ok) { failures++; console.log("  FAIL " + what); } };

(async () => {
  await new Promise((ok) => server.listen(0, ok));
  const url = `http://localhost:${server.address().port}/`;
  // The factory presets, in the plugin's menu order (by category, then name).
  const CATS = ["", "Keys", "Pads", "Stabs and plucks", "Bass", "Leads", "Textures"];
  const factory = fs.readdirSync(path.join(root, "presets")).filter((f) => f.endsWith(".waverunner"))
    .map((f) => JSON.parse(fs.readFileSync(path.join(root, "presets", f), "utf8")))
    .sort((a, b) => CATS.indexOf(a.category || "") - CATS.indexOf(b.category || "") || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const patch = JSON.parse(JSON.stringify(factory[0].patch));   // Init
  patch.pos = 0.42;

  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.addInitScript(({ patch, factory }) => {
    window.__sent = [];
    const listeners = {};
    window.__JUCE__ = {
      backend: {
        addEventListener: (id, fn) => { (listeners[id] = listeners[id] || []).push(fn); },
        emitEvent: (id, obj) => { window.__sent.push(JSON.parse(JSON.stringify(obj))); },
      },
      initialisationData: {
        patch: [JSON.stringify(patch)],
        storage: [JSON.stringify({})],
        presets: [JSON.stringify({ "Mine": { format: "waverunner-preset", version: 1, name: "Mine", patch, category: "Keys" } })],   // your preset files
        factory: [JSON.stringify(factory)],
        activity: [{ type: "activity", id: "eugene", label: "Eugene Marathon", km: 42.1 }],
      },
    };
  }, { patch, factory });
  await page.goto(url);
  await page.waitForFunction(() => window.__sent.some((m) => m.type === "ready"), null, { timeout: 20000 });
  await page.waitForFunction(() => document.querySelectorAll("#syn-oscs canvas").length === 6);
  const sent = () => page.evaluate(() => window.__sent);
  const clearSent = () => page.evaluate(() => { window.__sent = []; });

  console.log("Loads the website's synth with the plugin's patch and activity");
  check(await page.inputValue("#activity") === "id:eugene", "activity menu shows Eugene");
  check((await page.$$eval("#activity optgroup:first-child option", (o) => o.length)) === 6, "six built-in races");
  const groups = await page.$$eval("#activity optgroup", (g) => g.map((x) => x.label + ":" + [...x.querySelectorAll("option")].map((o) => o.textContent).join("/")));
  check(groups.join(" | ") === "Races:Blossom/Brotherly/Delco 2025/Delco 2026/Eugene/Marine | Rides:District/Tuscany | Hikes:22/Hiei/Nakasendo/Serene | Your activities:Load a GPX file\u2026",
    "the activity menu groups races, rides and hikes (each alphabetical), then your own: " + groups.join(" | "));
  check(await page.$eval("#activity", (s) => { const o = s.options[s.options.length - 1]; return o.value === "load-gpx" && o.parentElement.label === "Your activities"; }), "loading a GPX is the activity menu's last choice (with none saved, and a built-in one playing)");
  check(!(await page.$("#gpx")), "no separate Load GPX button");
  const pickerW = () => page.evaluate(() => ["preset", "act-picker"].map((id) => Math.round(document.getElementById(id).getBoundingClientRect().width)));
  const [presetW, actW] = await pickerW();
  check(actW === presetW && actW > 150, `the activity picker is as wide as the preset picker (${actW} and ${presetW} px)`);
  await page.click("#act-picker-next"); await page.waitForTimeout(100);
  const [, actW2] = await pickerW();
  check(actW2 === actW, `stepping to another activity keeps its picker the same width (${actW} then ${actW2} px)`);
  await page.click("#act-picker-prev"); await page.waitForTimeout(100);
  const names = await page.$$eval("#activity optgroup:first-child option", (o) => o.map((x) => x.textContent + "=" + x.title));
  check(names.join("|") === "Blossom=Cherry Blossom 10 Miler|Brotherly=Philadelphia Marathon|Delco 2025=Delco 10 Miler 2025|Delco 2026=Delco 10 Miler 2026|Eugene=Eugene Marathon|Marine=Marine Corps Marathon", "activities go by their short names, the full name as a tooltip: " + names.join(", "));
  const row = await page.$eval(".syn-title-row", (r) => {
    const g = r.querySelector(".patch-group"), at = (sel) => [...r.querySelectorAll("button, select")].findIndex((x) => x.matches(sel));
    return { group: g ? [...g.querySelectorAll("select, button")].filter((x) => x.offsetParent).map((x) => x.id) : [],
      random: !g?.contains(document.getElementById("syn-random")), order: at("#syn-random") < at("#explain-open") };
  });
  check(JSON.stringify(row.group) === '["preset-prev","syn-preset","preset-next","syn-save"]', "Preset (between its arrows) and Save form one group (no Share: presets are files): " + row.group.join(", "));
  check(row.random && row.order, "Randomize stands on its own, then the \u24d8");
  check(await page.getAttribute("#syn-global-knobs .k-dial >> nth=0", "aria-valuenow") === "0.42", "Position comes from the plugin's patch");
  check(!(await page.isVisible("#syn-midi")), "Connect MIDI is hidden (the host sends MIDI)");
  check(!(await page.$$eval("#syn-global-knobs .k-label", (l) => l.map((x) => x.textContent))).includes("BPM"), "no BPM knob (the project's tempo sets it)");
  check(!(await page.isVisible(".syn-play > .row")) && !(await page.isVisible(".syn-info")), "just the piano, no help text");
  check(await page.$eval(".syn-title-row", (r) => !!r.querySelector("#activity")), "activity menu is in the synth's header");
  const order = await page.$$eval("#syn-oscs > .osc .pow", (b) => b.map((x) => x.textContent.trim()).join(","));
  check(order === "Wander,Heading,Hills,Latitude,Longitude,Elevation", "the activity oscillators read Latitude, Longitude, Elevation: " + order);
  check((await page.$$eval("#activity option", (o) => o.map((x) => x.textContent))).every((t) => !/km/.test(t)), "activity names without distances");
  const title = await page.$eval(".syn-title-row h2", (h) => { const c = getComputedStyle(h); return [c.fontFamily, c.fontStyle, c.textTransform]; });
  check(/Nasalization/.test(title[0]) && title[1] === "italic" && title[2] === "uppercase", "title in the site's logo face, italic capitals: " + title.join(" / "));
  check(await page.evaluate(() => document.fonts.check('italic 20px "Nasalization"')), "the logo face is loaded");
  check(await page.$eval("#syn-oscs > .subnoise", (c) => [...c.querySelectorAll(".k-label")].map((l) => l.textContent).join(",")) === "Sub,Sub oct,Noise,Color,Drift,Stagger",
        "Sub & noise sits beside the oscillators, with Drift and Stagger in it");
  check(!(await page.$$eval("#syn-global-knobs .k-label", (l) => l.map((x) => x.textContent))).some((x) => x === "Drift" || x === "Stagger"), "Drift and Stagger aren't in the top row");
  check((await page.$$eval(".subnoise .k-label", (l) => l.map((x) => x.textContent))).join(",").includes("Drift,Stagger"), "they sit side by side in Sub & noise");
  check(await page.$eval("#output", (o) => o.querySelector(".meter + .master-slot .k-label")?.textContent) === "Master", "Master sits beside the level meter");
  check((await page.$$eval("#syn-fx .syn-card h3", (h) => h.map((x) => x.querySelector(".fx-type")?.selectedOptions[0].textContent || x.textContent))).join(",") === "Distortion,Chorus,Delay,Reverb,Macros", "the bottom row: Distortion, Chorus, Delay, Reverb, then the Macros");
  check(!(await page.$("#spectrum")) && await page.isVisible(".meter"), "the header has the level meter, and no spectrum");
  const natural = await page.$eval("main", (m) => m.offsetHeight);
  check(natural <= 900, "the synth is at most 900 px tall at its full width, so the 1400x900 window shows it unscaled (" + natural + " px)");
  // The header: the route map as tall as the header, unboxed, on the left; the title to its right
  // and the elevation profile under the title.
  const geo = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const map = r("#rb-map"), row = r(".syn-title-row"), head = r(".syn-head"), prof = r("#rb-profile");
    return { under: map.top >= row.bottom - 1 && prof.top >= row.bottom - 1, wide: row.width / head.width, beside: prof.left >= map.right,
      border: getComputedStyle(document.querySelector("#rb-map")).borderTopWidth, readoutShown: !!document.querySelector("#syn-readout").offsetParent };
  });
  check(geo.under && geo.wide > 0.98 && geo.border === "0px", "the title row runs the header's full width, with the activity in 3D under it and no box (" + geo.wide.toFixed(2) + ")");
  check(geo.beside, "the elevation profile sits beside the 3D view");
  // The header's parts sit over the oscillators: 3D over Wander, the profile over Heading, the knobs
  // over Hills, and the meter and Master over Sub & noise.
  const over = await page.evaluate(() => {
    const out = document.getElementById("output"), was = out.hidden; out.hidden = false;   // shown once sound plays
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const cards = [...document.querySelectorAll("#syn-oscs > .osc")].slice(0, 3).concat(document.querySelector("#syn-oscs > .subnoise")).map((e) => e.getBoundingClientRect());
    return [["#rb-map", 0], ["#rb-profile", 1], ["#syn-global-knobs", 2], [".output", 3]].map(([q, i]) => { const a = r(q), b = cards[i];
      return b ? Math.max(Math.abs(a.left - b.left), Math.abs(a.right - b.right)) : 999; }).concat(out.hidden = was, []).slice(0, 4);
  });
  check(over.every((d) => d <= 2), "the 3D view, profile, knobs and meter each sit over their oscillator (off by " + over.map(Math.round).join(",") + " px)");
  // The activity in 3D: drawn, described, turned by dragging and the arrow keys, put back by a double-click.
  const v3 = () => page.evaluate(() => { const c = document.getElementById("route3d"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let lit = 0, amber = 0;
    for (let i = 0; i < d.length; i += 16) { if (d[i + 3] > 0) lit++; if (d[i] > 200 && d[i + 1] > 110 && d[i + 1] < 160 && d[i + 2] < 90) amber++; }
    return { lit, amber, label: c.getAttribute("aria-label"), inMap: !!c.closest("#rb-map"), flat: !!document.querySelector("#rb-map #syn-map") }; });
  let s3 = await v3();
  check(s3.inMap && !s3.flat && s3.lit > 500 && s3.amber > 10, "the header shows the activity in 3D (not the flat map), with its section lit amber");
  check(/in 3D: \d+\.\d km, \d+ to \d+ m high; the section from [\d.]+ to [\d.]+ km is lit/.test(s3.label || ""), "and says what it shows: " + s3.label);
  // Moving around like Google Earth: framed until moved; drag moves the ground (the spot grabbed
  // stays under the pointer); the wheel zooms toward the spot under the pointer (it stays put);
  // Shift-drag orbits and tilts around the target; double-click flies in; the arrow keys move
  // and Shift + arrows turn; the Home button (shown once moved) frames it again.
  const shot = () => page.$eval("#route3d", (c) => c.toDataURL().length + ":" + c.toDataURL().slice(-80));
  const before3d = await shot();
  const b3 = await page.locator("#route3d").boundingBox();
  const cam3 = () => page.evaluate(() => window.WaverunnerHost.view3d());
  // Where the ground point under screen point (x, y) is with view v, and where a ground point goes.
  const groundUnder = (v, x, y) => page.evaluate(([v, x, y]) => { const c = document.getElementById("route3d"), r = c.getBoundingClientRect(), s = r.width / c.offsetWidth;
    return window.WaverunnerRoute3D.camera(v, c.offsetWidth, c.offsetHeight).ground((x - r.left) / s, (y - r.top) / s); }, [v, x, y]);
  const screenOf = (v, gp) => page.evaluate(([v, gp]) => { const c = document.getElementById("route3d"), r = c.getBoundingClientRect(), s = r.width / c.offsetWidth;
    const p = window.WaverunnerRoute3D.camera(v, c.offsetWidth, c.offsetHeight).project(gp[0], gp[1], v.tz); return [r.left + p[0] * s, r.top + p[1] * s]; }, [v, gp]);
  const cv0 = await cam3();
  check(cv0.user === false && cv0.dist > 0 && !(await page.isVisible("#rb-map .view-home")), "it starts framed, with no Home button");
  const from = { x: b3.x + b3.width * 0.5, y: b3.y + b3.height * 0.55 }, to = { x: from.x + 60, y: from.y - 12 };
  const grabbed = await groundUnder(cv0, from.x, from.y);
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.waitForTimeout(150); await page.mouse.up();
  await page.waitForTimeout(60);
  const cv1 = await cam3(), landed = await screenOf(cv1, grabbed);
  check(cv1.user && cv1.heading === cv0.heading && Math.hypot(landed[0] - to.x, landed[1] - to.y) < 1.5 && await shot() !== before3d,
        "dragging moves the ground: the spot grabbed stays under the pointer (off by " + Math.hypot(landed[0] - to.x, landed[1] - to.y).toFixed(2) + " px)");
  check(await page.isVisible("#rb-map .view-home"), "and the Home button appears");
  const at = { x: b3.x + b3.width * 0.7, y: b3.y + b3.height * 0.6 };
  const under = await groundUnder(await cam3(), at.x, at.y);
  await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, -300); await page.waitForTimeout(80);
  const cv2 = await cam3(), stayed = await screenOf(cv2, under);
  check(cv2.dist < cv1.dist * 0.75 && Math.hypot(stayed[0] - at.x, stayed[1] - at.y) < 1, "scrolling up zooms toward the spot under the pointer, which stays put (off by " + Math.hypot(stayed[0] - at.x, stayed[1] - at.y).toFixed(2) + " px)");
  await page.focus("#route3d"); await page.keyboard.press("+"); await page.waitForTimeout(40);
  const cv3 = await cam3();
  check(Math.abs(cv3.dist / cv2.dist - 0.8) < 0.01, "+ zooms in further");
  await page.keyboard.down("Shift"); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 50, at.y + 20, { steps: 3 }); await page.mouse.up(); await page.keyboard.up("Shift");
  const cv4 = await cam3();
  check(cv4.heading !== cv3.heading && cv4.tilt < cv3.tilt && cv4.tx === cv3.tx && cv4.ty === cv3.ty, "Shift-drag orbits and tilts around the target, without moving it");
  await page.mouse.click(at.x, at.y, { button: "right" });
  const v4b = await cam3();
  check(v4b.tx === cv4.tx, "a right-click doesn't move it (right-drag orbits)");
  await page.focus("#route3d"); await page.keyboard.press("ArrowUp"); await page.waitForTimeout(40);
  const cv5 = await cam3();
  check(Math.hypot(cv5.tx - cv4.tx, cv5.ty - cv4.ty) > 0 && cv5.heading === cv4.heading, "the arrow keys move it");
  await page.keyboard.press("Shift+ArrowRight");
  check((await cam3()).heading > cv5.heading, "Shift + arrows turn it");
  const dbl = await groundUnder(await cam3(), at.x, at.y), dBefore = (await cam3()).dist;
  await page.mouse.dblclick(at.x, at.y); await page.waitForTimeout(600);
  const cv6 = await cam3();
  check(Math.abs(cv6.dist / dBefore - 0.45 * (dBefore / dBefore)) < 0.3 && Math.hypot(cv6.tx - dbl[0], cv6.ty - dbl[1]) < cv6.dist * 0.05, "double-clicking flies in to that spot");
  for (let i = 0; i < 40; i++) await page.mouse.wheel(0, -800);
  await page.waitForTimeout(80);
  const vMin = await cam3();
  for (let i = 0; i < 60; i++) await page.mouse.wheel(0, 800);
  await page.waitForTimeout(80);
  const vMax = await cam3();
  check(vMin.dist > 0 && isFinite(vMax.dist) && vMax.dist > vMin.dist * 50, "zooming stops at a nearest and a farthest distance");
  await page.click("#rb-map .view-home"); await page.waitForTimeout(80);
  const cv7 = await cam3();
  check(cv7.user === false && Math.abs(cv7.dist - cv0.dist) < cv0.dist * 1e-6 && !(await page.isVisible("#rb-map .view-home")), "the Home button frames it again, and goes");
  // Turning: the compass (its needle points north), Option-drag, and the trackpad's rotate gesture.
  const needleDeg = () => page.$eval("#rb-map .view-compass .needle", (n) => parseFloat((/rotate\(([-\d.]+)/.exec(n.getAttribute("transform")) || [0, NaN])[1]));
  check(await page.isVisible("#rb-map .view-compass") && Math.abs(await needleDeg() + ((await cam3()).heading * 180) / Math.PI) < 0.01, "a compass is always there, its needle pointing north");
  const cmp_cb = await page.locator("#rb-map .view-compass").boundingBox(), cmp_h0 = (await cam3()).heading;
  await page.mouse.move(cmp_cb.x + cmp_cb.width / 2, cmp_cb.y + cmp_cb.height / 2); await page.mouse.down(); await page.mouse.move(cmp_cb.x + cmp_cb.width / 2 - 40, cmp_cb.y + cmp_cb.height / 2, { steps: 4 }); await page.mouse.up();
  const cmp_hc = (await cam3()).heading;
  check(Math.abs(cmp_hc - cmp_h0 + 40 * 0.012) < 0.02 && Math.abs(await needleDeg() + (cmp_hc * 180) / Math.PI) < 0.01, "dragging the compass turns the view, and the needle follows");
  await page.click("#rb-map .view-compass"); await page.waitForTimeout(450);
  const cmp_hn = (await cam3()).heading;
  check(Math.abs(cmp_hn - Math.round(cmp_hn / (2 * Math.PI)) * 2 * Math.PI) < 1e-6, "clicking it faces north");
  const cmp_hb = (await cam3()).heading;
  await page.keyboard.down("Alt"); await page.mouse.move(at.x, at.y); await page.mouse.down(); await page.mouse.move(at.x + 30, at.y, { steps: 3 }); await page.mouse.up(); await page.keyboard.up("Alt");
  check((await cam3()).heading !== cmp_hb, "Option-drag orbits too");
  const cmp_hg = (await cam3()).heading;
  await page.evaluate(() => { const c = document.getElementById("route3d");
    const ev = (type, rotation, scale) => { const e = new Event(type, { cancelable: true }); Object.assign(e, { rotation, scale, clientX: c.getBoundingClientRect().left + 40, clientY: c.getBoundingClientRect().top + 40 }); c.dispatchEvent(e); };
    ev("gesturestart", 0, 1); ev("gesturechange", 20, 1); ev("gestureend", 20, 1); });
  check(Math.abs((await cam3()).heading - (cmp_hg - (20 * Math.PI) / 180)) < 1e-6, "a two-finger rotate on a trackpad turns it");
  await page.click("#rb-map .view-home");
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("waverunner:synth", { detail: { pos: 0.9, grain: 0.05 } })));
  await page.waitForTimeout(60);
  check(/the section from 36\.0 to 38\.1 km/.test(await page.getAttribute("#route3d", "aria-label")), "its section follows Position: " + await page.getAttribute("#route3d", "aria-label"));
  check(!geo.readoutShown, "the website's long readout isn't shown");
  check(/^\d+\u2013\d+ m$/.test(await page.textContent("#elev-range")), "the band shows the run's elevation range: " + await page.textContent("#elev-range"));
  // Where the amber (the grain window) is on the profile, as a fraction of its width.
  const litAt = () => page.$eval("#profile", (c) => {
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let sx = 0, n = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] > 200 && d[i + 1] > 110 && d[i + 1] < 160 && d[i + 2] < 90) { sx += (i / 4) % c.width; n++; }
    return n ? sx / n / c.width : -1;
  });
  const fits = await page.evaluate(() => document.querySelector("main").getBoundingClientRect().bottom <= innerHeight + 1);
  check(fits, "the whole synth fits the window without scrolling");
  check((await sent()).some((m) => m.type === "params"), "sends its patch to the plugin on start");
  check((await page.$$eval("#syn-preset option", (o) => o.map((x) => x.textContent))).includes("Mine"), "user presets come from the plugin");
  await page.waitForFunction(() => /^\(\d+\.\d\d to \d+\.\d\d km\) of 42\.1 km \[grain [\d.]+ (km|m)\]$/.test(document.querySelector("#syn-readout").textContent));
  check(true, "readout");
  check(/^\d+\.\d\d\u2013\d+\.\d\d km$/.test(await page.textContent("#stretch-km")), "the stretch caption reads a\u2013b km: " + await page.textContent("#stretch-km"));
  const lit1 = await litAt();
  check(lit1 > 0.36 && lit1 < 0.46, "the grain window sits at Position 42% on the profile (" + lit1.toFixed(3) + ")");

  console.log("Playing and turning knobs sends messages to the plugin");
  await clearSent();
  const key = page.locator('.key[data-note="60"]');
  await key.scrollIntoViewIfNeeded();
  const kb = await key.boundingBox();
  await page.mouse.move(kb.x + kb.width / 2, kb.y + kb.height * 0.9); await page.mouse.down();
  await page.waitForTimeout(50); await page.mouse.up();
  let m = await sent();
  const on = m.find((x) => x.type === "noteOn");
  check(on && on.note === 60 && on.vel > 0.5, "noteOn 60 with velocity from where the key was clicked");
  check(m.some((x) => x.type === "noteOff" && x.note === 60), "noteOff 60");
  check(!m.some((x) => x.type === "tables" || x.type === "curves"), "no tables or curves sent (the plugin builds its own)");
  await clearSent();
  const dial = page.locator("#syn-global-knobs .k-dial").first();
  await dial.scrollIntoViewIfNeeded();
  const d = await dial.boundingBox();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2); await page.mouse.down();
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2 - 40, { steps: 5 }); await page.mouse.up();
  m = await sent();
  const params = m.filter((x) => x.type === "params").map((x) => JSON.parse(x.json));
  check(params.length >= 1 && params[params.length - 1].pos > 0.5, "dragging Position sends the new patch");
  // Notes come only from the host: the window's own computer keyboard plays nothing (Ableton's
  // Computer MIDI Keyboard, when it's on, reaches the synth as MIDI).
  await page.click(".syn-title-row h2");
  await clearSent();
  for (const k of ["a", "w", "z", "x", "c", "v", "k"]) await page.keyboard.press(k);
  check(!(await sent()).some((x) => x.type === "noteOn"), "the computer keyboard doesn't play the synth in the plugin");

  console.log("Shows what the plugin sends");
  const cutDial = page.locator("#syn-mods .k-dial").first();
  const cutId = await cutDial.getAttribute("id");
  const host = { ...patch, filter: { ...patch.filter, cutoff: 777 } };
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  check(await page.getAttribute("#syn-mods .k-dial >> nth=0", "aria-valuenow") === "777", "automated cutoff shows on the knob");
  check(await page.getAttribute("#syn-mods .k-dial >> nth=0", "id") === cutId, "a number change doesn't rebuild the controls");
  await clearSent();
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, filter: { ...host.filter, type: "ladder" } }));
  check(await page.$eval("#syn-mods select", (s) => s.value) === "ladder", "a filter type change from the host shows");
  check(!(await sent()).some((x) => x.type === "params"), "host patches aren't echoed back");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 1, cut: 900, res: 0.3, lfos: [[0.25, 0], null, [0.5, 0.1], [0.1, -0.5]], env1: [2, 0.7], env2: [3, 0.2] }));
  // Position 80% of 42.1 km with a 5% grain: the stretch from 0.8 x 0.95 x 42.1 = 32.0 km.
  const moved = await page.waitForFunction(() => /^\(32\.0\d to 34\.1\d km\)/.test(document.querySelector("#syn-readout").textContent), null, { timeout: 5000 })
    .then(() => true, () => false);
  check(moved, "engine state moves the readout: " + await page.textContent("#syn-readout"));
  check(/^3[12]\.\d\d\u201334\.\d\d km$/.test(await page.textContent("#stretch-km")), "the stretch caption follows the engine: " + await page.textContent("#stretch-km"));
  const lit2 = await litAt();
  check(lit2 > 0.76 && lit2 < 0.84, "and the grain window follows the engine's position to 80% (" + lit2.toFixed(3) + ")");
  // The meter draws what the plugin sends.
  for (let f = 0; f < 30; f++)
    await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 1, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.2],
      notes: [], peak: [0.5, 0.25], spec: Array.from({ length: 96 }, (_, b) => (b === 40 ? 250 : 20)) }));
  const lv = await page.$$eval(".meter i", (b) => b.map((x) => parseFloat(x.style.getPropertyValue("--lvl"))));
  check(lv[0] > 0.85 && lv[0] < 0.95 && lv[1] > lv[0] - 0.15 && lv[1] < lv[0], "the meter shows -6 dB left, -12 dB right (" + lv.join(", ") + ")");
  // Their text equivalents, for screen readers.
  await page.waitForTimeout(1100);
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 1, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.2],
    notes: [], peak: [0.5, 0.25], spec: Array.from({ length: 96 }, (_, b) => (b === 40 ? 250 : 20)) }));
  const meterLabel = await page.getAttribute(".output .meter", "aria-label");
  check(meterLabel === "Output level, peak: left \u22126 dB, right \u221212 dB", "the meter says its peaks: " + meterLabel);
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 2, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.2], notes: [48, 67] }));
  check(JSON.stringify(await page.$$eval(".key.midi", (k) => k.map((x) => +x.dataset.note))) === "[48,67]", "notes from the host light the piano");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 2, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.2], notes: [48, 67], vels: [0.25, 1] }));
  const shades = await page.$$eval('.key[data-note="48"], .key[data-note="67"]', (k) => k.map((x) => getComputedStyle(x).backgroundColor));
  check(shades[0] !== shades[1], "shaded by how hard they were played (" + shades.join(" vs ") + ")");
  check((await page.$$(".key.qw")).length === 0, "and the piano marks no computer-keyboard range");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.8, posMod: 0.38, voices: 1, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.2], notes: [67] }));
  check(JSON.stringify(await page.$$eval(".key.midi", (k) => k.map((x) => +x.dataset.note))) === "[67]", "and go out when released");
  const gpxTrack = JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, "data/waverunner.json"), "utf8")).runs[0].track);
  await page.evaluate((track) => window.WaverunnerHost.receive({ type: "activity", id: "", label: "Morning Run", km: 16.2, track }), gpxTrack);
  check(await page.inputValue("#activity") === "gpx", "a loaded GPX shows in the activity menu");
  check(/^\d+\u2013\d+ m$/.test(await page.textContent("#elev-range")), "the GPX's elevation range shows");
  check(await page.textContent("#activity option[value=gpx]") === "Morning Run (not saved)", "with its name (not saved, as the plugin didn't say it is)");
  const flatTrack = JSON.parse(gpxTrack); flatTrack.alt = flatTrack.alt.map(() => 0); flatTrack.hasEle = false;
  await page.evaluate((track) => window.WaverunnerHost.receive({ type: "activity", id: "", label: "No hills", km: 16.2, track }), JSON.stringify(flatTrack));
  check(await page.textContent("#elev-range") === "no elevation in this file", "a GPX without elevation says so");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "status", text: "That file isn't valid GPX.", error: true }));
  check(await page.textContent("#status-text") === "That file isn't valid GPX.", "plugin messages show in the status line");

  console.log("The activity menu and presets go to the plugin");
  await clearSent();
  await page.selectOption("#activity", "id:philly");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "philly", label: "Philly Marathon", km: 42.3 }));   // the plugin confirms the activity
  // The metric shapes follow the activity: Eugene has power; on a ride Pace reads Speed.
  const metricText = () => page.$$eval(".syn-card.lfo:first-of-type select option[value^='m:']", (o) => o.map((x) => x.textContent).join(" | "));
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "eugene", label: "Eugene", km: 42.1 }));
  await page.waitForTimeout(100);
  check(/Power \(activity\) \|/.test(await metricText()) && /Grade \(activity\)$/.test(await metricText()) && /Cadence \(activity\) — not in this activity/.test(await metricText()), "Eugene has Power and Grade, not Cadence: " + await metricText());
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "dc-border", label: "District", km: 90.4 }));
  await page.waitForTimeout(100);
  check(/Speed/.test(await metricText()) && !/Pace/.test(await metricText()) && /Power \(activity\) — not in this activity/.test(await metricText()), "the speed shape reads Speed, and a ride has no power: " + await metricText());
  // A multi-day hike: the plugin is asked for it, and the page draws it when the plugin confirms.
  await clearSent();
  await page.selectOption("#activity", "id:nakasendo");
  check((await sent()).some((x) => x.type === "activity" && x.id === "nakasendo"), "choosing Nakasendo asks the plugin for it");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "nakasendo", label: "Nakasendo Trail", km: 31.2 }));
  await page.waitForTimeout(150);
  const hike = await page.evaluate(() => ({ id: window.waverunnerRun && window.waverunnerRun.id, hr: !!(window.waverunnerRun && window.waverunnerRun.track.hr), km: document.getElementById("stretch-km").textContent }));
  check(hike.id === "nakasendo" && hike.hr && /km/.test(hike.km), "and draws it, with heart rate (" + hike.km + ")");
  await page.selectOption("#activity", "id:philly");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "philly", label: "Philly Marathon", km: 42.3 }));
  await page.selectOption("#activity", "load-gpx");
  check(await page.inputValue("#activity") === "id:philly", "choosing Load a GPX file keeps the menu on the current run");
  await page.click("#syn-save"); await page.fill("#syn-save-name", "Test patch"); await page.press("#syn-save-name", "Enter");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "philly", label: "Philly Marathon", km: 42.3 }));   // the plugin confirms the activity
  check(!(await page.$("#share")) && !(await page.$("#syn-share")), "there's no Share button (presets are files here), and the website's Copy link isn't there");
  m = await sent();
  check(m.some((x) => x.type === "activity" && x.id === "philly"), "choosing an activity asks the plugin");
  check(m.some((x) => x.type === "chooseGpx"), "Load a GPX file asks the plugin");
  const saved1 = m.filter((x) => x.type === "presetSave" && x.name === "Test patch").pop();
  check(saved1 && JSON.parse(saved1.preset).format === "waverunner-preset" && JSON.parse(saved1.preset).patch.filter, "saving a preset saves it as a file in the plugin");

  console.log("Macros: four knobs, assign mode, and their reach on the knobs they drive");
  await page.evaluate((t) => window.WaverunnerHost.receive({ type: "macroInfo", targets: t }), require("./macro_targets.js"));
  const mapped = await page.$$eval(".k-dial[data-param]", (d) => d.map((x) => x.dataset.param));
  // (The effects not in a slot have no card, so no knobs: each is checked when it's chosen, below.)
  const inSlots = await page.$$eval("#syn-fx .syn-card.fx", (c) => c.map((x) => x.dataset.fx));
  const fxOf = (id) => ["dist", "chorus", "delay", "reverb", "eq", "phaser", "flanger", "crush", "tape", "comp"].find((t) => id.startsWith(t) && /^[A-Z]/.test(id.slice(t.length)));
  const wanted = Object.keys(require("./macro_targets.js")).filter((id) => !fxOf(id) || inSlots.includes(fxOf(id)));
  const missing = wanted.filter((id) => !mapped.includes(id)), twice = mapped.filter((id, i) => mapped.indexOf(id) !== i);
  // A synced LFO rate or delay time is a note value, so it can't be a target while synced.
  const syncedOff = await page.$$eval(".knob", (ks) => ks.filter((k) => /^(Rate|Time)$/.test(k.querySelector(".k-label")?.textContent) && !k.querySelector(".k-dial").dataset.param && (k.closest(".lfo") || k.closest(".fx"))).length);
  check(twice.length === 0 && missing.length === syncedOff, `every knob a macro can drive is found once (${mapped.length} found; not found: ${missing.join(", ") || "none"})`);
  check(await page.$$eval("#syn-fx .syn-card.macros .knob.macro", (k) => k.length) === 4, "a Macros card with four knobs, in the effects row");
  await clearSent();
  const m1 = await page.locator("#macro-1").boundingBox();
  await page.mouse.move(m1.x + m1.width / 2, m1.y + m1.height / 2); await page.mouse.down(); await page.mouse.move(m1.x + m1.width / 2, m1.y - 60, { steps: 4 }); await page.mouse.up();
  m = await sent();
  const turned = m.filter((x) => x.type === "macro" && x.i === 0).pop();
  check(turned && turned.value > 0.2 && turned.value < 0.5 && !m.some((x) => x.type === "params"), "turning Macro 1 sends its value (" + (turned && turned.value.toFixed(2)) + "), not a patch");
  await page.click(".knob.macro >> nth=0 >> .m-assign");
  check(await page.$eval("main", (e) => e.classList.contains("assigning")) && /Macro 1: drag a ringed knob/.test(await page.textContent("#status-text")), "clicking Macro 1's name puts it in assign mode, and says how");
  const fitInfo = await page.$eval("#status-text", (s) => [s.scrollHeight, s.clientHeight, Math.round(s.getBoundingClientRect().width), s.textContent, document.getElementById("activity").value]);
  check(fitInfo[0] <= fitInfo[1] + 1, "the whole instruction fits in the status line: " + JSON.stringify(fitInfo));
  const cutDial2 = page.locator('.k-dial[data-param="cutoff"]');
  const cutBefore = await cutDial2.getAttribute("aria-valuenow");
  const cb = await cutDial2.boundingBox();
  await clearSent();
  await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2); await page.mouse.down(); await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2 - 45, { steps: 5 }); await page.mouse.up();
  m = await sent();
  const amtMsg = m.filter((x) => x.type === "macroAmt").pop();
  check(amtMsg && amtMsg.i === 0 && amtMsg.id === "cutoff" && Math.abs(amtMsg.amt - 0.25) < 0.02, "dragging Cutoff sets how far Macro 1 moves it (" + JSON.stringify(amtMsg) + ")");
  check(await cutDial2.getAttribute("aria-valuenow") === cutBefore && !m.some((x) => x.type === "params"), "and leaves Cutoff's own setting alone");
  check((await page.$eval('.k-dial[data-param="cutoff"] .k-mod', (p) => p.getAttribute("d"))).length > 10, "Cutoff shows the macro's reach");
  check(/^M1 \+2[45]%$/.test(await page.$eval('.k-dial[data-param="cutoff"]', (d) => d.closest(".knob").querySelector(".k-out").textContent)), "and the amount while assigning");
  const octDial = page.locator("#syn-oscs .osc >> nth=0 >> .k-dial >> nth=2");
  const octBefore = await octDial.getAttribute("aria-valuenow");
  const ob = await octDial.boundingBox();
  await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2); await page.mouse.down(); await page.mouse.move(ob.x + ob.width / 2, ob.y - 60, { steps: 3 }); await page.mouse.up();
  check(await octDial.getAttribute("aria-valuenow") === octBefore && /smooth knobs/.test(await page.textContent("#status-text")), "a stepped knob (Oct) can't be assigned, and isn't moved either");
  await clearSent();
  await cutDial2.dblclick();
  m = await sent();
  check(m.some((x) => x.type === "macroAmt" && x.id === "cutoff" && x.amt === 0) && !(await page.$('.k-dial[data-param="cutoff"] .k-mod')), "double-clicking removes it");
  await page.keyboard.press("Escape");
  check(!(await page.$eval("main", (e) => e.classList.contains("assigning"))), "Escape ends assign mode");
  check(/Hz$/.test(await page.$eval('.k-dial[data-param="cutoff"]', (d) => d.closest(".knob").querySelector(".k-out").textContent)), "and Cutoff shows its own value again");
  // From the plugin: the assignments (as saved in the project) and the macros' values.
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[{ id: "res", amt: 0.5 }], [], [{ id: "res", amt: -0.2 }], []]) }));
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [], macros: [0.5, 0, 0.25, 0] }));
  check(await page.getAttribute("#macro-3", "aria-valuetext") === "25%", "the macros' values come from the plugin (automation)");
  check(await page.textContent(".knob.macro >> nth=0 >> .m-count") === "1" && await page.textContent(".knob.macro >> nth=1 >> .m-count") === ""
        && /drives 1 knob\)/.test(await page.getAttribute(".knob.macro >> nth=0 >> .m-assign", "title")), "each macro shows how many knobs it drives");
  check(await page.$('.k-dial[data-param="res"] .k-moddot') && !(await page.$('.k-dial[data-param="cutoff"] .k-mod')), "the plugin's assignments show on the knobs");
  // What drives a knob, outside assign mode: a tag by its dial, its tooltip and its description.
  const byOf = (id) => page.evaluate((id) => { const d = document.querySelector(`.k-dial[data-param="${id}"]`), k = d.closest(".knob"), t = k.querySelector(".k-by");
    return { tag: t ? [...t.children].map((c) => c.textContent).join(" ") : "", shown: !!t && getComputedStyle(t).display !== "none", desc: d.getAttribute("aria-description") || "", lit: k.classList.contains("lit") }; }, id);
  let by = await byOf("res");
  check(by.tag === "M1 M3" && by.shown && by.desc.endsWith("Driven by Macro 1 (+50%) and Macro 3 (\u221220%)."), "a knob a macro drives says which, by its dial and in its description (" + by.tag + ")");
  check((await byOf("drive")).tag === "" && (await byOf("cutoff")).tag === "E1", "a knob nothing drives has no tag (Cutoff: E1, the test patch's Mod envelope 1)");
  await page.hover('.k-dial[data-param="res"]'); await page.waitForTimeout(700);
  check(/Driven by Macro 1 \(\+50%\) and Macro 3/.test(await page.textContent("#tip .tip-by")) && await page.isVisible("#tip .tip-by"), "and its tooltip says so too");
  await page.hover("#macro-1");
  check((await byOf("res")).lit && !(await byOf("cutoff")).lit, "resting on Macro 1 lights up the knobs it drives");
  await page.hover("#macro-2");
  check(!(await byOf("res")).lit, "and Macro 2 (which drives nothing) doesn't");
  await page.mouse.move(5, 890);
  await page.click(".knob.macro >> nth=0 >> .m-assign");
  check(!(await byOf("res")).shown, "assign mode hides the tags (it shows the amounts instead)");
  await page.keyboard.press("Escape");
  // An LFO or a mod envelope on Position, Cutoff or Resonance shows too.
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, lfo: host.lfo.map((l, i) => (i ? l : { ...l, dest: "cutoff", amt: 0.5 })) }));
  await page.waitForTimeout(50);
  by = await byOf("cutoff");
  check(by.tag === "L1 E1" && /Driven by LFO 1 \(\u00b1\d+%\) and Mod envelope 1 \(\+\d+%\)\.$/.test(by.desc), "an LFO on Cutoff adds L1, and says how far: " + by.desc.slice(-52));
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.waitForTimeout(50);
  check((await byOf("cutoff")).tag === "E1", "and L1 goes when the LFO moves elsewhere");
  // The synth rebuilds its controls when the layout changes (here, LFO 1 synced): the knobs are found again.
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, lfo: host.lfo.map((l, i) => (i ? l : { ...l, sync: true })) }));
  await page.waitForTimeout(50);
  check(await page.$('.k-dial[data-param="res"] .k-mod') && !(await page.$('.k-dial[data-param="lfo1Rate"]')) && await page.$('.k-dial[data-param="lfo2Rate"]'),
        "after a rebuild the knobs are found again (and a synced LFO rate isn't a target)");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" }));
  check((await page.$$eval(".k-by", (t) => t.map((x) => x.textContent).join("|"))) === "E1", "with no macros assigned, only the mod envelope's tag is left");

  console.log("Filter types, and LFOs and the mod envelope on the macros");
  const ftypes = await page.$$eval("#syn-mods .syn-card.filter select option", (o) => o.map((x) => x.value));
  check(["notch", "comb", "formant"].every((t) => ftypes.includes(t)), "the filter menu has Notch, Comb and Formant: " + ftypes.join(","));
  const graphFor = async (type) => {
    await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, filter: { ...host.filter, type, cutoff: 300, res: 0.8 } }));
    await page.waitForTimeout(40);
    return page.$eval(".fgraph .fg-line", (p) => p.getAttribute("d"));
  };
  const combLine = await graphFor("comb"), formantLine = await graphFor("formant"), lpLine = await graphFor("lp24");
  check(combLine.split("L").length > 600 && combLine !== formantLine && formantLine !== lpLine, "the graph draws each (the comb with its teeth)");
  const lfoTargets = await page.$$eval(".syn-card.lfo select", (ss) => [...ss.find((x) => [...x.options].some((o) => o.value === "cutoff")).options].map((o) => o.value));
  const envTargets = await page.$$eval(".syn-card.env select", (ss) => [...ss[0].options].map((o) => o.value));
  check(["m1", "m2", "m3", "m4"].every((d) => lfoTargets.includes(d) && envTargets.includes(d)), "LFOs and the mod envelope can target Macro 1-4");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, lfo: host.lfo.map((l, i) => (i ? l : { ...l, dest: "m2", amt: 0.4 })) }));
  await page.waitForTimeout(40);
  check(await page.$eval(".syn-card.lfo", (c) => c.dataset.dest) === "m2", "an LFO on a macro wears the macro color");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [], macros: [0, 0.5, 0, 0], macrosNow: [0, 0.8, 0, 0] }));
  check(await page.$eval("#macro-2 .k-moddot", (d) => d.getAttribute("visibility")) === "visible" && await page.$eval("#macro-1 .k-moddot", (d) => d.getAttribute("visibility")) === "hidden",
        "a macro an LFO is moving shows a dot where it has taken it");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [], macros: [0, 0, 0, 0], macrosNow: [0, 0, 0, 0] }));

  console.log("The LFOs' and mod envelope's reach on the knobs, and grouped menus");
  const groupsOf = (sel) => page.$eval(sel, (x) => [...x.children].map((c) => c.tagName === "OPTGROUP" ? c.label + ":" + [...c.children].map((o) => o.value).join("/") : c.value).join(" | "));
  const shapeSel = ".syn-card.lfo >> nth=0 >> .card-head select >> nth=0", targetSel = ".syn-card.lfo >> nth=0 >> .card-head select >> nth=1";
  check(await groupsOf(shapeSel) === "Basic shapes:sine/tri/saw/square/sh | Section:w0/w1/w2/s:hr/s:cad/s:pace/s:pwr/s:grade"
        + " | Activity:w5/w3/w4/m:hr/m:cad/m:pace/m:pwr/m:grade", "LFO shapes in three groups: " + await groupsOf(shapeSel));
  check(await page.$eval(shapeSel, (x) => [...x.options].find((o) => o.value === "s:hr").textContent + " / " + [...x.options].find((o) => o.value === "m:hr").textContent) === "Heart rate (section) / Heart rate (activity)",
        "the metrics say which they are, even with the menu closed: " + await page.$eval(shapeSel, (x) => [...x.options].filter((o) => /hr$/.test(o.value)).map((o) => o.value + "=" + o.textContent).join(", ")));
  check(await groupsOf(targetSel) === "none | Synth:pos/cutoff/res/pitch/vol/pan | Macros:m1/m2/m3/m4", "LFO targets in groups: " + await groupsOf(targetSel));
  check(/^none \| Synth:.* \| Macros:/.test(await groupsOf(".syn-card.env >> nth=1 >> .card-head select")), "and the mod envelope's targets");
  await clearSent();
  await page.selectOption(shapeSel, "m:hr");
  check((await sent()).some((x) => x.type === "params" && JSON.parse(x.json).lfo[0].shape === "m:hr"), "a grouped menu still sets the patch");

  console.log("Section metrics, Out & Back and Stagger");
  await clearSent();
  await page.selectOption(shapeSel, "s:hr");
  check((await sent()).some((x) => x.type === "params" && JSON.parse(x.json).lfo[0].shape === "s:hr"), "a section metric is a shape the patch can hold");
  // Its picture is the engine's (it moves with Position): drawn from the state's lfoPics.
  const lfoPath = () => page.$eval(".syn-card.lfo >> nth=0", (c) => c.querySelector(".lfog .viz-line").getAttribute("d"));
  const pic = Array.from({ length: 48 }, (_, j) => Math.round(Math.sin((j / 47) * Math.PI * 3) * 0.8 * 1000) / 1000);
  const picBefore = await lfoPath();
  await page.evaluate((pic) => window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [[0.25, 0], null, null, null], lfoPics: [pic, [], [], []],
    env1: [0, 0], env2: [0, 0], notes: [], macros: [0, 0, 0, 0] }), pic);
  await page.waitForTimeout(60);
  const picPath = await lfoPath();
  const ys = picPath.match(/-?\d+(?:\.\d+)?/g).filter((_, k) => k % 2 === 1).map(Number);
  check(picPath !== picBefore && Math.max(...ys) - Math.min(...ys) > 20, "a section metric's picture is the shape the engine sends (" + (Math.max(...ys) - Math.min(...ys)).toFixed(0) + " px tall)");
  await clearSent();
  await page.click(".syn-card.lfo >> nth=0 >> .tog >> text=O+B");
  check((await sent()).some((x) => x.type === "params" && JSON.parse(x.json).lfo[0].mirror === true), "Out & Back switches on in the patch");
  await page.mouse.move(5, 890); await page.waitForTimeout(300);
  await page.hover(".syn-card.lfo >> nth=0 >> .tog >> text=O+B"); await page.waitForTimeout(1200);
  const mirrorTip = await page.evaluate(() => { const t = document.getElementById("tip"); return t && !t.hidden ? t.textContent : ""; });
  check(/forward one cycle and backward the next/.test(mirrorTip), "Out & Back has a tooltip");
  await page.mouse.move(5, 890);
  await clearSent();
  const packDial = page.locator(".subnoise .knob", { hasText: "Stagger" }).locator(".k-dial");
  await packDial.focus(); await page.keyboard.press("ArrowUp");
  check((await sent()).some((x) => x.type === "params" && JSON.parse(x.json).pack > 0), "Stagger turns up in the patch");
  // A patch from the plugin keeps Out & Back and Stagger (the page used to drop both, so the
  // switch went off after any change made in the plugin, and sent the plugin "off" back).
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, pack: 0.4,
    lfo: host.lfo.map((l, i) => (i === 0 ? { ...l, mirror: true, rate: 0.3 } : i === 2 ? { ...l, mirror: true } : l)) }));
  await page.waitForTimeout(60);
  const pressed = () => page.$$eval(".syn-card.lfo .tog", (ts) => ts.filter((t) => t.textContent.trim() === "O+B").map((t) => t.getAttribute("aria-pressed")));
  check(JSON.stringify(await pressed()) === '["true","false","true","false"]', "a patch from the plugin keeps each LFO's Out & Back: " + (await pressed()).join(","));
  check(Math.abs(+(await page.locator(".subnoise .knob", { hasText: "Stagger" }).locator(".k-dial").getAttribute("aria-valuenow")) - 0.4) < 1e-6, "and Stagger");
  await clearSent();
  await page.locator(".syn-card.lfo >> nth=0").locator(".knob", { hasText: "Rate" }).locator(".k-dial").focus(); await page.keyboard.press("ArrowUp");
  const sentAfter = (await sent()).filter((x) => x.type === "params").map((x) => JSON.parse(x.json)).pop();
  check(sentAfter && sentAfter.lfo[0].mirror === true && sentAfter.lfo[2].mirror === true && sentAfter.lfo[1].mirror === false && Math.abs(sentAfter.pack - 0.4) < 1e-9,
        "turning a Rate afterwards keeps every Out & Back as it was, and Stagger");
  await page.selectOption(shapeSel, "m:hr");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host,
    lfo: host.lfo.map((l, i) => (i === 0 ? { ...l, dest: "cutoff", amt: 0.5 } : i === 1 ? { ...l, dest: "pos", amt: 0.2 } : { ...l, dest: "none", amt: 0 })), env2: { ...host.env2, dest: "cutoff", amt: 0.25 } }));
  await page.waitForTimeout(40);
  const ring = (id) => page.$eval(`.k-dial[data-param="${id}"]`, (d) => { const r = d.querySelector(".k-src"); return r ? r.getAttribute("d") : ""; });
  check((await ring("cutoff")).length > 10 && (await ring("pos")).length > 10 && !(await ring("res")), "LFO and envelope reach shows on Cutoff and Position (not on Resonance, which nothing moves)");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.5, voices: 1, cut: 3000, res: 0.3, lfos: [null, null, null, null], env1: [3, 0.7], env2: [3, 0.6], notes: [60], vels: [1] }));
  check(await page.$eval('.k-dial[data-param="cutoff"] .k-srcdot', (d) => d.getAttribute("visibility")) === "visible", "with a dot where the engine has it");
  // In silence: the knob with the free-running LFOs on it, as the plugin reports them; so an LFO
  // moves the dot, the filter's picture and Position's pictures without a note.
  const srcDot = () => page.$eval('.k-dial[data-param="cutoff"] .k-srcdot', (d) => d.getAttribute("visibility") + " " + d.getAttribute("cx") + "," + d.getAttribute("cy"));
  const quiet = (posMod, cutMod) => page.evaluate(([p, c]) => window.WaverunnerHost.receive({ type: "state", pos: 0.5, posMod: p, cutMod: c, resMod: 0, voices: 0, cut: 0, res: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [] }), [posMod, cutMod]);
  await quiet(0, 0); await page.waitForTimeout(60);
  const still = await srcDot(), readStill = await page.textContent("#syn-readout"), liveStill = await page.$$eval("#synth .fg-live", (x) => x.length);
  await quiet(0.25, 0.3); await page.waitForTimeout(60);
  const swung = await srcDot();
  check(still.startsWith("visible") && swung.startsWith("visible") && swung !== still, "in silence the dot sits at the knob, and an LFO on Cutoff moves it (" + still + " to " + swung + ")");
  check(liveStill === 0 && await page.$$eval("#synth .fg-live", (x) => x.length) === 1, "and the filter's picture shows the LFO's cutoff without a note");
  check(await page.textContent("#syn-readout") !== readStill, "and an LFO on Position moves the readout and pictures without a note: " + await page.textContent("#syn-readout"));
  await quiet(0, 0); await page.waitForTimeout(60);
  check(await page.textContent("#syn-readout") === readStill && await page.$$eval("#synth .fg-live", (x) => x.length) === 0, "and they come back to the knobs");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.waitForTimeout(40);
  check(!(await ring("pos")) && (await ring("cutoff")).length > 10, "and goes when the modulation does (Init's mod envelope still drives Cutoff)");

  console.log("Two mod envelopes, with short knob names");
  check((await page.$$eval("#syn-mods .syn-card.env h3", (h) => h.map((x) => x.textContent))).join() === "Amp envelope,Mod envelope 1,Mod envelope 2", "Amp envelope, Mod envelope 1 and Mod envelope 2");
  const envLabels = await page.$$eval("#syn-mods .syn-card.env", (cs) => cs.map((c) => [...c.querySelectorAll(".knob .k-label")].map((l) => l.textContent).join(" ")));
  check(envLabels.join(" | ") === "A D S R Vel | A D S R Amt | A D S R Amt", "their knobs read A D S R Vel / Amt: " + envLabels.join(" | "));
  check(await page.$eval("#syn-mods .syn-card.env >> nth=2 >> .k-dial", (d) => d.getAttribute("aria-label")) === "Mod envelope 2: attack", "and keep their full names for screen readers");
  const cards = await page.$$eval("#syn-mods > .syn-card", (cs) => cs.map((c) => Math.round(c.getBoundingClientRect().top)));
  check(new Set(cards).size === 1, "the filter and the three envelopes share one row");
  await clearSent();
  await page.selectOption(".syn-card.env >> nth=2 >> select", "pitch");
  check((await sent()).some((x) => x.type === "params" && JSON.parse(x.json).env3.dest === "pitch"), "Mod envelope 2's target goes to the plugin");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));

  console.log("Drag the effects into a new order");
  const fxRow = () => page.$$eval("#syn-fx > .syn-card", (cs) => cs.slice().sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
    .map((c) => c.querySelector(".fx-type")?.selectedOptions[0].textContent || c.querySelector("h3").textContent));
  check((await fxRow()).join() === "Distortion,Chorus,Delay,Reverb,Macros", "the effects start in the usual order");
  const revHead = await page.locator("#syn-fx .syn-card.fx >> nth=3 >> .card-head").boundingBox(), distHead = await page.locator("#syn-fx .syn-card.fx >> nth=0 >> .card-head").boundingBox();
  const revOn = await page.getAttribute("#syn-fx .syn-card.fx >> nth=3 >> .fx-pow", "aria-pressed");
  await clearSent();
  // Grab the header between its name and its settings (the menu opens, a chip turns), and drag it to the front.
  const grabX = await page.evaluate(() => {
    const c = document.querySelectorAll("#syn-fx .syn-card.fx")[3], a = c.querySelector(".fx-pick").getBoundingClientRect(), b = c.querySelector(".card-head .picks").getBoundingClientRect();
    return (a.right + b.left) / 2;
  });
  await page.mouse.move(grabX, revHead.y + revHead.height / 2); await page.mouse.down();
  await page.mouse.move(distHead.x - 20, distHead.y + 10, { steps: 12 }); await page.mouse.up();
  await page.waitForTimeout(30);
  check((await fxRow()).join() === "Reverb,Distortion,Chorus,Delay,Macros", "dragging Reverb to the front moves it there: " + (await fxRow()).join(" > "));
  m = await sent();
  check(JSON.stringify(JSON.parse((m.filter((x) => x.type === "params").pop() || { json: "{}" }).json).fx?.slots) === '["reverb","dist","chorus","delay"]', "and sends the new slots to the plugin, in the patch");
  check(await page.getAttribute('#syn-fx .syn-card.fx[data-fx="reverb"] .fx-pow', "aria-pressed") === revOn, "a drag from the header doesn't switch the effect on or off");
  check(await page.$eval('#syn-fx .syn-card.fx[data-fx="reverb"]', (c) => getComputedStyle(c, "::before").content) === "none"
        && await page.$eval('#syn-fx .syn-card.fx[data-fx="dist"]', (c) => getComputedStyle(c, "::before").content) !== "none", "the chevrons follow the order");
  await page.focus('#syn-fx .syn-card.fx[data-fx="dist"] .fx-pow');   // Distortion, now second
  await clearSent();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.waitForTimeout(30);
  check((await fxRow()).join() === "Distortion,Reverb,Chorus,Delay,Macros" && (await sent()).some((x) => x.type === "params" && JSON.parse(x.json).fx.slots[0] === "dist"), "Alt+Left moves an effect earlier");
  check(await page.evaluate(() => document.activeElement.closest(".syn-card")?.dataset.fx) === "dist", "and keeps the focus on it");
  // The picture drags the card too: Distortion's picture, dropped past the last card, sends it to the end.
  const distPic = await page.locator('#syn-fx .syn-card.fx[data-fx="dist"] .fx-pic').boundingBox(), lastCard = await page.locator("#syn-fx .syn-card.fx >> nth=3").boundingBox();
  await clearSent();
  await page.mouse.move(distPic.x + distPic.width / 2, distPic.y + distPic.height / 2); await page.mouse.down();
  await page.mouse.move(lastCard.x + lastCard.width - 10, distPic.y + distPic.height / 2, { steps: 12 }); await page.mouse.up();
  await page.waitForTimeout(40);
  check((await fxRow()).join() === "Reverb,Chorus,Delay,Distortion,Macros", "dragging an effect by its picture moves it too: " + (await fxRow()).join(" > "));
  await page.keyboard.press("Escape");
  await page.focus('#syn-fx .syn-card.fx[data-fx="dist"] .fx-pow');
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Alt+ArrowLeft"); await page.waitForTimeout(30); await page.focus('#syn-fx .syn-card.fx[data-fx="dist"] .fx-pow'); }
  check((await fxRow()).join() === "Distortion,Reverb,Chorus,Delay,Macros", "(and Alt+Left three times brings it back: " + (await fxRow()).join(" > ") + ")");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, fx: { ...host.fx, slots: ["delay", "chorus", "dist", "reverb"] } }));
  await page.waitForTimeout(40);
  check((await fxRow()).join() === "Delay,Chorus,Distortion,Reverb,Macros", "the slots from the plugin (a reopened project, automation) place the cards");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.waitForTimeout(40);

  console.log("Each slot's title is a menu of the effects");
  const lastParams = async () => { const p = (await sent()).filter((x) => x.type === "params").pop(); return p && JSON.parse(p.json); };
  const types = await page.$$eval("#syn-fx .syn-card.fx >> nth=0 >> .fx-type option", (o) => o.map((x) => x.textContent));
  check(types.join() === "Bitcrush,Chorus,Compressor,Delay,Distortion,EQ,Flanger,Phaser,Reverb,Tape", "ten effects to choose from, alphabetical: " + types.join(", "));
  await clearSent();
  await page.selectOption("#syn-fx .syn-card.fx >> nth=1 >> .fx-type", "phaser");
  await page.waitForTimeout(40);
  let fp = await lastParams();
  check(fp.fx.slots.join() === "dist,phaser,delay,reverb" && fp.fx.phaser.on && (await fxRow()).join() === "Distortion,Phaser,Delay,Reverb,Macros",
        "choosing Phaser in the second slot puts it there, switched on");
  const phKnobs = await page.$$eval('#syn-fx .syn-card.fx[data-fx="phaser"] .knobs .k-label', (l) => l.map((x) => x.textContent));
  check(phKnobs.join() === "Rate,Color,Mix", "with its own knobs: " + phKnobs.join(", "));
  check(await page.focus('#syn-fx .syn-card.fx[data-slot="1"] .fx-type').then(() => true) && await page.evaluate(() => document.activeElement.classList.contains("fx-type")), "the menu keeps the focus after the card rebuilds");
  await page.selectOption("#syn-fx .syn-card.fx >> nth=3 >> .fx-type", "dist");
  await page.waitForTimeout(40);
  fp = await lastParams();
  check(fp.fx.slots.join() === "reverb,phaser,delay,dist", "choosing an effect that's in another slot swaps the two: " + fp.fx.slots.join(" > "));
  // Each effect: three knobs (Mix always the third, but for EQ), its other settings in its title row.
  for (const [t, labels, heads] of [["eq", "Low,Mid,High", "Freq,Freq,Freq,Q"], ["flanger", "Rate,Feedback,Mix", ""], ["crush", "Bits,Rate,Mix", ""],
    ["tape", "Wow,Drive,Mix", "Tone"], ["comp", "Amt,Attack,Mix", "Ratio,Rel"], ["dist", "Drive,Tone,Mix", "Type"], ["chorus", "Rate,Depth,Mix", "Voices"], ["reverb", "Size,Damp,Mix", "Pre"]]) {
    await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", t);
    await page.waitForTimeout(30);
    const card = `#syn-fx .syn-card.fx[data-fx="${t}"]`;
    const got = await page.$$eval(card + " .knobs .k-label", (l) => l.map((x) => x.textContent).join());
    const head = await page.$$eval(card + " .card-head .k-label", (l) => l.map((x) => x.textContent).join());
    const pic = await page.$eval(card + " .fx-pic", (x) => x.innerHTML).catch(() => "");
    const ids = await page.$$eval(card + " .k-dial", (d) => d.map((x) => x.dataset.param || "").join());
    const headH = await page.$eval(card + " > .card-head", (h) => Math.round(h.getBoundingClientRect().height));
    // Everything in the title row shows in full, inside the card.
    const clipped = await page.$eval(card, (c) => { const r = c.getBoundingClientRect();
      return [...c.querySelectorAll(".card-head > *, .card-head .picks > *")].filter((x) => !x.hidden && x.offsetParent).filter((x) => { const b = x.getBoundingClientRect(); return b.left < r.left || b.right > r.right - 4 || x.scrollWidth > x.clientWidth + 1; }).map((x) => x.className).join(); });
    check(got === labels && head === heads && pic.length > 40 && !/NaN/.test(pic) && ids.split(",").every(Boolean) && headH <= 24 && !clipped,
          `${t}: knobs ${got}; title row ${head || "(none)"} (${headH} px tall${clipped ? ", cut off: " + clipped : ""}); a picture; each knob and chip a macro can drive (${ids})`);
  }
  // The title row's settings reach the plugin.
  const lastFx = async () => (await lastParams()).fx;
  await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", "comp"); await page.waitForTimeout(30);
  await page.selectOption('#syn-fx .syn-card.fx[data-fx="comp"] .fx-menu select', "10");
  let fxNow = await lastFx();
  check(fxNow.comp.ratio === 10 && fxNow.comp.auto === true, "Compressor: Ratio 10:1 goes to the plugin (auto gain stays on)");
  const relChip = '#syn-fx .syn-card.fx[data-fx="comp"] .knob.chip';
  await page.dblclick(relChip + " .k-dial"); await page.fill(relChip + " .k-edit", "400 ms"); await page.press(relChip + " .k-edit", "Enter");
  check(Math.abs((await lastFx()).comp.release - 0.4) < 1e-9 && /400 ms/.test(await page.textContent(relChip + " .k-out")), "double-clicking a chip types a value (Release 400 ms)");
  const rcb = await page.locator(relChip).boundingBox();
  await page.mouse.move(rcb.x + rcb.width / 2, rcb.y + rcb.height / 2); await page.mouse.down(); await page.mouse.move(rcb.x + rcb.width / 2, rcb.y - 30, { steps: 3 }); await page.mouse.up();
  check((await lastFx()).comp.release > 0.45, "and dragging it up turns it up (" + (await lastFx()).comp.release.toFixed(3) + " s)");
  // A chip dragged up with the pointer wandering sideways keeps turning: the card doesn't start to move.
  const slotsBefore = (await lastFx()).slots.join(), relBefore = (await lastFx()).comp.release;
  const wcb = await page.locator(relChip).boundingBox(), wx = wcb.x + wcb.width / 2, wy = wcb.y + wcb.height / 2;
  await page.mouse.move(wx, wy); await page.mouse.down();
  for (let i = 1; i <= 8; i++) await page.mouse.move(wx + (i % 2 ? 40 : -35), wy - i * 6);
  await page.mouse.up(); await page.waitForTimeout(40);
  check((await lastFx()).slots.join() === slotsBefore && (await lastFx()).comp.release > relBefore && !(await page.$(".syn-card.fx.dragging")),
        "dragging a chip up with the pointer wandering sideways turns it, and doesn't move the card");
  // EQ: clicking a band shows its frequency (and Mid its Q) in the title row.
  await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", "eq"); await page.waitForTimeout(30);
  const eqHead = () => page.$$eval('#syn-fx .syn-card.fx[data-fx="eq"] .card-head .knob.chip:not([hidden])', (c) => c.map((x) => x.dataset.band + ":" + x.querySelector(".k-label").textContent + "=" + x.querySelector(".k-out").textContent).join(" "));
  check(await eqHead() === "mid:Freq=1.0 kHz mid:Q=0.70", "EQ shows the Mid band's frequency and Q at first: " + await eqHead());
  await page.click('#syn-fx .syn-card.fx[data-fx="eq"] .knobs .knob[data-band="low"] .k-label');
  check(await eqHead() === "low:Freq=120 Hz" && await page.$eval('#syn-fx .syn-card.fx[data-fx="eq"] .knobs .knob[data-band="low"]', (k) => k.classList.contains("band-on")),
        "clicking Low shows its frequency instead, and marks it: " + await eqHead());
  const lowChip = '#syn-fx .syn-card.fx[data-fx="eq"] .knob.chip[data-band="low"]';
  await page.dblclick(lowChip + " .k-dial"); await page.fill(lowChip + " .k-edit", "250"); await page.press(lowChip + " .k-edit", "Enter");
  check((await lastFx()).eq.lowFreq === 250, "and typing 250 sets the low band to 250 Hz");
  // Synced rates are note values, not knobs a macro can turn.
  await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", "phaser"); await page.waitForTimeout(30);
  await page.click('#syn-fx .syn-card.fx[data-fx="phaser"] .tog:text-is("Sync")'); await page.waitForTimeout(30);
  const phRate = '#syn-fx .syn-card.fx[data-fx="phaser"] .knobs .knob:has(.k-label:text-is("Rate"))';
  check((await lastFx()).phaser.sync === true && await page.textContent(phRate + " .k-out") === "1/4" && !(await page.getAttribute(phRate + " .k-dial", "data-param")),
        "Phaser's Sync makes its Rate a note value (1/4), which a macro can't turn");
  await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", "crush");
  await page.selectOption("#syn-fx .syn-card.fx >> nth=1 >> .fx-type", "eq");
  await page.waitForTimeout(30);
  await page.focus('#syn-fx .syn-card.fx[data-fx="crush"] .knob:has(.k-label:text-is("Bits")) .k-dial');
  await page.keyboard.press("ArrowUp"); await page.waitForTimeout(30);
  check(/bits$/.test(await page.textContent('#syn-fx .syn-card.fx[data-fx="crush"] .knob:has(.k-label:text-is("Bits")) .k-out')) && (await lastParams()).fx.crush.bits > 8, "Bitcrush's Bits reads in bits and goes to the plugin");
  const midSel = '#syn-fx .syn-card.fx[data-fx="eq"] .knob:has(.k-label:text-is("Mid"))';
  await page.dblclick(midSel + " .k-out"); await page.fill(midSel + " .k-edit", "-4.5 dB"); await page.press(midSel + " .k-edit", "Enter");
  check((await lastParams()).fx.eq.mid === -4.5 && /\u2212?4\.5 ?dB/.test(await page.textContent('#syn-fx .syn-card.fx[data-fx="eq"] .knob:has(.k-label:text-is("Mid")) .k-out')), "EQ's bands read and type in dB");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.waitForTimeout(40);

  console.log("The effects' pictures follow their settings");
  const pics = () => page.$$eval("#syn-fx .fx-pic", (p) => p.map((x) => x.innerHTML));
  const before = await pics();
  check(before.length === 4 && before.every((h) => h.length > 40), "each effect has a picture");
  const fxp = JSON.parse(JSON.stringify(host.fx));
  Object.assign(fxp.dist, { drive: 0.95 }); Object.assign(fxp.chorus, { depth: 0.9 }); Object.assign(fxp.delay, { fb: 0.8, pingpong: true }); Object.assign(fxp.reverb, { size: 0.1 });
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, fx: fxp }));
  await page.waitForTimeout(60);
  const after = await pics();
  check(after.every((h, i) => h !== before[i]), "and all four redraw when their settings change (automation here)");
  const revKnob = page.locator("#syn-fx .syn-card.fx >> nth=3 >> .knobs .k-dial >> nth=0");
  const rb = await revKnob.boundingBox(), revBefore = (await pics())[3];
  await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2); await page.mouse.down(); await page.mouse.move(rb.x + rb.width / 2, rb.y - 40, { steps: 3 }); await page.mouse.up();
  await page.waitForTimeout(60);
  check((await pics())[3] !== revBefore, "and as a knob is turned (Reverb size)");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));

  console.log("Grain runs to the whole run; the map and profile mark where the stretch starts");
  const grainOut = () => page.$$eval("#syn-global-knobs .knob", (ks) => ks.find((k) => k.querySelector(".k-label").textContent === "Grain").querySelector(".k-out").textContent);
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host, pos: 0.5, grain: 1 }));
  await page.waitForTimeout(120);
  check(await grainOut() === "100%", "a patch with Grain at 100% shows as 100%: " + await grainOut());
  const whole = await page.textContent("#stretch-km");
  check(/^0\.00\u2013(\d+\.\d+) km$/.test(whole), "and the stretch is the whole run: " + whole);
  const full = await page.evaluate(() => {
    const knob = [...document.querySelectorAll("#syn-global-knobs .knob")].find((k) => k.querySelector(".k-label").textContent === "Grain").querySelector(".k-dial");
    return knob.getAttribute("aria-valuemax");
  });
  check(full === "1", "the Grain knob goes up to 100% (" + full + ")");
  const marks = await page.evaluate(() => {
    const svg = document.getElementById("syn-map"), d = svg.querySelector(".m-hi").getAttribute("d").match(/-?\d+(?:\.\d+)?/g), dot = svg.querySelector(".m-pdot"), chord = svg.querySelector(".m-chord");
    return { dot: [dot.getAttribute("cx"), dot.getAttribute("cy")].join(), start: [d[0], d[1]].join(), chord: [chord.getAttribute("x2"), chord.getAttribute("y2")].join(), end: [d[d.length - 2], d[d.length - 1]].join(),
      siteDot: getComputedStyle(svg.querySelector(".m-dot")).display };
  });
  check(marks.dot === marks.start && marks.chord === marks.end && marks.siteDot === "none", "the map's dot sits where the stretch starts, with a dashed line to its end");

  console.log("The \u24d8 opens the explainer, drawn live");
  await page.click("#explain-open");
  check(await page.isVisible("#explain") && await page.getAttribute("#explain-open", "aria-expanded") === "true", "the \u24d8 opens How an activity becomes a wavetable");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "about", version: "1.2.3", format: "VST3", host: "Ableton Live", os: "Windows 11" }));
  check(await page.isVisible("#explain-about") && (await page.textContent("#explain-about")) === "Waverunner 1.2.3 \u00b7 VST3 \u00b7 Ableton Live \u00b7 Windows 11", "the explainer shows which Waverunner it is, in what, on what (for bug reports)");
  const drawn = () => page.evaluate(() => ["ing-bend", "ing-turn", "ing-hill", "axis-lon", "axis-ele", "axis-lat"].map((id) => document.getElementById(id).querySelectorAll("path").length));
  check((await drawn()).every((n) => n > 0), "all six oscillators' figures are drawn: " + (await drawn()).join(","));
  // "Where in the activity" is the activity in 3D, framed on the section, lit, with the dashed line.
  const m3 = () => page.evaluate(() => { const c = document.getElementById("map3d"); if (!c) return null; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let lit = 0, amber = 0;
    for (let i = 0; i < d.length; i += 16) { if (d[i + 3] > 0) lit++; if (d[i] > 200 && d[i + 1] > 110 && d[i + 1] < 160 && d[i + 2] < 90) amber++; }
    return { lit, amber, flatHidden: document.getElementById("map").hidden, w: c.width, label: c.getAttribute("aria-label"), url: c.toDataURL().length }; });
  const e3 = await m3();
  check(e3 && e3.flatHidden && e3.w > 100 && e3.lit > 500 && e3.amber > 100, "the explainer's map is the activity in 3D, its section lit (" + (e3 && e3.amber) + " amber samples)");
  check(/^The section from [\d.]+ to [\d.]+ km in 3D/.test(e3 && e3.label || ""), "and says which section it shows: " + (e3 && e3.label));
  const mb = await page.locator("#map3d").boundingBox(), mapShot = () => page.$eval("#map3d", (c) => c.toDataURL().length + ":" + c.toDataURL().slice(-60));
  const mBefore = await mapShot();
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2); await page.mouse.wheel(0, -400); await page.waitForTimeout(100);
  const mv = await page.evaluate(() => window.WaverunnerHost.map3d());
  check(mv.user && await mapShot() !== mBefore && await page.isVisible(".fig-map .view-home"), "the explainer's 3D moves the same way (here, the scroll wheel)");
  await page.click(".fig-map .view-home"); await page.waitForTimeout(100);
  check((await page.evaluate(() => window.WaverunnerHost.map3d().user)) === false, "and its Home button frames the section again");
  const caps = await page.$$eval("#explain .trio .cap", (c) => c.map((x) => x.textContent.trim()));
  check(await page.textContent("#explain-h") === "How an activity becomes a wavetable" && await page.textContent("#ing-h") === "The section oscillators" && await page.textContent("#axes-h") === "The activity oscillators", "the explainer's title and the two oscillator headings read as written");
  // The two descriptions wrap to the same number of lines, at every window size checked below too.
  const lines = () => page.$$eval("#explain .osc-about", (ps) => ps.map((p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight))));
  const ln = await lines();
  check(ln.length === 2 && ln[0] === ln[1], "the section and activity descriptions take the same number of lines (" + ln.join(" and ") + ")");
  const cols = await page.evaluate(() => ["map-h", "ing-h", "axes-h"].map((id) => Math.round(document.getElementById(id).closest(".panel").getBoundingClientRect().left)));
  check(cols[0] < cols[1] && cols[1] < cols[2], "map, section oscillators and activity oscillators side by side (" + cols.join(", ") + ")");
  check(caps[0] === "Latitude: how far north or south, over the whole activity" && caps[2].startsWith("Elevation") && caps.length === 3, "the activity oscillators say what they're made of: " + caps.join(" | "));
  const ex = await page.evaluate(() => { const e = document.getElementById("explain").getBoundingClientRect(), h = document.querySelector(".syn-head").getBoundingClientRect(), m = document.querySelector("main").getBoundingClientRect(); return [e.top - h.bottom, m.bottom - e.bottom, e.height]; });
  check(ex[0] >= 0 && ex[0] < 12 && ex[1] >= 0 && ex[1] < 16, "it sits under the header, over the synth (" + ex.map(Math.round).join(", ") + ")");
  const scrolls = await page.$$eval("#explain, #explain .panel", (p) => p.filter((x) => x.scrollHeight > x.clientHeight + 1).length);
  check(scrolls === 0, "everything in it fits without scrolling");
  const bendBefore = await page.$eval("#ing-bend path:last-of-type", (p) => p.getAttribute("d"));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("waverunner:synth", { detail: { pos: 0.7, grain: 0.05 } })));
  await page.waitForTimeout(80);
  check(await page.$eval("#ing-bend path:last-of-type", (p) => p.getAttribute("d")) !== bendBefore, "moving Position redraws it");
  await page.keyboard.press("Escape");
  check(!(await page.isVisible("#explain")) && await page.evaluate(() => document.activeElement.id) === "explain-open", "Escape closes it and returns to the \u24d8");

  console.log("Undo and Redo after Randomize or a preset");
  const posOf = () => page.$eval("#syn-global-knobs .k-dial", (d) => +d.getAttribute("aria-valuenow"));
  check(!(await page.isVisible("#undo")) && !(await page.isVisible("#redo")), "no Undo until there's something to undo");
  const pos0 = await posOf();
  await clearSent();
  await page.click("#syn-random");
  const pos1 = await posOf();
  check(await page.isVisible("#undo") && !(await page.isVisible("#redo")) && /Randomized/.test(await page.textContent("#status-text")), "Randomize: the status line says so and offers Undo");
  await page.click("#syn-random");
  const pos2 = await posOf();
  check(pos0 !== pos1 && pos1 !== pos2, "two Randomizes change the patch");
  await clearSent();
  await page.click("#undo");
  check(Math.abs(await posOf() - pos1) < 1e-9 && Math.abs((await lastParams()).pos - pos1) < 1e-9, "Undo goes back one Randomize, on the page and in the plugin");
  check(await page.isVisible("#redo") && await page.isVisible("#undo") && /Undid Randomize/.test(await page.textContent("#status-text")), "then offers Undo (further back) and Redo");
  await page.click("#undo");
  check(Math.abs(await posOf() - pos0) < 1e-9 && !(await page.isVisible("#undo")), "Undo again: back to before the first Randomize, with nothing left to undo");
  await page.click("#redo"); await page.click("#redo");
  check(Math.abs(await posOf() - pos2) < 1e-9 && !(await page.isVisible("#redo")), "Redo twice: forward to the second Randomize");
  // Turning a knob after keeps what you have: the offer goes.
  await page.focus("#syn-global-knobs .k-dial"); await page.keyboard.press("ArrowUp");
  check(!(await page.isVisible("#undo")) && !(await page.isVisible("#redo")), "turning a knob withdraws Undo (so it can't undo the turn with it)");
  // A preset.
  const posBefore = await posOf();
  await page.selectOption("#syn-preset", { index: 2 });
  const presetName = await page.$eval("#syn-preset", (s) => s.selectedOptions[0].textContent);
  check(await page.isVisible("#undo") && (await page.textContent("#status-text")).includes(presetName), "loading a preset offers Undo (" + presetName + ")");
  const presetNote = (factory.find((f) => f.name === presetName) || {}).notes || "";
  check(presetNote && (await page.textContent("#status-text")).includes(presetNote), "and the status line shows the preset's notes (" + presetNote.slice(0, 30) + "...)");
  await page.click("#undo");
  check(Math.abs(await posOf() - posBefore) < 1e-9 && await page.inputValue("#syn-preset") === "", "Undo puts the patch and the preset menu back");
  // It goes by itself, but not while the pointer is on it.
  await page.click("#syn-random");
  await page.hover("#undo"); await page.waitForTimeout(8300);
  check(await page.isVisible("#undo"), "Undo stays while the pointer is on it");
  await page.mouse.move(5, 890); await page.waitForTimeout(8300);
  check(!(await page.isVisible("#undo")), "and goes a few seconds after it leaves");
  const line = await page.evaluate(() => { const s = document.getElementById("status-text").getBoundingClientRect(), r = document.querySelector(".syn-title-row").getBoundingClientRect(); return [s.top >= r.top - 1, s.bottom <= r.bottom + 1]; });
  check(line.every(Boolean), "the status line stays in the title row");
  await page.click("#syn-random"); await page.click("#undo");
  const undidFits = await page.$eval("#status-text", (s) => s.scrollHeight <= s.clientHeight + 1 && s.textContent === "Undid Randomize.");
  check(undidFits, "beside Undo and Redo, \u201cUndid Randomize.\u201d shows in full");

  console.log("Undo after deleting or saving over your preset");
  const mineP = () => page.evaluate(() => JSON.parse(window.WaverunnerHost.storage.getItem("waverunner-user-presets") || "{}"));
  const status = () => page.textContent("#status-text");
  const saveAs = async (name) => { await page.click("#syn-save"); await page.fill("#syn-save-name", name); await page.press("#syn-save-name", "Enter"); };
  await page.mouse.move(5, 890); await page.waitForTimeout(8300);   // the last offer has gone
  await saveAs("Undo me");
  const kept = JSON.stringify((await mineP())["Undo me"]);
  check(kept && !(await page.isVisible("#undo")) && !/Saved over/.test(await status()), "saving under a new name loses nothing, so it offers no Undo (" + (await status()) + ")");
  await page.click("#syn-random");
  await saveAs("Undo me");
  const overwritten = JSON.stringify((await mineP())["Undo me"]);
  check(overwritten !== kept && await page.isVisible("#undo") && /Saved over \u201cUndo me\u201d/.test(await status()), "saving over one of your presets says so and offers Undo");
  await clearSent();
  await page.click("#undo");
  const putBack = (await sent()).filter((x) => x.type === "presetSave" && x.name === "Undo me").pop();
  const flat = (f) => { const o = { ...f.patch }; for (const k of ["macros", "activity", "author", "category", "notes"]) if (f[k] !== undefined) o[k] = f[k]; return o; };
  check(JSON.stringify((await mineP())["Undo me"]) === kept && /Undid saving over/.test(await status()) && putBack && JSON.stringify(flat(JSON.parse(putBack.preset))) === kept,
    "Undo gives the preset its old settings back, and the plugin keeps them (in its file)");
  await page.click("#undo");   // and the Randomize before it
  await page.selectOption("#syn-preset", "u:Undo me");
  await page.click("#syn-del");
  const gone = await page.evaluate(() => ![...document.querySelectorAll("#syn-preset option")].some((o) => o.value === "u:Undo me"));
  check(gone && !("Undo me" in await mineP()) && await page.isVisible("#undo") && /Deleted \u201cUndo me\u201d/.test(await status()), "deleting one of your presets offers Undo");
  await page.focus("#syn-global-knobs .k-dial"); await page.keyboard.press("ArrowUp");
  check(await page.isVisible("#undo"), "a knob turned just after doesn't take that Undo away (it only puts the preset back)");
  const posNow = await posOf();
  await page.click("#undo");
  const back3 = await page.evaluate(() => ({ v: document.getElementById("syn-preset").value, del: !document.getElementById("syn-del").hidden }));
  check(JSON.stringify((await mineP())["Undo me"]) === kept && back3.v === "u:Undo me" && back3.del && Math.abs(await posOf() - posNow) < 1e-9,
    "Undo brings it back, chosen in the menu with Delete beside it, and leaves the knob as turned");
  await page.click("#redo");
  check(!("Undo me" in await mineP()) && await page.inputValue("#syn-preset") === "" && /Redid deleting/.test(await status()), "Redo deletes it again");
  await page.click("#undo");
  check("Undo me" in await mineP(), "and Undo brings it back again");
  await page.click("#syn-del");

  console.log("Presets carry the macros");
  const builtIns = await page.$$eval("#syn-preset option[value^='b:']", (o) => o.map((x) => x.value).filter((v) => v !== "b:Init"));
  const withMacros = builtIns[0], without = builtIns[1];
  await page.evaluate((name) => { const H = window.WaverunnerHost; H.__presetMacros = H.presetMacros;
    H.presetMacros = (n) => (n === name ? { map: [[{ id: "cutoff", amt: 0.3 }], [], [], [{ id: "reverbMix", amt: 0.5 }]], values: [0.25, 0, 0, 0.8], names: ["Bloom", "", "", "Space"] } : null); }, withMacros.slice(2));
  const macroSets = async () => (await sent()).filter((x) => x.type === "macroSet");
  await clearSent();
  await page.selectOption("#syn-preset", withMacros);
  let ms = await macroSets();
  check(ms.length === 1 && JSON.parse(ms[0].map)[0][0].id === "cutoff" && ms[0].values[3] === 0.8, "a built-in preset with macros sets them in the plugin (" + withMacros.slice(2) + ")");
  check(await page.getAttribute("#macro-4", "aria-valuetext") === "80%" && (await byOf("cutoff")).tag.startsWith("M1"), "and the window shows them at once");
  check(ms[0].names[0] === "Bloom" && await page.textContent("#macro-1-l") === "Bloom" && await page.textContent("#macro-2-l") === "Macro 2"
        && (await byOf("cutoff")).desc.includes("Driven by Bloom (Macro 1, +30%)"), "and names them: " + (await byOf("cutoff")).desc.slice(-40));
  await clearSent();
  await page.selectOption("#syn-preset", without);
  ms = await macroSets();
  check(ms.length === 1 && ms[0].map === "[[],[],[],[]]" && ms[0].values.every((v) => v === 0) && await page.textContent("#macro-1-l") === "Macro 1", "a built-in preset without macros clears them, and their names");
  await clearSent();
  await page.click("#undo");
  ms = await macroSets();
  check(ms.length === 1 && JSON.parse(ms[0].map)[3][0].id === "reverbMix" && ms[0].values[0] === 0.25, "Undo puts the macros back with the patch");
  // Yours keep their macros: saved with the ones in the window, set again when loaded.
  await page.evaluate(() => { window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[], [{ id: "pos", amt: 0.4 }], [], []]) });
    window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [], macros: [0, 0.6, 0, 0] }); });
  await saveAs("Macro keeper");
  const kept2 = (await mineP())["Macro keeper"];
  check(kept2 && kept2.macros && kept2.macros.map[1][0].id === "pos" && kept2.macros.values[1] === 0.6, "saving one of yours keeps the macros with it");
  await page.selectOption("#syn-preset", without);
  await clearSent();
  await page.selectOption("#syn-preset", "u:Macro keeper");
  ms = await macroSets();
  check(ms.length === 1 && JSON.parse(ms[0].map)[1][0].id === "pos" && ms[0].values[1] === 0.6, "and loading it sets them again");
  await page.click("#syn-del");
  await page.evaluate(() => { const H = window.WaverunnerHost; H.presetMacros = H.__presetMacros; });
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" }));

  console.log("Presets are files, and bring their activity");
  // Your saved preset's file holds its macros, its activity and its category.
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[{ id: "cutoff", amt: 0.2 }], [], [], []]), names: JSON.stringify(["Open", "", "", ""]) }));
  await page.click("#syn-save"); await page.fill("#syn-save-name", "On Eugene"); await page.selectOption("#syn-save-category", "Pads");
  await clearSent(); await page.press("#syn-save-name", "Enter");
  const fileMsg = (await sent()).filter((x) => x.type === "presetSave" && x.name === "On Eugene").pop(), file = fileMsg && JSON.parse(fileMsg.preset);
  const actNow = (await page.inputValue("#activity")).replace("id:", "");
  check(file && file.activity && file.activity.id === actNow && file.category === "Pads" && file.macros.names[0] === "Open" && file.patch.filter,
        "saving writes one file holding the patch, its macros, its activity (" + actNow + ") and its category");
  // Loading a preset switches to its activity, unless the lock is on.
  const actAsks = async () => (await sent()).filter((x) => x.type === "activity").map((x) => x.id);
  await clearSent();
  await page.evaluate(() => { window.__actFor = window.WaverunnerHost.presetActivity; window.WaverunnerHost.presetActivity = () => ({ id: "hiei" }); });
  await page.selectOption("#syn-preset", builtIns[2]);
  check((await actAsks()).join() === "hiei", "loading a built-in preset switches to its activity");
  check(await page.getAttribute("#activity-lock", "aria-pressed") === "false", "the activity lock starts off");
  await page.click("#activity-lock");
  const lockStored = (await sent()).find((x) => x.type === "store" && x.key === "activity-lock");
  await clearSent();
  await page.selectOption("#syn-preset", builtIns[3]);
  check(await page.getAttribute("#activity-lock", "aria-pressed") === "true" && lockStored && lockStored.value === "1" && (await actAsks()).length === 0,
        "with the lock on, presets keep the activity (and the lock is remembered)");
  check(await page.$eval("#activity-lock", (b) => { const c = getComputedStyle(b); return c.backgroundColor === "rgba(0, 0, 0, 0)" && c.color !== "rgba(0, 0, 0, 0)"; }),
        "the lock, when on, is an amber padlock, not a filled square");
  await page.click("#activity-lock");
  // Your own GPX travels inside the preset.
  const track = await page.evaluate(() => { const r = window.waverunnerRun; return JSON.stringify(window.WaverunnerCore ? { lat: [0, 1], lng: [0, 1], alt: [0, 0] } : {}); });
  await page.evaluate(() => { window.__presetFiles = true; });
  await page.evaluate((t) => window.WaverunnerHost.receive({ type: "presetImported", name: "From a friend", preset: JSON.stringify({ format: "waverunner-preset", version: 1, name: "From a friend",
    patch: { pos: 0.61, grain: 0.07 }, activity: { label: "Their run", km: 5.2, track: JSON.parse(t) }, macros: { map: [[], [], [], []], values: [0, 0, 0, 0], names: ["", "", "", ""] } }) }), track);
  await page.waitForTimeout(100);
  const sentNow = await sent(), rt = sentNow.find((x) => x.type === "activityTrack");
  check(await page.inputValue("#syn-preset") === "u:From a friend" && Math.abs(await posOf() - 0.61) < 1e-9 && rt && rt.label === "Their run" && JSON.parse(rt.track).lat.length === 2,
        "a dropped preset file is added to your presets and loaded, with its own GPX activity");
  check(/Imported \u201cFrom a friend\u201d/.test(await status()), "and the status line says so");
  await page.evaluate(() => { window.WaverunnerHost.presetActivity = window.__actFor; });
  // The preset menu ends with the presets folder: with one of yours chosen, its file.
  await clearSent();
  await page.selectOption("#syn-preset", "x:reveal");
  check((await sent()).some((x) => x.type === "presetReveal" && x.name === "From a friend") && await page.inputValue("#syn-preset") === "u:From a friend"
        && !(await sent()).some((x) => x.type === "params"), "Show in the presets folder shows the preset's file, and the menu stays on the preset");
  // Randomize builds named macros; Alt-click changes only the macros (and can be undone).
  await clearSent(); await page.click("#syn-random"); await page.waitForTimeout(80);
  let rm = (await sent()).filter((x) => x.type === "macroSet").pop();
  check(rm && rm.names.filter(Boolean).length >= 2 && JSON.parse(rm.map).filter((l) => l.length).length === rm.names.filter(Boolean).length && rm.values.every((v) => v >= 0 && v <= 0.4),
        "Randomize builds two to four named macros: " + (rm && rm.names.filter(Boolean).join(", ")));
  await clearSent(); await page.click("#syn-random", { modifiers: ["Alt"] }); await page.waitForTimeout(80);
  const am = await sent();
  check(am.some((x) => x.type === "macroSet") && !am.some((x) => x.type === "params") && await page.isVisible("#undo") && /New macros/.test(await status()), "Alt-click Randomize re-rolls only the macros, and offers Undo");
  await page.mouse.move(5, 890); await page.waitForTimeout(8300);

  console.log("Your activities: saved, renamed, deleted; Randomize picks one");
  if (await page.getAttribute("#activity-lock", "aria-pressed") === "true") await page.click("#activity-lock");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activities", list: ["Morning Hike", "Rainier"] }));
  await page.evaluate((t) => window.WaverunnerHost.receive({ type: "activity", id: "", label: "Rainier", km: 12.4, saved: "Rainier", track: t }), gpxTrack);
  await page.waitForTimeout(60);
  const yours = await page.$$eval("#activity optgroup:last-of-type option", (o) => o.map((x) => x.value + "=" + x.textContent));
  check(yours.join("|") === "act:Morning Hike=Morning Hike|act:Rainier=Rainier|load-gpx=Load a GPX file\u2026|manage-activity=Rename or delete \u201cRainier\u201d\u2026"
        && await page.inputValue("#activity") === "act:Rainier", "Your activities list the saved ones, Load a GPX, and renaming the one playing: " + yours.join(", "));
  await clearSent();
  await page.selectOption("#activity", "act:Morning Hike");
  check((await sent()).some((x) => x.type === "activityLoad" && x.name === "Morning Hike"), "choosing one of yours loads it");
  await page.selectOption("#activity", "manage-activity");
  check(await page.isVisible("#act-pop") && await page.inputValue("#act-name") === "Rainier" && await page.textContent("#act-go") === "Rename" && await page.isVisible("#act-del")
        && await page.inputValue("#activity") === "act:Rainier", "Rename or delete opens its panel, with its name, and the menu stays on it");
  await clearSent();
  await page.fill("#act-name", "Rainier Day"); await page.press("#act-name", "a"); await page.press("#act-name", "Backspace"); await page.press("#act-name", "Enter");
  let am2 = await sent();
  check(am2.some((x) => x.type === "activityRename" && x.name === "Rainier" && x.to === "Rainier Day") && !am2.some((x) => x.type === "noteOn") && !(await page.isVisible("#act-pop")),
        "Enter renames it (typing plays no notes) and closes the panel");
  await page.selectOption("#activity", "manage-activity"); await clearSent(); await page.click("#act-show");
  check((await sent()).some((x) => x.type === "activityReveal" && x.name === "Rainier"), "Show the file shows it in the Finder");
  await page.click("#act-del");
  check((await sent()).some((x) => x.type === "activityDelete" && x.name === "Rainier"), "Delete deletes it");
  // One a preset brought (not saved): it says so, and the panel saves it.
  await page.evaluate((t) => window.WaverunnerHost.receive({ type: "activity", id: "", label: "Their run", km: 5, saved: "", track: t }), gpxTrack);
  await page.waitForTimeout(40);
  const unsaved = await page.$$eval("#activity optgroup:last-of-type option", (o) => o.map((x) => x.textContent));
  check(unsaved.includes("Their run (not saved)") && unsaved.includes("Save this activity\u2026") && await page.inputValue("#activity") === "gpx", "one a preset brought shows as not saved, with Save this activity");
  await page.selectOption("#activity", "manage-activity");
  check(await page.textContent("#act-go") === "Save" && !(await page.isVisible("#act-del")) && await page.inputValue("#act-name") === "Their run", "its panel saves it, under its name");
  await clearSent(); await page.click("#act-go");
  check((await sent()).some((x) => x.type === "activitySave" && x.name === "Their run"), "Save sends it to your activities");
  await page.keyboard.press("Escape");
  // Randomize picks an activity too (built-in or yours), and Undo brings the old one back; locked, it doesn't.
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "eugene", label: "Eugene Marathon", km: 42.2 }));
  await clearSent(); await page.click("#syn-random"); await page.waitForTimeout(60);
  const pickedAct = (await sent()).find((x) => (x.type === "activity" && x.id !== "eugene") || x.type === "activityLoad");
  check(!!pickedAct, "Randomize picks another activity: " + JSON.stringify(pickedAct));
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "activity", id: "philly", label: "Philly Marathon", km: 42.3 }));
  await clearSent(); await page.click("#undo"); await page.waitForTimeout(40);
  check((await sent()).some((x) => x.type === "activity" && x.id === "eugene"), "and Undo goes back to the activity before");
  await page.click("#activity-lock");
  await clearSent(); await page.click("#syn-random"); await page.waitForTimeout(60);
  check(!(await sent()).some((x) => x.type === "activity" || x.type === "activityLoad"), "with the lock on, Randomize keeps the activity");
  check(/Randomize/.test(await page.getAttribute("#activity-lock", "title")), "and the lock says so: " + await page.getAttribute("#activity-lock", "title"));
  await page.click("#activity-lock");
  await page.mouse.move(5, 890); await page.waitForTimeout(8300);   // the Undo offer goes

  console.log("Warp, on every oscillator");
  const warpState = () => page.$$eval("#syn-oscs > .osc .knob.warp", (ks) => ks.map((k) => ({ face: k.querySelector(".warp-face").textContent, warp: k.dataset.warp, inert: k.classList.contains("inert"),
    param: k.querySelector(".k-dial").dataset.param, desc: k.querySelector(".k-dial").getAttribute("aria-description") || "", title: k.querySelector(".warp-sel").title })));
  let ws = await warpState();
  check(ws.length === 6 && ws.every((w) => w.warp === "off" && w.face === "Warp" && w.inert), "each oscillator has a Warp knob, off (and dimmed) at first");
  check(ws.map((w) => w.param).sort().join() === [1, 2, 3, 4, 5, 6].map((k) => `osc${k}WarpAmt`).join() && ws[0].desc.startsWith("Bends the wave"), "a macro can drive each one, and it has a tooltip");
  const opts = await page.$$eval("#syn-oscs > .osc:first-child .warp-sel option", (o) => o.map((x) => x.textContent));
  check(opts.length === 29 && opts.includes("FM from Heading") && opts.includes("Ring mod from Sub") && opts.includes("AM from Noise") && opts.includes("Quantize"), "its menu has the five kinds and FM, Ring mod and AM from each oscillator, the sub and the noise (" + opts.length + ")");
  const fmOrder = opts.filter((t) => t.startsWith("FM from ")).map((t) => t.slice(8)).join(",");
  check(fmOrder === "Wander,Heading,Hills,Latitude,Longitude,Elevation,Sub,Noise", "the sources are listed in the cards' order, then the sub and the noise: " + fmOrder);
  const scopeOf = () => page.$eval("#syn-oscs > .osc:first-child .scope", (c) => c.toDataURL());
  const plainScope = await scopeOf();
  await clearSent();
  await page.selectOption("#syn-oscs > .osc:first-child .warp-sel", "fm:1");
  await page.waitForTimeout(60);
  ws = await warpState();
  const wp = await lastParams();
  check(wp && wp.osc[0].warp === "fm" && wp.osc[0].warpSrc === 1 && ws[0].face === "FM" && !ws[0].inert && ws[0].title === "FM from Heading",
        "choosing FM from Heading sends it to the plugin, shows FM, and wakes the knob");
  await page.focus("#syn-oscs > .osc:first-child .knob.warp .k-dial");
  for (let i = 0; i < 50; i++) await page.keyboard.press("ArrowUp");
  await page.selectOption("#syn-oscs > .osc:first-child .warp-sel", "fm:7");
  await page.waitForTimeout(150);
  const noiseScope = await scopeOf(), np = await lastParams();
  check(np && np.osc[0].warpSrc === 7 && noiseScope !== plainScope && (await warpState())[0].title === "FM from Noise", "FM from Noise is sent as source 7 and shows in the wave picture");
  await page.selectOption("#syn-oscs > .osc:first-child .warp-sel", "sync");
  await page.waitForTimeout(150);
  check(await scopeOf() !== plainScope, "the oscillator's wave picture shows the warp");
  // An LFO playing this oscillator's wave plays it warped, and its picture shows that.
  const lfoShapeSel = ".syn-card.lfo >> nth=0 >> .card-head select >> nth=0", lfoLine = () => page.$eval(".syn-card.lfo svg .viz-line", (p) => p.getAttribute("d"));
  const shapeWas = await page.$eval(".syn-card.lfo .card-head select", (s) => s.value);
  await page.selectOption(lfoShapeSel, "w0"); await page.waitForTimeout(80);
  const warpedLine = await lfoLine();
  await page.focus("#syn-oscs > .osc:first-child .knob.warp .k-dial");   // (the menu took focus: back to the knob)
  for (let i = 0; i < 50; i++) await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(120);
  check(await page.$eval(".syn-card.lfo .card-head select", (s) => s.value) === "w0" && warpedLine !== await lfoLine(), "an LFO playing Wander's wave shows it warped, and plain once Warp is at 0");
  // The amount as it plays: a macro (or an LFO on the macro) moves the picture, not just the knob.
  // (No macros at first: an earlier one on Position would move the pictures, as it should.)
  await page.evaluate(() => {
    window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" });
    window.WaverunnerHost.receive({ type: "state", pos: 0.35, voices: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], macros: [0, 0, 0, 0], macrosNow: [0, 0, 0, 0] });
  });
  await page.waitForTimeout(150);
  const plainAgain = await scopeOf(), plainLine = await lfoLine();
  await page.evaluate(() => {
    window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[{ id: "osc1WarpAmt", amt: 0.9 }], [], [], []]) });
    window.WaverunnerHost.receive({ type: "state", pos: 0.35, voices: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], macros: [0, 0, 0, 0], macrosNow: [0.8, 0, 0, 0] });
  });
  await page.waitForTimeout(150);
  check(await page.evaluate(() => Math.abs(window.WaverunnerHost.modulated("osc1WarpAmt", 0) - 0.72) < 1e-9), "the Warp amount as played: the knob plus the macro's reach (0.8 x 90%)");
  check(await scopeOf() !== plainAgain && await lfoLine() !== plainLine, "an LFO on a macro that drives Warp shows in the wave picture and the LFO's picture, with the knob at 0");
  await page.evaluate(() => {
    window.WaverunnerHost.receive({ type: "state", pos: 0.35, voices: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], macros: [0, 0, 0, 0], macrosNow: [0, 0, 0, 0] });
    window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" });
  });
  await page.waitForTimeout(150);
  check(await scopeOf() === plainAgain, "and back when the macro returns");
  await page.selectOption(lfoShapeSel, shapeWas);
  await page.selectOption("#syn-oscs > .osc:first-child .warp-sel", "off");

  console.log("Macros on chips");
  await page.selectOption("#syn-fx .syn-card.fx >> nth=0 >> .fx-type", "comp"); await page.waitForTimeout(40);
  const chipSel = '#syn-fx .syn-card.fx[data-fx="comp"] .knob.chip';
  const baseText = await page.textContent(chipSel + " .k-out");
  await page.evaluate(() => {
    window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[{ id: "compRelease", amt: 0.5 }], [], [], []]) });
    window.WaverunnerHost.receive({ type: "state", pos: 0.35, voices: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], macros: [0.6, 0, 0, 0], macrosNow: [0.6, 0, 0, 0] });
  });
  await page.waitForTimeout(150);
  const chipNow = await page.$eval(chipSel, (k) => ({ text: k.querySelector(".k-out").textContent, played: k.classList.contains("played"), bar: !!k.querySelector(".k-chipbar b"),
    tag: k.querySelector(".k-by")?.textContent || "", color: getComputedStyle(k.querySelector(".k-out")).color, valuetext: k.querySelector(".k-dial").getAttribute("aria-valuetext") }));
  check(chipNow.played && chipNow.text !== baseText && chipNow.bar && chipNow.tag === "M1" && /playing at/.test(chipNow.valuetext),
        `a chip a macro drives shows its value as played (${baseText} to ${chipNow.text}, in cyan), the macro's reach as a bar with a dot, and its M1 tag`);
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "state", pos: 0.35, voices: 0, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], macros: [0, 0, 0, 0], macrosNow: [0, 0, 0, 0] }));
  await page.waitForTimeout(150);
  check(await page.textContent(chipSel + " .k-out") === baseText && !(await page.$eval(chipSel, (k) => k.classList.contains("played"))), "and its own value again when the macro is at 0");
  await page.click(".syn-card.macros .knob.macro >> nth=0 >> .m-assign");
  await page.waitForTimeout(60);
  const ringed = await page.$eval(chipSel, (k) => k.classList.contains("mappable") && getComputedStyle(k).boxShadow !== "none");
  check(ringed, "in assign mode a chip is ringed like a knob, as one a macro can drive");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" }));
  await page.waitForTimeout(40);

  console.log("Lighting: what's on looks on, what does nothing looks it");
  const litPatch = JSON.parse(JSON.stringify(host));
  litPatch.osc[5] = { ...litPatch.osc[5], on: true, warp: "fm", warpAmt: 0.5, uni: 3 };      // Latitude (its card moved before Longitude's)
  litPatch.osc[3] = { ...litPatch.osc[3], on: true, warp: "off", warpAmt: 0.5, uni: 1 };    // Longitude
  litPatch.osc[0] = { ...litPatch.osc[0], on: false, warp: "ring", warpAmt: 0.6 };         // Wander, switched off
  litPatch.osc[1] = { ...litPatch.osc[1], on: true, warp: "sync", warpAmt: 0 };             // Heading: Sync chosen, at 0
  litPatch.filter = { ...litPatch.filter, type: "off" };
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(litPatch));
  await page.waitForTimeout(120);
  const warpOf = (k) => page.$eval(`#syn-oscs .osc[data-osc="${k}"] .knob.warp`, (w) => ({ inert: w.classList.contains("inert"), live: w.dataset.live, color: getComputedStyle(w.querySelector(".warp-face")).color,
    c: getComputedStyle(w.closest(".osc")).getPropertyValue("--c"), soft: getComputedStyle(document.body).getPropertyValue("--ink-soft"), faint: getComputedStyle(document.body).getPropertyValue("--ink-faint") }));
  const lat = await warpOf(5), lon = await warpOf(3), wan = await warpOf(0), hd = await warpOf(1);
  check(!lat.inert && lat.live === "1" && lat.color !== hd.color, "Latitude's Warp (FM at 50%, its card moved) is lit: its own oscillator's, not the card beside it");
  check(lon.inert && lon.live === "0", "Longitude's Warp (off) dims its amount, and its name is plain");
  check(!hd.inert && hd.live === "0", "Heading's Warp (Sync chosen, at 0%) keeps its amount ready to turn, but its name isn't lit: it does nothing yet");
  check(wan.live === "0" && wan.color !== lat.color && wan.color !== hd.color, "Wander switched off: its Warp's name goes faint with the rest of the card (" + wan.color + ")");
  const uniDim = (k) => page.$$eval(`#syn-oscs .osc[data-osc="${k}"] .knob`, (ks) => ks.filter((x) => /^(Detune|Width)$/.test(x.querySelector(".k-label")?.textContent)).map((x) => x.classList.contains("inert")).join());
  check(await uniDim(3) === "true,true" && await uniDim(5) === "false,false", "Detune and Width dim with one unison voice (they do nothing), and light with three");
  check(await page.$eval("#synth .syn-card.filter", (c) => c.classList.contains("inert")), "a filter set to Off dims its knobs");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  await page.waitForTimeout(80);
  check(!(await page.$eval("#synth .syn-card.filter", (c) => c.classList.contains("inert"))), "and lights them again with a filter type chosen");

  console.log("An LFO as long as the activity");
  const lfo1 = ".syn-card.lfo >> nth=0";
  const syncWas = await page.getAttribute(lfo1 + " >> button:text-is('Sync')", "aria-pressed");
  if (syncWas !== "true") await page.click(lfo1 + " >> button:text-is('Sync')");
  const rateDial = lfo1 + " >> .knob:has(.k-label:text-is('Rate')) >> .k-dial";
  await page.focus(rateDial);
  for (let i = 0; i < 20; i++) await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(60);
  check((await lastParams()).lfo[0].div === "Activity" && await page.textContent(lfo1 + " >> .knob:has(.k-label:text-is('Rate')) >> .k-out") === "Activity",
        "a synced LFO's slowest rate is Activity (one cycle over the activity's moving time)");
  await page.keyboard.press("ArrowUp"); await page.waitForTimeout(40);
  check((await lastParams()).lfo[0].div === "4 bars", "then the note values, from 4 bars");
  await page.click(lfo1 + " >> button:text-is('Sync')");
  if (syncWas === "true") await page.click(lfo1 + " >> button:text-is('Sync')");

  console.log("Typed values: double-click a knob's value");
  const typeInto = async (sel, text, key = "Enter") => {
    await page.dblclick(sel + " .k-out");
    await page.fill(sel + " .k-edit", text);
    await page.press(sel + " .k-edit", key);
  };
  const cut = ".fbody .knob:has(.k-label:text-is('Cutoff'))";
  await clearSent();
  await typeInto(cut, "800");
  check((await lastParams()).filter.cutoff === 800 && await page.textContent(cut + " .k-out") === "800 Hz", "Cutoff: 800 means 800 Hz");
  await typeInto(cut, "2.5k");
  check((await lastParams()).filter.cutoff === 2500, "2.5k means 2.5 kHz");
  await typeInto(cut, "3");
  check((await lastParams()).filter.cutoff === 3000, "a plain 3 is out of range in Hz, so it's 3 kHz");
  await typeInto(cut, "1,5 kHz");
  check((await lastParams()).filter.cutoff === 1500, "a decimal comma works (1,5 kHz)");
  await typeInto(cut, "90000");
  check((await lastParams()).filter.cutoff === 20000 && /Cutoff goes up to 20 kHz/.test(await page.textContent("#status-text")), "too high: set to the top, and the status line says the range");
  await clearSent();
  await typeInto(cut, "loud");
  check(await page.isVisible(cut + " .k-edit") && await page.getAttribute(cut + " .k-edit", "aria-invalid") === "true" && /isn.t a value for Cutoff/.test(await page.textContent("#status-text")), "nonsense: the field stays open, marked, with a hint");
  await page.press(cut + " .k-edit", "Escape");
  check(!(await page.$(cut + " .k-edit")) && !(await sent()).some((x) => x.type === "params"), "Escape closes it and changes nothing");
  check(await page.evaluate(() => document.activeElement.closest(".knob")?.querySelector(".k-label")?.textContent) === "Cutoff", "and focus goes back to the knob");
  // Keyboard: Enter on a knob opens it, and typing doesn't play the piano.
  await clearSent();
  await page.focus(cut + " .k-dial"); await page.keyboard.press("Enter");
  check(await page.isVisible(cut + " .k-edit"), "Enter on a focused knob opens its field");
  await page.keyboard.type("asdf"); await page.keyboard.press("Escape");
  check(!(await sent()).some((x) => x.type === "noteOn"), "typing in the field doesn't play notes");
  // Other units.
  const atk = await page.evaluateHandle(() => [...document.querySelectorAll(".k-dial")].find((x) => /attack/i.test(x.getAttribute("aria-label") || "") || x.closest(".knob").querySelector(".k-label").textContent === "Attack").closest(".knob"));
  await page.evaluate((k) => k.setAttribute("data-t", "atk"), atk);
  await typeInto("[data-t=atk]", "250");
  check(Math.abs((await lastParams()).env1.a - 0.25) < 1e-9, "Attack showing ms: 250 means 250 ms");
  await typeInto("[data-t=atk]", "1.5 s");
  check(Math.abs((await lastParams()).env1.a - 1.5) < 1e-9, "1.5 s works too");
  const pan = "#syn-oscs > .osc:first-child .knob:has(.k-label:text-is('Pan'))";
  await typeInto(pan, "L30");
  check(Math.abs((await lastParams()).osc[0].pan + 0.3) < 1e-9 && await page.textContent(pan + " .k-out") === "L30", "Pan: L30");
  await typeInto(pan, "c");
  check((await lastParams()).osc[0].pan === 0, "Pan: C centers it");
  const semi = "#syn-oscs > .osc:first-child .knob:has(.k-label:text-is('Semi'))";
  await typeInto(semi, "+7.4");
  check((await lastParams()).osc[0].semi === 7, "Semi rounds to whole steps (+7.4 is +7)");
  await typeInto(pan, "R20", "Tab");
  check(Math.abs((await lastParams()).osc[0].pan - 0.2) < 1e-9, "Tab (leaving the field) sets it too");
  await typeInto(".macros .knob:nth-child(1)", "40%");
  const mac = (await sent()).filter((x) => x.type === "macro").pop();
  check(mac && mac.i === 0 && Math.abs(mac.value - 0.4) < 1e-9, "a macro's value can be typed too");
  await page.click(".macros .knob:nth-child(1) .m-assign");
  await page.dblclick(cut + " .k-out");
  check(!(await page.$(cut + " .k-edit")), "not while assigning a macro (the values show its amounts then)");
  await page.keyboard.press("Escape");

  console.log("Idle modules look idle");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host,
    lfo: host.lfo.map((l, i) => (i === 0 ? { ...l, dest: "cutoff", amt: 0 } : i === 1 ? { ...l, dest: "cutoff", amt: 0.3 } : l)),
    env3: { ...host.env3, dest: "none", amt: 0 }, sub: { ...host.sub, level: 0 }, noise: { ...host.noise, level: 0.2 } }));
  await page.waitForTimeout(120);
  const idleState = await page.evaluate(() => {
    const lfos = [...document.querySelectorAll("#synth .syn-card.lfo")], env = [...document.querySelectorAll("#synth .syn-card.env")].find((c) => c.querySelector("h3").textContent.trim() === "Mod envelope 2");
    const knob = (label) => [...document.querySelectorAll("#synth .syn-card.subnoise .knob")].find((k) => k.querySelector(".k-label").textContent.trim() === label);
    const amt = lfos[0].querySelector(".knob.lead .k-label")?.textContent.trim();
    return { l1: lfos[0].classList.contains("inert"), l2: lfos[1].classList.contains("inert"), env: env.classList.contains("inert"), amt,
      amtBright: getComputedStyle(lfos[0].querySelector(".knob.lead .k-dial")).opacity, rateDim: getComputedStyle(lfos[0].querySelector(".knob:not(.lead) .k-dial")).opacity,
      subOct: knob("Sub oct").classList.contains("inert"), color: knob("Color").classList.contains("inert") };
  });
  check(idleState.l1 && !idleState.l2, "an LFO at 0% dims; one with an amount doesn't");
  check(idleState.amt === "Amount" && idleState.amtBright === "1" && idleState.rateDim < 0.5, "the idle LFO's Amount knob stays bright, its Rate dims");
  check(idleState.env, "Mod envelope 2 with no target dims");
  check(idleState.subOct && !idleState.color, "Sub oct dims while Sub is at 0; Color doesn't while Noise plays");
  // A macro can bring a modulator in: LFO 1 and Mod envelope 1 at 0%, Macro 1 raising their amounts.
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify({ ...host,
    lfo: host.lfo.map((l, i) => (i === 0 ? { ...l, dest: "cutoff", amt: 0 } : l)), env2: { ...host.env2, dest: "cutoff", amt: 0, a: 0.01 } }));
  await page.waitForTimeout(60);
  const modState = () => page.evaluate(() => {
    const lfo = document.querySelector("#synth .syn-card.lfo"), env = [...document.querySelectorAll("#synth .syn-card.env")].find((c) => c.querySelector("h3").textContent.trim() === "Mod envelope 1");
    return { lfo: lfo.classList.contains("inert"), lfoPic: lfo.querySelector(".lfog").classList.contains("idle"), env: env.classList.contains("inert"), envPath: env.querySelector(".envg .viz-line").getAttribute("d") };
  });
  const modBefore = await modState();
  await page.evaluate(() => {
    window.WaverunnerHost.receive({ type: "macroMap", map: JSON.stringify([[{ id: "lfo1Amt", amt: 0.5 }, { id: "env2Amt", amt: 0.5 }, { id: "env2A", amt: 0.5 }], [], [], []]) });
    window.WaverunnerHost.receive({ type: "state", pos: 0.4, voices: 0, cut: 900, res: 0.3, lfos: [null, null, null, null], env1: [0, 0], env2: [0, 0], notes: [], macros: [0.6, 0, 0, 0], macrosNow: [0.6, 0, 0, 0] });
  });
  await page.waitForTimeout(120);
  const modAfter = await modState();
  check(modBefore.lfo && modBefore.lfoPic && modBefore.env, "at 0% with no macro, LFO 1 and Mod envelope 1 dim");
  check(!modAfter.lfo && !modAfter.lfoPic && !modAfter.env, "with a macro raising their amounts, they light up (LFO " + modAfter.lfo + ", picture " + modAfter.lfoPic + ", envelope " + modAfter.env + ")");
  check(modAfter.envPath !== modBefore.envPath, "and the envelope's picture follows the macro on its attack");
  await page.evaluate(() => window.WaverunnerHost.receive({ type: "macroMap", map: "[[],[],[],[]]" }));

  console.log("The preset arrows, and menus giving the keyboard back");
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  const presetVal = () => page.inputValue("#syn-preset");
  const stepOpts = await page.$$eval("#syn-preset option", (os) => os.filter((o) => !o.disabled && !o.hidden && /^[bu]:/.test(o.value)).map((o) => o.value));
  await page.evaluate(() => { document.getElementById("syn-preset").value = ""; });
  await page.click("#preset-next");
  check(await presetVal() === stepOpts[0] && await page.isVisible("#undo"), "› loads the first preset, and offers Undo (" + await presetVal() + ")");
  await page.click("#preset-next");
  check(await presetVal() === stepOpts[1], "› again loads the next one");
  await page.click("#preset-prev"); await page.click("#preset-prev");
  check(await presetVal() === stepOpts[stepOpts.length - 1], "‹ from the first wraps round to the last");
  check(await page.getAttribute("#preset-prev", "aria-label") === "Previous preset" && await page.getAttribute("#preset-next", "aria-label") === "Next preset", "the arrows are named for screen readers");
  // Chosen with the pointer: the menu lets go of the keyboard. With the keyboard: it keeps it.
  await page.focus("#syn-preset");
  await page.dispatchEvent("#syn-preset", "pointerdown");
  await page.selectOption("#syn-preset", stepOpts[2]);
  await page.waitForTimeout(50);
  check(await page.evaluate(() => document.activeElement !== document.getElementById("syn-preset")), "a preset chosen with the pointer gives the keyboard back (the next key plays a note)");
  await page.focus("#syn-preset");
  await page.keyboard.press("ArrowDown");
  await page.waitForTimeout(50);
  check(await page.evaluate(() => document.activeElement === document.getElementById("syn-preset")), "a preset chosen with the keyboard keeps it, for the next arrow");
  // The activity has the same arrows: the next activity, sent to the plugin as a choice from the menu.
  const actOpts = await page.$$eval("#activity option", (os) => os.filter((o) => !o.disabled && !o.hidden && /^(id|act):/.test(o.value)).map((o) => o.value));
  const actShown = await page.inputValue("#activity");
  await clearSent();
  await page.click("#act-picker-next");
  const wantAct = actOpts[(actOpts.indexOf(actShown) + 1) % actOpts.length];
  check((await sent()).some((x) => x.type === "activity" && "id:" + x.id === wantAct), "› beside the activity asks for the next one (" + wantAct + ")");
  check(await page.getAttribute("#act-picker-prev", "aria-label") === "Previous activity", "its arrows are named for screen readers too");
  check(await page.$eval("#preset > select", (s) => getComputedStyle(s).backgroundImage) === "none" && await page.$eval("#act-picker > select", (s) => getComputedStyle(s).backgroundImage) === "none",
        "the preset and activity menus have no down arrow (the name opens the list)");
  // The preset menu comes back as it was: the plugin sends it when the window opens, and is told
  // whenever it changes (but not before that has arrived, so a fresh window can't wipe it).
  await clearSent();
  await page.evaluate((v) => window.WaverunnerHost.receive({ type: "presetShown", value: v }), stepOpts[3]);
  check(await presetVal() === stepOpts[3], "the preset the project saved shows in the menu again (" + stepOpts[3] + ")");
  await page.waitForTimeout(400);
  check(!(await sent()).some((x) => x.type === "presetShown"), "and isn't sent straight back");
  await page.click("#preset-next");
  await page.waitForTimeout(400);
  check((await sent()).some((x) => x.type === "presetShown" && x.value === stepOpts[4]), "a new choice is sent to the plugin, to keep with the project");
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.click("#undo").catch(() => {});
  await page.evaluate((json) => window.WaverunnerHost.receive({ type: "patch", json }), JSON.stringify(host));
  check((await page.$eval(".output .meter", (m) => [...m.querySelectorAll(".mt")].map((t) => t.textContent).join(" "))) === "0 \u221212 \u221224 \u221248", "the meter's scale reads in negative dB");

  console.log("Tooltips on every knob, and on the menus and switches that need one");
  const tipped = await page.evaluate(() => {
    const knobs = [...document.querySelectorAll("#synth .knob, #master-slot .knob")];
    return { knobs: knobs.length, missing: knobs.filter((k) => !k.querySelector(".k-dial").dataset.tip || !k.querySelector(".k-dial").getAttribute("aria-description")).map((k) => k.querySelector(".k-label")?.textContent) };
  });
  check(tipped.knobs > 90 && tipped.missing.length === 0, `all ${tipped.knobs} knobs have a tooltip and an accessible description` + (tipped.missing.length ? ": missing " + tipped.missing.join(", ") : ""));
  const tipNow = () => page.evaluate(() => { const t = document.getElementById("tip"); return t && !t.hidden ? { name: t.querySelector(".tip-name").textContent, text: t.querySelector(".tip-text").textContent, box: (() => { const r = t.getBoundingClientRect(), m = document.querySelector("main").getBoundingClientRect(); return [r.left - m.left, m.right - r.right, r.top - m.top]; })() } : null; });
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await page.mouse.move(5, 890); await page.waitForTimeout(450);
  const tipCut = page.locator(cut + " .k-dial");
  await tipCut.hover();
  check(!(await tipNow()), "not straight away on hover");
  await page.waitForTimeout(650);
  let t = await tipNow();
  check(t && t.name === "Cutoff" && /filter starts to act/.test(t.text) && t.box.every((v) => v >= 0), "after a moment: Cutoff's name and what it does, inside the window");
  await page.locator(".fbody .knob:has(.k-label:text-is('Res')) .k-label").hover();
  t = await tipNow();
  check(t && t.name === "Res", "moving on to the next knob's name shows its tooltip at once");
  await page.mouse.down(); await page.mouse.up();
  check(!(await tipNow()), "a click hides it");
  const env2A = page.locator(".syn-card.env .knob .k-dial[aria-label='Mod envelope 2: attack']");
  await env2A.hover(); await page.waitForTimeout(650);
  t = await tipNow();
  check(t && t.name === "Attack" && /envelope takes to rise/.test(t.text), "the short envelope labels give the full name (" + (t && t.name) + ")");
  await page.mouse.move(5, 890);
  // Keyboard: focus shows it straight away, Escape hides it.
  await page.focus(cut + " .k-dial"); await page.keyboard.press("Tab");
  t = await tipNow();
  check(t && t.name === "Res", "tabbing to a knob shows its tooltip");
  await page.keyboard.press("Escape");
  check(!(await tipNow()), "Escape hides it");
  // Menus and switches.
  await page.selectOption(".syn-card.filter .card-head select", "comb");
  await page.waitForTimeout(100);
  check(/Comb: a short echo/.test(await page.getAttribute(".syn-card.filter .card-head select", "aria-description") || ""), "the filter menu describes the type it's set to");
  await page.selectOption(".syn-card.filter .card-head select", "lp24");
  const lfoTips = await page.$$eval(".syn-card.lfo:first-of-type [data-tip]", (els) => els.map((e) => e.dataset.tip).filter((v, i, a) => a.indexOf(v) === i).sort().join(","));
  check(/l\.Amount/.test(lfoTips) && /l\.shape/.test(lfoTips) && /l\.target/.test(lfoTips) && /l\.Sync/.test(lfoTips) && /l\.Trig/.test(lfoTips), "an LFO's knobs, menus and Sync/Trig all have one: " + lfoTips);
  await page.locator("#syn-oscs .osc:first-child .pow").hover(); await page.waitForTimeout(650);
  t = await tipNow();
  check(t && t.name === "Wander" && /\. Click the name to switch it on or off\.$/.test(t.text), "an oscillator's name says what it's made of: " + (t && t.text));
  await page.mouse.move(5, 890);
  // Not while assigning a macro, and still there after the synth rebuilds its controls.
  await page.click(".macros .knob:nth-child(1) .m-assign");
  await tipCut.hover(); await page.waitForTimeout(650);
  check(!(await tipNow()), "none while assigning a macro");
  await page.keyboard.press("Escape");
  await page.mouse.move(5, 890);
  await page.selectOption("#syn-preset", { index: 3 });
  await page.waitForTimeout(150);
  check(await page.$$eval("#synth .knob .k-dial", (d) => d.every((x) => x.dataset.tip)), "after a preset rebuilds the controls, every knob has its tooltip again");

  for (const [w, h] of [[900, 640], [1600, 1000]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(200);
    const fitV = await page.evaluate(() => [document.querySelector("main").getBoundingClientRect().bottom, innerHeight, document.documentElement.scrollWidth, innerWidth]);
    check(fitV[0] <= fitV[1] + 1 && fitV[2] <= fitV[3] + 1, `fits a ${w}x${h} window too (bottom ${fitV[0].toFixed(1)} of ${fitV[1]}, width ${fitV[2]} of ${fitV[3]})`);
    // Scaled, the mouse still lands where it should: a key plays its own note, harder lower down...
    await clearSent();
    const k = await page.locator('.key[data-note="72"]').boundingBox();
    await page.mouse.move(k.x + k.width / 2, k.y + k.height * 0.92); await page.mouse.down(); await page.mouse.up();
    const hit = (await sent()).find((x) => x.type === "noteOn");
    check(hit && hit.note === 72 && hit.vel > 0.75, `${w}x${h}: clicking C5 low on the key plays C5 hard (got ${hit && hit.note} at ${hit && hit.vel})`);
    // ...and dragging the filter graph to the right raises the cutoff.
    await clearSent();
    const g = await page.locator(".fgraph").boundingBox();
    await page.mouse.move(g.x + g.width * 0.3, g.y + g.height * 0.5); await page.mouse.down();
    await page.mouse.move(g.x + g.width * 0.8, g.y + g.height * 0.5, { steps: 4 }); await page.mouse.up();
    const cuts = (await sent()).filter((x) => x.type === "params").map((x) => JSON.parse(x.json).filter.cutoff);
    check(cuts.length > 1 && cuts[cuts.length - 1] > cuts[0] * 4, `${w}x${h}: dragging the filter graph right raises the cutoff (${cuts[0]} to ${cuts[cuts.length - 1]})`);
  }
  await page.setViewportSize({ width: 1400, height: 900 });
  // The window size menu: 75%, 100%, 125%, showing the size the window is; a size in between shows
  // as its own percentage; choosing a step asks the plugin to resize the window.
  await page.waitForTimeout(150);
  const sizeOpts = await page.$$eval("#ui-size option:not([hidden])", (o) => o.map((x) => x.textContent));
  check(sizeOpts.join(",") === "75%,100%,125%" && await page.$eval("#ui-size", (s) => s.selectedOptions[0].textContent) === "100%"
        && await page.$eval("#ui-size", (s) => !!s.closest(".syn-title-row")), "the title row ends with a size menu, at 100%: " + sizeOpts.join(","));
  await clearSent();
  await page.selectOption("#ui-size", "0.75");
  const asked = (await sent()).find((x) => x.type === "uiSize");
  check(asked && asked.scale === 0.75, "choosing 75% asks the plugin for that size");
  await page.setViewportSize({ width: 1234, height: 794 }); await page.waitForTimeout(200);
  check(await page.$eval("#ui-size", (s) => s.selectedOptions[0].textContent) === "88%", "a size in between shows its percentage: " + await page.$eval("#ui-size", (s) => s.selectedOptions[0].textContent));
  await page.setViewportSize({ width: 1400, height: 900 }); await page.waitForTimeout(200);
  // The filter graph's frequency labels are at least 10 px tall at 100%.
  const fgLab = await page.$$eval(".fbody .fg-axis span", (t) => t.map((x) => [x.textContent, parseFloat(getComputedStyle(x).fontSize)]));
  check(fgLab.map((x) => x[0]).join() === "100,1k,10k" && fgLab.every((x) => x[1] >= 10), "the filter graph's frequencies are labelled at 10 px or more: " + fgLab.map((x) => x.join(" ")).join(", "));
  const lastLab = await page.$eval(".fbody .fg-axis span:last-child", (t) => { const r = t.getBoundingClientRect(), g = document.querySelector(".fgraph").getBoundingClientRect(); return r.right <= g.right + 0.5 && r.top >= g.top - 0.5 && r.bottom <= g.bottom; });
  check(lastLab, "inside the graph, along its top (10k ends inside)");
  // The filter is laid out like the envelopes: the graph over a row of knobs, Cutoff large first.
  const fl = await page.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(), g = r(".fgraph"), ks = [...document.querySelectorAll(".fbody .knob")].map((k) => k.getBoundingClientRect());
    const cut = document.querySelector(".fbody .knob.primary .k-dial").getBoundingClientRect(), res = document.querySelectorAll(".fbody .knob .k-dial")[1].getBoundingClientRect();
    // The filter and the envelopes line up: graphs level and as tall, dials and values on one line.
    const cards = [...document.querySelectorAll("#syn-mods > .syn-card.filter, #syn-mods > .syn-card.env")];
    const spread = (f) => { const v = cards.flatMap(f); return Math.max(...v) - Math.min(...v); };
    return { over: ks.every((k) => k.top >= g.bottom - 1), five: ks.length === 5, big: cut.width > res.width,
      graphs: spread((c) => { const b = c.querySelector(".fgraph, .envg").getBoundingClientRect(); return [b.top, b.height * 1000]; }) < 1 || spread((c) => [c.querySelector(".fgraph, .envg").getBoundingClientRect().top]) < 1 && spread((c) => [c.querySelector(".fgraph, .envg").getBoundingClientRect().height]) < 1,
      dials: spread((c) => [...c.querySelectorAll(".k-dial")].map((d) => d.getBoundingClientRect().bottom)) < 1,
      values: spread((c) => [...c.querySelectorAll(".knobs .k-out")].map((d) => d.getBoundingClientRect().bottom)) < 1,
      width: Math.abs(r("#syn-mods > .syn-card.filter").left - r("#syn-oscs > .osc").left) < 1 && Math.abs(r("#syn-mods > .syn-card.filter").right - r("#syn-oscs > .osc").right) < 1,
      noGap: [...document.querySelectorAll(".fbody .k-out")].every((o) => document.querySelector(".syn-card.filter").getBoundingClientRect().bottom - o.getBoundingClientRect().bottom < 12) }; });
  check(Object.values(fl).every(Boolean), "the filter: graph over one row of five knobs (Cutoff a little larger), as wide as an oscillator, and level with the envelopes (graphs, dials, values), with no empty band: " + JSON.stringify(fl));

  if (process.argv[2]) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: process.argv[2], fullPage: true });
  }
  check(errors.length === 0, "no errors in the page: " + errors.join("; "));
  console.log(failures ? `${failures} of ${checks} checks failed` : `All ${checks} checks passed`);
  await browser.close();
  server.close();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
