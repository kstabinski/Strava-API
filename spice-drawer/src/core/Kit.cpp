#include "core/Kit.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace sd {

// ---- drawer ------------------------------------------------------------------------------

Drawer::Drawer() {
  for (int i = 0; i < NumParams; ++i) p_[i] = sm_[i] = paramDef(i).def;
}

void Drawer::prepare(float sr) {
  sr_ = sr;
  tailLimit_ = (int)(0.25f * sr);
  for (FxSlot& f : fx_) f.prepare(sr);
  for (float& k : eqKey_) k = -1;
  reset();
}

void Drawer::reset() {
  for (Voice& v : voices_) v = Voice();
  for (Biquad& b : eq_) b.reset();
  for (FxSlot& f : fx_) f.reset();
  for (int i = 0; i < NumParams; ++i) sm_[i] = p_[i];
  peak_ = 0;
}

void Drawer::set(int i, float v) {
  if (i < 0 || i >= NumParams) return;
  const ParamDef& d = paramDef(i);
  p_[i] = clampf(v, d.min, d.max);
}

void Drawer::trigger(float vel, Tap tap) {
  if (gen_ == Gen::Empty) return;
  const int poly = (int)clampf(p_[Poly], 1, kMaxVoices);
  // Free voice, or the oldest; beyond the voice count, the oldest fades out quickly.
  int active = 0; Voice* oldest = nullptr; Voice* free = nullptr;
  for (Voice& v : voices_) {
    if (v.active()) { ++active; if (!oldest || v.age() > oldest->age()) oldest = &v; }
    else if (!free) free = &v;
  }
  if (active >= poly && oldest) {
    oldest->fadeOut(4);
    if (!free) {   // every voice is in use: take the oldest after a very short fade
      free = oldest;
    }
  }
  // Variation 0: every hit identical. Otherwise each hit draws its own variation.
  const uint32_t hit = p_[Variation] > 0 ? ++hits_ : 0;
  quiet_ = 0;
  free->start(p_, sample_.get(), vel, hash32(seed_ * 0x9E3779B1u + hit * 0x85EBCA77u), sr_, tap);
}

bool Drawer::sounding() const {
  for (const Voice& v : voices_) if (v.active()) return true;
  return false;
}

void Drawer::updateEq() {
  const float key[9] = {sm_[EqHp], sm_[EqLsFreq], sm_[EqLsGain], sm_[EqPkFreq], sm_[EqPkGain], sm_[EqPkQ], sm_[EqHsFreq], sm_[EqHsGain], sm_[EqLp]};
  if (std::memcmp(key, eqKey_, sizeof key) == 0) return;
  std::memcpy(eqKey_, key, sizeof key);
  if (key[0] <= 20.5f) eq_[0].bypass(); else eq_[0].set(Biquad::HighPass, key[0], 0.707f, 0, sr_);
  eq_[1].set(Biquad::LowShelf, key[1], 0.707f, key[2], sr_);
  eq_[2].set(Biquad::Peak, key[3], key[5], key[4], sr_);
  eq_[3].set(Biquad::HighShelf, key[6], 0.707f, key[7], sr_);
  if (key[8] >= 19900) eq_[4].bypass(); else eq_[4].set(Biquad::LowPass, key[8], 0.707f, 0, sr_);
}

void Drawer::eqResponse(const float* freqs, float* db, int n) {
  for (int i = EqHp; i <= EqLp; ++i) sm_[i] = p_[i];
  updateEq();
  for (int i = 0; i < n; ++i) {
    float m = 1;
    for (const Biquad& b : eq_) m *= b.magnitude(freqs[i], sr_);
    db[i] = gainToDb(m);
  }
}

void Drawer::process(float* L, float* R, int n, Tap tap) {
  std::fill(mono_, mono_ + n, 0.0f);
  std::fill(L, L + n, 0.0f);
  std::fill(R, R + n, 0.0f);
  for (Voice& v : voices_) if (v.active()) v.render(mono_, n);
  if (tap == TapFull || tap == TapEq) {
    // Smooth the bus settings once a block (about 3 ms at 48 kHz in 128-sample blocks).
    for (int i = EqHp; i < NumParams; ++i) {
      const ParamDef& d = paramDef(i);
      sm_[i] = (d.curve == Curve::Enum || d.curve == Curve::Int) ? p_[i] : sm_[i] + (p_[i] - sm_[i]) * 0.35f;
    }
    for (int i = Tune; i <= VelTone; ++i) sm_[i] = sm_[i] + (p_[i] - sm_[i]) * 0.35f;
    updateEq();
    for (int i = 0; i < n; ++i) {
      float x = mono_[i];
      for (Biquad& b : eq_) x = b.run(x);
      L[i] = R[i] = x;
    }
    if (tap == TapEq) return;
    for (int s = 0; s < kFxSlots; ++s) {
      const int base = Fx1Kind + s * (1 + kFxKnobs);
      const int kind = (int)p_[base];
      if (kind == FxOff) continue;
      float k[kFxKnobs];
      for (int j = 0; j < kFxKnobs; ++j) k[j] = fxValue(kind, j, sm_[base + 1 + j]);
      fx_[s].process(kind, k, L, R, n);
    }
    // level and an equal-power pan
    const float g = sm_[Level] <= -47.9f ? 0 : dbToGain(sm_[Level]);
    const float a = (clampf(sm_[Pan], -1, 1) + 1) * 0.25f * kPi;
    const float gl = g * std::cos(a) * 1.41421356f, gr = g * std::sin(a) * 1.41421356f;
    float pk = 0;
    for (int i = 0; i < n; ++i) {
      L[i] *= gl; R[i] *= gr;
      pk = std::max(pk, std::max(std::fabs(L[i]), std::fabs(R[i])));
    }
    peak_ = pk;
    if (pk > 2e-5f) quiet_ = 0; else if (quiet_ < (1 << 30)) quiet_ += n;
  } else {
    for (int i = 0; i < n; ++i) L[i] = R[i] = mono_[i];
  }
}

// ---- kit ---------------------------------------------------------------------------------

Kit::Kit() {
  for (int d = 0; d < kDrawers; ++d) {
    drawers_.emplace_back(new Drawer());
    drawers_.back()->setSeed(1000 + 7919u * (uint32_t)d);
  }
}

void Kit::prepare(float sr) {
  sr_ = sr;
  for (auto& d : drawers_) d->prepare(sr);
  events_.clear();
  events_.reserve(256);
}

void Kit::noteOn(int d, float vel, int offset) {
  if (d < 0 || d >= kDrawers || events_.size() >= 256) return;
  events_.push_back({d, vel, std::max(0, offset)});
}

void Kit::noteOnMidi(int note, int velocity, int offset) {
  const int d = note - kFirstNote;
  if (d >= 0 && d < kDrawers && velocity > 0) noteOn(d, velocity / 127.0f, offset);
}

void Kit::trigger(int d, float vel) {
  Drawer& dr = *drawers_[d];
  const int g = (int)dr.get(Choke);
  if (g > 0)
    for (int o = 0; o < kDrawers; ++o)
      if (o != d && (int)drawers_[o]->get(Choke) == g) drawers_[o]->choke();
  dr.trigger(vel);
}

void Kit::process(int n, float* const* busL, float* const* busR, int buses) {
  for (int b = 0; b < buses; ++b) {
    if (busL[b]) std::fill(busL[b], busL[b] + n, 0.0f);
    if (busR[b]) std::fill(busR[b], busR[b] + n, 0.0f);
  }
  std::stable_sort(events_.begin(), events_.end(), [](const Event& a, const Event& b) { return a.offset < b.offset; });
  size_t ev = 0;
  int pos = 0;
  while (pos < n) {
    while (ev < events_.size() && events_[ev].offset <= pos) { trigger(events_[ev].drawer, events_[ev].vel); ++ev; }
    int end = n;
    if (ev < events_.size()) end = std::min(end, events_[ev].offset);
    end = std::min(end, pos + kMaxBlock);
    const int len = end - pos;
    for (int d = 0; d < kDrawers; ++d) {
      Drawer& dr = *drawers_[d];
      if (!dr.busy()) continue;
      dr.process(tmpL_, tmpR_, len);
      int b = (int)dr.get(Out);
      if (b >= buses || !busL[b] || !busR[b]) b = 0;
      float* l = busL[b] + pos; float* r = busR[b] + pos;
      for (int i = 0; i < len; ++i) { l[i] += tmpL_[i]; r[i] += tmpR_[i]; }
    }
    pos = end;
  }
  // events beyond this block move to the next one
  std::vector<Event> rest;
  for (size_t i = ev; i < events_.size(); ++i) rest.push_back({events_[i].drawer, events_[i].vel, events_[i].offset - n});
  events_.swap(rest);
}

int Kit::renderHit(int d, float vel, Tap tap, float* outL, float* outR, int max) {
  if (d < 0 || d >= kDrawers) return 0;
  const Drawer& src = *drawers_[d];
  Drawer dr;
  dr.setGen(src.gen());
  for (int i = 0; i < NumParams; ++i) dr.set(i, src.get(i));
  dr.set(Variation, 0);
  dr.setSample(src.sample());
  dr.setSeed(src.seed());
  dr.prepare(sr_);
  dr.trigger(vel, tap);
  int pos = 0, quiet = 0;
  const int minLen = (int)(0.05f * sr_);
  while (pos < max) {
    const int len = std::min(kMaxBlock, max - pos);
    dr.process(outL + pos, outR + pos, len, tap);
    float pk = 0;
    for (int i = 0; i < len; ++i) pk = std::max(pk, std::max(std::fabs(outL[pos + i]), std::fabs(outR[pos + i])));
    pos += len;
    if (pk < 3e-5f && !dr.sounding()) { quiet += len; if (pos > minLen && quiet > (int)(0.03f * sr_)) break; }
    else quiet = 0;
  }
  // trim the silent end
  while (pos > 1 && std::fabs(outL[pos - 1]) < 3e-5f && std::fabs(outR[pos - 1]) < 3e-5f) --pos;
  return pos;
}

}  // namespace sd
