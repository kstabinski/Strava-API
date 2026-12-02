// A drawer (one generator, its voices, EQ and effects) and the kit of sixteen drawers.
#pragma once
#include <cstdint>
#include <memory>
#include <vector>

#include "core/Fx.h"
#include "core/Params.h"
#include "core/Voice.h"

namespace sd {

constexpr int kMaxVoices = 4;
constexpr int kMaxBlock = 256;

class Drawer {
 public:
  Drawer();
  void prepare(float sr);
  void reset();
  void setGen(Gen g) { gen_ = g; if (g == Gen::Empty) silence(); }
  Gen gen() const { return gen_; }
  void set(int i, float v);
  float get(int i) const { return p_[i]; }
  const float* params() const { return p_; }
  void setSeed(uint32_t s) { seed_ = s; }
  void setSample(std::shared_ptr<Sample> s) { sample_ = std::move(s); }

  void trigger(float vel, Tap tap = TapFull);
  void choke() { for (Voice& v : voices_) v.fadeOut(12); }
  void silence() { for (Voice& v : voices_) v.fadeOut(3); }
  void resetHits() { hits_ = 0; }
  // Renders n (<= kMaxBlock) samples into L and R (overwriting them).
  void process(float* L, float* R, int n, Tap tap = TapFull);
  bool sounding() const;
  // Voices playing, or the effects still ringing out.
  bool busy() const { return sounding() || quiet_ < tailLimit_; }
  std::shared_ptr<Sample> sample() const { return sample_; }
  uint32_t seed() const { return seed_; }

  float peak() const { return peak_; }
  float fxGainReduction(int slot) const { return fx_[slot].gainReduction(); }
  int modes(Mode* out) const { return resonatorModes(p_, sr_, out); }
  // The EQ's response in dB at the given frequencies.
  void eqResponse(const float* freqs, float* db, int n);

 private:
  void updateEq();
  Gen gen_ = Gen::Empty;
  float p_[NumParams];
  float sm_[NumParams];   // smoothed copies of the bus settings
  float sr_ = 48000;
  uint32_t seed_ = 1, hits_ = 0;
  std::shared_ptr<Sample> sample_;
  Voice voices_[kMaxVoices];
  Biquad eq_[5];
  float eqKey_[9] = {0};
  FxSlot fx_[kFxSlots];
  float panL_ = 1, panR_ = 1, gain_ = 1;
  float mono_[kMaxBlock];
  float peak_ = 0;
  int quiet_ = 1 << 30, tailLimit_ = 4800;
};

class Kit {
 public:
  Kit();
  void prepare(float sr);
  float sampleRate() const { return sr_; }
  Drawer& drawer(int d) { return *drawers_[d]; }

  // A hit, `offset` samples into the next process call.
  void noteOn(int d, float vel, int offset = 0);
  void noteOnMidi(int note, int velocity, int offset = 0);
  void resetHits() { for (auto& d : drawers_) d->resetHits(); }

  // Renders n samples. bus 0 is the main output; a drawer whose Output is k > 0 goes to bus k,
  // or to the main output when there are fewer buses. Buses are overwritten.
  void process(int n, float* const* busL, float* const* busR, int buses);

  // Renders one hit of a drawer on its own, from silence, into out (at most max samples): the
  // sound the drawer makes, for drawing it and for saving it as a file. Returns its length.
  int renderHit(int d, float vel, Tap tap, float* outL, float* outR, int max);

 private:
  struct Event { int drawer; float vel; int offset; };
  float sr_ = 48000;
  std::vector<std::unique_ptr<Drawer>> drawers_;
  std::vector<Event> events_;
  float tmpL_[kMaxBlock], tmpR_[kMaxBlock];
  void trigger(int d, float vel);
};

}  // namespace sd
