// Tests of the engine on its own: stability at any settings, repeatable hits, MIDI timing,
// choke groups, the multi-out buses, and the CPU a full kit takes.
#include <chrono>
#include <cmath>
#include <cstdio>
#include <vector>

#include "core/Kit.h"

using namespace sd;

static int failures = 0;
#define CHECK(c, ...) do { if (!(c)) { ++failures; std::printf("FAIL %s:%d: ", __FILE__, __LINE__); std::printf(__VA_ARGS__); std::printf("\n"); } } while (0)

static void kickDefaults(Drawer& d) {
  d.setGen(Gen::Kick);
  for (int i = 0; i < NumParams; ++i) d.set(i, paramDef(i).def);
}

static void setFx(Drawer& d, int slot, int kind) {
  const int base = Fx1Kind + slot * (1 + kFxKnobs);
  d.set(base, (float)kind);
  const FxKindDef& f = fxKind(kind);
  for (int j = 0; j < kFxKnobs; ++j)
    d.set(base + 1 + j, j < f.knobs ? norm(f.k[j].curve, f.k[j].min, f.k[j].max, f.k[j].def) : 0);
}

// Any settings at all: the output stays finite and bounded, and every hit ends.
static void testRandomSettings() {
  Kit kit; kit.prepare(48000);
  Rng r(12345);
  std::vector<float> L(48000 * 30), R(L.size());
  for (int trial = 0; trial < 300; ++trial) {
    Drawer& d = kit.drawer(0);
    d.setGen(Gen::Kick);
    for (int i = 0; i < NumParams; ++i) {
      const ParamDef& p = paramDef(i);
      d.set(i, denorm(p.curve, p.min, p.max, r.uni()));
    }
    // extremes half the time
    if (trial & 1) for (int i = 0; i < NumParams; ++i) if (r.uni() < 0.3f) { const ParamDef& p = paramDef(i); d.set(i, r.uni() < 0.5f ? p.min : p.max); }
    const int n = kit.renderHit(0, r.uni(), TapFull, L.data(), R.data(), (int)L.size());
    float pk = 0; bool finite = true;
    for (int i = 0; i < n; ++i) { if (!std::isfinite(L[i]) || !std::isfinite(R[i])) finite = false; pk = std::max(pk, std::max(std::fabs(L[i]), std::fabs(R[i]))); }
    CHECK(finite, "trial %d: not finite", trial);
    CHECK(pk < 200, "trial %d: peak %g", trial, pk);
    CHECK(n < (int)L.size(), "trial %d: the hit never ended", trial);
  }
}

// The same settings give the same hit; Variation makes each hit its own.
static void testRepeatable() {
  auto render = [](float variation, int hits) {
    Kit kit; kit.prepare(44100);
    kickDefaults(kit.drawer(0));
    kit.drawer(0).set(Variation, variation);
    kit.drawer(0).set(NzLevel, 0.5f);
    std::vector<float> out;
    std::vector<float> L(512), R(512);
    float* l[1] = {L.data()}; float* rr[1] = {R.data()};
    for (int h = 0; h < hits; ++h) {
      kit.noteOn(0, 0.9f);
      for (int b = 0; b < 200; ++b) { kit.process(512, l, rr, 1); out.insert(out.end(), L.begin(), L.end()); }
    }
    return out;
  };
  const auto a = render(0.5f, 2), b = render(0.5f, 2);
  CHECK(a == b, "two runs of the same hits differ");
  const auto c = render(0, 2);
  const size_t half = c.size() / 2;
  bool same = true;
  for (size_t i = 0; i < half; ++i) if (c[i] != c[half + i]) { same = false; break; }
  CHECK(same, "with no variation, two hits differ");
  bool differ = false;
  for (size_t i = 0; i < half; ++i) if (a[i] != a[half + i]) { differ = true; break; }
  CHECK(differ, "with variation, two hits are identical");
}

// A note plays on its exact sample.
static void testTiming() {
  Kit kit; kit.prepare(48000);
  kickDefaults(kit.drawer(2));
  kit.drawer(2).set(EnvDelay, 0);
  std::vector<float> L(512), R(512);
  float* l[1] = {L.data()}; float* r[1] = {R.data()};
  kit.noteOnMidi(kFirstNote + 2, 100, 300);
  kit.process(512, l, r, 1);
  int first = -1;
  for (int i = 0; i < 512; ++i) if (L[i] != 0) { first = i; break; }
  CHECK(first >= 300 && first < 304, "first sample at %d, expected 300", first);
  // an offset past the block carries into the next one
  Kit k2; k2.prepare(48000);
  kickDefaults(k2.drawer(0));
  k2.noteOn(0, 1, 700);
  k2.process(512, l, r, 1);
  float pk = 0; for (float v : L) pk = std::max(pk, std::fabs(v));
  CHECK(pk == 0, "sound before the note");
  k2.process(512, l, r, 1);
  first = -1;
  for (int i = 0; i < 512; ++i) if (L[i] != 0) { first = i; break; }
  CHECK(first >= 188 && first < 192, "carried note at %d, expected 188", first);
}

// Drawers in one choke group cut each other off; Output picks the bus.
static void testChokeAndBuses() {
  Kit kit; kit.prepare(48000);
  kickDefaults(kit.drawer(0)); kickDefaults(kit.drawer(1));
  kit.drawer(0).set(Choke, 1); kit.drawer(1).set(Choke, 1);
  kit.drawer(0).set(ResDecay, 4000); kit.drawer(0).set(ResDamp, 0);
  kit.drawer(1).set(Out, 3);
  std::vector<float> bufs[8];
  for (auto& b : bufs) b.assign(256, 0);
  float* L[4] = {bufs[0].data(), bufs[1].data(), bufs[2].data(), bufs[3].data()};
  float* R[4] = {bufs[4].data(), bufs[5].data(), bufs[6].data(), bufs[7].data()};
  kit.noteOn(0, 1);
  for (int b = 0; b < 20; ++b) kit.process(256, L, R, 4);
  kit.noteOn(1, 1);
  for (int b = 0; b < 10; ++b) kit.process(256, L, R, 4);   // 12 ms fade, plus the effects' tail check
  float mainPk = 0, bus3 = 0;
  kit.process(256, L, R, 4);
  for (int i = 0; i < 256; ++i) { mainPk = std::max(mainPk, std::fabs(L[0][i])); bus3 = std::max(bus3, std::fabs(L[3][i])); }
  CHECK(mainPk < 1e-4f, "the choked drawer still plays (%g)", mainPk);
  CHECK(bus3 > 1e-3f, "drawer 2 isn't on bus 3 (%g)", bus3);
  // with fewer buses, it falls back to the main output
  float* L1[1] = {bufs[0].data()}; float* R1[1] = {bufs[4].data()};
  kit.noteOn(1, 1);
  kit.process(256, L1, R1, 1);
  kit.process(256, L1, R1, 1);
  float pk = 0; for (int i = 0; i < 256; ++i) pk = std::max(pk, std::fabs(L1[0][i]));
  CHECK(pk > 1e-3f, "no fallback to the main output");
}

// Every effect kind at its defaults and its extremes stays finite.
static void testEffects() {
  for (int kind = 1; kind < FxNumKinds; ++kind) {
    for (int ext = 0; ext < 3; ++ext) {
      Kit kit; kit.prepare(96000);
      Drawer& d = kit.drawer(0);
      kickDefaults(d);
      setFx(d, 0, kind);
      if (ext) for (int j = 0; j < kFxKnobs; ++j) d.set(Fx1A + j, ext == 1 ? 0.0f : 1.0f);
      std::vector<float> L(96000 * 10), R(L.size());
      const int n = kit.renderHit(0, 1, TapFull, L.data(), R.data(), (int)L.size());
      bool finite = true; float pk = 0;
      for (int i = 0; i < n; ++i) { if (!std::isfinite(L[i]) || !std::isfinite(R[i])) finite = false; pk = std::max(pk, std::fabs(L[i])); }
      CHECK(finite && pk < 100, "%s (%d): finite %d, peak %g", fxKind(kind).name, ext, finite, pk);
    }
  }
}

// Sixteen drawers, each with four effects, hit every 125 ms: how much of real time it takes.
static void testCpu() {
  const float sr = 48000;
  Kit kit; kit.prepare(sr);
  for (int d = 0; d < kDrawers; ++d) {
    kickDefaults(kit.drawer(d));
    kit.drawer(d).set(ResModes, 12);
    kit.drawer(d).set(Poly, 4);
    setFx(kit.drawer(d), 0, FxSaturate); setFx(kit.drawer(d), 1, FxPunch);
    setFx(kit.drawer(d), 2, FxGlue); setFx(kit.drawer(d), 3, FxRoom);
  }
  std::vector<float> L(128), R(128);
  float* l[1] = {L.data()}; float* r[1] = {R.data()};
  const int blocks = (int)(10 * sr / 128);
  const auto t0 = std::chrono::steady_clock::now();
  for (int b = 0; b < blocks; ++b) {
    if (b % (int)(0.125f * sr / 128) == 0) for (int d = 0; d < kDrawers; ++d) kit.noteOn(d, 0.8f);
    kit.process(128, l, r, 1);
  }
  const double secs = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
  std::printf("cpu: 16 drawers x 4 effects, every 125 ms: %.1f%% of real time\n", secs / 10.0 * 100);
  CHECK(secs < 10.0, "slower than real time");
}

int main() {
  testRandomSettings();
  testRepeatable();
  testTiming();
  testChokeAndBuses();
  testEffects();
  testCpu();
  if (failures) { std::printf("%d failures\n", failures); return 1; }
  std::printf("all engine tests passed\n");
  return 0;
}
