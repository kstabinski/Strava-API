#include "core/Voice.h"

#include <cmath>

namespace sd {

namespace {

// The modes of an ideal circular membrane: angular order m and the Bessel zero j(m,n). Their
// frequencies are j / j(0,1) times the fundamental. Sorted by frequency.
struct MembraneMode { int m; double j; };
const MembraneMode kMembrane[kMaxModes] = {
  {0, 2.40483}, {1, 3.83171}, {2, 5.13562}, {0, 5.52008}, {3, 6.38016}, {1, 7.01559},
  {4, 7.58834}, {2, 8.41724}, {0, 8.65373}, {5, 8.77148}, {3, 9.76102}, {6, 9.93611},
};

// Bessel function of the first kind, by its power series (fine for the x < 10 used here).
double besselJ(int m, double x) {
  double term = 1.0;
  for (int k = 1; k <= m; ++k) term *= (x / 2) / k;   // (x/2)^m / m!
  double sum = term;
  const double q = -(x * x) / 4;
  for (int k = 1; k < 60; ++k) {
    term *= q / (k * (double)(k + m));
    sum += term;
    if (std::fabs(term) < 1e-12) break;
  }
  return sum;
}

struct HitShape {   // settings after velocity and variation
  float tuneMul, clkFreq, nzTone, sweep, strike, decayMul, level;
};

HitShape shapeHit(const float* p, float vel, Rng& r) {
  const float var = p[Variation];
  HitShape h;
  const float tv = p[VelTone] * (vel - 0.75f);
  h.tuneMul = semis(p[Tune] + var * 0.35f * r.bi());
  h.clkFreq = p[ClkFreq] * semis(tv * 24) * (1 + var * 0.18f * r.bi());
  h.nzTone = p[NzTone] * semis(tv * 24);
  h.sweep = p[ResSweep] * std::max(0.0f, 1 + tv * 1.5f);
  h.strike = clampf(p[ResStrike] + var * 0.12f * r.bi(), 0, 0.9f);
  h.decayMul = 1 + var * 0.1f * r.bi();
  const float va = p[VelAmp];
  h.level = ((1 - va) + va * vel * vel) * dbToGain(var * 1.2f * r.bi());
  return h;
}

int buildModes(const float* p, const HitShape& h, float sr, Mode* out) {
  int n = 0;
  const int mode = (int)p[ResMode];
  if (mode == ResMembrane) {
    const int count = (int)clampf(p[ResModes], 1, kMaxModes);
    const double r = std::min(0.9f, h.strike);
    for (int k = 0; k < count; ++k) {
      const MembraneMode& mm = kMembrane[k];
      const float ratio = (float)(mm.j / kMembrane[0].j);
      const float f = p[ResPitch] * ratio * h.tuneMul;
      if (f > sr * 0.45f) break;
      // How strongly a strike at radius r excites this mode: the mode's shape at that point.
      const float a = (float)std::fabs(besselJ(mm.m, mm.j * r));
      const float t60 = p[ResDecay] * 0.001f * h.decayMul * std::pow(ratio, -2.2f * p[ResDamp]);
      out[n++] = {f, a, t60};
    }
  } else if (mode == ResPeaks) {
    for (int k = 0; k < kPeaks; ++k) {
      const float g = p[Pk1Gain + 3 * k];
      if (g <= -35.9f) continue;
      const float f = p[Pk1Freq + 3 * k] * h.tuneMul;
      if (f > sr * 0.45f) continue;
      out[n++] = {f, dbToGain(g), p[Pk1Decay + 3 * k] * 0.001f * h.decayMul};
    }
  }
  return n;
}

}  // namespace

int resonatorModes(const float* p, float sr, Mode* out) {
  HitShape h{semis(p[Tune]), p[ClkFreq], p[NzTone], p[ResSweep], p[ResStrike], 1, 1};
  return buildModes(p, h, sr, out);
}

// ---- envelopes ---------------------------------------------------------------------------

void Voice::Env::start(float dlyMs, float attMs, float holdMs, float decMs, float susLvl, float relMs, float sr) {
  auto smp = [sr](float ms) { return (int)std::lround(std::max(0.0f, ms) * 0.001f * sr); };
  left = smp(dlyMs); att = smp(attMs); hold = smp(holdMs); dec = std::max(1, smp(decMs)); rel = std::max(1, smp(relMs));
  sus = susLvl; v = 0; stage = 0;
  k = t60Coef(decMs * 0.001f, sr);
  if (left == 0) { stage = 1; left = att; inc = att > 0 ? 1.0f / att : 0; if (att == 0) { v = 1; stage = 2; left = hold; } }
}
float Voice::Env::next() {
  for (;;) {
    switch (stage) {
      case 0:   // delay
        if (left-- > 0) return 0;
        stage = 1; left = att; inc = att > 0 ? 1.0f / att : 0;
        if (att == 0) { v = 1; stage = 2; left = hold; }
        continue;
      case 1:   // attack
        if (left-- > 0) { v += inc; return v; }
        v = 1; stage = 2; left = hold; continue;
      case 2:   // hold
        if (left-- > 0) return v;
        stage = 3; left = dec; continue;
      case 3:   // decay, falling 60 dB of the way to sustain over its time
        if (left-- > 0) { v = sus + (v - sus) * k; return v; }
        stage = 4; left = rel; k = std::exp(-6.907755f / rel); continue;
      case 4:   // release, falling 60 dB over its time
        if (left-- > 0) { v *= k; return v; }
        stage = 5; v = 0; return 0;
      default: return 0;
    }
  }
}

float envelopeCurve(const float* p, int which, float sr, float* out, int n) {
  // Render the envelope at a low rate and pick n points.
  const float rate = std::min(sr, 4000.0f);
  if (which == 0) {
    const float len = p[EnvDelay] + p[EnvAttack] + p[EnvHold] + p[EnvDecay] + p[EnvRelease];
    const int total = std::max(2, (int)std::ceil(len * 0.001f * rate));
    // A local copy of the DAHDSR stepping (identical to Env).
    int stage = 0, left = 0, att = 0, hold = 0, dec = 0, rel = 0; float val = 0, inc = 0, k = 0;
    auto smp = [rate](float ms) { return (int)std::lround(std::max(0.0f, ms) * 0.001f * rate); };
    left = smp(p[EnvDelay]); att = smp(p[EnvAttack]); hold = smp(p[EnvHold]);
    dec = std::max(1, smp(p[EnvDecay])); rel = std::max(1, smp(p[EnvRelease]));
    const float sus = p[EnvSustain];
    k = t60Coef(p[EnvDecay] * 0.001f, rate);
    std::vector<float> buf(total);
    for (int i = 0; i < total; ++i) {
      for (;;) {
        if (stage == 0) { if (left-- > 0) { val = 0; break; } stage = 1; left = att; inc = att ? 1.0f / att : 0; if (!att) { val = 1; stage = 2; left = hold; } continue; }
        if (stage == 1) { if (left-- > 0) { val += inc; break; } val = 1; stage = 2; left = hold; continue; }
        if (stage == 2) { if (left-- > 0) break; stage = 3; left = dec; continue; }
        if (stage == 3) { if (left-- > 0) { val = sus + (val - sus) * k; break; } stage = 4; left = rel; k = std::exp(-6.907755f / rel); continue; }
        if (stage == 4) { if (left-- > 0) { val *= k; break; } stage = 5; val = 0; break; }
        val = 0; break;
      }
      buf[i] = val;
    }
    for (int i = 0; i < n; ++i) out[i] = buf[std::min(total - 1, (int)((double)i * (total - 1) / std::max(1, n - 1)))];
    return len;
  }
  const float len = p[NzAttack] + p[NzDecay];
  const int total = std::max(2, (int)std::ceil(len * 0.001f * rate));
  const int att = (int)std::lround(p[NzAttack] * 0.001f * rate);
  const float k = t60Coef(p[NzDecay] * 0.001f, rate);
  std::vector<float> buf(total);
  float v = 0;
  for (int i = 0; i < total; ++i) {
    if (i < att) v = (i + 1) / (float)att; else if (i == att && att == 0) v = 1; else v *= k;
    buf[i] = v;
  }
  for (int i = 0; i < n; ++i) out[i] = buf[std::min(total - 1, (int)((double)i * (total - 1) / std::max(1, n - 1)))];
  return len;
}

// ---- noise -------------------------------------------------------------------------------

float Voice::Noise::next() {
  switch (kind) {
    case NoiseWhite: return rng.bi();
    case NoisePink: {   // Paul Kellet's filter
      const float w = rng.bi();
      b[0] = 0.99886f * b[0] + w * 0.0555179f; b[1] = 0.99332f * b[1] + w * 0.0750759f;
      b[2] = 0.96900f * b[2] + w * 0.1538520f; b[3] = 0.86650f * b[3] + w * 0.3104856f;
      b[4] = 0.55000f * b[4] + w * 0.5329522f; b[5] = -0.7616f * b[5] - w * 0.0168980f;
      const float y = b[0] + b[1] + b[2] + b[3] + b[4] + b[5] + b[6] + w * 0.5362f;
      b[6] = w * 0.115926f;
      return y * 0.11f;
    }
    case NoiseBrown: brown = brown * 0.996f + rng.bi() * 0.06f; return brown * 3.0f;
    case NoiseCrackle: {
      crackle *= 0.55f;
      if (rng.uni() < rate / sr) crackle += rng.bi() * 1.6f;
      return crackle + rng.bi() * 0.02f;
    }
    case NoiseGlitch: {
      if (segLeft-- <= 0) {   // a new fragment: stepped noise, a gap, a buzz, crushed noise or a burst
        segLeft = std::max(8, (int)(sr / rate * (0.2f + 1.6f * rng.uni())));
        mode = (int)(rng.next() % 5);
        hold = 1 + (int)(rng.uni() * rng.uni() * 240);
        holdCnt = 0;
        inc = 40.0f * std::exp2(rng.uni() * 6.5f) / sr;
        amp = 0.35f + 0.65f * rng.uni();
      }
      switch (mode) {
        case 0: if (holdCnt-- <= 0) { holdCnt = hold; holdVal = rng.bi(); } return holdVal * amp;
        case 1: return rng.bi() * 0.02f;
        case 2: ph += inc; if (ph >= 1) ph -= 1; return (ph < 0.5f ? 1.0f : -1.0f) * amp * 0.8f;
        case 3: { const float x = rng.bi(); return std::round(x * 2) / 2 * amp; }
        default: return rng.bi() * amp;
      }
    }
    case NoiseSample: {
      if (!smp || smp->data.empty()) return 0;
      const size_t i = (size_t)pos;
      if (i + 1 >= smp->data.size()) return 0;
      const float f = (float)(pos - (double)i);
      pos += step;
      return smp->data[i] + (smp->data[i + 1] - smp->data[i]) * f;
    }
  }
  return 0;
}

// ---- the voice ---------------------------------------------------------------------------

void Voice::start(const float* p, const Sample* smp, float vel, uint32_t seed, float sr, Tap tap) {
  sr_ = sr; tap_ = tap; t_ = 0; age_ = 0; active_ = true; fading_ = false; fade_ = 1; quiet_ = 0; ctl_ = 0;
  Rng r(seed);
  vel = clampf(vel, 0.01f, 1.0f);
  const HitShape h = shapeHit(p, vel, r);
  gain_ = h.level;

  // click
  wave_ = (int)p[ClkWave];
  clkLevel_ = p[ClkLevel];
  clkFreq_ = clampf(h.clkFreq * h.tuneMul, 5, sr * 0.45f);
  clkPitch_ = p[ClkPitch];
  clkPK_ = std::exp(-5.0f / (std::max(p[ClkPTime], 0.5f) * 0.001f * sr));
  fm_ = p[ClkFm];
  ph_ = 0;
  delay_ = (int)std::lround(p[EnvDelay] * 0.001f * sr);
  env_.start(p[EnvDelay], p[EnvAttack], p[EnvHold], p[EnvDecay] * h.decayMul, p[EnvSustain], p[EnvRelease] * h.decayMul, sr);

  // noise
  noise_ = Noise();
  noise_.kind = (int)p[NzType];
  noise_.rng = Rng(hash32(seed * 2654435761u + 77));
  noise_.rate = p[NzRate];
  noise_.sr = sr;
  noise_.smp = smp;
  if (smp && !smp->data.empty()) {
    noise_.pos = clampf01(p[NzStart]) * (double)(smp->data.size() - 1);
    noise_.step = smp->sr / sr * h.tuneMul;
  }
  nzLevel_ = p[NzLevel];
  nzAtt_ = (int)std::lround(p[NzAttack] * 0.001f * sr);
  nzInc_ = nzAtt_ > 0 ? 1.0f / nzAtt_ : 0;
  nzEnv_ = nzAtt_ > 0 ? 0 : 1;
  nzK_ = t60Coef(p[NzDecay] * 0.001f * h.decayMul, sr);
  nzDone_ = false;
  nzLp_.set(Biquad::LowPass, std::min(h.nzTone, sr * 0.45f), 0.707f, 0, sr); nzLp_.reset();
  nzHp_.set(Biquad::HighPass, p[NzHp], 0.707f, 0, sr); nzHp_.reset();

  // resonator
  mode_ = (int)p[ResMode];
  Mode modes[kMaxModes];
  nModes_ = buildModes(p, h, sr, modes);
  for (int k = 0; k < nModes_; ++k) {
    baseF_[k] = modes[k].freq / h.tuneMul;   // the tune multiplier is applied with the sweep
    amp_[k] = modes[k].amp;
    radius_[k] = t60Coef(modes[k].t60, sr);
    re_[k] = im_[k] = 0;
  }
  tuneMul_ = h.tuneMul;
  sweep_ = h.sweep;
  sweepK16_ = std::exp(-80.0f / (std::max(p[ResSTime], 1.0f) * 0.001f * sr));
  tension_ = mode_ == ResMembrane ? p[ResTension] : p[ResTension] * 0.5f;
  follow_ = 0;
  followA_ = msCoef(1.0f, sr);
  followR_ = msCoef(40.0f, sr);
  dry_ = mode_ == ResOff ? 1.0f : p[ResDry];
  resGain_ = dbToGain(p[ResLevel]);
  inGain_ = 1000.0f / sr;
  updateModes();
}

void Voice::updateModes() {
  const float m = tuneMul_ * semis(sweep_) * semis(tension_ * 12.0f * std::min(follow_, 1.2f));
  for (int k = 0; k < nModes_; ++k) {
    const float w = kTwoPi * baseF_[k] * m / sr_;
    if (w >= kPi * 0.95f) { cr_[k] = ci_[k] = 0; continue; }
    cr_[k] = radius_[k] * std::cos(w);
    ci_[k] = radius_[k] * std::sin(w);
  }
}

void Voice::fadeOut(float ms) {
  if (!active_) return;
  fading_ = true;
  fadeStep_ = 1.0f / std::max(1.0f, ms * 0.001f * sr_);
}

bool Voice::render(float* out, int n) {
  if (!active_) return false;
  float peak = 0;
  for (int i = 0; i < n; ++i) {
    // the noise, through its filters and envelope
    float nz = 0;
    if (!nzDone_) {
      if (t_ < nzAtt_) nzEnv_ += nzInc_;
      else if (t_ > nzAtt_ || nzAtt_ == 0) nzEnv_ *= nzK_;
      if (t_ > nzAtt_ && nzEnv_ < 1e-4f) { nzDone_ = true; nzEnv_ = 0; }
      nz = nzLp_.run(nzHp_.run(noise_.next())) * nzEnv_;
    }

    // the click, phase-modulated by the noise
    float clk = 0;
    const float e = env_.next();
    if (t_ >= delay_) {
      const float pm = fm_ * 6.0f * nz;
      const float f = clkFreq_ * semis(clkPitch_);
      clkPitch_ *= clkPK_;
      const float inc = f / sr_;
      switch (wave_) {
        case WavePulse:   // one raised-cosine pulse, one period of the frequency long
          if (ph_ < 1) clk = 0.5f - 0.5f * std::cos(kTwoPi * ph_ + pm);
          break;
        case WaveSine: clk = std::sin(kTwoPi * ph_ + pm); break;
        case WaveTriangle: { float q = ph_ + pm * (1.0f / kTwoPi); q -= std::floor(q); clk = 4 * std::fabs(q - 0.5f) - 1; break; }
        case WaveSaw: {
          float q = ph_ + pm * (1.0f / kTwoPi); q -= std::floor(q);
          clk = 2 * q - 1;
          if (q < inc) { const float t = q / inc; clk -= t + t - t * t - 1; }                  // polyBLEP
          else if (q > 1 - inc) { const float t = (q - 1) / inc; clk -= t * t + t + t + 1; }
          break;
        }
        default: {
          float q = ph_ + pm * (1.0f / kTwoPi); q -= std::floor(q);
          clk = q < 0.5f ? 1.0f : -1.0f;
          auto blep = [inc](float t) {
            if (t < inc) { t /= inc; return t + t - t * t - 1; }
            if (t > 1 - inc) { t = (t - 1) / inc; return t * t + t + t + 1; }
            return 0.0f;
          };
          float q2 = q + 0.5f; q2 -= std::floor(q2);
          clk += blep(q) - blep(q2);
          break;
        }
      }
      ph_ += inc;
      if (wave_ != WavePulse && ph_ >= 1) ph_ -= std::floor(ph_);
    }
    const float x = (clk * e * clkLevel_ + nz * nzLevel_) * gain_;

    float y;
    if (tap_ == TapExciter) {
      y = x;
    } else {
      if (++ctl_ >= 16) {   // pitch sweep and tension at a control rate
        ctl_ = 0;
        sweep_ *= sweepK16_;
        updateModes();
      }
      const float in = x * inGain_;
      float s = 0;
      for (int k = 0; k < nModes_; ++k) {
        const float r = re_[k] * cr_[k] - im_[k] * ci_[k] + in;
        const float m = re_[k] * ci_[k] + im_[k] * cr_[k];
        re_[k] = r; im_[k] = m;
        s += amp_[k] * m;
      }
      s *= resGain_;
      const float a = std::fabs(s);
      follow_ = a > follow_ ? a + followA_ * (follow_ - a) : a + followR_ * (follow_ - a);
      y = s + x * dry_;
    }
    if (fading_) { fade_ -= fadeStep_; if (fade_ <= 0) { active_ = false; return false; } y *= fade_; }
    out[i] += y;
    const float ay = std::fabs(y);
    if (ay > peak) peak = ay;
    ++t_;
  }
  age_ += n;
  // Finished: the exciter is done and the ringing has fallen below about -90 dB.
  const bool excDone = env_.done() && nzDone_;
  if (excDone && peak < 3e-5f) { quiet_ += n; if (quiet_ > (int)(sr_ * 0.05f)) active_ = false; }
  else quiet_ = 0;
  if (t_ > (int)(sr_ * 20)) active_ = false;
  return active_;
}

}  // namespace sd
