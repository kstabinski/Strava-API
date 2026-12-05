#include "Engine.h"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace wr {

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr int kSize = kTableSize;
constexpr double kFadeSec = 0.03;

double clamp(double x, double lo, double hi) { return std::min(hi, std::max(lo, x)); }

double lfoBasic(Shape shape, double ph, double sh) {
    switch (shape) {
        case Shape::Tri: return 1 - 4 * std::abs(ph - 0.5);
        case Shape::Saw: return 2 * ph - 1;
        case Shape::Square: return ph < 0.5 ? 1 : -1;
        case Shape::Random: return sh;
        default: return std::sin(2 * kPi * ph);
    }
}

double lookup(const std::vector<float>& arr, double x) {
    const int n = int(arr.size()) - 1;
    const double f = std::min(double(n), std::max(0.0, x * n));
    const int i = std::min(n - 1, int(std::floor(f)));
    const double t = f - i;
    return arr[i] + t * (double(arr[i + 1]) - arr[i]);
}
}  // namespace

// ---- effects building blocks ---------------------------------------------------------------
double Engine::Ring::read(double d) const {   // d samples ago (fractional)
    double r = w - 1 - d;
    while (r < 0) r += n;
    const int i = int(std::floor(r));
    const double t = r - i, a = b[i % n], c = b[(i + 1) % n];
    return a + t * (c - a);
}
double Engine::Comb::run(double x, double fb, double damp) {
    const double y = b[i];
    z = y * (1 - damp) + z * damp;
    b[i] = float(x + z * fb);
    i = (i + 1) % int(b.size());
    return y;
}
double Engine::Allpass::run(double x) {
    const double y = b[i];
    b[i] = float(x + y * 0.5);
    i = (i + 1) % int(b.size());
    return y - x;
}

Engine::Engine(double sampleRate, uint32_t seed) : sr_(sampleRate), p_(Params::init()), rng_(seed) {
    const double s = sr_ / 44100;
    chL_.init(int(std::ceil(sr_ * 0.05)));
    dlL_.init(int(std::ceil(sr_ * 2.6)));
    dlR_.init(int(std::ceil(sr_ * 2.6)));
    flL_.init(int(std::ceil(sr_ * 0.01)));
    flR_.init(int(std::ceil(sr_ * 0.01)));
    tpL_.init(int(std::ceil(sr_ * 0.02)));
    tpR_.init(int(std::ceil(sr_ * 0.02)));
    rvPre_.init(int(std::ceil(sr_ * 0.21)));
    const int combs[8] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617}, aps[4] = {556, 441, 341, 225};
    auto len = [](double v) { return std::max(1, int(std::floor(v + 0.5))); };
    for (int k = 0; k < 8; ++k) { rvL_[k].b.assign(len(combs[k] * s), 0.0f); rvR_[k].b.assign(len((combs[k] + 23) * s), 0.0f); }
    for (int k = 0; k < 4; ++k) { apL_[k].b.assign(len(aps[k] * s), 0.0f); apR_[k].b.assign(len((aps[k] + 23) * s), 0.0f); }
    stack_.reserve(128);
}

void Engine::setTables(const TableSet& t) {
    for (int k = 0; k < kNumOscs; ++k) {
        retired_.tables[k] = std::move(old_[k]);
        old_[k] = std::move(tables_[k]);
        tables_[k] = t[k];
        fade_[k] = old_[k] ? 1 : 0;
    }
}

void Engine::setCurves(CurvesPtr c) {
    retired_.curves = std::move(curves_);
    curves_ = std::move(c);
}

bool Engine::Retired::empty() const {
    if (curves) return false;
    for (const auto& t : tables) if (t) return false;
    return true;
}

Engine::Retired Engine::takeRetired() {
    Retired out;
    std::swap(out, retired_);
    return out;
}

// ---- modulation ----------------------------------------------------------------------------
double Engine::envStep(Env& e, const EnvParams& p, bool gate, double sr) {
    // stage 0 off, 1 attack, 2 decay, 3 sustain, 4 release
    switch (e.stage) {
        case 1: e.level += 1 / std::max(1.0, p.a * sr); if (e.level >= 1) { e.level = 1; e.stage = 2; } break;
        case 2: e.level = p.s + (e.level - p.s) * std::exp(-4.6 / std::max(1.0, p.d * sr)); if (std::abs(e.level - p.s) < 1e-4) { e.level = p.s; e.stage = 3; } break;
        case 3: e.level = p.s; break;
        case 4: e.level *= std::exp(-4.6 / std::max(1.0, p.r * sr)); if (e.level < 1e-4) { e.level = 0; e.stage = 0; } break;
    }
    if (!gate && e.stage > 0 && e.stage < 4) e.stage = 4;
    return e.level;
}

double Engine::lfoRate(const LfoParams& L, double bpm) const {
    // Synced: a note value at the tempo, or "Activity", one cycle over the activity's moving time
    // (an activity without times keeps the free rate).
    if (!L.sync) return L.rate;
    if (L.div == kDivActivity) return curves_ && curves_->totalSecs > 0 ? 1 / curves_->totalSecs : L.rate;
    return bpm / 60 / divBeats(L.div);
}

// An oscillator's wave used as an LFO shape: Wander/Heading/Hills at the current position (brought
// to full level), Longitude/Elevation/Latitude as their whole-run cycle. The position is where the
// sound is (the last block's, with any LFO, envelope or mod wheel on Position), so a section wave
// changes shape as Position moves. The oscillator's Warp shapes it too, as its picture shows: one
// cycle of the table, warped, with an FM, ring or AM source at its pitch relative to this
// oscillator, starting together.
double Engine::shapeAt() const { return std::min(1.0, std::max(0.0, shapePos_ >= 0 ? shapePos_ : pos_)); }

double Engine::tableAt(int k, double x) const {   // the table's wave at x (0..1) and the position, before its level
    const OscTable* tab = tables_[k].get();
    const int l = 3, sz = kSize >> l;
    const float* t = tab->levels[l].data();
    const int frames = tab->frames;
    const double fp = shapeAt() * (frames - 1);
    const int f0 = std::min(int(std::floor(fp)), std::max(0, frames - 2));
    const double ff = frames > 1 ? fp - f0 : 0;
    const int f1 = frames > 1 ? f0 + 1 : f0;
    const double y = x * sz;
    const int a = int(std::floor(y)) % sz, c = (a + 1) % sz;
    const double fr = y - std::floor(y);
    const double s0 = t[f0 * sz + a] + fr * (double(t[f0 * sz + c]) - t[f0 * sz + a]);
    const double s1 = t[f1 * sz + a] + fr * (double(t[f1 * sz + c]) - t[f1 * sz + a]);
    return s0 + ff * (s1 - s0);
}

double Engine::tableGain(int k) const {   // Wander/Heading/Hills are brought to full level at every position
    if (k >= 3) return 1;
    const OscTable* tab = tables_[k].get();
    const int frames = tab->frames;
    const double fp = shapeAt() * (frames - 1);
    const int f0 = std::min(int(std::floor(fp)), std::max(0, frames - 2));
    const double ff = frames > 1 ? fp - f0 : 0;
    const int f1 = frames > 1 ? f0 + 1 : f0;
    return tab->gain[f0] + ff * (double(tab->gain[f1]) - tab->gain[f0]);
}

double Engine::plainWave(int k, double ph) const {
    if (!tables_[k]) return 0;
    return std::max(-1.0, std::min(1.0, tableAt(k, ph) * tableGain(k)));
}

// Noise as a Warp source, drawn as a wave (the displays and the wave LFOs): random steps joined
// by lines, the same every cycle, more of them the brighter Color is. The same in the website's preview.
static double noiseCycle(double ph, double color) {
    const int n = int(std::lround(8 + 248 * color * color));
    const double x = (ph - std::floor(ph)) * n;
    const int i = int(x);
    auto at = [n](int j) {
        uint32_t h = uint32_t(j % n) * 2654435761u;
        h ^= h >> 15; h *= 0x2c1b3c6du; h ^= h >> 12; h *= 0x297a2d39u; h ^= h >> 15;
        return double(h) / 2147483647.5 - 1;
    };
    return at(i) + (x - i) * (at(i + 1) - at(i));
}

double Engine::waveValue(int k, double ph) const {
    if (!tables_[k]) return 0;
    const OscParams& o = p_.osc[size_t(k)];
    const Warp wm = o.warpAmt > 0 ? o.warp : Warp::Off;
    if (wm == Warp::Off) return plainWave(k, ph);
    const double wa = o.warpAmt;
    double mod = 0;
    if (wm == Warp::FM || wm == Warp::Ring || wm == Warp::AM) {
        const double at = shapeAt();
        const double nph = ph - (k >= 3 ? at : 0), semis = o.oct * 12 + o.semi + o.fine / 100;   // where in the note's cycle
        if (o.warpSrc == 7) mod = noiseCycle(nph, p_.noise.color);
        else if (o.warpSrc == 6) mod = std::sin(2 * kPi * nph * std::pow(2.0, (p_.sub.oct * 12 - semis) / 12));
        else {
            const OscParams& s = p_.osc[size_t(o.warpSrc)];
            const double r = std::pow(2.0, (s.oct * 12 + s.semi + s.fine / 100 - semis) / 12);
            double y = nph * r + (o.warpSrc >= 3 ? at : 0);
            y -= std::floor(y);
            mod = plainWave(o.warpSrc, y);
        }
    }
    double x = ph;
    if (wm == Warp::Sync) { x *= 1 + 7 * wa; x -= std::floor(x); }
    else if (wm == Warp::Bend) { const double e = 1 + 3 * wa; x = x < 0.5 ? 0.5 * std::pow(2 * x, e) : 1 - 0.5 * std::pow(2 - 2 * x, e); }
    else if (wm == Warp::Quantize) { const double q = std::round(std::pow(2.0, 8 - 6 * wa)); x = std::floor(x * q) / q; }
    else if (wm == Warp::FM) { x += wa * 1.5 * mod; x -= std::floor(x); }
    double s = tableAt(k, x);
    if (wm == Warp::Mirror && ph >= 0.5) s += wa * (-tableAt(k, 1 - ph) - s);
    else if (wm == Warp::Ring) s += wa * (s * mod - s);
    else if (wm == Warp::AM) s += wa * (s * (0.5 + 0.5 * mod) - s);
    return std::max(-1.0, std::min(1.0, s * tableGain(k)));
}

double Engine::shapeValue(const LfoParams& L, double ph, double sh) const {
    if (L.shape >= Shape::W0 && L.shape <= Shape::W5) return waveValue(int(L.shape) - int(Shape::W0), ph);
    if (L.shape >= Shape::HeartRate && L.shape <= Shape::Grade) {
        // a metric over the whole activity, lowest -1 to highest +1
        if (!curves_) return 0;
        const auto& c = L.shape == Shape::HeartRate ? curves_->hr : L.shape == Shape::Cadence ? curves_->cad : L.shape == Shape::Pace ? curves_->pace
                      : L.shape == Shape::Power ? curves_->pwr : curves_->grade;
        return c.size() >= 2 ? lookup(c, ph) * 2 - 1 : 0;
    }
    if (isSectionMetric(L.shape)) return sectionMetric(L.shape, ph);
    return lfoBasic(L.shape, ph, sh);
}

// ---- section metrics ---------------------------------------------------------------------
// The metric window: how much of the activity a section metric spans. Five times Grain (bodies
// change slower than roads turn), at least 5% of the activity, at most all of it.
double Engine::metricWindow() const { return std::min(1.0, std::max(0.05, 5 * p_.grain)); }

namespace {
// A section of arr: from start, w long, read at ph, with the line between its ends taken out.
double detrended(const std::vector<float>& arr, double start, double w, double ph) {
    const double a = lookup(arr, start), b = lookup(arr, start + w);
    return lookup(arr, start + ph * w) - (a + ph * (b - a));
}
}  // namespace

void Engine::refreshMetrics() {
    const double w = metricWindow();
    MetricCache& m = metrics_;
    if (m.curves == curves_.get() && m.window == w) return;
    m.curves = curves_.get();
    m.window = w;
    m.secScale.fill(0);
    if (!curves_) return;
    const std::vector<float>* src[5] = {&curves_->hr, &curves_->cad, &curves_->pace, &curves_->pwr, &curves_->grade};
    // The biggest swing of any section in the run becomes full scale: a calm stretch stays calm.
    for (int k = 0; k < 5; ++k) {
        const std::vector<float>& c = *src[k];
        if (c.size() < 2) continue;
        double big = 0;
        for (int f = 0; f < 96; ++f) {
            const double start = (f / 95.0) * (1 - w);
            for (int j = 1; j < 48; ++j) big = std::max(big, std::abs(detrended(c, start, w, j / 48.0)));
        }
        m.secScale[size_t(k)] = big > 1e-9 ? 1 / big : 0.0;
    }
}

double Engine::sectionMetric(Shape s, double ph) const {
    const int k = int(s) - int(Shape::SecHeartRate);
    const MetricCache& m = metrics_;
    if (!curves_ || m.curves != curves_.get()) return 0;
    const std::vector<float>* src[5] = {&curves_->hr, &curves_->cad, &curves_->pace, &curves_->pwr, &curves_->grade};
    const std::vector<float>& arr = *src[k];
    const double scale = m.secScale[size_t(k)];
    if (arr.size() < 2 || scale == 0) return 0;
    const double w = m.window, start = shapeAt() * (1 - w);   // the section at Position, as the oscillators' frames
    return std::max(-1.0, std::min(1.0, detrended(arr, start, w, ph) * scale));
}

// ---- notes ---------------------------------------------------------------------------------
int Engine::limit() const {
    int n = 1;
    if (isPoly()) n = p_.voices == VoiceMode::Poly6 ? 6 : p_.voices == VoiceMode::Poly4 ? 4 : 8;
    return std::max(1, std::min({kMaxVoices, n, p_.cap > 0 ? p_.cap : kMaxVoices}));
}

void Engine::trigger(Voice& v, double vel, bool retrigger) {
    v.vel = vel; v.gate = true; v.age = clock_++;
    if (!retrigger) return;
    for (size_t i = 0; i < v.slop.size(); ++i) { v.slop[i] = rnd() * 2 - 1; v.drift[i] = v.driftTo[i] = rnd() * 2 - 1; }
    v.cutSlop = rnd() * 2 - 1;
    v.e1.stage = 1; v.e2.stage = 1; v.e3.stage = 1;
    for (int i = 0; i < 8; ++i) { v.lfoPh[i] = 0; v.lfoSH[i] = rnd() * 2 - 1; v.lfoBack[i] = false; }
    if (!v.active) {
        v.e1.level = 0; v.e2.level = 0; v.e3.level = 0; v.f.fill(0); v.lad.fill(0); v.comb.fill(0); v.combW = 0; v.subPh = 0;
        for (int k = 0; k < 6; ++k) for (int u = 0; u < kMaxUni; ++u) v.ph[k][u] = k < 3 ? rnd() : 0;
        v.mph.fill(0);
    }
    v.active = true;
}

void Engine::noteOn(int note, double vel) {
    const double glide = p_.glide;
    if (!isPoly()) {
        // One voice, last-note priority. Legato: overlapping notes slide without restarting envelopes.
        stack_.erase(std::remove(stack_.begin(), stack_.end(), note), stack_.end());
        if (stack_.size() < stack_.capacity()) stack_.push_back(note);
        Voice& v = voices_[0];
        const bool held = v.active && v.gate;
        const double from = v.active ? v.note + v.slide : lastNote_;
        v.slide = glide > 0 && from >= 0 && (p_.voices == VoiceMode::Mono || held) ? from - note : 0;
        v.note = note; lastNote_ = note;
        trigger(v, vel, !(p_.voices == VoiceMode::Legato && held));
        for (int i = 1; i < kMaxVoices; ++i) voices_[i].gate = false;
        return;
    }
    const int n = limit();
    Voice* v = nullptr;
    for (int i = 0; i < n && !v; ++i) if (voices_[i].active && voices_[i].note == note) v = &voices_[i];
    for (int i = 0; i < n && !v; ++i) if (!voices_[i].active) v = &voices_[i];
    if (!v) { v = &voices_[0]; for (int i = 1; i < n; ++i) if (voices_[i].age < v->age) v = &voices_[i]; }
    // Glide starts from wherever the most recent note is sounding right now (mid-slide included).
    double from = lastNote_;
    const Voice* newest = nullptr;
    for (const auto& x : voices_) if (x.active && x.gate && (!newest || x.age > newest->age)) newest = &x;
    if (newest) from = newest->note + newest->slide;
    v->slide = glide > 0 && from >= 0 ? from - note : 0;
    v->note = note; lastNote_ = note;
    trigger(*v, vel, true);
}

void Engine::noteOff(int note) {
    if (!isPoly()) {
        stack_.erase(std::remove(stack_.begin(), stack_.end(), note), stack_.end());
        Voice& v = voices_[0];
        if (v.note != note) return;
        if (!stack_.empty()) {   // fall back to the last note still held, sliding if glide is on
            const int nn = stack_.back();
            v.slide = p_.glide > 0 ? v.note + v.slide - nn : 0;
            v.note = nn; lastNote_ = nn;
        } else v.gate = false;
        return;
    }
    for (auto& v : voices_) if (v.active && v.note == note) v.gate = false;
}

void Engine::allOff() {
    stack_.clear();
    for (auto& v : voices_) v.gate = false;
}

// ---- audio ---------------------------------------------------------------------------------
void Engine::process(float* left, float* right, int n) {
    for (int done = 0; done < n;) {
        const int N = std::min(kBlock, n - done);
        processBlock(left + done, right + done, N);
        done += N;
    }
}

void Engine::processBlock(float* L, float* R, int N) {
    std::fill(L, L + N, 0.0f);
    std::fill(R, R + N, 0.0f);
    if (!hasParams_) return;
    const Params& p = p_;
    const double sr = sr_, blockSec = N / sr, bpm = p.bpm > 0 ? p.bpm : 120;

    refreshMetrics();   // (cheap unless the activity or the metric window changed)

    // Smooth Position (about 20 ms) so turning it doesn't zipper.
    pos_ += (p.pos - pos_) * (1 - std::exp(-blockSec / 0.02));

    // Free-running LFOs (once per block); key-synced ones run per voice below.
    Mod globalMod{};
    globalMod[0] = wheel_ * 0.5;
    for (int i = 0; i < 4; ++i) {
        const LfoParams& Lf = p.lfo[i];
        if (Lf.retrig) continue;
        const double prev = lfoPh_[i];
        lfoPh_[i] = std::fmod(prev + lfoRate(Lf, bpm) * blockSec, 1.0);
        if (lfoPh_[i] < prev) { lfoSH_[i] = rnd() * 2 - 1; lfoBack_[i] = !lfoBack_[i]; }
        if (directDest(Lf.dest) && Lf.amt != 0) globalMod[int(Lf.dest) - 1] += Lf.amt * shapeValue(Lf, mirrored(Lf, lfoPh_[i], lfoBack_[i]), lfoSH_[i]);
    }

    // Velocity sensitivity: amp (0..1) and cutoff (0..1: the softest note is up to 4 octaves darker).
    const double velAmp = p.vel.amp, velCut = p.vel.cut;
    const double analog = p.analog, driftK = 1 - std::exp(-blockSec / 0.35), retarget = blockSec / 0.6;
    const double glideK = p.glide > 0 ? std::exp(-blockSec / (p.glide / 4.6)) : 0;
    const double nzA = 0.02 + 0.98 * p.noise.color * p.noise.color, nzG = std::min(8.0, std::sqrt((2 - nzA) / nzA)) * 0.6;
    for (int k = 0; k < 6; ++k) if (fade_[k] > 0) fade_[k] = std::max(0.0, fade_[k] - blockSec / kFadeSec);

    double shownPos = clamp(pos_ + globalMod[0], 0, 1);
    int64_t newest = -1;
    Voice* newestV = nullptr;

    for (auto& v : voices_) {
        if (!v.active) continue;
        double* bl = bufL_.data();
        double* br = bufR_.data();
        std::fill(bl, bl + N, 0.0);
        std::fill(br, br + N, 0.0);

        // Mod envelope (per voice, at 1/16 of the sample rate) and key-synced LFOs.
        double e2 = 0, e3 = 0;
        for (int i = 0; i < N; i += 16) { e2 = envStep(v.e2, p.env2, v.gate, sr / 16); e3 = envStep(v.e3, p.env3, v.gate, sr / 16); }
        Mod mod = globalMod;
        if (directDest(p.env2.dest)) mod[int(p.env2.dest) - 1] += p.env2.amt * e2;
        if (directDest(p.env3.dest)) mod[int(p.env3.dest) - 1] += p.env3.amt * e3;
        for (int i = 0; i < 4; ++i) {
            const LfoParams& Lf = p.lfo[i];
            if (!Lf.retrig) continue;
            const double prev = v.lfoPh[i];
            v.lfoPh[i] = std::fmod(prev + lfoRate(Lf, bpm) * blockSec, 1.0);
            if (v.lfoPh[i] < prev) { v.lfoSH[i] = rnd() * 2 - 1; v.lfoBack[i] = !v.lfoBack[i]; }
            if (directDest(Lf.dest) && Lf.amt != 0) mod[int(Lf.dest) - 1] += Lf.amt * shapeValue(Lf, mirrored(Lf, v.lfoPh[i], v.lfoBack[i]), v.lfoSH[i]);
        }
        const double mPos = mod[0], mCut = mod[1], mRes = mod[2], mPitch = mod[3], mVol = mod[4], mPan = mod[5];

        const double pos = clamp(pos_ + mPos, 0, 1);
        const double packW = p.pack * p.pack * 0.08;   // Pack: how far apart the copies read (squared: fine control near 0)
        if (v.age > newest) { newest = v.age; shownPos = pos; newestV = &v; }
        v.slide *= glideK;
        if (analog > 0) for (size_t i = 0; i < v.drift.size(); ++i) {
            if (rnd() < retarget) v.driftTo[i] = rnd() * 2 - 1;
            v.drift[i] += (v.driftTo[i] - v.drift[i]) * driftK;
        }
        const double baseSemi = v.note + v.slide - 69 + bend_ + mPitch * 12;

        // Warp: an oscillator used for FM, ring or AM (even one switched off) runs as a modulator:
        // its wave at full level and its own pitch (no unison or analog), from the start of the note.
        // The sub and the noise can be modulators too, whatever their levels.
        int needMod = 0;
        for (int k = 0; k < 6; ++k) {
            const OscParams& o = p.osc[k];
            if (o.on && o.level > 0 && o.warpAmt > 0 && (o.warp == Warp::FM || o.warp == Warp::Ring || o.warp == Warp::AM)) needMod |= 1 << o.warpSrc;
        }
        for (int s = 0; s < 8; ++s) {
            if (!(needMod & (1 << s))) continue;
            double* mb = modBuf_[size_t(s)].data();
            if (s == 7) {
                // The noise: its own (mono) white noise through the Color low-pass, about as loud
                // as a wave, whatever the Color.
                const double gm = std::sqrt((2 - nzA) / nzA) * 0.87;
                double y = v.mph[7];
                for (int i = 0; i < N; ++i) { y += nzA * (rnd() * 2 - 1 - y); mb[i] = std::max(-1.0, std::min(1.0, y * gm)); }
                v.mph[7] = y;
                continue;
            }
            if (s == 6) {
                const double inc = 440 * std::pow(2.0, (baseSemi + p.sub.oct * 12) / 12) / sr;
                double ph = v.mph[6];
                for (int i = 0; i < N; ++i) { mb[i] = std::sin(2 * kPi * ph); ph += inc; if (ph >= 1) ph -= 1; }
                v.mph[6] = ph;
                continue;
            }
            const OscParams& o = p.osc[s];
            const OscTable* tab = tables_[s].get();
            if (!tab) { std::fill(mb, mb + N, 0.0); continue; }
            const int frames = tab->frames;
            const double fp = pos * (frames - 1);
            const int f0 = std::min(int(std::floor(fp)), std::max(0, frames - 2));
            const double ff = frames > 1 ? fp - f0 : 0;
            const int f1 = frames > 1 ? f0 + 1 : f0;
            const double g = s < 3 ? tab->gain[f0] + ff * (double(tab->gain[f1]) - tab->gain[f0]) : 1;
            const double phaseOff = s >= 3 ? pos : 0;
            const double freq = 440 * std::pow(2.0, (baseSemi + o.oct * 12 + o.semi + o.fine / 100) / 12), inc = freq / sr;
            const int l = int(std::min(double(kLevels - 1), std::max(0.0, std::ceil(std::log2(std::max(1e-9, (1024 * freq) / (sr / 2)))))));
            const int sz = kSize >> l;
            const float* t = tab->levels[l].data();
            const int b0 = f0 * sz, b1 = f1 * sz;
            double ph = v.mph[size_t(s)];
            for (int i = 0; i < N; ++i) {
                double x = ph + phaseOff;
                x -= std::floor(x);
                x *= sz;
                const int a = int(x);
                const double fr = x - a;
                const int c = a + 1 == sz ? 0 : a + 1;
                const double s0 = t[b0 + a] + fr * (double(t[b0 + c]) - t[b0 + a]);
                double w = s0;
                if (b1 != b0) { const double s1 = t[b1 + a] + fr * (double(t[b1 + c]) - t[b1 + a]); w = s0 + ff * (s1 - s0); }
                mb[i] = std::max(-1.0, std::min(1.0, w * g));
                ph += inc; if (ph >= 1) ph -= 1;
            }
            v.mph[size_t(s)] = ph;
        }

        for (int k = 0; k < 6; ++k) {
            const OscParams& o = p.osc[k];
            const OscTable* tab = tables_[k].get();
            if (!o.on || !tab || o.level <= 0) continue;
            // Warp, set up once per block: Sync up to 8x, Bend's curve, Quantize's steps.
            const Warp wm = o.warpAmt > 0 ? o.warp : Warp::Off;
            const double wa = o.warpAmt, syncR = 1 + 7 * wa, bendE = 1 + 3 * wa, qN = std::round(std::pow(2.0, 8 - 6 * wa));
            const double* mb = wm == Warp::FM || wm == Warp::Ring || wm == Warp::AM ? modBuf_[size_t(o.warpSrc)].data() : nullptr;
            // Bend's curve, as a table (a power per sample costs too much): 256 steps, read between them.
            if (wm == Warp::Bend)
                for (int j = 0; j <= kBendSteps; ++j) {
                    const double x = double(j) / kBendSteps;
                    bendT_[size_t(j)] = x < 0.5 ? 0.5 * std::pow(2 * x, bendE) : 1 - 0.5 * std::pow(2 - 2 * x, bendE);
                }
            const int U = std::max(1, std::min(kMaxUni, o.uni));
            const int frames = tab->frames;
            const double phaseOff = k >= 3 ? pos : 0;   // route oscillators: position sets the phase
            const OscTable* old = fade_[k] > 0 ? old_[k].get() : nullptr;
            const double fade = fade_[k];
            auto& uniPhases = v.ph[k];
            for (int u = 0; u < U; ++u) {
                const double spreadPos = U > 1 ? (2.0 * u) / (U - 1) - 1 : 0;
                const int j = k * kMaxUni + u;
                // Pack: on the section oscillators, each unison copy, and each note by its pitch, reads
                // a little further along the route (at 100%, copies spread over 8% of it, and two
                // octaves apart is 8% too), like runners in a pack. Reflected at the ends.
                double upos = pos;
                if (k < 3 && packW > 0) {
                    upos = pos + packW * (spreadPos + (v.note - 60) / 24.0);
                    if (upos < 0) upos = -upos;
                    if (upos > 1) upos = 2 - upos;
                    upos = clamp(upos, 0, 1);
                }
                const double fp = upos * (frames - 1);
                const int f0 = std::min(int(std::floor(fp)), std::max(0, frames - 2));
                const double ff = frames > 1 ? fp - f0 : 0;
                const int f1 = frames > 1 ? f0 + 1 : f0;
                // Ingredient frames are always brought to full level, so every stretch of road plays as loud.
                const double g = (k < 3 ? tab->gain[f0] + ff * (double(tab->gain[f1]) - tab->gain[f0]) : 1) * o.level / std::sqrt(double(U));
                // Analog: up to ±6 cents fixed per note and ±10 cents of slow drift at 100%.
                const double semis = baseSemi + o.oct * 12 + o.semi + o.fine / 100 + spreadPos * o.detune * 0.5 + analog * (v.slop[j] * 0.06 + v.drift[j] * 0.1);
                const double freq = 440 * std::pow(2.0, semis / 12), inc = freq / sr;
                // Pick the biggest band-limited table whose top harmonic stays under Nyquist.
                // (Sync plays the wave up to 8x faster: a smoother table keeps it from aliasing.)
                const double steep = wm == Warp::Sync ? syncR : wm == Warp::Bend ? bendE : 1;   // how much faster the warp plays the wave, at most
                const int l = int(std::min(double(kLevels - 1), std::max(0.0, std::ceil(std::log2(std::max(1e-9, (1024 * freq * steep) / (sr / 2)))))));
                const int sz = kSize >> l;
                const float* t = tab->levels[l].data();
                const int b0 = f0 * sz, b1 = f1 * sz;
                const float* ot = old ? old->levels[l].data() : nullptr;
                const double ofp = old ? upos * (old->frames - 1) : 0;
                const int of0 = old ? std::min(int(std::floor(ofp)), std::max(0, old->frames - 2)) : 0;
                const double off = old && old->frames > 1 ? ofp - of0 : 0;
                const int ob0 = of0 * sz, ob1 = (old && old->frames > 1 ? of0 + 1 : of0) * sz;
                const double pan = clamp(o.pan + spreadPos * o.spread + mPan, -1, 1);
                const double gl = g * std::cos((pan + 1) * kPi / 4), gr = g * std::sin((pan + 1) * kPi / 4);
                double ph = uniPhases[u], fd = fade;
                const double fdStep = blockSec / kFadeSec / N;
                for (int i = 0; i < N; ++i) {
                    double x = ph + phaseOff;
                    x -= std::floor(x);
                    // Warp: where in the wave to read.
                    if (wm == Warp::Sync) { x *= syncR; x -= std::floor(x); }
                    else if (wm == Warp::Bend) { const double y = x * kBendSteps; const int j = int(y); x = bendT_[size_t(j)] + (y - j) * (bendT_[size_t(j) + 1] - bendT_[size_t(j)]); }
                    else if (wm == Warp::Quantize) x = std::floor(x * qN) / qN;
                    else if (wm == Warp::FM) { x += wa * 1.5 * mb[i]; x -= std::floor(x); }
                    x *= sz;
                    const int a = int(x);
                    const double fr = x - a;
                    const int c = a + 1 == sz ? 0 : a + 1;
                    const double s0 = t[b0 + a] + fr * (double(t[b0 + c]) - t[b0 + a]);
                    double s = s0;
                    if (b1 != b0) { const double s1 = t[b1 + a] + fr * (double(t[b1 + c]) - t[b1 + a]); s = s0 + ff * (s1 - s0); }
                    if (ot && fd > 0) {
                        const double o0 = ot[ob0 + a] + fr * (double(ot[ob0 + c]) - ot[ob0 + a]);
                        const double o1 = ot[ob1 + a] + fr * (double(ot[ob1 + c]) - ot[ob1 + a]);
                        s = s * (1 - fd) + (o0 + off * (o1 - o0)) * fd;
                        fd -= fdStep;
                    }
                    // Warp: Mirror plays the second half as the first, backward and upside down (so the
                    // wave stays balanced around zero), blended in by the amount.
                    if (wm == Warp::Mirror && x >= 0.5 * sz) {
                        double y = sz - x;
                        if (y >= sz) y -= sz;
                        const int ma = int(y);
                        const double mf = y - ma;
                        const int mc = ma + 1 == sz ? 0 : ma + 1;
                        const double m0 = t[b0 + ma] + mf * (double(t[b0 + mc]) - t[b0 + ma]);
                        double m = m0;
                        if (b1 != b0) { const double m1 = t[b1 + ma] + mf * (double(t[b1 + mc]) - t[b1 + ma]); m = m0 + ff * (m1 - m0); }
                        s += wa * (-m - s);
                    }
                    // Warp: ring and AM multiply by the modulator.
                    if (wm == Warp::Ring) s += wa * (s * mb[i] - s);
                    else if (wm == Warp::AM) s += wa * (s * (0.5 + 0.5 * mb[i]) - s);
                    bl[i] += s * gl; br[i] += s * gr;
                    ph += inc; if (ph >= 1) ph -= 1;
                }
                uniPhases[u] = ph;
            }
        }

        // Sub: a sine one or two octaves down, in the center. Noise: white through a one-pole
        // low-pass (Color), separate left and right so it sounds wide.
        if (p.sub.level > 0) {
            const double inc = 440 * std::pow(2.0, (baseSemi + p.sub.oct * 12) / 12) / sr, gs = p.sub.level * 0.7;
            double ph = v.subPh;
            for (int i = 0; i < N; ++i) { const double s = std::sin(2 * kPi * ph) * gs; bl[i] += s; br[i] += s; ph += inc; if (ph >= 1) ph -= 1; }
            v.subPh = ph;
        }
        if (p.noise.level > 0) {
            const double gn = p.noise.level * nzG * 0.5;
            for (int i = 0; i < N; ++i) {
                v.nzL += nzA * (rnd() * 2 - 1 - v.nzL);
                v.nzR += nzA * (rnd() * 2 - 1 - v.nzR);
                bl[i] += v.nzL * gn; br[i] += v.nzR * gn;
            }
        }

        // Filter.
        const auto& F = p.filter;
        if (F.type != FilterType::Off) {
            // Analog: each voice's cutoff is off by up to a third of an octave at 100%.
            const double cutoff = std::min(sr * 0.45, std::max(20.0, F.cutoff * std::pow(2.0, (F.keytrack * (v.note - 60)) / 12 + mCut * 6 + analog * v.cutSlop / 3 + velCut * 4 * (v.vel - 1))));
            const double res = std::min(0.98, std::max(0.0, F.res + mRes));
            v.cut = cutoff; v.res = std::min(1.0, res);
            auto& st = v.f;
            if (F.type == FilterType::Ladder) {
                // Moog-style ladder: four one-pole stages, with the resonance fed back through a tanh, so
                // it thickens when driven, loses some low end as resonance rises and can sing at the top.
                const double gw = std::tan(kPi * cutoff / sr), G = gw / (1 + gw), k = res * 4.1, drive = 1 + F.drive * 4, comp = 1 + k * 0.45;
                for (int ch = 0; ch < 2; ++ch) {
                    double* buf = ch ? br : bl;
                    const int o = ch * 4;
                    double y4 = v.lad[ch];
                    for (int i = 0; i < N; ++i) {
                        double x = std::tanh(buf[i] * drive - k * y4);
                        for (int s = 0; s < 4; ++s) { const double vv = (x - st[o + s]) * G, y = vv + st[o + s]; st[o + s] = y + vv; x = y; }
                        y4 = x;
                        buf[i] = y4 * comp / drive;
                    }
                    v.lad[ch] = y4;
                }
            } else if (F.type == FilterType::Comb) {
                // Comb: a delay one period of the cutoff long, fed back by Resonance through a gentle
                // low-pass (so its harmonics fade from the top), mixed with its input. Key track at 100%
                // makes it follow the note: plucked, metallic, hollow.
                const double D = std::min(double(kComb - 2), std::max(2.0, sr / cutoff)), g = res * 0.97, out = 0.5 * (1 - 0.8 * g);
                const double drive = 1 + F.drive * 8;
                const int w0 = v.combW;
                for (int ch = 0; ch < 2; ++ch) {
                    double* buf = ch ? br : bl;
                    double* line = v.comb.data() + ch * kComb;
                    const int j = ch * 4;
                    int w = w0;
                    for (int i = 0; i < N; ++i) {
                        const double x = F.drive > 0 ? std::tanh(buf[i] * drive) / std::tanh(drive) : buf[i];
                        double rp = w - D; if (rp < 0) rp += kComb;
                        const int i0 = int(std::floor(rp)), i1 = i0 + 1 == kComb ? 0 : i0 + 1;
                        const double fr = rp - i0, d = line[i0] + fr * (line[i1] - line[i0]);
                        st[j] += 0.55 * (d - st[j]);
                        const double y = x + g * st[j];
                        line[w] = y;
                        buf[i] = out * (y + st[j]);
                        w = w + 1 == kComb ? 0 : w + 1;
                    }
                }
                v.combW = (w0 + N) % kComb;
            } else if (F.type == FilterType::Formant) {
                // Formant: two band-passes on a vowel's first two formants. The cutoff picks the vowel,
                // A E I O U from 80 Hz to 4 kHz (so an LFO on Cutoff talks); Resonance narrows them.
                static const double kVowels[5][2] = {{730, 1090}, {530, 1840}, {270, 2290}, {570, 840}, {300, 870}};
                const double u = std::min(1.0, std::max(0.0, std::log(cutoff / 80) / std::log(50.0))) * 4;
                const int vi = std::min(3, int(std::floor(u)));
                const double t = u - vi, kk = 0.6 - 0.5 * res, drive = 1 + F.drive * 8;
                double a[2][3];
                for (int b = 0; b < 2; ++b) {
                    const double fq = kVowels[vi][b] + t * (kVowels[vi + 1][b] - kVowels[vi][b]);
                    const double gg = std::tan(kPi * std::min(fq, sr * 0.45) / sr), a1 = 1 / (1 + gg * (gg + kk)), a2 = gg * a1;
                    a[b][0] = a1; a[b][1] = a2; a[b][2] = gg * a2;
                }
                for (int ch = 0; ch < 2; ++ch) {
                    double* buf = ch ? br : bl;
                    for (int i = 0; i < N; ++i) {
                        const double x = F.drive > 0 ? std::tanh(buf[i] * drive) / std::tanh(drive) : buf[i];
                        double y = 0;
                        for (int b = 0; b < 2; ++b) {
                            const int j = ch * 4 + b * 2;
                            const double v3 = x - st[j + 1], v1 = a[b][0] * st[j] + a[b][1] * v3, v2 = st[j + 1] + a[b][1] * st[j] + a[b][2] * v3;
                            st[j] = 2 * v1 - st[j]; st[j + 1] = 2 * v2 - st[j + 1];
                            y += (b ? 0.7 : 1) * kk * v1;
                        }
                        buf[i] = 1.2 * y;
                    }
                }
            } else {
                // Drive, then a TPT state-variable filter (two in series for 24 dB).
                const double gg = std::tan(kPi * cutoff / sr), kk = 2 - 2 * res * 0.98;
                const double a1 = 1 / (1 + gg * (gg + kk)), a2 = gg * a1, a3 = gg * a2;
                const double drive = 1 + F.drive * 8;
                const int stages = F.type == FilterType::LP24 ? 2 : 1;
                for (int ch = 0; ch < 2; ++ch) {
                    double* buf = ch ? br : bl;
                    for (int i = 0; i < N; ++i) {
                        double x = F.drive > 0 ? std::tanh(buf[i] * drive) / std::tanh(drive) : buf[i];
                        for (int sIdx = 0; sIdx < stages; ++sIdx) {
                            const int j = ch * 4 + sIdx * 2;
                            const double v3 = x - st[j + 1], v1 = a1 * st[j] + a2 * v3, v2 = st[j + 1] + a2 * st[j] + a3 * v3;
                            st[j] = 2 * v1 - st[j]; st[j + 1] = 2 * v2 - st[j + 1];
                            x = F.type == FilterType::HP12 ? x - kk * v1 - v2 : F.type == FilterType::BP12 ? v1 : F.type == FilterType::Notch ? x - kk * v1 : v2;
                        }
                        buf[i] = x;
                    }
                }
            }
        }

        // Amp envelope (per sample) and output.
        // Velocity: at Vel 100% a soft note is near silent; at 0% every note is full volume.
        const double vol = std::max(0.0, std::min(2.0, 1 + mVol)) * (1 - velAmp + velAmp * v.vel);
        for (int i = 0; i < N; ++i) {
            const double e1 = envStep(v.e1, p.env1, v.gate, sr) * vol;
            L[i] = float(L[i] + bl[i] * e1);
            R[i] = float(R[i] + br[i] * e1);
        }
        if (v.e1.stage == 0) v.active = false;
    }

    dcBlock(L, R, N, 0);   // Sync, Warp and the filter's drive can leave the voices off centre
    effects(L, R, N, bpm);
    dcBlock(L, R, N, 4);   // and so can the distortion and tape

    const double m = p.master;
    for (int i = 0; i < N; ++i) { L[i] = float(std::tanh(L[i] * m)); R[i] = float(std::tanh(R[i] * m)); }

    shapePos_ = shownPos;   // the activity-wave LFOs read the next block here

    // What the interface shows.
    EngineState& s = state_;
    s.pos = shownPos;
    s.voices = 0;
    for (const auto& x : voices_) s.voices += x.active ? 1 : 0;
    s.cut = newestV ? newestV->cut : 0;
    s.res = newestV ? newestV->res : 0;
    // What the modulation does now, apart from the knobs (so the window can draw it on the knobs as
    // they are, even when the host isn't running the plugin): Position's offset (the newest note's,
    // or the free-running LFOs'), and the free-running LFOs on Cutoff (x 6 octaves) and Resonance.
    s.posMod = shownPos - pos_;
    s.cutMod = globalMod[1];
    s.resMod = globalMod[2];
    for (int i = 0; i < 4; ++i) {
        const bool synced = p.lfo[i].retrig;
        s.lfoShown[i] = !synced || newestV;
        const double ph = synced ? (newestV ? newestV->lfoPh[i] : 0) : lfoPh_[i];
        const bool back = synced ? (newestV && newestV->lfoBack[i]) : lfoBack_[i];
        s.lfoPhase[i] = mirrored(p.lfo[i], ph, back);
        s.lfoValue[i] = synced ? (newestV ? newestV->lfoSH[i] : 0) : lfoSH_[i];
        s.lfoOut[i] = s.lfoShown[i] ? shapeValue(p.lfo[i], s.lfoPhase[i], s.lfoValue[i]) : 0;
    }
    // The section metric shapes move with Position: redraw them now and then.
    if (++picBlock_ >= 8) {
        picBlock_ = 0;
        for (int i = 0; i < 4; ++i) {
            const Shape sh = p.lfo[i].shape;
            auto& pic = s.lfoPic[size_t(i)];
            for (int j = 0; j < EngineState::kPicPoints; ++j)
                pic[size_t(j)] = isSectionMetric(sh) ? float(sectionMetric(sh, double(j) / (EngineState::kPicPoints - 1))) : 0.0f;
        }
    }
    s.env1Stage = newestV ? newestV->e1.stage : 0;
    s.env1Level = newestV ? newestV->e1.level : 0;
    s.env2Stage = newestV ? newestV->e2.stage : 0;
    s.env2Level = newestV ? newestV->e2.level : 0;
    s.env3Stage = newestV ? newestV->e3.stage : 0;
    s.env3Level = newestV ? newestV->e3.level : 0;
}

// The effects, in the patch's four slots in order (each effect once: a type in two slots runs in
// the first). Distortion (soft clipping with a little asymmetry, then a tone low-pass), chorus
// (Juno-style: two taps swept in opposite directions), delay (stereo or ping-pong, free or
// tempo-synced, darkening repeats), reverb (Freeverb-style combs and allpasses), EQ (three bands),
// phaser (six allpass stages swept together), flanger (a short swept delay fed back), bitcrush
// (fewer bits, a lower sample rate), tape (wow and flutter, saturation, a duller top) and
// compressor (peak, 4:1, with makeup). The same as the website's engine.
// A one-pole high-pass at 8 Hz: takes out any offset without touching what can be heard.
void Engine::dcBlock(float* L, float* R, int N, int at) {
    const double k = 1 - 2 * kPi * 8 / sr_;
    double* s = dc_.data();
    for (int i = 0; i < N; ++i) {
        const double x = L[i], y = x - s[at] + k * s[at + 1];
        s[at] = x; s[at + 1] = y; L[i] = float(y);
        const double xr = R[i], yr = xr - s[at + 2] + k * s[at + 3];
        s[at + 2] = xr; s[at + 3] = yr; R[i] = float(yr);
    }
}

void Engine::effects(float* L, float* R, int N, double bpm) {
    const auto& fx = p_.fx;
    for (size_t n = 0; n < 4; ++n) {
        const FxType t = fx.slots[n];
        bool first = true;
        for (size_t m = 0; m < n; ++m) first = first && fx.slots[m] != t;
        if (!first) continue;
        switch (t) {
            case FxType::Dist: if (fx.dist.on) fxDist(L, R, N); break;
            case FxType::Chorus: if (fx.chorus.on) fxChorus(L, R, N); break;
            case FxType::Delay: if (fx.delay.on) fxDelay(L, R, N, bpm); break;
            case FxType::Reverb: if (fx.reverb.on) fxReverb(L, R, N); break;
            case FxType::EQ: if (fx.eq.on) fxEq(L, R, N); break;
            case FxType::Phaser: if (fx.phaser.on) fxPhaser(L, R, N, bpm); break;
            case FxType::Flanger: if (fx.flanger.on) fxFlanger(L, R, N, bpm); break;
            case FxType::Crush: if (fx.crush.on) fxCrush(L, R, N); break;
            case FxType::Tape: if (fx.tape.on) fxTape(L, R, N); break;
            case FxType::Comp: if (fx.comp.on) fxComp(L, R, N); break;
        }
    }
}

// Its Type: Soft (tanh), Hard (clipped at full level) or Fold (a sine folder: past full level the
// wave folds back on itself, brighter and more synthetic as Drive goes up).
void Engine::fxDist(float* L, float* R, int N) {
    const auto& d = p_.fx.dist;
    const double sr = sr_;
    if (d.mix <= 0) return;
    const DistType type = d.type;
    auto shape = [type](double u) {
        return type == DistType::Hard ? std::max(-1.0, std::min(1.0, u)) : type == DistType::Fold ? std::sin(1.5707963267948966 * u) : std::tanh(u);
    };
    const double g = 1 + d.drive * 24, b = 0.15 * d.drive, tb = shape(b), mk = 1 / (1 + d.drive * 2.5);
    const double fc = std::min(sr * 0.45, 700 * std::pow(18000.0 / 700, d.tone)), a = 1 - std::exp(-2 * kPi * fc / sr), mix = d.mix;
    for (int i = 0; i < N; ++i) {
        dsL_ += a * ((shape(L[i] * g + b) - tb) * mk - dsL_);
        dsR_ += a * ((shape(R[i] * g + b) - tb) * mk - dsR_);
        L[i] = float(L[i] + mix * (dsL_ - L[i]));
        R[i] = float(R[i] + mix * (dsR_ - R[i]));
    }
}

void Engine::fxChorus(float* L, float* R, int N) {
    const auto& c = p_.fx.chorus;
    const double sr = sr_;
    if (c.mix <= 0) return;
    // Four voices: a second pair, a little later and a quarter cycle on, beside the first.
    const double inc = c.rate / sr, base = 0.007 * sr, dep = 0.0035 * sr * c.depth, mix = c.mix, base2 = base * 1.4;
    const bool four = c.voices == 4;
    for (int i = 0; i < N; ++i) {
        chL_.push((double(L[i]) + R[i]) * 0.5);
        chPh_ += inc; if (chPh_ >= 1) chPh_ -= 1;
        const double tri = 1 - 4 * std::abs(chPh_ - 0.5);
        double wl = chL_.read(base + dep * tri), wr = chL_.read(base - dep * tri);
        if (four) {
            double p2 = chPh_ + 0.25; if (p2 >= 1) p2 -= 1;
            const double tri2 = 1 - 4 * std::abs(p2 - 0.5);
            wl = 0.5 * (wl + chL_.read(base2 + dep * tri2));
            wr = 0.5 * (wr + chL_.read(base2 - dep * tri2));
        }
        L[i] = float((L[i] + mix * wl) / (1 + mix * 0.5));
        R[i] = float((R[i] + mix * wr) / (1 + mix * 0.5));
    }
}

void Engine::fxDelay(float* L, float* R, int N, double bpm) {
    const auto& d = p_.fx.delay;
    const double sr = sr_;
    if (d.mix <= 0) return;
    const double want = std::min(2.5, std::max(0.01, d.sync ? divBeats(d.div) * 60 / bpm : d.time));
    const double fb = std::min(0.95, d.fb), mix = d.mix, damp = 0.35;
    for (int i = 0; i < N; ++i) {
        dTime_ += (want - dTime_) * 0.0005;
        const double ds = dTime_ * sr, rl = dlL_.read(ds), rr = dlR_.read(ds);
        dzL_ = rl * (1 - damp) + dzL_ * damp;
        dzR_ = rr * (1 - damp) + dzR_ * damp;
        if (d.pingpong) { dlL_.push((double(L[i]) + R[i]) * 0.5 + dzR_ * fb); dlR_.push(dzL_ * fb); }
        else { dlL_.push(L[i] + dzL_ * fb); dlR_.push(R[i] + dzR_ * fb); }
        L[i] = float(L[i] + rl * mix);
        R[i] = float(R[i] + rr * mix);
    }
}

void Engine::fxReverb(float* L, float* R, int N) {
    const auto& rv = p_.fx.reverb;
    if (rv.mix <= 0) return;
    // Pre-delay: the tail starts up to 200 ms after the sound.
    const double fb = 0.7 + rv.size * 0.28, damp = rv.damp * 0.4, wet = rv.mix * 3, dry = 1 - rv.mix * 0.4, pre = std::min(0.2, std::max(0.0, rv.pre)) * sr_;
    for (int i = 0; i < N; ++i) {
        double x = (double(L[i]) + R[i]) * 0.015;
        rvPre_.push(x);
        if (pre > 0) x = rvPre_.read(pre);
        double a = 0, b = 0;
        for (int k = 0; k < 8; ++k) { a += rvL_[k].run(x, fb, damp); b += rvR_[k].run(x, fb, damp); }
        for (int k = 0; k < 4; ++k) { a = apL_[k].run(a); b = apR_[k].run(b); }
        L[i] = float(L[i] * dry + a * wet);
        R[i] = float(R[i] * dry + b * wet);
    }
}

namespace {
// EQ's bands as RBJ biquads (b0 b1 b2 a1 a2, over a0): 0 a low shelf, 1 a bell (Q 0.7), 2 a high shelf.
std::array<double, 5> eqCoeffs(int kind, double f0, double gain, double sr, double q) {
    const double A = std::pow(10.0, gain / 40), w = 2 * kPi * f0 / sr, cs = std::cos(w), sn = std::sin(w);
    double b0, b1, b2, a0, a1, a2;
    if (kind == 1) {
        const double al = sn / (2 * q);
        b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A;
    } else {
        const double al = sn / 1.4142135623730951, sq = 2 * std::sqrt(A) * al, ap = A + 1, am = A - 1;
        if (kind == 0) { b0 = A * (ap - am * cs + sq); b1 = 2 * A * (am - ap * cs); b2 = A * (ap - am * cs - sq); a0 = ap + am * cs + sq; a1 = -2 * (am + ap * cs); a2 = ap + am * cs - sq; }
        else { b0 = A * (ap + am * cs + sq); b1 = -2 * A * (am + ap * cs); b2 = A * (ap + am * cs - sq); a0 = ap - am * cs + sq; a1 = 2 * (am - ap * cs); a2 = ap - am * cs - sq; }
    }
    return {b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0};
}
}  // namespace

// EQ: a low shelf (30 to 500 Hz, 120 at first), a bell (200 Hz to 8 kHz, 1 kHz at first; its Q
// 0.3 to 4) and a high shelf (1.5 to 16 kHz, 6 kHz at first), each ±12 dB.
void Engine::fxEq(float* L, float* R, int N) {
    const auto& F = p_.fx.eq;
    const double gains[3] = {F.low, F.mid, F.high}, freqs[3] = {F.lowFreq, F.midFreq, F.highFreq};
    for (int kind = 0; kind < 3; ++kind) {
        if (gains[kind] == 0) continue;
        const auto c = eqCoeffs(kind, std::min(sr_ * 0.45, freqs[kind]), gains[kind], sr_, F.midQ);
        auto& z = eqZ_[size_t(kind)];
        for (int i = 0; i < N; ++i) {
            double x = L[i], y = c[0] * x + z[0];
            z[0] = c[1] * x - c[3] * y + z[1]; z[1] = c[2] * x - c[4] * y; L[i] = float(y);
            x = R[i]; y = c[0] * x + z[2];
            z[2] = c[1] * x - c[3] * y + z[3]; z[3] = c[2] * x - c[4] * y; R[i] = float(y);
        }
    }
}

// Phaser: six first-order allpasses swept together from 150 Hz to about 4 kHz (the right side a
// quarter cycle on), Color feeding the output back; at 100% Mix, half dry and half wet.
void Engine::fxPhaser(float* L, float* R, int N, double bpm) {
    const auto& F = p_.fx.phaser;
    const double sr = sr_, inc = (F.sync ? bpm / 60 / divBeats(F.div) : F.rate) / sr, fb = F.color * 0.85, mix = F.mix * 0.5;
    const int stages = F.stages == 4 || F.stages == 8 ? F.stages : 6;
    for (int i = 0; i < N; ++i) {
        phPh_ += inc; if (phPh_ >= 1) phPh_ -= 1;
        for (int c = 0; c < 2; ++c) {
            const double m = 0.5 - 0.5 * std::cos(2 * kPi * (c ? phPh_ + 0.25 : phPh_));
            const double t = std::tan(kPi * std::min(sr * 0.45, 150 * std::pow(2.0, 4.7 * m)) / sr), a = (t - 1) / (t + 1);
            auto& z = c ? phZR_ : phZL_;
            const double x = c ? R[i] : L[i];
            double y = x + fb * (c ? phYR_ : phYL_);
            for (int k = 0; k < stages; ++k) { const double o = a * y + z[size_t(k)]; z[size_t(k)] = y - a * o; y = o; }
            if (c) { phYR_ = y; R[i] = float(x + mix * (y - x)); } else { phYL_ = y; L[i] = float(x + mix * (y - x)); }
        }
    }
}

// Flanger: a delay swept between 0.4 and 4 ms (the right side a quarter cycle on), fed back.
void Engine::fxFlanger(float* L, float* R, int N, double bpm) {
    const auto& F = p_.fx.flanger;
    const double sr = sr_, inc = (F.sync ? bpm / 60 / divBeats(F.div) : F.rate) / sr, fb = F.fb, mix = F.mix * 0.5;
    for (int i = 0; i < N; ++i) {
        flPh_ += inc; if (flPh_ >= 1) flPh_ -= 1;
        const double mL = 0.5 - 0.5 * std::cos(2 * kPi * flPh_), mR = 0.5 - 0.5 * std::cos(2 * kPi * (flPh_ + 0.25));
        const double wl = flL_.read((0.0004 + 0.0036 * mL) * sr), wr = flR_.read((0.0004 + 0.0036 * mR) * sr);
        const double xl = L[i], xr = R[i];
        flL_.push(xl + fb * wl); flR_.push(xr + fb * wr);
        L[i] = float(xl + mix * (wl - xl));
        R[i] = float(xr + mix * (wr - xr));
    }
}

// Bitcrush: held at a lower sample rate, rounded to fewer bits.
void Engine::fxCrush(float* L, float* R, int N) {
    const auto& F = p_.fx.crush;
    const double inc = std::min(1.0, F.rate / sr_), lv = std::pow(2.0, F.bits - 1), mix = F.mix;
    for (int i = 0; i < N; ++i) {
        crPh_ += inc;
        if (crPh_ >= 1) { crPh_ -= 1; crL_ = std::floor(L[i] * lv + 0.5) / lv; crR_ = std::floor(R[i] * lv + 0.5) / lv; }
        L[i] = float(L[i] + mix * (crL_ - L[i]));
        R[i] = float(R[i] + mix * (crR_ - R[i]));
    }
}

// Tape: saturation, then a short delay wobbled by wow (0.55 Hz) and flutter (6.3 Hz), then a
// low-pass from 18 kHz (Tone up) down to 2.5 kHz.
void Engine::fxTape(float* L, float* R, int N) {
    const auto& F = p_.fx.tape;
    const double sr = sr_, g = 1 + 3 * F.drive, mk = (1 + 0.5 * F.drive) / g, w = F.wow, mix = F.mix;
    const double fc = std::min(sr * 0.45, 2500 * std::pow(18000.0 / 2500, F.tone)), a = 1 - std::exp(-2 * kPi * fc / sr);
    for (int i = 0; i < N; ++i) {
        tpW_ += 0.55 / sr; if (tpW_ >= 1) tpW_ -= 1;
        tpF_ += 6.3 / sr; if (tpF_ >= 1) tpF_ -= 1;
        const double d = (0.006 + w * (0.0025 * std::sin(2 * kPi * tpW_) + 0.0003 * std::sin(2 * kPi * tpF_))) * sr;
        tpL_.push(std::tanh(L[i] * g) * mk); tpR_.push(std::tanh(R[i] * g) * mk);
        tzL_ += a * (tpL_.read(d) - tzL_); tzR_ += a * (tpR_.read(d) - tzR_);
        L[i] = float(L[i] + mix * (tzL_ - L[i]));
        R[i] = float(R[i] + mix * (tzR_ - R[i]));
    }
}

// Compressor: follows the louder side's peaks (Attack to catch them: slower lets the front of a note
// through, which punches; Release to let go). Above the threshold (0 to -40 dB as Amount turns up)
// it turns down by its Ratio (2, 4 or 10 to 1). Auto gain gives back what it has been taking off
// lately (catching up within about 50 ms, letting go over about 0.6 s), so a held chord comes out
// about as loud as it went in, stabs in a row keep it, and a note after silence isn't made louder.
void Engine::fxComp(float* L, float* R, int N) {
    const auto& F = p_.fx.comp;
    const double ratio = F.ratio == 2 || F.ratio == 10 ? F.ratio : 4;
    const double sr = sr_, thr = -40 * F.amount, slope = 1 - 1 / ratio, mix = F.mix;
    const bool autoGain = F.autoGain;
    const double at = std::exp(-1 / (std::max(0.0001, F.attack) * sr)), rl = std::exp(-1 / (std::max(0.01, F.release) * sr)), up = std::exp(-1 / (0.05 * sr)), down = std::exp(-1 / (0.6 * sr));
    for (int i = 0; i < N; ++i) {
        const double xl = L[i], xr = R[i], pk = std::max(std::abs(xl), std::abs(xr)), k = pk > cmE_ ? at : rl;
        cmE_ = k * cmE_ + (1 - k) * pk;
        const double over = 20 * std::log10(std::max(cmE_, 1e-6)) - thr, gr = over > 0 ? over * slope : 0;
        const double av = gr > cmA_ ? up : down;
        cmA_ = av * cmA_ + (1 - av) * gr;
        const double gn = std::pow(10.0, ((autoGain ? cmA_ : 0) - gr) / 20);
        L[i] = float(xl + mix * (xl * gn - xl));
        R[i] = float(xr + mix * (xr * gn - xr));
    }
}

}  // namespace wr
