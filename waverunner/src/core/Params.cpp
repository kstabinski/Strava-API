#include "Params.h"

#include <algorithm>
#include <cmath>
#include <cstring>

namespace wr {

namespace {
const char* const kDests[] = {"none", "pos", "cutoff", "res", "pitch", "vol", "pan", "m1", "m2", "m3", "m4"};
const char* const kShapes[] = {"sine", "tri", "saw", "square", "sh", "w0", "w1", "w2", "w3", "w4", "w5", "m:hr", "m:cad", "m:pace", "m:pwr", "m:grade",
                               "s:hr", "s:cad", "s:pace", "s:pwr", "s:grade", "d:hr", "d:cad", "d:pace", "d:pwr", "d:grade"};
const char* const kFilters[] = {"ladder", "lp24", "lp12", "hp12", "bp12", "off", "notch", "comb", "formant"};
const char* const kVoices[] = {"8", "6", "4", "mono", "legato"};
const char* const kWarps[] = {"off", "sync", "bend", "mirror", "quantize", "fm", "ring", "am"};
const char* const kDivs[kNumDivs] = {"4 bars", "2 bars", "1 bar", "1/2", "1/4D", "1/4", "1/4T", "1/8D", "1/8", "1/8T", "1/16", "1/16T"};
const double kDivBeats[kNumDivs] = {16, 8, 4, 2, 1.5, 1, 2.0 / 3, 0.75, 0.5, 1.0 / 3, 0.25, 1.0 / 6};

template <size_t N>
int indexOf(const char* const (&list)[N], const std::string& s) {
    for (size_t i = 0; i < N; ++i) if (s == list[i]) return int(i);
    return -1;
}

// clean(): numbers must be finite, switches true/false, anything else keeps the base value.
void num(const Json& j, const char* k, double& v) {
    const Json& x = j[k];
    if (x.isNumber() && std::isfinite(x.asNumber())) v = x.asNumber();
}
void flag(const Json& j, const char* k, bool& v) {
    const Json& x = j[k];
    if (x.isBool()) v = x.asBool();
}
// A choice from a list; a string that isn't on the list falls back to `fallback`.
template <typename E, size_t N>
void choice(const Json& j, const char* k, E& v, const char* const (&list)[N], E fallback) {
    const Json& x = j[k];
    if (!x.isString()) return;
    const int i = indexOf(list, x.asString());
    v = i >= 0 ? E(i) : fallback;
}
void divChoice(const Json& j, const char* k, int& v, int fallback, bool activity = false) {
    const Json& x = j[k];
    if (!x.isString()) return;
    if (activity && x.asString() == "Activity") { v = kDivActivity; return; }
    const int i = indexOf(kDivs, x.asString());
    v = i >= 0 ? i : fallback;
}
void env(const Json& j, EnvParams& e) { num(j, "a", e.a); num(j, "d", e.d); num(j, "s", e.s); num(j, "r", e.r); }

Json envJson(const EnvParams& e) {
    Json o = Json::object();
    o.set("a", e.a); o.set("d", e.d); o.set("s", e.s); o.set("r", e.r);
    return o;
}
}  // namespace

const char* destName(Dest d) { return kDests[int(d)]; }
const char* shapeName(Shape s) { return kShapes[int(s)]; }
const char* filterName(FilterType f) { return kFilters[int(f)]; }
const char* warpName(Warp w) { return kWarps[int(w)]; }
const char* voicesName(VoiceMode v) { return kVoices[int(v)]; }
const char* const kFxKeys[kNumFxTypes] = {"dist", "chorus", "delay", "reverb", "eq", "phaser", "flanger", "crush", "tape", "comp"};
const char* const kFxTitles[kNumFxTypes] = {"Distortion", "Chorus", "Delay", "Reverb", "EQ", "Phaser", "Flanger", "Bitcrush", "Tape", "Compressor"};
const char* const kDistTypes[3] = {"soft", "hard", "fold"};
const char* distTypeName(DistType t) { return kDistTypes[std::clamp(int(t), 0, 2)]; }
const char* fxKey(FxType t) { return kFxKeys[std::clamp(int(t), 0, kNumFxTypes - 1)]; }
const char* fxTitle(FxType t) { return kFxTitles[std::clamp(int(t), 0, kNumFxTypes - 1)]; }
const char* divName(int div) { return div == kDivActivity ? "Activity" : kDivs[std::clamp(div, 0, kNumDivs - 1)]; }
double divBeats(int div) { return div >= 0 && div < kNumDivs ? kDivBeats[div] : 1; }

Params Params::init() {
    Params p;
    auto osc = [](bool on, double level) { OscParams o; o.on = on; o.level = level; return o; };
    p.osc = {osc(true, 0.8), osc(true, 0.45), osc(false, 0.6), osc(false, 0.5), osc(false, 0.5), osc(false, 0.5)};
    p.osc[1].uni = 3;
    p.osc[1].detune = 0.15;
    for (int k = 0; k < 6; ++k) p.osc[k].warpSrc = (k + 1) % 6;   // the next oscillator along
    p.env2.a = 0.01; p.env2.d = 0.6; p.env2.s = 0.2; p.env2.r = 0.5;
    p.env3.a = 0.001; p.env3.d = 0.3; p.env3.s = 0; p.env3.r = 0.3; p.env3.dest = Dest::None; p.env3.amt = 0;
    auto lfo = [](Shape s, double rate, Dest d) { LfoParams l; l.shape = s; l.rate = rate; l.dest = d; return l; };
    p.lfo = {lfo(Shape::Tri, 0.15, Dest::Pos), lfo(Shape::Sine, 5, Dest::Pitch), lfo(Shape::Sine, 0.4, Dest::Cutoff), lfo(Shape::Random, 2, Dest::Pan)};
    return p;
}

Params Params::fromJson(const Json& j, const Params& base) {
    Params p = base;
    if (!j.isObject()) return p;
    num(j, "pos", p.pos); num(j, "grain", p.grain); num(j, "master", p.master); num(j, "analog", p.analog);
    num(j, "glide", p.glide); num(j, "bpm", p.bpm); num(j, "pack", p.pack);
    choice(j, "voices", p.voices, kVoices, VoiceMode::Poly8);
    num(j["vel"], "amp", p.vel.amp); num(j["vel"], "cut", p.vel.cut);
    num(j["sub"], "level", p.sub.level); num(j["sub"], "oct", p.sub.oct);
    num(j["noise"], "level", p.noise.level); num(j["noise"], "color", p.noise.color);

    const Json& fx = j["fx"];
    const Json& ds = fx["dist"];
    flag(ds, "on", p.fx.dist.on); num(ds, "drive", p.fx.dist.drive); num(ds, "tone", p.fx.dist.tone); num(ds, "mix", p.fx.dist.mix);
    choice(ds, "type", p.fx.dist.type, kDistTypes, DistType::Soft);
    const Json& ch = fx["chorus"];
    flag(ch, "on", p.fx.chorus.on); num(ch, "rate", p.fx.chorus.rate); num(ch, "depth", p.fx.chorus.depth); num(ch, "mix", p.fx.chorus.mix);
    { double v = p.fx.chorus.voices; num(ch, "voices", v); p.fx.chorus.voices = v > 3 ? 4 : 2; }
    const Json& dl = fx["delay"];
    flag(dl, "on", p.fx.delay.on); flag(dl, "sync", p.fx.delay.sync); divChoice(dl, "div", p.fx.delay.div, 7);
    num(dl, "time", p.fx.delay.time); num(dl, "fb", p.fx.delay.fb); num(dl, "mix", p.fx.delay.mix); flag(dl, "pingpong", p.fx.delay.pingpong);
    const Json& rv = fx["reverb"];
    flag(rv, "on", p.fx.reverb.on); num(rv, "size", p.fx.reverb.size); num(rv, "damp", p.fx.reverb.damp); num(rv, "mix", p.fx.reverb.mix);
    num(rv, "pre", p.fx.reverb.pre); p.fx.reverb.pre = std::clamp(p.fx.reverb.pre, 0.0, 0.2);
    const Json& eq = fx["eq"];
    flag(eq, "on", p.fx.eq.on); num(eq, "low", p.fx.eq.low); num(eq, "mid", p.fx.eq.mid); num(eq, "high", p.fx.eq.high);
    num(eq, "lowFreq", p.fx.eq.lowFreq); num(eq, "midFreq", p.fx.eq.midFreq); num(eq, "highFreq", p.fx.eq.highFreq); num(eq, "midQ", p.fx.eq.midQ);
    p.fx.eq.lowFreq = std::clamp(p.fx.eq.lowFreq, 30.0, 500.0); p.fx.eq.midFreq = std::clamp(p.fx.eq.midFreq, 200.0, 8000.0);
    p.fx.eq.highFreq = std::clamp(p.fx.eq.highFreq, 1500.0, 16000.0); p.fx.eq.midQ = std::clamp(p.fx.eq.midQ, 0.3, 4.0);
    const Json& ph = fx["phaser"];
    flag(ph, "on", p.fx.phaser.on); num(ph, "rate", p.fx.phaser.rate); num(ph, "color", p.fx.phaser.color); num(ph, "mix", p.fx.phaser.mix);
    flag(ph, "sync", p.fx.phaser.sync); divChoice(ph, "div", p.fx.phaser.div, 5);
    { double v = p.fx.phaser.stages; num(ph, "stages", v); p.fx.phaser.stages = v < 5 ? 4 : v > 7 ? 8 : 6; }
    const Json& fl = fx["flanger"];
    flag(fl, "on", p.fx.flanger.on); num(fl, "rate", p.fx.flanger.rate); num(fl, "fb", p.fx.flanger.fb); num(fl, "mix", p.fx.flanger.mix);
    flag(fl, "sync", p.fx.flanger.sync); divChoice(fl, "div", p.fx.flanger.div, 3);
    const Json& cr = fx["crush"];
    flag(cr, "on", p.fx.crush.on); num(cr, "bits", p.fx.crush.bits); num(cr, "rate", p.fx.crush.rate); num(cr, "mix", p.fx.crush.mix);
    const Json& tp = fx["tape"];
    flag(tp, "on", p.fx.tape.on); num(tp, "wow", p.fx.tape.wow); num(tp, "drive", p.fx.tape.drive); num(tp, "tone", p.fx.tape.tone); num(tp, "mix", p.fx.tape.mix);
    const Json& cm = fx["comp"];
    flag(cm, "on", p.fx.comp.on); num(cm, "amount", p.fx.comp.amount); num(cm, "release", p.fx.comp.release); num(cm, "mix", p.fx.comp.mix);
    num(cm, "attack", p.fx.comp.attack); p.fx.comp.attack = std::clamp(p.fx.comp.attack, 0.0001, 0.1);
    num(cm, "ratio", p.fx.comp.ratio); p.fx.comp.ratio = p.fx.comp.ratio < 3 ? 2 : p.fx.comp.ratio > 7 ? 10 : 4;
    flag(cm, "auto", p.fx.comp.autoGain);
    // The slots: four known effects, or the default four.
    if (const Json& sl = fx["slots"]; sl.isArray() && sl.items().size() == 4) {
        std::array<FxType, 4> slots{};
        bool ok = true;
        for (size_t n = 0; n < 4 && ok; ++n) {
            const Json& t = sl.items()[n];
            const int i = t.isString() ? indexOf(kFxKeys, t.asString()) : -1;
            ok = i >= 0;
            if (ok) slots[n] = FxType(i);
        }
        if (ok) p.fx.slots = slots;
    }

    for (int k = 0; k < 6; ++k) {
        const Json& o = j["osc"][size_t(k)];
        OscParams& c = p.osc[k];
        flag(o, "on", c.on); num(o, "level", c.level); num(o, "pan", c.pan); num(o, "oct", c.oct);
        num(o, "semi", c.semi); num(o, "fine", c.fine);
        double uni = c.uni;
        num(o, "uni", uni);
        c.uni = std::clamp(int(std::floor(uni + 0.5)), 1, 8);
        num(o, "detune", c.detune); num(o, "spread", c.spread);
        choice(o, "warp", c.warp, kWarps, Warp::Off);
        num(o, "warpAmt", c.warpAmt);
        c.warpAmt = std::clamp(c.warpAmt, 0.0, 1.0);
        double src = c.warpSrc;
        num(o, "warpSrc", src);
        c.warpSrc = std::clamp(int(std::floor(src + 0.5)), 0, 6);
    }
    const Json& f = j["filter"];
    choice(f, "type", p.filter.type, kFilters, FilterType::LP24);
    num(f, "cutoff", p.filter.cutoff); num(f, "res", p.filter.res); num(f, "drive", p.filter.drive); num(f, "keytrack", p.filter.keytrack);
    env(j["env1"], p.env1);
    env(j["env2"], p.env2);
    choice(j["env2"], "dest", p.env2.dest, kDests, Dest::None);
    num(j["env2"], "amt", p.env2.amt);
    env(j["env3"], p.env3);
    choice(j["env3"], "dest", p.env3.dest, kDests, Dest::None);
    num(j["env3"], "amt", p.env3.amt);
    for (int i = 0; i < 4; ++i) {
        const Json& l = j["lfo"][size_t(i)];
        LfoParams& L = p.lfo[i];
        choice(l, "shape", L.shape, kShapes, Shape::Sine);
        num(l, "rate", L.rate);
        choice(l, "dest", L.dest, kDests, Dest::None);
        num(l, "amt", L.amt);
        flag(l, "sync", L.sync);
        divChoice(l, "div", L.div, 5, true);
        flag(l, "retrig", L.retrig);
        flag(l, "mirror", L.mirror);
    }
    double cap = p.cap;
    num(j, "cap", cap);
    p.cap = std::clamp(int(cap), 1, 8);

    p.pos = std::clamp(p.pos, 0.0, 1.0);
    p.pack = std::clamp(p.pack, 0.0, 1.0);
    p.grain = std::clamp(p.grain, 0.01, 1.0);   // the website stops at 0.4; the plugin goes to the whole run
    p.bpm = std::clamp(p.bpm, 40.0, 240.0);
    return p;
}

Json Params::toJson() const {
    Json o = Json::object();
    o.set("pos", pos); o.set("grain", grain); o.set("master", master); o.set("analog", analog);
    o.set("glide", glide); o.set("bpm", bpm); o.set("pack", pack); o.set("voices", voicesName(voices));
    Json v = Json::object(); v.set("amp", vel.amp); v.set("cut", vel.cut); o.set("vel", v);
    Json s = Json::object(); s.set("level", sub.level); s.set("oct", sub.oct); o.set("sub", s);
    Json n = Json::object(); n.set("level", noise.level); n.set("color", noise.color); o.set("noise", n);

    Json ch = Json::object();
    ch.set("on", fx.chorus.on); ch.set("rate", fx.chorus.rate); ch.set("depth", fx.chorus.depth); ch.set("mix", fx.chorus.mix); ch.set("voices", fx.chorus.voices);
    Json dl = Json::object();
    dl.set("on", fx.delay.on); dl.set("sync", fx.delay.sync); dl.set("div", divName(fx.delay.div)); dl.set("time", fx.delay.time);
    dl.set("fb", fx.delay.fb); dl.set("mix", fx.delay.mix); dl.set("pingpong", fx.delay.pingpong);
    Json rv = Json::object();
    rv.set("on", fx.reverb.on); rv.set("size", fx.reverb.size); rv.set("damp", fx.reverb.damp); rv.set("mix", fx.reverb.mix); rv.set("pre", fx.reverb.pre);
    Json ds = Json::object();
    ds.set("on", fx.dist.on); ds.set("drive", fx.dist.drive); ds.set("tone", fx.dist.tone); ds.set("mix", fx.dist.mix); ds.set("type", distTypeName(fx.dist.type));
    Json fxo = Json::object(); fxo.set("dist", ds); fxo.set("chorus", ch); fxo.set("delay", dl); fxo.set("reverb", rv);
    Json eqj = Json::object();
    eqj.set("on", fx.eq.on); eqj.set("low", fx.eq.low); eqj.set("mid", fx.eq.mid); eqj.set("high", fx.eq.high);
    eqj.set("lowFreq", fx.eq.lowFreq); eqj.set("midFreq", fx.eq.midFreq); eqj.set("highFreq", fx.eq.highFreq); eqj.set("midQ", fx.eq.midQ); fxo.set("eq", eqj);
    Json ph = Json::object();
    ph.set("on", fx.phaser.on); ph.set("rate", fx.phaser.rate); ph.set("color", fx.phaser.color); ph.set("mix", fx.phaser.mix);
    ph.set("sync", fx.phaser.sync); ph.set("div", divName(fx.phaser.div)); ph.set("stages", fx.phaser.stages); fxo.set("phaser", ph);
    Json fl = Json::object();
    fl.set("on", fx.flanger.on); fl.set("rate", fx.flanger.rate); fl.set("fb", fx.flanger.fb); fl.set("mix", fx.flanger.mix);
    fl.set("sync", fx.flanger.sync); fl.set("div", divName(fx.flanger.div)); fxo.set("flanger", fl);
    Json cr = Json::object();
    cr.set("on", fx.crush.on); cr.set("bits", fx.crush.bits); cr.set("rate", fx.crush.rate); cr.set("mix", fx.crush.mix); fxo.set("crush", cr);
    Json tp = Json::object();
    tp.set("on", fx.tape.on); tp.set("wow", fx.tape.wow); tp.set("drive", fx.tape.drive); tp.set("tone", fx.tape.tone); tp.set("mix", fx.tape.mix); fxo.set("tape", tp);
    Json cm = Json::object();
    cm.set("on", fx.comp.on); cm.set("amount", fx.comp.amount); cm.set("release", fx.comp.release); cm.set("mix", fx.comp.mix);
    cm.set("attack", fx.comp.attack); cm.set("ratio", fx.comp.ratio); cm.set("auto", fx.comp.autoGain); fxo.set("comp", cm);
    Json sl = Json::array();
    for (const auto t : fx.slots) sl.push(Json(std::string(fxKey(t))));
    fxo.set("slots", sl);
    o.set("fx", fxo);

    Json oscs = Json::array();
    for (const auto& c : osc) {
        Json x = Json::object();
        x.set("on", c.on); x.set("level", c.level); x.set("pan", c.pan); x.set("oct", c.oct); x.set("semi", c.semi);
        x.set("fine", c.fine); x.set("uni", c.uni); x.set("detune", c.detune); x.set("spread", c.spread);
        x.set("warp", warpName(c.warp)); x.set("warpAmt", c.warpAmt); x.set("warpSrc", c.warpSrc);
        oscs.push(x);
    }
    o.set("osc", oscs);
    Json f = Json::object();
    f.set("type", filterName(filter.type)); f.set("cutoff", filter.cutoff); f.set("res", filter.res);
    f.set("drive", filter.drive); f.set("keytrack", filter.keytrack);
    o.set("filter", f);
    o.set("env1", envJson(env1));
    Json e2 = envJson(env2); e2.set("dest", destName(env2.dest)); e2.set("amt", env2.amt); o.set("env2", e2);
    Json e3 = envJson(env3); e3.set("dest", destName(env3.dest)); e3.set("amt", env3.amt); o.set("env3", e3);
    Json lfos = Json::array();
    for (const auto& L : lfo) {
        Json x = Json::object();
        x.set("shape", shapeName(L.shape)); x.set("rate", L.rate); x.set("dest", destName(L.dest)); x.set("amt", L.amt);
        x.set("sync", L.sync); x.set("div", divName(L.div)); x.set("retrig", L.retrig); x.set("mirror", L.mirror);
        lfos.push(x);
    }
    o.set("lfo", lfos);
    return o;
}

}  // namespace wr
