// The engine for the website: the same C++ core as the plugin, built to WebAssembly
// (tools/build_wasm.sh) behind a flat C interface. The page loads it twice:
//   - in the audio worklet (web/waverunner-synth-worklet.js), which plays: the patch, the macros,
//     the wavetables and curves, notes in, audio and the engine's state out;
//   - in the table worker (web/waverunner-tables.js), which builds the wavetables from a track
//     with the plugin's own TableBuilder, off the audio thread.
// Text (JSON) and arrays go through buffers in the module's memory: the caller asks for one of the
// right size, writes into it, then calls the function that reads it.
#include <array>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

#include "core/Engine.h"
#include "core/Json.h"
#include "core/Params.h"
#include "core/PatchFields.h"
#include "core/Tables.h"
#include "core/Track.h"

#define WR_EXPORT(name) extern "C" __attribute__((export_name(#name)))

using namespace wr;

namespace {
std::unique_ptr<Engine> gEngine;
Params gKnobs = Params::init(), gPlayed = Params::init();
MacroSet gMacros;
std::array<double, 4> gMacroValues{};
std::array<double, 4> gMacroNow{};
bool gMacrosMove = false;   // an LFO or mod envelope drives a macro: re-apply every block
float gOut[2][Engine::kBlock];
float gState[64];
std::vector<char> gText;

std::array<std::shared_ptr<OscTable>, kNumOscs> gNewTables;
std::shared_ptr<Curves> gNewCurves;

// The table worker's side.
TableBuilder gBuilder;
Track gTrack;
TableSet gBuilt;
int gBuiltRun = -1;

Json textJson(int len) { return Json::parse(std::string(gText.data(), size_t(std::max(0, len)))); }

// The macros' values now: their knobs, plus any LFO or mod envelope aimed at them (as the plugin
// does it, from the engine's last block), then the patch played: the knobs plus their modulation.
void applyMacros() {
    std::array<double, 4> v = gMacroValues;
    if (gEngine) {
        const EngineState& st = gEngine->state();
        for (int i = 0; i < 4; ++i)
            if (const int d = int(gKnobs.lfo[size_t(i)].dest) - int(Dest::M1); d >= 0) v[size_t(d)] += gKnobs.lfo[size_t(i)].amt * st.lfoOut[size_t(i)];
        if (const int d = int(gKnobs.env2.dest) - int(Dest::M1); d >= 0) v[size_t(d)] += gKnobs.env2.amt * st.env2Level;
        if (const int d = int(gKnobs.env3.dest) - int(Dest::M1); d >= 0) v[size_t(d)] += gKnobs.env3.amt * st.env3Level;
    }
    for (auto& x : v) x = std::min(1.0, std::max(0.0, x));
    gMacroNow = v;
    if (gMacros.empty()) gPlayed = gKnobs; else gMacros.apply(gKnobs, v, gPlayed);
    if (gEngine) gEngine->setParams(gPlayed);
}

void updateMoving() {
    bool on = false;
    for (const auto& L : gKnobs.lfo) on = on || (int(L.dest) >= int(Dest::M1) && L.amt != 0);
    on = on || (int(gKnobs.env2.dest) >= int(Dest::M1) && gKnobs.env2.amt != 0) || (int(gKnobs.env3.dest) >= int(Dest::M1) && gKnobs.env3.amt != 0);
    gMacrosMove = on && !gMacros.empty();
}
}  // namespace

// ---- shared ------------------------------------------------------------------------------------
WR_EXPORT(wr_text) char* wr_text(int len) { if (int(gText.size()) < len + 1) gText.resize(size_t(len) + 1); return gText.data(); }

// ---- the worklet: playing ----------------------------------------------------------------------
// seed: the engine's random numbers (analog drift, noise, S&H); the page passes a random one.
WR_EXPORT(wr_init) void wr_init(double sampleRate, unsigned seed) {
    gEngine = std::make_unique<Engine>(sampleRate, seed);
    applyMacros();
}

// The patch, as JSON (the window's knobs; "cap" limits the voices on slow machines).
WR_EXPORT(wr_params) void wr_params(int len) {
    const Json j = textJson(len);
    gKnobs = Params::fromJson(j, Params::init());
    if (j["cap"].isNumber()) gKnobs.cap = std::max(1, std::min(8, int(j["cap"].asNumber())));
    updateMoving();
    applyMacros();
}

// The macros, as JSON: {"values": [4], "targets": [{"id", "lo", "hi", "curve", "amts": [4]}]}.
WR_EXPORT(wr_macros) int wr_macros(int len) {
    const Json j = textJson(len);
    gMacros.clear();
    for (int m = 0; m < 4; ++m) gMacroValues[size_t(m)] = j["values"][size_t(m)].isNumber() ? j["values"][size_t(m)].asNumber() : 0;
    int unknown = 0;
    for (const auto& t : j["targets"].items()) {
        std::array<double, 4> a{};
        for (int m = 0; m < 4; ++m) a[size_t(m)] = t["amts"][size_t(m)].isNumber() ? t["amts"][size_t(m)].asNumber() : 0;
        if (!gMacros.add(t["id"].asString(), t["lo"].asNumber(), t["hi"].asNumber(), int(t["curve"].asNumber()), a)) ++unknown;
    }
    updateMoving();
    applyMacros();
    return unknown;
}

// Wavetables: for each oscillator k, wr_table_new(k, frames), fill its levels and gains, then
// wr_tables_commit() hands all six to the engine (which crossfades from the old ones).
WR_EXPORT(wr_table_new) void wr_table_new(int k, int frames) {
    auto t = std::make_shared<OscTable>();
    t->frames = std::max(1, frames);
    for (int l = 0; l < kLevels; ++l) t->levels[size_t(l)].assign(size_t(t->frames) * size_t(kTableSize >> l), 0.0f);
    t->gain.assign(size_t(t->frames), 1.0f);
    gNewTables[size_t(k)] = t;
}
WR_EXPORT(wr_table_level) float* wr_table_level(int k, int l) { return gNewTables[size_t(k)]->levels[size_t(l)].data(); }
WR_EXPORT(wr_table_gain) float* wr_table_gain(int k) { return gNewTables[size_t(k)]->gain.data(); }
WR_EXPORT(wr_tables_commit) void wr_tables_commit() {
    TableSet set;
    for (int k = 0; k < kNumOscs; ++k) set[size_t(k)] = gNewTables[size_t(k)], gNewTables[size_t(k)].reset();
    gEngine->setTables(set);
    gEngine->takeRetired();   // freed here: the browser's audio thread may allocate
}

// The activity's curves (heart rate, cadence, pace, power, grade: 0..1 by distance; any may be
// empty): wr_curve(which, n) for each, fill it, then wr_curves_commit(moving seconds).
WR_EXPORT(wr_curve) float* wr_curve(int which, int n) {
    if (!gNewCurves) gNewCurves = std::make_shared<Curves>();
    std::vector<float>* c[] = {&gNewCurves->hr, &gNewCurves->cad, &gNewCurves->pace, &gNewCurves->pwr, &gNewCurves->grade};
    c[which]->assign(size_t(std::max(0, n)), 0.0f);
    return c[which]->data();
}
WR_EXPORT(wr_curves_commit) void wr_curves_commit(double totalSecs) {
    if (!gNewCurves) gNewCurves = std::make_shared<Curves>();
    gNewCurves->totalSecs = totalSecs;
    gEngine->setCurves(std::move(gNewCurves));
    gNewCurves.reset();
    gEngine->takeRetired();
}

WR_EXPORT(wr_note_on) void wr_note_on(int note, double vel) { gEngine->noteOn(note, vel); }
WR_EXPORT(wr_note_off) void wr_note_off(int note) { gEngine->noteOff(note); }
WR_EXPORT(wr_all_off) void wr_all_off() { gEngine->allOff(); }
WR_EXPORT(wr_bend) void wr_bend(double semitones) { gEngine->setBend(semitones); }
WR_EXPORT(wr_wheel) void wr_wheel(double v) { gEngine->setWheel(v); }

// Plays n (<= 128) samples into wr_out(0) and wr_out(1).
WR_EXPORT(wr_process) void wr_process(int n) {
    n = std::max(0, std::min(int(Engine::kBlock), n));
    if (gMacrosMove) applyMacros();
    gEngine->process(gOut[0], gOut[1], n);
}
WR_EXPORT(wr_out) float* wr_out(int c) { return gOut[c ? 1 : 0]; }

// What the window shows, as floats: pos, voices, cut, res, posMod, cutMod, resMod, then per LFO
// (4) phase, S&H value, shown (0/1), then env1-3 stage and level, then the four macros now.
WR_EXPORT(wr_state) float* wr_state() {
    const EngineState& s = gEngine->state();
    float* o = gState;
    *o++ = float(s.pos); *o++ = float(s.voices); *o++ = float(s.cut); *o++ = float(s.res);
    *o++ = float(s.posMod); *o++ = float(s.cutMod); *o++ = float(s.resMod);
    for (int i = 0; i < 4; ++i) { *o++ = float(s.lfoPhase[size_t(i)]); *o++ = float(s.lfoValue[size_t(i)]); *o++ = s.lfoShown[size_t(i)] ? 1.0f : 0.0f; }
    *o++ = float(s.env1Stage); *o++ = float(s.env1Level); *o++ = float(s.env2Stage); *o++ = float(s.env2Level);
    *o++ = float(s.env3Stage); *o++ = float(s.env3Level);
    for (int m = 0; m < 4; ++m) *o++ = float(gMacroNow[size_t(m)]);
    return gState;
}

// The section metric and Surge LFOs' shapes now (4 x EngineState::kPicPoints floats; zero for other shapes).
WR_EXPORT(wr_lfo_pics) const float* wr_lfo_pics() { return gEngine->state().lfoPic[0].data(); }
WR_EXPORT(wr_pic_points) int wr_pic_points() { return EngineState::kPicPoints; }

// ---- the worker: building wavetables ------------------------------------------------------------
// The track's points: wr_track(n) gives room for lat, lng and alt (n doubles each, in that order).
WR_EXPORT(wr_track) double* wr_track(int n) {
    static std::vector<double> buf;
    buf.assign(size_t(std::max(0, n)) * 3, 0.0);
    gTrack = Track{};
    return buf.data();
}
// Builds the tables for run `run` (any number that changes when the track does) at this grain.
WR_EXPORT(wr_build) int wr_build(int run, int n, double grain, const double* pts) {
    if (run != gBuiltRun) {
        gTrack = Track{};
        gTrack.lat.assign(pts, pts + n);
        gTrack.lng.assign(pts + n, pts + 2 * n);
        gTrack.alt.assign(pts + 2 * n, pts + 3 * n);
        gBuiltRun = run;
    }
    gBuilt = gBuilder.build(gTrack, std::to_string(run), grain);
    return 1;
}
WR_EXPORT(wr_built_frames) int wr_built_frames(int k) { return gBuilt[size_t(k)] ? gBuilt[size_t(k)]->frames : 0; }
WR_EXPORT(wr_built_level) const float* wr_built_level(int k, int l) { return gBuilt[size_t(k)]->levels[size_t(l)].data(); }
WR_EXPORT(wr_built_gain) const float* wr_built_gain(int k) { return gBuilt[size_t(k)]->gain.data(); }

// For tests: whether a knob id is one the macros can drive.
WR_EXPORT(wr_field_known) int wr_field_known(int len) {
    Params p;
    return patchField(p, std::string(gText.data(), size_t(len))) ? 1 : 0;
}
