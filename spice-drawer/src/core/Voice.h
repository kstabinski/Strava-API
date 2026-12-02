// One hit of a drawer: the exciter (a click and a noise source) striking the resonator.
// Everything a hit needs is worked out when it starts (velocity, variation), so a hit plays the
// same whatever the knobs do while it rings, and the same seed always gives the same hit.
#pragma once
#include <cstdint>
#include <vector>

#include "core/Dsp.h"
#include "core/Params.h"

namespace sd {

// A sound loaded into a drawer for the noise source (mono).
struct Sample {
  std::vector<float> data;
  float sr = 48000;
};

constexpr int kMaxModes = 12;

struct Mode { float freq, amp, t60; };

// Where to listen: the exciter alone, the exciter through the resonator, or the whole drawer.
enum Tap { TapExciter = 0, TapResonator = 1, TapFull = 2, TapEq = 3 };   // TapEq: after the EQ, before the effects

// The modes the resonator would ring with for these settings (no variation, full velocity).
int resonatorModes(const float* p, float sr, Mode* out);

// An envelope's shape, sampled at n points over its whole length (which = 0: the click's DAHDSR,
// 1: the noise's attack and decay). Returns its length in milliseconds.
float envelopeCurve(const float* p, int which, float sr, float* out, int n);

class Voice {
 public:
  void start(const float* p, const Sample* smp, float vel, uint32_t seed, float sr, Tap tap);
  // Adds n samples (mono) into out. Returns false once the voice has finished.
  bool render(float* out, int n);
  void fadeOut(float ms);
  bool active() const { return active_; }
  uint64_t age() const { return age_; }

 private:
  struct Env {   // DAHDSR in trigger mode: decay falls to sustain, then release falls to silence
    int stage = 0; int left = 0; float v = 0, inc = 0, k = 0, sus = 0; int att = 0, hold = 0, dec = 0, rel = 0;
    void start(float dlyMs, float attMs, float holdMs, float decMs, float susLvl, float relMs, float sr);
    float next();
    bool done() const { return stage >= 5; }
  };
  struct Noise {
    int kind = 0; Rng rng{1}; float b[7] = {0}; float brown = 0, crackle = 0;
    // glitch
    int segLeft = 0, mode = 0, hold = 1, holdCnt = 0; float holdVal = 0, ph = 0, inc = 0, amp = 1, rate = 60;
    // sample
    const Sample* smp = nullptr; double pos = 0, step = 1;
    float sr = 48000;
    float next();
  };

  bool active_ = false;
  uint64_t age_ = 0;
  float sr_ = 48000;
  Tap tap_ = TapFull;
  int t_ = 0;

  // click
  int wave_ = 0; float clkLevel_ = 1, clkFreq_ = 1000, clkPitch_ = 0, clkPK_ = 0, fm_ = 0, ph_ = 0;
  int delay_ = 0;
  Env env_;
  // noise
  Noise noise_;
  float nzLevel_ = 0, nzEnv_ = 0, nzInc_ = 0, nzK_ = 0; int nzAtt_ = 0; bool nzDone_ = false;
  Biquad nzLp_, nzHp_;
  float gain_ = 1;

  // resonator
  int mode_ = ResMembrane, nModes_ = 0;
  float baseF_[kMaxModes], amp_[kMaxModes], radius_[kMaxModes];
  float re_[kMaxModes], im_[kMaxModes], cr_[kMaxModes], ci_[kMaxModes];
  float tuneMul_ = 1, sweep_ = 0, sweepK16_ = 0, tension_ = 0, follow_ = 0, followA_ = 0, followR_ = 0;
  float dry_ = 0, resGain_ = 1, inGain_ = 1;
  int ctl_ = 0;

  // ending
  float fade_ = 1, fadeStep_ = 0; bool fading_ = false;
  int quiet_ = 0;

  void updateModes();
};

}  // namespace sd
