#include "PatchFields.h"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace wr {

namespace {
using Get = double* (*)(Params&);
struct Simple { const char* id; Get get; };
// The patch's own knobs (the oscillators' and LFOs' are numbered, below).
const Simple kSimple[] = {
    {"pos", [](Params& p) { return &p.pos; }},
    {"grain", [](Params& p) { return &p.grain; }},
    {"pack", [](Params& p) { return &p.pack; }},
    {"analog", [](Params& p) { return &p.analog; }},
    {"glide", [](Params& p) { return &p.glide; }},
    {"master", [](Params& p) { return &p.master; }},
    {"sub", [](Params& p) { return &p.sub.level; }},
    {"noise", [](Params& p) { return &p.noise.level; }},
    {"noiseColour", [](Params& p) { return &p.noise.color; }},
    {"cutoff", [](Params& p) { return &p.filter.cutoff; }},
    {"res", [](Params& p) { return &p.filter.res; }},
    {"drive", [](Params& p) { return &p.filter.drive; }},
    {"keytrack", [](Params& p) { return &p.filter.keytrack; }},
    {"velCut", [](Params& p) { return &p.vel.cut; }},
    {"velAmp", [](Params& p) { return &p.vel.amp; }},
    {"env1A", [](Params& p) { return &p.env1.a; }}, {"env1D", [](Params& p) { return &p.env1.d; }},
    {"env1S", [](Params& p) { return &p.env1.s; }}, {"env1R", [](Params& p) { return &p.env1.r; }},
    {"env2A", [](Params& p) { return &p.env2.a; }}, {"env2D", [](Params& p) { return &p.env2.d; }},
    {"env2S", [](Params& p) { return &p.env2.s; }}, {"env2R", [](Params& p) { return &p.env2.r; }},
    {"env2Amt", [](Params& p) { return &p.env2.amt; }},
    {"env3A", [](Params& p) { return &p.env3.a; }}, {"env3D", [](Params& p) { return &p.env3.d; }},
    {"env3S", [](Params& p) { return &p.env3.s; }}, {"env3R", [](Params& p) { return &p.env3.r; }},
    {"env3Amt", [](Params& p) { return &p.env3.amt; }},
    {"distDrive", [](Params& p) { return &p.fx.dist.drive; }}, {"distTone", [](Params& p) { return &p.fx.dist.tone; }},
    {"distMix", [](Params& p) { return &p.fx.dist.mix; }},
    {"chorusRate", [](Params& p) { return &p.fx.chorus.rate; }}, {"chorusDepth", [](Params& p) { return &p.fx.chorus.depth; }},
    {"chorusMix", [](Params& p) { return &p.fx.chorus.mix; }},
    {"delayTime", [](Params& p) { return &p.fx.delay.time; }}, {"delayFb", [](Params& p) { return &p.fx.delay.fb; }},
    {"delayMix", [](Params& p) { return &p.fx.delay.mix; }},
    {"reverbSize", [](Params& p) { return &p.fx.reverb.size; }}, {"reverbDamp", [](Params& p) { return &p.fx.reverb.damp; }},
    {"reverbMix", [](Params& p) { return &p.fx.reverb.mix; }}, {"reverbPre", [](Params& p) { return &p.fx.reverb.pre; }},
    {"eqLow", [](Params& p) { return &p.fx.eq.low; }}, {"eqMid", [](Params& p) { return &p.fx.eq.mid; }},
    {"eqHigh", [](Params& p) { return &p.fx.eq.high; }}, {"eqLowFreq", [](Params& p) { return &p.fx.eq.lowFreq; }},
    {"eqMidFreq", [](Params& p) { return &p.fx.eq.midFreq; }}, {"eqHighFreq", [](Params& p) { return &p.fx.eq.highFreq; }},
    {"eqMidQ", [](Params& p) { return &p.fx.eq.midQ; }},
    {"phaserRate", [](Params& p) { return &p.fx.phaser.rate; }}, {"phaserColor", [](Params& p) { return &p.fx.phaser.color; }},
    {"phaserMix", [](Params& p) { return &p.fx.phaser.mix; }},
    {"flangerRate", [](Params& p) { return &p.fx.flanger.rate; }}, {"flangerFb", [](Params& p) { return &p.fx.flanger.fb; }},
    {"flangerMix", [](Params& p) { return &p.fx.flanger.mix; }},
    {"crushBits", [](Params& p) { return &p.fx.crush.bits; }}, {"crushRate", [](Params& p) { return &p.fx.crush.rate; }},
    {"crushMix", [](Params& p) { return &p.fx.crush.mix; }},
    {"tapeWow", [](Params& p) { return &p.fx.tape.wow; }}, {"tapeDrive", [](Params& p) { return &p.fx.tape.drive; }},
    {"tapeTone", [](Params& p) { return &p.fx.tape.tone; }}, {"tapeMix", [](Params& p) { return &p.fx.tape.mix; }},
    {"compAmount", [](Params& p) { return &p.fx.comp.amount; }}, {"compRelease", [](Params& p) { return &p.fx.comp.release; }},
    {"compMix", [](Params& p) { return &p.fx.comp.mix; }}, {"compAttack", [](Params& p) { return &p.fx.comp.attack; }},
};
const char* const kOscParts[] = {"Level", "Pan", "Detune", "Width", "WarpAmt"};
const char* const kLfoParts[] = {"Rate", "Amt"};

double* oscField(OscParams& o, const std::string& part) {
    if (part == "Level") return &o.level;
    if (part == "Pan") return &o.pan;
    if (part == "Detune") return &o.detune;
    if (part == "Width") return &o.spread;
    if (part == "WarpAmt") return &o.warpAmt;
    return nullptr;
}
}  // namespace

double* patchField(Params& p, const std::string& id) {
    // "osc1Level".."osc6WarpAmt" and "lfo1Rate".."lfo4Amt"
    if (id.size() > 4 && (id.compare(0, 3, "osc") == 0 || id.compare(0, 3, "lfo") == 0) && id[3] >= '1' && id[3] <= '9') {
        const int k = id[3] - '1';
        const std::string part = id.substr(4);
        if (id[0] == 'o') return k < int(p.osc.size()) ? oscField(p.osc[size_t(k)], part) : nullptr;
        if (k >= int(p.lfo.size())) return nullptr;
        if (part == "Rate") return &p.lfo[size_t(k)].rate;
        if (part == "Amt") return &p.lfo[size_t(k)].amt;
        return nullptr;
    }
    for (const auto& s : kSimple) if (id == s.id) return s.get(p);
    return nullptr;
}

const std::vector<std::string>& patchFieldIds() {
    static const std::vector<std::string> ids = [] {
        std::vector<std::string> v;
        for (const auto& s : kSimple) v.emplace_back(s.id);
        for (int k = 1; k <= 6; ++k) for (const char* part : kOscParts) v.push_back("osc" + std::to_string(k) + part);
        for (int i = 1; i <= 4; ++i) for (const char* part : kLfoParts) v.push_back("lfo" + std::to_string(i) + part);
        return v;
    }();
    return ids;
}

bool MacroSet::add(const std::string& id, double lo, double hi, int curve, const std::array<double, 4>& amts) {
    const auto& ids = patchFieldIds();
    const auto it = std::find(ids.begin(), ids.end(), id);
    if (it == ids.end()) return false;
    Target t;
    t.field = int(it - ids.begin());
    t.lo = lo; t.hi = hi;
    t.curve = curve == 1 ? Curve::Log : curve == 2 ? Curve::Squared : Curve::Linear;
    t.amts = amts;
    targets_.push_back(t);
    return true;
}

double MacroSet::to01(double x, double lo, double hi, Curve c) {
    x = std::min(hi, std::max(lo, x));
    if (c == Curve::Log) return std::log(x / lo) / std::log(hi / lo);
    if (c == Curve::Squared) return 0.5 + 0.5 * (x < 0 ? -1.0 : x > 0 ? 1.0 : 0.0) * std::sqrt(std::abs(x) / hi);
    return (x - lo) / (hi - lo);
}

double MacroSet::from01(double n, double lo, double hi, Curve c) {
    if (c == Curve::Log) return lo * std::pow(hi / lo, n);
    if (c == Curve::Squared) { const double u = 2 * n - 1; return (u < 0 ? -1.0 : u > 0 ? 1.0 : 0.0) * u * u * hi; }
    return lo + (hi - lo) * n;
}

void MacroSet::apply(const Params& base, const std::array<double, 4>& v, Params& p) const {
    p = base;
    const auto& ids = patchFieldIds();
    for (const auto& t : targets_) {
        double sum = 0;
        for (int m = 0; m < 4; ++m) sum += v[size_t(m)] * t.amts[size_t(m)];
        if (sum == 0) continue;
        double* f = patchField(p, ids[size_t(t.field)]);
        const double n = std::min(1.0, std::max(0.0, to01(*f, t.lo, t.hi, t.curve) + sum));
        *f = from01(n, t.lo, t.hi, t.curve);
    }
}

}  // namespace wr
