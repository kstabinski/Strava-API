// The factory kits through the WebAssembly engine, as the website plays them: every drawer's
// settings exist, every hit is finite, sits at a sensible level and ends.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const { SpiceEngine, expandDrawer } = require(path.join(root, 'ui/engine.js'));
const kits = require(path.join(root, 'ui/kits.js'));

const wasmPath = path.join(root, 'ui/spice-engine.wasm');
if (!fs.existsSync(wasmPath)) {
  console.error('ui/spice-engine.wasm is missing: run tools/build_wasm.sh');
  process.exit(1);
}

let failures = 0;
const fail = m => { failures++; console.log('FAIL ' + m); };

(async () => {
  const mod = await SpiceEngine.compile(fs.readFileSync(wasmPath));
  for (const sr of [44100, 48000, 96000]) {
    const e = await SpiceEngine.create(mod, sr);
    const t = e.table;
    for (const kit of kits) {
      kit.drawers.forEach((preset, d) => {
        for (const id of Object.keys(preset.set || {})) if (!t.byId[id]) fail(`${kit.name} / ${preset.name}: no setting ${id}`);
        for (const fx of preset.fx || []) {
          const k = t.fx.find(x => x.name === fx.kind);
          if (!k) { fail(`${preset.name}: no effect ${fx.kind}`); continue; }
          for (const name of Object.keys(fx)) if (name !== 'kind' && !k.knobs.some(n => n.name === name)) fail(`${preset.name}: ${fx.kind} has no ${name}`);
        }
        e.load(d, expandDrawer(t, preset));
        for (const vel of [0.2, 1]) {
          const r = e.render(d, vel, 2, 8);
          let pk = 0, finite = true;
          for (let i = 0; i < r.L.length; i++) { if (!isFinite(r.L[i]) || !isFinite(r.R[i])) finite = false; pk = Math.max(pk, Math.abs(r.L[i]), Math.abs(r.R[i])); }
          if (!finite) fail(`${preset.name} at ${sr}: not finite`);
          if (vel === 1 && (pk < 0.25 || pk > 1.0)) fail(`${preset.name} at ${sr}: peak ${pk.toFixed(3)} (expected 0.25 to 1)`);
          if (r.L.length >= 8 * sr - 1) fail(`${preset.name} at ${sr}: never ends`);
        }
      });
    }
  }
  if (failures) { console.log(`${failures} failures`); process.exit(1); }
  console.log('all factory kits play');
})();
