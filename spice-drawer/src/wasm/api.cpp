// The engine for the website: the kit behind a flat C interface, built to WebAssembly
// (tools/build_wasm.sh). The window keeps two copies: one in the audio thread that plays, and one
// on the page that draws (single hits, envelopes, modes, the EQ curve).
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>

#include "core/Kit.h"

#define SD_EXPORT(name) extern "C" __attribute__((export_name(#name)))

namespace {
sd::Kit* gKit = nullptr;
float gOut[2][sd::kMaxBlock];
float gPeaks[sd::kDrawers];
float gGr[sd::kDrawers * sd::kFxSlots];
std::string gJson;
float* gRender[2] = {nullptr, nullptr};
int gRenderCap = 0;
float gScratch[4096];
std::shared_ptr<sd::Sample> gPending;
}  // namespace

SD_EXPORT(sd_init) void sd_init(float sr) {
  if (!gKit) gKit = new sd::Kit();
  gKit->prepare(sr);
}
SD_EXPORT(sd_table) const char* sd_table() { gJson = sd::paramTableJson(); return gJson.c_str(); }
SD_EXPORT(sd_table_len) int sd_table_len() { return (int)gJson.size(); }

SD_EXPORT(sd_set_gen) void sd_set_gen(int d, int g) { gKit->drawer(d).setGen((sd::Gen)g); }
SD_EXPORT(sd_set) void sd_set(int d, int i, float v) { gKit->drawer(d).set(i, v); }
SD_EXPORT(sd_get) float sd_get(int d, int i) { return gKit->drawer(d).get(i); }
SD_EXPORT(sd_note) void sd_note(int d, float vel) { gKit->noteOn(d, vel, 0); }
SD_EXPORT(sd_midi) void sd_midi(int note, int vel) { gKit->noteOnMidi(note, vel, 0); }
SD_EXPORT(sd_stop) void sd_stop() { for (int d = 0; d < sd::kDrawers; ++d) gKit->drawer(d).silence(); }

// Plays n (<= 256) samples into the two output buffers; a gentle clip above -1 dBFS protects
// ears and speakers in the browser (the plugin leaves that to the host).
SD_EXPORT(sd_process) void sd_process(int n) {
  float* L[1] = {gOut[0]};
  float* R[1] = {gOut[1]};
  gKit->process(n, L, R, 1);
  for (int c = 0; c < 2; ++c)
    for (int i = 0; i < n; ++i) {
      const float x = gOut[c][i], a = std::fabs(x);
      if (a > 0.89f) gOut[c][i] = std::copysign(0.89f + 0.11f * std::tanh((a - 0.89f) / 0.11f), x);
    }
  for (int d = 0; d < sd::kDrawers; ++d) {
    gPeaks[d] = std::max(gPeaks[d] * 0.0f, gKit->drawer(d).peak());
    for (int s = 0; s < sd::kFxSlots; ++s) gGr[d * sd::kFxSlots + s] = gKit->drawer(d).fxGainReduction(s);
  }
}
SD_EXPORT(sd_out) float* sd_out(int c) { return gOut[c]; }
SD_EXPORT(sd_peaks) float* sd_peaks() { return gPeaks; }
SD_EXPORT(sd_gr) float* sd_gr() { return gGr; }

// One hit on its own. Returns its length; the samples are at sd_render_buf(0/1).
SD_EXPORT(sd_render) int sd_render(int d, float vel, int tap, int max) {
  if (max > gRenderCap) {
    std::free(gRender[0]); std::free(gRender[1]);
    gRender[0] = (float*)std::malloc(sizeof(float) * max);
    gRender[1] = (float*)std::malloc(sizeof(float) * max);
    gRenderCap = max;
  }
  return gKit->renderHit(d, vel, (sd::Tap)tap, gRender[0], gRender[1], max);
}
SD_EXPORT(sd_render_buf) float* sd_render_buf(int c) { return gRender[c]; }

// Scratch space for small exchanges (modes, envelopes, EQ curves).
SD_EXPORT(sd_scratch) float* sd_scratch() { return gScratch; }
// Modes as (freq, amp, t60) triples in the scratch; returns how many.
SD_EXPORT(sd_modes) int sd_modes(int d) {
  sd::Mode m[sd::kMaxModes];
  const int n = gKit->drawer(d).modes(m);
  for (int i = 0; i < n; ++i) { gScratch[3 * i] = m[i].freq; gScratch[3 * i + 1] = m[i].amp; gScratch[3 * i + 2] = m[i].t60; }
  return n;
}
// An envelope's shape at n points in the scratch; returns its length in ms.
SD_EXPORT(sd_envelope) float sd_envelope(int d, int which, int n) {
  return sd::envelopeCurve(gKit->drawer(d).params(), which, gKit->sampleRate(), gScratch, std::min(n, 4096));
}
// The EQ in dB at the n frequencies in the scratch (written back in place).
SD_EXPORT(sd_eq) void sd_eq(int d, int n) {
  static float db[2048];
  n = std::min(n, 2048);
  gKit->drawer(d).eqResponse(gScratch, db, n);
  std::memcpy(gScratch, db, sizeof(float) * n);
}

// A sound for a drawer's noise source: sd_sample_alloc gives the buffer to fill, then
// sd_sample_commit hands it to the drawer.
SD_EXPORT(sd_sample_alloc) float* sd_sample_alloc(int frames) {
  gPending = std::make_shared<sd::Sample>();
  gPending->data.assign((size_t)std::max(frames, 1), 0.0f);
  return gPending->data.data();
}
SD_EXPORT(sd_sample_commit) void sd_sample_commit(int d, float sr) {
  if (!gPending) return;
  gPending->sr = sr;
  gKit->drawer(d).setSample(gPending);
  gPending.reset();
}
SD_EXPORT(sd_sample_clear) void sd_sample_clear(int d) { gKit->drawer(d).setSample(nullptr); }
