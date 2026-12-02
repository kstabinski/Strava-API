// Small DSP building blocks shared by the whole engine: no dependencies beyond the C++ library,
// so the same code builds for the plugin, the tests and the website (WebAssembly).
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>

namespace sd {

constexpr float kPi = 3.14159265358979f;
constexpr float kTwoPi = 6.28318530717959f;

inline float clampf(float x, float lo, float hi) { return x < lo ? lo : (x > hi ? hi : x); }
inline float clampf01(float x) { return x < 0 ? 0 : (x > 1 ? 1 : x); }
inline float lerp(float a, float b, float t) { return a + (b - a) * t; }
inline float dbToGain(float db) { return std::pow(10.0f, db * 0.05f); }
inline float gainToDb(float g) { return 20.0f * std::log10(std::max(g, 1e-9f)); }
inline float semis(float st) { return std::exp2(st / 12.0f); }
// The per-sample multiplier that makes a decay fall by 60 dB in t60 seconds.
inline float t60Coef(float t60, float sr) { return std::exp(-6.907755f / (std::max(t60, 1e-4f) * sr)); }
// A one-pole smoothing coefficient for a time constant in milliseconds.
inline float msCoef(float ms, float sr) { return std::exp(-1.0f / (std::max(ms, 0.001f) * 0.001f * sr)); }

// Seeded random numbers (xorshift32): the same seed always gives the same sound.
struct Rng {
  uint32_t s;
  explicit Rng(uint32_t seed = 1) : s(seed ? seed : 0x9E3779B9u) {}
  uint32_t next() { s ^= s << 13; s ^= s >> 17; s ^= s << 5; return s; }
  float uni() { return (next() >> 8) * (1.0f / 16777216.0f); }   // [0, 1)
  float bi() { return uni() * 2.0f - 1.0f; }                      // [-1, 1)
};
inline uint32_t hash32(uint32_t x) {
  x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16;
  return x ? x : 1u;
}

// A biquad (transposed direct form II), with the RBJ cookbook designs. Two channels of state.
struct Biquad {
  enum Kind { LowPass, HighPass, BandPass, Peak, LowShelf, HighShelf };
  float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
  float z1[2] = {0, 0}, z2[2] = {0, 0};

  void set(Kind k, float f, float q, float db, float sr) {
    f = clampf(f, 5.0f, sr * 0.49f);
    q = std::max(q, 0.05f);
    const float A = std::pow(10.0f, db / 40.0f), w = kTwoPi * f / sr, cw = std::cos(w), sw = std::sin(w);
    const float al = sw / (2.0f * q);
    float B0, B1, B2, A0, A1, A2;
    switch (k) {
      case LowPass:  B0 = (1 - cw) / 2; B1 = 1 - cw; B2 = (1 - cw) / 2; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; break;
      case HighPass: B0 = (1 + cw) / 2; B1 = -(1 + cw); B2 = (1 + cw) / 2; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; break;
      case BandPass: B0 = al; B1 = 0; B2 = -al; A0 = 1 + al; A1 = -2 * cw; A2 = 1 - al; break;
      case Peak:     B0 = 1 + al * A; B1 = -2 * cw; B2 = 1 - al * A; A0 = 1 + al / A; A1 = -2 * cw; A2 = 1 - al / A; break;
      case LowShelf: {
        const float s = 2 * std::sqrt(A) * al;
        B0 = A * ((A + 1) - (A - 1) * cw + s); B1 = 2 * A * ((A - 1) - (A + 1) * cw); B2 = A * ((A + 1) - (A - 1) * cw - s);
        A0 = (A + 1) + (A - 1) * cw + s; A1 = -2 * ((A - 1) + (A + 1) * cw); A2 = (A + 1) + (A - 1) * cw - s; break;
      }
      default: {  // HighShelf
        const float s = 2 * std::sqrt(A) * al;
        B0 = A * ((A + 1) + (A - 1) * cw + s); B1 = -2 * A * ((A - 1) + (A + 1) * cw); B2 = A * ((A + 1) + (A - 1) * cw - s);
        A0 = (A + 1) - (A - 1) * cw + s; A1 = 2 * ((A - 1) - (A + 1) * cw); A2 = (A + 1) - (A - 1) * cw - s; break;
      }
    }
    b0 = B0 / A0; b1 = B1 / A0; b2 = B2 / A0; a1 = A1 / A0; a2 = A2 / A0;
  }
  void bypass() { b0 = 1; b1 = b2 = a1 = a2 = 0; }
  void reset() { z1[0] = z1[1] = z2[0] = z2[1] = 0; }
  float run(float x, int c = 0) {
    const float y = b0 * x + z1[c];
    z1[c] = b1 * x - a1 * y + z2[c];
    z2[c] = b2 * x - a2 * y;
    return y;
  }
  // The magnitude response at f (for drawing the EQ).
  float magnitude(float f, float sr) const {
    const double w = 2.0 * 3.141592653589793 * f / sr;
    const double c1 = std::cos(w), s1 = std::sin(w), c2 = std::cos(2 * w), s2 = std::sin(2 * w);
    const double nr = b0 + b1 * c1 + b2 * c2, ni = -(b1 * s1 + b2 * s2);
    const double dr = 1 + a1 * c1 + a2 * c2, di = -(a1 * s1 + a2 * s2);
    return (float)std::sqrt((nr * nr + ni * ni) / std::max(dr * dr + di * di, 1e-30));
  }
};

// One-pole filters and a DC blocker.
struct OnePole {
  float a = 0, z[2] = {0, 0};
  void setLowPass(float f, float sr) { a = std::exp(-kTwoPi * clampf(f, 1.0f, sr * 0.49f) / sr); }
  float lp(float x, int c = 0) { z[c] = x + a * (z[c] - x); return z[c]; }
  float hp(float x, int c = 0) { return x - lp(x, c); }
  void reset() { z[0] = z[1] = 0; }
};
struct DcBlock {
  float r = 0.999f, x1[2] = {0, 0}, y1[2] = {0, 0};
  void set(float sr) { r = 1.0f - kTwoPi * 10.0f / sr; }
  float run(float x, int c = 0) { const float y = x - x1[c] + r * y1[c]; x1[c] = x; y1[c] = y; return y; }
  void reset() { x1[0] = x1[1] = y1[0] = y1[1] = 0; }
};

}  // namespace sd
