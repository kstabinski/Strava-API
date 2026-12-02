// The effects a drawer's four slots can hold, on the drawer's stereo bus.
#pragma once
#include <vector>

#include "core/Dsp.h"
#include "core/Params.h"

namespace sd {

class FxSlot {
 public:
  void prepare(float sr);
  void reset();
  // Processes n samples in place. k holds the kind's six knobs as plain values.
  void process(int kind, const float* k, float* L, float* R, int n);
  float gainReduction() const { return grDb_; }   // Glue's last gain reduction, for the window

 private:
  float sr_ = 48000;
  int lastKind_ = -1;
  DcBlock dc_;
  // Punch
  float fast_ = 0, slow_ = 0, boomRe_ = 0, boomIm_ = 0;
  OnePole boomLp_;
  Biquad crunchHp_;
  // Glue
  float env_ = 0, grDb_ = 0;
  // Drive
  Biquad driveHp_, driveLp_;
  float inEnv_ = 0, outEnv_ = 0;
  // Room: an eight-line feedback delay network after two diffusing all-passes
  static constexpr int kLines = 8;
  std::vector<float> line_[kLines], pre_, ap_[2];
  int linePos_[kLines] = {0}, prePos_ = 0, apPos_[2] = {0, 0};
  OnePole damp_[kLines];
};

}  // namespace sd
