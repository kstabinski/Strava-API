#include "ParamTable.h"

#include "Macros.h"

#include <algorithm>
#include <cmath>

namespace wr {

namespace {
using Kind = ParamDef::Kind;
using Curve = ParamDef::Curve;

juce::String pct(float v) { return juce::String(juce::roundToInt(v * 100)) + "%"; }
juce::String signedPct(float v) { const float a = v * 100; return (a > 0.05f ? "+" : "") + juce::String(a, std::abs(a) < 10 ? 1 : 0) + "%"; }
juce::String hz(float v) { return v >= 1000 ? juce::String(v / 1000, 2) + " kHz" : juce::String(v, v < 10 ? 2 : 0) + " Hz"; }
juce::String sec(float v) { return v < 1 ? juce::String(juce::roundToInt(v * 1000)) + " ms" : juce::String(v, 2) + " s"; }
juce::String signedInt(float v) { const int i = juce::roundToInt(v); return (i > 0 ? "+" : "") + juce::String(i); }
juce::String plain(float v) { return juce::String(juce::roundToInt(v)); }

const juce::StringArray kVoices{"8 voices", "6 voices", "4 voices", "Mono", "Legato"};
const juce::StringArray kWarps{"Off", "Sync", "Bend", "Mirror", "Quantize", "FM", "Ring mod", "AM"};
const juce::StringArray kWarpSources{"Wander", "Heading", "Hills", "Longitude", "Elevation", "Latitude", "Sub"};
const juce::StringArray kFilters{"Ladder 24", "Low-pass 24", "Low-pass 12", "High-pass 12", "Band-pass 12", "Off", "Notch 12", "Comb", "Formant"};
const juce::StringArray kDests{"Off", "Position", "Cutoff", "Resonance", "Pitch", "Volume", "Pan", "Macro 1", "Macro 2", "Macro 3", "Macro 4"};
const juce::StringArray kShapes{"Sine", "Triangle", "Saw", "Square", "Random", "Wander", "Heading", "Hills",
                                "Longitude", "Elevation", "Latitude", "Heart rate", "Cadence", "Speed", "Power", "Grade"};
juce::StringArray divs() { juce::StringArray a; for (int i = 0; i < kNumDivs; ++i) a.add(divName(i)); return a; }
// An LFO's: the same, then "Activity" (last, so automation saved before it still means the same)
juce::StringArray lfoDivs() { auto a = divs(); a.add(divName(kDivActivity)); return a; }

const char* const kOscNames[6] = {"Wander", "Heading", "Hills", "Longitude", "Elevation", "Latitude"};

juce::NormalisableRange<float> rangeOf(const ParamDef& d) {
    using R = juce::NormalisableRange<float>;
    switch (d.curve) {
        case Curve::Log:
            return R(d.min, d.max,
                     [](float s, float e, float n) { return float(s * std::pow(double(e) / s, double(n))); },
                     [](float s, float e, float x) { return float(std::log(double(x) / s) / std::log(double(e) / s)); });
        case Curve::Squared:   // same as the website's "sq" knobs: value = sign(u) * u^2 * max, u = 2n - 1
            return R(d.min, d.max,
                     [](float, float e, float n) { const float u = 2 * n - 1; return (u < 0 ? -1.f : 1.f) * u * u * e; },
                     [](float, float e, float x) { return 0.5f + 0.5f * (x < 0 ? -1.f : 1.f) * std::sqrt(std::abs(x) / e); });
        case Curve::Linear: break;
    }
    return R(d.min, d.max);
}
}  // namespace

// Accessors: G/S read and write one Params field as a double.
#define FIELD(expr) [=](const Params& p) { return double(p.expr); }, [=](Params& p, double v) { p.expr = v; }
#define IFIELD(expr) [=](const Params& p) { return double(p.expr); }, [=](Params& p, double v) { p.expr = int(std::lround(v)); }
#define BFIELD(expr) [=](const Params& p) { return p.expr ? 1.0 : 0.0; }, [=](Params& p, double v) { p.expr = v > 0.5; }
#define EFIELD(expr, E) [=](const Params& p) { return double(int(p.expr)); }, [=](Params& p, double v) { p.expr = E(int(std::lround(v))); }

ParamTable::ParamTable() {
    juce::String group;
    auto add = [&](juce::String id, juce::String name, Kind kind, float mn, float mx, Curve c,
                   std::function<double(const Params&)> g, std::function<void(Params&, double)> s,
                   std::function<juce::String(float)> text = {}, juce::StringArray choices = {}) {
        ParamDef d;
        d.id = std::move(id); d.name = std::move(name); d.group = group; d.kind = kind; d.min = mn; d.max = mx; d.curve = c;
        d.get = std::move(g); d.set = std::move(s); d.text = std::move(text); d.choices = std::move(choices);
        defs_.push_back(std::move(d));
    };
    auto num = [&](juce::String id, juce::String name, float mn, float mx, Curve c, std::function<double(const Params&)> g,
                   std::function<void(Params&, double)> s, std::function<juce::String(float)> text) {
        add(std::move(id), std::move(name), Kind::Float, mn, mx, c, std::move(g), std::move(s), std::move(text));
    };
    auto integer = [&](juce::String id, juce::String name, int mn, int mx, std::function<double(const Params&)> g,
                       std::function<void(Params&, double)> s, std::function<juce::String(float)> text) {
        add(std::move(id), std::move(name), Kind::Int, float(mn), float(mx), Curve::Linear, std::move(g), std::move(s), std::move(text));
    };
    auto toggle = [&](juce::String id, juce::String name, std::function<double(const Params&)> g, std::function<void(Params&, double)> s) {
        add(std::move(id), std::move(name), Kind::Bool, 0, 1, Curve::Linear, std::move(g), std::move(s));
    };
    auto choice = [&](juce::String id, juce::String name, juce::StringArray list, std::function<double(const Params&)> g,
                      std::function<void(Params&, double)> s) {
        const float mx = float(list.size() - 1);
        add(std::move(id), std::move(name), Kind::Choice, 0, mx, Curve::Linear, std::move(g), std::move(s), {}, std::move(list));
    };

    // Global (the website's top row)
    group = "Global";
    num("pos", "Position", 0, 1, Curve::Linear, FIELD(pos), pct);
    num("grain", "Grain", 0.01f, 1.0f, Curve::Log, FIELD(grain), [](float v) { return juce::String(v * 100, v < 0.1f ? 1 : 0) + "%"; });
    num("analog", "Analog", 0, 1, Curve::Linear, FIELD(analog), pct);
    num("glide", "Glide", 0, 1, Curve::Linear, FIELD(glide), [](float v) { return v < 0.001f ? juce::String("Off") : sec(v); });
    num("master", "Master", 0, 1, Curve::Linear, FIELD(master), pct);
    choice("voices", "Voices", kVoices, EFIELD(voices, VoiceMode));

    // Oscillators
    for (size_t k = 0; k < 6; ++k) {
        const juce::String id = "osc" + juce::String(int(k) + 1), nm = juce::String(kOscNames[k]) + " ";
        group = juce::String(kOscNames[k]) + " oscillator";
        toggle(id + "On", nm + "on", BFIELD(osc[k].on));
        num(id + "Level", nm + "level", 0, 1, Curve::Linear, FIELD(osc[k].level), pct);
        num(id + "Pan", nm + "pan", -1, 1, Curve::Linear, FIELD(osc[k].pan),
            [](float v) { const int a = juce::roundToInt(v * 100); return a == 0 ? juce::String("C") : juce::String(std::abs(a)) + (a < 0 ? " L" : " R"); });
        integer(id + "Oct", nm + "octave", -3, 3, IFIELD(osc[k].oct), signedInt);
        integer(id + "Semi", nm + "semitones", -12, 12, IFIELD(osc[k].semi), signedInt);
        integer(id + "Fine", nm + "fine", -100, 100, IFIELD(osc[k].fine), [](float v) { return signedInt(v) + " ct"; });
        integer(id + "Uni", nm + "unison", 1, 8, IFIELD(osc[k].uni), plain);
        num(id + "Detune", nm + "detune", 0, 1, Curve::Linear, FIELD(osc[k].detune), pct);
        num(id + "Width", nm + "width", 0, 1, Curve::Linear, FIELD(osc[k].spread), pct);
    }

    // Sub and noise
    group = "Sub and noise";
    num("sub", "Sub level", 0, 1, Curve::Linear, FIELD(sub.level), pct);
    integer("subOct", "Sub octave", -2, -1, IFIELD(sub.oct), plain);
    num("noise", "Noise level", 0, 1, Curve::Linear, FIELD(noise.level), pct);
    num("noiseColour", "Noise color", 0, 1, Curve::Linear, FIELD(noise.color), pct);

    // Filter
    group = "Filter";
    choice("filterType", "Filter type", kFilters, EFIELD(filter.type, FilterType));
    num("cutoff", "Cutoff", 20, 20000, Curve::Log, FIELD(filter.cutoff), hz);
    num("res", "Resonance", 0, 1, Curve::Linear, FIELD(filter.res), pct);
    num("drive", "Drive", 0, 1, Curve::Linear, FIELD(filter.drive), pct);
    num("keytrack", "Key track", 0, 1, Curve::Linear, FIELD(filter.keytrack), pct);
    num("velCut", "Cutoff velocity", 0, 1, Curve::Linear, FIELD(vel.cut), pct);

    // Envelopes
    group = "Amp envelope";
    num("env1A", "Amp attack", 0.001f, 5, Curve::Log, FIELD(env1.a), sec);
    num("env1D", "Amp decay", 0.005f, 5, Curve::Log, FIELD(env1.d), sec);
    num("env1S", "Amp sustain", 0, 1, Curve::Linear, FIELD(env1.s), pct);
    num("env1R", "Amp release", 0.005f, 8, Curve::Log, FIELD(env1.r), sec);
    num("velAmp", "Amp velocity", 0, 1, Curve::Linear, FIELD(vel.amp), pct);
    group = "Mod envelope";
    num("env2A", "Mod attack", 0.001f, 5, Curve::Log, FIELD(env2.a), sec);
    num("env2D", "Mod decay", 0.005f, 5, Curve::Log, FIELD(env2.d), sec);
    num("env2S", "Mod sustain", 0, 1, Curve::Linear, FIELD(env2.s), pct);
    num("env2R", "Mod release", 0.005f, 8, Curve::Log, FIELD(env2.r), sec);
    choice("env2Dest", "Mod env target", kDests, EFIELD(env2.dest, Dest));
    num("env2Amt", "Mod env amount", -1, 1, Curve::Squared, FIELD(env2.amt), signedPct);
    group = "Mod envelope 2";
    num("env3A", "Mod 2 attack", 0.001f, 5, Curve::Log, FIELD(env3.a), sec);
    num("env3D", "Mod 2 decay", 0.005f, 5, Curve::Log, FIELD(env3.d), sec);
    num("env3S", "Mod 2 sustain", 0, 1, Curve::Linear, FIELD(env3.s), pct);
    num("env3R", "Mod 2 release", 0.005f, 8, Curve::Log, FIELD(env3.r), sec);
    choice("env3Dest", "Mod env 2 target", kDests, EFIELD(env3.dest, Dest));
    num("env3Amt", "Mod env 2 amount", -1, 1, Curve::Squared, FIELD(env3.amt), signedPct);

    // LFOs
    for (size_t i = 0; i < 4; ++i) {
        const juce::String id = "lfo" + juce::String(int(i) + 1), nm = "LFO " + juce::String(int(i) + 1) + " ";
        group = "LFO " + juce::String(int(i) + 1);
        choice(id + "Shape", nm + "shape", kShapes, EFIELD(lfo[i].shape, Shape));
        num(id + "Rate", nm + "rate", 0.01f, 20, Curve::Log, FIELD(lfo[i].rate), hz);
        toggle(id + "Sync", nm + "sync", BFIELD(lfo[i].sync));
        choice(id + "Div", nm + "division", lfoDivs(), IFIELD(lfo[i].div));
        toggle(id + "Retrig", nm + "restart on note", BFIELD(lfo[i].retrig));
        choice(id + "Dest", nm + "target", kDests, EFIELD(lfo[i].dest, Dest));
        num(id + "Amt", nm + "amount", -1, 1, Curve::Squared, FIELD(lfo[i].amt), signedPct);
    }

    // Effects
    group = "Distortion";
    toggle("distOn", "Distortion on", BFIELD(fx.dist.on));
    num("distDrive", "Distortion drive", 0, 1, Curve::Linear, FIELD(fx.dist.drive), pct);
    num("distTone", "Distortion tone", 0, 1, Curve::Linear, FIELD(fx.dist.tone),
        [](float v) { return hz(float(700 * std::pow(18000.0 / 700, double(v)))); });
    num("distMix", "Distortion mix", 0, 1, Curve::Linear, FIELD(fx.dist.mix), pct);
    group = "Chorus";
    toggle("chorusOn", "Chorus on", BFIELD(fx.chorus.on));
    num("chorusRate", "Chorus rate", 0.05f, 5, Curve::Log, FIELD(fx.chorus.rate), hz);
    num("chorusDepth", "Chorus depth", 0, 1, Curve::Linear, FIELD(fx.chorus.depth), pct);
    num("chorusMix", "Chorus mix", 0, 1, Curve::Linear, FIELD(fx.chorus.mix), pct);
    group = "Delay";
    toggle("delayOn", "Delay on", BFIELD(fx.delay.on));
    toggle("delaySync", "Delay sync", BFIELD(fx.delay.sync));
    choice("delayDiv", "Delay division", divs(), IFIELD(fx.delay.div));
    num("delayTime", "Delay time", 0.02f, 2.4f, Curve::Log, FIELD(fx.delay.time), sec);
    num("delayFb", "Delay feedback", 0, 0.95f, Curve::Linear, FIELD(fx.delay.fb), pct);
    num("delayMix", "Delay mix", 0, 1, Curve::Linear, FIELD(fx.delay.mix), pct);
    toggle("delayPingpong", "Delay ping-pong", BFIELD(fx.delay.pingpong));
    group = "Reverb";
    toggle("reverbOn", "Reverb on", BFIELD(fx.reverb.on));
    num("reverbSize", "Reverb size", 0, 1, Curve::Linear, FIELD(fx.reverb.size), pct);
    num("reverbDamp", "Reverb damping", 0, 1, Curve::Linear, FIELD(fx.reverb.damp), pct);
    num("reverbMix", "Reverb mix", 0, 1, Curve::Linear, FIELD(fx.reverb.mix), pct);

    // Warp (added later: after the macros and the effects order in the host's list, so the
    // parameters before them keep their places).
    for (size_t k = 0; k < 6; ++k) {
        const juce::String id = "osc" + juce::String(int(k) + 1), nm = juce::String(kOscNames[k]) + " ";
        group = "Warp " + juce::String(kOscNames[k]);
        choice(id + "Warp", nm + "warp", kWarps, EFIELD(osc[k].warp, Warp));
        num(id + "WarpAmt", nm + "warp amount", 0, 1, Curve::Linear, FIELD(osc[k].warpAmt), pct);
        choice(id + "WarpSrc", nm + "warp source", kWarpSources, IFIELD(osc[k].warpSrc));
    }

    for (const auto& d : defs_) ranges_.push_back(rangeOf(d));
}

#undef FIELD
#undef IFIELD
#undef BFIELD
#undef EFIELD

const ParamTable& ParamTable::get() {
    static const ParamTable table;
    return table;
}

juce::AudioProcessorValueTreeState::ParameterLayout ParamTable::layout() const {
    const Params init = Params::init();
    auto make = [&](const ParamDef& d) -> std::unique_ptr<juce::RangedAudioParameter> {
        const juce::ParameterID pid{d.id, 1};
        const double def = d.get(init);
        switch (d.kind) {
            case Kind::Float: {
                auto attrs = juce::AudioParameterFloatAttributes();
                if (d.text) attrs = attrs.withStringFromValueFunction([t = d.text](float v, int) { return t(v); });
                return std::make_unique<juce::AudioParameterFloat>(pid, d.name, rangeOf(d), float(def), attrs);
            }
            case Kind::Int: {
                auto attrs = juce::AudioParameterIntAttributes();
                if (d.text) attrs = attrs.withStringFromValueFunction([t = d.text](int v, int) { return t(float(v)); });
                return std::make_unique<juce::AudioParameterInt>(pid, d.name, int(d.min), int(d.max), int(std::lround(def)), attrs);
            }
            case Kind::Bool: return std::make_unique<juce::AudioParameterBool>(pid, d.name, def > 0.5);
            case Kind::Choice: return std::make_unique<juce::AudioParameterChoice>(pid, d.name, d.choices, int(std::lround(def)));
        }
        return {};
    };
    juce::AudioProcessorValueTreeState::ParameterLayout layout;
    // Consecutive parameters with the same group go in one section.
    // The Warp groups come after the macros and the effects order (added later, so the others keep
    // their places in the host's list).
    auto groups = [&](bool warp) {
        for (size_t i = 0; i < defs_.size();) {
            const juce::String g = defs_[i].group;
            const bool isWarp = g.startsWith("Warp ");
            if (isWarp != warp) { ++i; continue; }
            auto group = std::make_unique<juce::AudioProcessorParameterGroup>(g.removeCharacters(" ").toLowerCase(), g, " | ");
            for (; i < defs_.size() && defs_[i].group == g; ++i) group->addChild(make(defs_[i]));
            layout.add(std::move(group));
        }
    };
    groups(false);
    Macros::addParameters(layout);
    fxorder::addParameter(layout);
    groups(true);
    return layout;
}

namespace fxorder {
namespace {
const std::vector<std::array<int, 4>>& all() {
    static const std::vector<std::array<int, 4>> orders = [] {
        std::vector<std::array<int, 4>> v;
        std::array<int, 4> o{{0, 1, 2, 3}};
        do v.push_back(o); while (std::next_permutation(o.begin(), o.end()));   // 0 1 2 3 first
        return v;
    }();
    return orders;
}
}  // namespace
std::array<int, 4> at(int index) { return all()[size_t(juce::jlimit(0, kCount - 1, index))]; }
int indexOf(const std::array<int, 4>& order) {
    for (size_t i = 0; i < all().size(); ++i) if (all()[i] == order) return int(i);
    return -1;
}
const char* key(int effect) {
    static const char* const keys[] = {"dist", "chorus", "delay", "reverb"};
    return keys[juce::jlimit(0, 3, effect)];
}
void addParameter(juce::AudioProcessorValueTreeState::ParameterLayout& layout) {
    static const char* const names[] = {"Distortion", "Chorus", "Delay", "Reverb"};
    juce::StringArray choices;
    for (const auto& o : all()) choices.add(juce::String(names[o[0]]) + " > " + names[o[1]] + " > " + names[o[2]] + " > " + names[o[3]]);
    auto group = std::make_unique<juce::AudioProcessorParameterGroup>("effectsorder", "Effects order", " | ");
    group->addChild(std::make_unique<juce::AudioParameterChoice>(juce::ParameterID{kId, 1}, "Effects order", choices, 0));
    layout.add(std::move(group));
}
}  // namespace fxorder

ParamReader::ParamReader(const juce::AudioProcessorValueTreeState& state) {
    for (const auto& d : ParamTable::get().defs()) raw_.push_back(state.getRawParameterValue(d.id));
}

void ParamReader::read(Params& p) const {
    const auto& defs = ParamTable::get().defs();
    for (size_t i = 0; i < defs.size(); ++i) defs[i].set(p, double(raw_[i]->load(std::memory_order_relaxed)));
}

void writeParams(juce::AudioProcessorValueTreeState& state, const Params& p) {
    for (const auto& d : ParamTable::get().defs()) {
        auto* param = state.getParameter(d.id);
        const float norm = param->convertTo0to1(juce::jlimit(d.min, d.max, float(d.get(p))));
        if (!juce::exactlyEqual(norm, param->getValue())) param->setValueNotifyingHost(norm);   // only what changed, so the host records no more than that
    }
}

Params paramsFrom(const juce::AudioProcessorValueTreeState& state) {
    Params p = Params::init();
    ParamReader(state).read(p);
    return p;
}

}  // namespace wr
