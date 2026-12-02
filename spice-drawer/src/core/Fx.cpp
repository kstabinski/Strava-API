#include "core/Fx.h"

#include <cmath>

namespace sd {

namespace {
const float kLineMs[8] = {31.3f, 37.9f, 41.1f, 46.7f, 53.3f, 59.9f, 67.1f, 73.7f};
const float kApMs[2] = {4.7f, 1.7f};
constexpr float kMaxScale = 1.6f;
}  // namespace

void FxSlot::prepare(float sr) {
  sr_ = sr;
  for (int i = 0; i < kLines; ++i) line_[i].assign((size_t)std::ceil(kLineMs[i] * 0.001f * kMaxScale * sr) + 4, 0.0f);
  pre_.assign((size_t)std::ceil(0.1f * sr) + 4, 0.0f);
  for (int i = 0; i < 2; ++i) ap_[i].assign((size_t)std::ceil(kApMs[i] * 0.001f * sr) + 2, 0.0f);
  dc_.set(sr);
  reset();
}

void FxSlot::reset() {
  dc_.reset();
  fast_ = slow_ = boomRe_ = boomIm_ = 0;
  boomLp_.reset(); crunchHp_.reset();
  env_ = 0; grDb_ = 0;
  driveHp_.reset(); driveLp_.reset(); inEnv_ = outEnv_ = 0;
  for (int i = 0; i < kLines; ++i) { std::fill(line_[i].begin(), line_[i].end(), 0.0f); linePos_[i] = 0; damp_[i].reset(); }
  std::fill(pre_.begin(), pre_.end(), 0.0f); prePos_ = 0;
  for (int i = 0; i < 2; ++i) { std::fill(ap_[i].begin(), ap_[i].end(), 0.0f); apPos_[i] = 0; }
}

void FxSlot::process(int kind, const float* k, float* L, float* R, int n) {
  if (kind != lastKind_) { reset(); lastKind_ = kind; }
  switch (kind) {
    case FxSaturate: {
      // Drive into a blend of a soft (tanh) and a hard curve; Color adds a bias, so even
      // harmonics, and the DC it leaves is taken out.
      const float g = dbToGain(k[0]), shape = k[1], bias = k[2] * 0.6f, out = dbToGain(k[3]), mix = k[4];
      const float tb = std::tanh(bias);
      for (int i = 0; i < n; ++i) {
        for (int c = 0; c < 2; ++c) {
          float& s = c ? R[i] : L[i];
          const float x = s * g + bias;
          const float soft = std::tanh(x) - tb;
          const float hard = clampf(x, -1, 1) - clampf(bias, -1, 1);
          const float y = dc_.run(lerp(soft, hard, shape), c) * out;
          s = lerp(s, y, mix);
        }
      }
      break;
    }
    case FxPunch: {
      // Crunch saturates the highs, Boom adds a tuned low resonance that the hit rings, and
      // Transients raises or lowers the attack (a fast envelope against a slow one).
      const float crunch = k[0], boom = k[1], bf = k[2], bdec = k[3] * 0.001f, trans = k[4], mix = k[5];
      crunchHp_.set(Biquad::HighPass, 2500, 0.707f, 0, sr_);
      boomLp_.setLowPass(bf * 1.5f, sr_);
      const float rad = t60Coef(bdec, sr_), w = kTwoPi * bf / sr_, cr = rad * std::cos(w), ci = rad * std::sin(w);
      const float boomIn = (1 - rad) * 2.0f;
      const float fa = msCoef(0.5f, sr_), fr = msCoef(25, sr_), sa = msCoef(18, sr_), srl = msCoef(160, sr_);
      for (int i = 0; i < n; ++i) {
        const float a = std::max(std::fabs(L[i]), std::fabs(R[i]));
        fast_ = a > fast_ ? a + fa * (fast_ - a) : a + fr * (fast_ - a);
        slow_ = a > slow_ ? a + sa * (slow_ - a) : a + srl * (slow_ - a);
        const float tg = clampf(std::pow((fast_ + 1e-6f) / (slow_ + 1e-6f), trans), 0.25f, 4.0f);
        const float mono = boomLp_.lp(0.5f * (L[i] + R[i]));
        const float re = boomRe_ * cr - boomIm_ * ci + mono * boomIn;
        boomIm_ = boomRe_ * ci + boomIm_ * cr;
        boomRe_ = re;
        const float b = boom * 2.5f * boomIm_;
        for (int c = 0; c < 2; ++c) {
          float& s = c ? R[i] : L[i];
          const float h = crunchHp_.run(s, c);
          float y = s * tg + crunch * (std::tanh(h * (1 + crunch * 12)) * 0.5f - h * 0.5f) + b;
          s = lerp(s, y, mix);
        }
      }
      break;
    }
    case FxGlue: {
      const float thr = k[0], ratio = k[1], atk = msCoef(k[2], sr_), rel = msCoef(k[3], sr_), makeup = k[4], mix = k[5];
      const float knee = 6, slope = 1 - 1 / ratio;
      float gr = 0;
      for (int i = 0; i < n; ++i) {
        const float a = std::max(std::fabs(L[i]), std::fabs(R[i]));
        env_ = a > env_ ? a + atk * (env_ - a) : a + rel * (env_ - a);
        const float over = gainToDb(env_) - thr;
        gr = over <= -knee / 2 ? 0 : (over >= knee / 2 ? over * slope : slope * (over + knee / 2) * (over + knee / 2) / (2 * knee));
        const float g = dbToGain(makeup - gr);
        L[i] = lerp(L[i], L[i] * g, mix);
        R[i] = lerp(R[i], R[i] * g, mix);
      }
      grDb_ = gr;
      break;
    }
    case FxDrive: {
      // An asymmetric clipper after a low cut (Body), with a tone filter after it. Dynamics brings
      // back the input's level changes that the clipping flattens.
      const float drive = 1 + k[0] * k[0] * 60, out = dbToGain(k[4]), dyn = k[3], mix = k[5];
      driveHp_.set(Biquad::HighPass, k[2], 0.707f, 0, sr_);
      driveLp_.set(Biquad::LowPass, k[1], 0.707f, 0, sr_);
      const float ea = msCoef(2, sr_), er = msCoef(60, sr_);
      for (int i = 0; i < n; ++i) {
        const float a = std::max(std::fabs(L[i]), std::fabs(R[i]));
        inEnv_ = a > inEnv_ ? a + ea * (inEnv_ - a) : a + er * (inEnv_ - a);
        float ys[2];
        for (int c = 0; c < 2; ++c) {
          const float x = driveHp_.run(c ? R[i] : L[i], c) * drive;
          const float y = x > 0 ? std::tanh(x) : std::tanh(x * 0.7f) / 0.7f * 0.9f;
          ys[c] = driveLp_.run(y, c);
        }
        const float b = std::max(std::fabs(ys[0]), std::fabs(ys[1]));
        outEnv_ = b > outEnv_ ? b + ea * (outEnv_ - b) : b + er * (outEnv_ - b);
        const float dg = lerp(1.0f, clampf((inEnv_ + 1e-4f) / (outEnv_ + 1e-4f) * 0.8f, 0, 4), dyn);
        for (int c = 0; c < 2; ++c) {
          float& s = c ? R[i] : L[i];
          s = lerp(s, dc_.run(ys[c] * dg, c) * out, mix);
        }
      }
      break;
    }
    case FxRoom: {
      const float scale = 0.25f + 1.35f * k[0], t60 = k[1], width = k[4], mix = k[5];
      const int pre = (int)std::lround(k[3] * 0.001f * sr_);
      int len[kLines]; float g[kLines];
      for (int j = 0; j < kLines; ++j) {
        len[j] = std::max(2, std::min((int)line_[j].size() - 1, (int)std::lround(kLineMs[j] * 0.001f * scale * sr_)));
        g[j] = std::pow(10.0f, -3.0f * (len[j] / sr_) / t60);
        damp_[j].setLowPass(k[2], sr_);
      }
      const int psz = (int)pre_.size();
      for (int i = 0; i < n; ++i) {
        // predelay
        pre_[prePos_] = 0.5f * (L[i] + R[i]);
        int rp = prePos_ - pre; if (rp < 0) rp += psz;
        float x = pre_[rp];
        if (++prePos_ >= psz) prePos_ = 0;
        // two diffusing all-passes
        for (int a = 0; a < 2; ++a) {
          std::vector<float>& b = ap_[a];
          const float d = b[apPos_[a]];
          const float v = x + 0.6f * d;
          b[apPos_[a]] = v;
          x = d - 0.6f * v;
          if (++apPos_[a] >= (int)b.size()) apPos_[a] = 0;
        }
        // the network: read, damp, mix through a Householder matrix, write back
        float o[kLines], d[kLines], sum = 0;
        for (int j = 0; j < kLines; ++j) {
          int r = linePos_[j] - len[j]; if (r < 0) r += (int)line_[j].size();
          o[j] = line_[j][r];
          d[j] = damp_[j].lp(o[j]);
          sum += d[j];
        }
        sum *= 2.0f / kLines;
        float wl = 0, wr = 0;
        for (int j = 0; j < kLines; ++j) {
          const float in = x * ((j & 1) ? -0.35f : 0.35f);
          line_[j][linePos_[j]] = in + (d[j] - sum) * g[j];
          if (++linePos_[j] >= (int)line_[j].size()) linePos_[j] = 0;
          if (j & 1) wr += o[j] * ((j & 2) ? -1.f : 1.f); else wl += o[j] * ((j & 2) ? -1.f : 1.f);
        }
        wl *= 0.5f; wr *= 0.5f;
        const float m = 0.5f * (wl + wr), s = 0.5f * (wl - wr) * width;
        L[i] = L[i] * (1 - mix * 0.5f) + (m + s) * mix;
        R[i] = R[i] * (1 - mix * 0.5f) + (m - s) * mix;
      }
      break;
    }
    default: break;
  }
}

}  // namespace sd
