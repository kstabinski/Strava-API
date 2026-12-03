// A Waverunner patch: the same fields as the JavaScript synth's patch object
// (web/waverunner-synth-ui.js), so a patch is the same JSON in the plugin, presets and the website.
#pragma once

#include <array>
#include <string>

#include "Json.h"

namespace wr {

// M1..M4: the plugin's macros (the engine itself leaves them alone; the plugin turns the macro).
enum class Dest { None, Pos, Cutoff, Res, Pitch, Vol, Pan, M1, M2, M3, M4 };
inline bool directDest(Dest d) { return d != Dest::None && int(d) <= int(Dest::Pan); }
constexpr int kNumDests = 6;   // excluding None; index = int(dest) - 1

enum class Shape { Sine, Tri, Saw, Square, Random, W0, W1, W2, W3, W4, W5, HeartRate, Cadence, Pace, Power, Grade,
                   // The section's own metrics: across the stretch at Position (as long as the metric
                   // window), with the line between its ends taken out, so each cycle loops seamlessly.
                   SecHeartRate, SecCadence, SecPace, SecPower, SecGrade,
                   // Surge: the same, of the metric's quick changes only (surges and recoveries).
                   SurgeHeartRate, SurgeCadence, SurgePace, SurgePower, SurgeGrade };
inline bool isSectionMetric(Shape s) { return s >= Shape::SecHeartRate && s <= Shape::SecGrade; }
inline bool isSurge(Shape s) { return s >= Shape::SurgeHeartRate && s <= Shape::SurgeGrade; }
// Shapes read over the whole activity, which Mirror can play forward then backward.
inline bool isWholeActivity(Shape s) { return (s >= Shape::W3 && s <= Shape::W5) || (s >= Shape::HeartRate && s <= Shape::Grade); }
enum class FilterType { Ladder, LP24, LP12, HP12, BP12, Off, Notch, Comb, Formant };   // new types go last, so saved indices keep their meaning
enum class VoiceMode { Poly8, Poly6, Poly4, Mono, Legato };
// The effects a slot can hold (new ones go last, so saved indices keep their meaning).
enum class DistType { Soft, Hard, Fold };
const char* distTypeName(DistType t);
enum class FxType { Dist, Chorus, Delay, Reverb, EQ, Phaser, Flanger, Crush, Tape, Comp };
constexpr int kNumFxTypes = 10;
constexpr int kNumDivs = 12;            // the tempo's note values
constexpr int kDivActivity = kNumDivs;  // LFOs only: one cycle over the activity's moving time

// Lists in the same order and spelling as the website.
const char* destName(Dest d);
const char* shapeName(Shape s);
const char* filterName(FilterType f);
const char* voicesName(VoiceMode v);
const char* divName(int div);
const char* fxKey(FxType t);    // "dist", "chorus", ... as in the patch
const char* fxTitle(FxType t);  // "Distortion", "Chorus", ...
double divBeats(int div);   // in quarter notes

// Warp: how an oscillator's wave is bent before it plays. Sync, Bend, Mirror and Quantize reshape
// where in the wave it reads; FM, Ring and AM use another oscillator (warpSrc: 0-5, or 6 for the
// sub) as a modulator. warpAmt 0..1; at 0 nothing changes.
enum class Warp { Off, Sync, Bend, Mirror, Quantize, FM, Ring, AM };
struct OscParams {
    bool on = false;
    double level = 0.5, pan = 0, oct = 0, semi = 0, fine = 0;
    int uni = 1;
    double detune = 0.2, spread = 0.5;
    Warp warp = Warp::Off;
    double warpAmt = 0;
    int warpSrc = 1;
};
const char* warpName(Warp w);
struct EnvParams { double a = 0.01, d = 0.4, s = 0.75, r = 0.5; };
struct ModEnvParams : EnvParams { Dest dest = Dest::Cutoff; double amt = 0.35; };
struct LfoParams {
    Shape shape = Shape::Sine;
    double rate = 1;
    Dest dest = Dest::None;
    double amt = 0;
    bool sync = false;
    int div = 5;   // "1/4"
    bool retrig = false;
    bool mirror = false;   // whole-activity shapes: forward one cycle, backward the next (no jump at the wrap)
};

struct Params {
    double pos = 0.35, grain = 0.05, master = 0.7, analog = 0, glide = 0, bpm = 120;
    double pack = 0;   // Pack: unison copies and notes read the route a little apart (0 = all at Position)
    VoiceMode voices = VoiceMode::Poly8;
    struct { double amp = 0.75, cut = 0; } vel;
    struct { double level = 0, oct = -1; } sub;
    struct { double level = 0, color = 0.5; } noise;
    struct {
        struct { bool on = false; double drive = 0.5, tone = 0.6, mix = 1; DistType type = DistType::Soft; } dist;
        struct { bool on = false; double rate = 0.5, depth = 0.5, mix = 0.5; int voices = 2; } chorus;
        struct { bool on = false, sync = true; int div = 7; double time = 0.35, fb = 0.35, mix = 0.25; bool pingpong = true; } delay;
        struct { bool on = false; double size = 0.6, damp = 0.4, mix = 0.25, pre = 0; } reverb;   // pre: seconds
        struct { bool on = false; double low = 0, mid = 0, high = 0, lowFreq = 120, midFreq = 1000, highFreq = 6000, midQ = 0.7; } eq;   // gains in dB
        struct { bool on = false; double rate = 0.3, color = 0.5, mix = 1; bool sync = false; int div = 5, stages = 6; } phaser;
        struct { bool on = false; double rate = 0.15, fb = 0.5, mix = 1; bool sync = false; int div = 3; } flanger;
        struct { bool on = false; double bits = 8, rate = 12000, mix = 1; } crush;
        struct { bool on = false; double wow = 0.3, drive = 0.3, tone = 0.6, mix = 1; } tape;
        struct { bool on = false; double amount = 0.5, attack = 0.01, release = 0.15, mix = 1, ratio = 4; bool autoGain = true; } comp;
        // The four slots, in the order they run: which effect each holds. An effect in two slots
        // runs in the first.
        std::array<FxType, 4> slots{{FxType::Dist, FxType::Chorus, FxType::Delay, FxType::Reverb}};
    } fx;
    std::array<OscParams, 6> osc;
    struct { FilterType type = FilterType::LP24; double cutoff = 2400, res = 0.2, drive = 0, keytrack = 0.3; } filter;
    EnvParams env1;
    ModEnvParams env2;
    ModEnvParams env3;   // mod envelope 2
    std::array<LfoParams, 4> lfo;
    int cap = 8;   // voice cap for slow machines (not part of a saved patch)

    // The website's Init patch.
    static Params init();
    // Reads a patch (full or partial) over `base`, checked the same way as the website:
    // numbers must be finite, switches true/false, choices from the known lists.
    static Params fromJson(const Json& j, const Params& base = init());
    Json toJson() const;
};

}  // namespace wr
