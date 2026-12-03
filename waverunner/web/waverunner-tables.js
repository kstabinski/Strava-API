/* Waverunner synth: builds the six oscillators' wavetables in a background thread.

   Ingredient oscillators (Wander, Heading, Hills): 256 frames. Frame f is the stretch of road
   that starts f/255 of the way along the route (minus the grain), and is `grain` of the route
   long. Each frame is that stretch's ingredient, centered on 0 and squeezed into 2048 samples.
   Frames are scaled so the biggest frame in the run peaks at 1 (so a straight, flat stretch is
   quiet), and each frame also gets a gain that would bring it to full level ("Normalize").

   Route oscillators (Longitude, Elevation, Latitude): one frame each, the whole run squeezed
   into one cycle, as in the original recipe. Global position sets where in the cycle they read.

   Every frame is stored at 9 band-limited sizes (2048 down to 8 samples, 1023 down to 3
   harmonics) so high notes don't alias: the synth picks the biggest one that fits under Nyquist. */
// The website stamps its files with the release (?v=…, see tools/publish_site.js), so a new release
// never mixes with old files a browser kept; this worker gets the stamp in its own address.
const V = (self.location && self.location.search) || "";
importScripts("waverunner-core.js" + V);
const W = self.WaverunnerCore;

const FRAMES = 256, SIZE = 2048, LEVELS = 9, PREVIEW = 128, MAX_NORM_GAIN = 20;
let cache = { id: null, r: null, axes: null };

// ---- FFT (in-place, radix 2) -------------------------------------------------
const twiddles = {};
function fft(re, im, inverse) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
  }
  let tw = twiddles[n];
  if (!tw) {
    tw = twiddles[n] = { c: new Float64Array(n / 2), s: new Float64Array(n / 2) };
    for (let k = 0; k < n / 2; k++) { tw.c[k] = Math.cos(2 * Math.PI * k / n); tw.s[k] = Math.sin(2 * Math.PI * k / n); }
  }
  const sign = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const c = tw.c[k * step], s = sign * tw.s[k * step];
        const a = i + k, b = a + half;
        const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
        re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
      }
    }
  }
}

// Band-limited copies of one 2048-sample frame: level l has 2048 >> l samples and keeps
// harmonics below its own Nyquist. Writes frame f of each level's flat array.
const specRe = new Float64Array(SIZE), specIm = new Float64Array(SIZE);
function mipFrame(frame, f, levels) {
  levels[0].set(frame, f * SIZE);
  specRe.set(frame); specIm.fill(0);
  fft(specRe, specIm, false);
  for (let l = 1; l < LEVELS; l++) {
    const n = SIZE >> l, H = n / 2 - 1, scale = n / SIZE;
    const re = new Float64Array(n), im = new Float64Array(n);
    re[0] = specRe[0] * scale;
    for (let k = 1; k <= H; k++) {
      re[k] = specRe[k] * scale; im[k] = specIm[k] * scale;
      re[n - k] = re[k]; im[n - k] = -im[k];
    }
    fft(re, im, true);
    const out = levels[l], o = f * n;
    for (let i = 0; i < n; i++) out[o + i] = re[i] / n;
  }
}

function newLevels(frames) {
  return Array.from({ length: LEVELS }, (_, l) => new Float32Array(frames * (SIZE >> l)));
}

// Resample a stretch to 2048 samples and center it on 0 (no normalizing yet).
const grid = new Float64Array(SIZE);
function shape(v, out) {
  const n = v.length;
  for (let i = 0; i < SIZE; i++) {
    const x = i * (n - 1) / (SIZE - 1), j = Math.min(Math.floor(x), n - 2), t = x - j;
    grid[i] = v[j] + t * (v[j + 1] - v[j]);
  }
  let mean = 0;
  for (let i = 0; i < SIZE; i++) mean += grid[i];
  mean /= SIZE;
  let peak = 0;
  for (let i = 0; i < SIZE; i++) { const s = grid[i] - mean; out[i] = s; const a = Math.abs(s); if (a > peak) peak = a; }
  return peak;
}

function ingredientTables(r, grain) {
  const n = r.n;
  const w = Math.min(Math.max(grain, 8 / n), 1);
  const raw = [0, 1, 2].map(() => new Float32Array(FRAMES * SIZE));
  const peaks = [0, 1, 2].map(() => new Float64Array(FRAMES));
  const tmp = new Float64Array(SIZE);
  for (let f = 0; f < FRAMES; f++) {
    const s = (f / (FRAMES - 1)) * (1 - w);
    let a = Math.floor(s * n), b = Math.min(Math.floor((s + w) * n), n);
    if (b - a < 4) { b = Math.min(n, a + 4); a = b - 4; }
    const parts = [W.sideOf(r.X, r.Y, a, b), W.detrend(r.heading.subarray(a, b)), W.detrend(r.A.subarray(a, b))];
    for (let k = 0; k < 3; k++) {
      peaks[k][f] = shape(parts[k], tmp);
      raw[k].set(tmp, f * SIZE);
    }
  }
  return raw.map((frames, k) => {
    // Keep each frame the same way up as the one before, so moving the position doesn't flip the wave.
    for (let f = 1; f < FRAMES; f++) {
      let dot = 0;
      const o = f * SIZE, p = o - SIZE;
      for (let i = 0; i < SIZE; i++) dot += frames[o + i] * frames[p + i];
      if (dot < 0) for (let i = 0; i < SIZE; i++) frames[o + i] = -frames[o + i];
    }
    const big = Math.max(...peaks[k]) || 1;
    for (let i = 0; i < frames.length; i++) frames[i] /= big;
    const gain = new Float32Array(FRAMES);
    for (let f = 0; f < FRAMES; f++) gain[f] = Math.min(MAX_NORM_GAIN, big / Math.max(peaks[k][f], 1e-9));
    return { frames, gain };
  });
}

function routeTables(track) {
  return [track.lng, track.alt, track.lat].map((v) => Float32Array.from(W.wavTransform(v)));
}

function previewOf(levels, frames) {
  const l = Math.log2(SIZE / PREVIEW), src = levels[l], out = new Float32Array(frames * PREVIEW);
  out.set(src.subarray(0, frames * PREVIEW));
  return out;
}

// The plugin's own TableBuilder, compiled to WebAssembly (waverunner-engine.wasm), builds the
// tables when it loads; the JavaScript below is the fallback (and gives a track's error message).
let wasm = null, wasmLoading = null, runNo = 0, runOf = null;
function loadWasm() {
  if (!wasmLoading) wasmLoading = fetch("waverunner-engine.wasm" + V).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(r.status))))
    .then((bytes) => { importScripts("waverunner-engine.js" + V); wasm = self.WaverunnerEngine.create(bytes); })
    .catch(() => { wasm = null; });
  return wasmLoading;
}
function wasmTables(id, track, grain) {
  if (!wasm) return null;
  if (runOf !== id) { runOf = id; runNo++; }
  try { return wasm.build(runNo, track, grain).oscs; } catch (e) {
    wasm = null; wasmLoading = null; runOf = null;   // it stopped (a track it can't use): start a fresh one next time
    return null;
  }
}

onmessage = async ({ data }) => {
  const { reqId, id, track, grain } = data;
  await loadWasm();
  try {
    const fromWasm = wasmTables(id, track, grain);
    if (fromWasm) {
      const transfer = [], previews = fromWasm.map((o) => ({ wave: previewOf(o.levels, o.frames), gain: Float32Array.from(o.gain), frames: o.frames }));
      fromWasm.forEach((o) => transfer.push(...o.levels.map((a) => a.buffer), o.gain.buffer));
      postMessage({ reqId, type: "tables", id, grain, oscs: fromWasm, previews, engine: "wasm" }, transfer);
      return;
    }
    if (cache.id !== id) {
      cache = { id, r: W.resample(track.lat, track.lng, track.alt), axes: routeTables(track), ing: null, grain: null };
    }
    if (cache.grain !== grain) { cache.ing = ingredientTables(cache.r, grain); cache.grain = grain; }
    const transfer = [], oscs = [], previews = [];
    for (let k = 0; k < 6; k++) {
      const frames = k < 3 ? FRAMES : 1;
      const levels = newLevels(frames);
      const tmp = new Float32Array(SIZE);
      for (let f = 0; f < frames; f++) {
        if (k < 3) tmp.set(cache.ing[k].frames.subarray(f * SIZE, (f + 1) * SIZE));
        else tmp.set(cache.axes[k - 3]);
        mipFrame(tmp, f, levels);
      }
      const gain = k < 3 ? Float32Array.from(cache.ing[k].gain) : new Float32Array([1]);
      previews.push({ wave: previewOf(levels, frames), gain: Float32Array.from(gain), frames });
      oscs.push({ levels, gain, frames });
      transfer.push(...levels.map((a) => a.buffer), gain.buffer);
    }
    postMessage({ reqId, type: "tables", id, grain, oscs, previews }, transfer);
  } catch (err) {
    postMessage({ reqId, type: "error", message: err.message });
  }
};
