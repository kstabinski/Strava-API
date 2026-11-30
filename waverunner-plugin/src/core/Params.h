// A Waverunner patch: the same fields as the website's patch object (waverunner-synth-ui.js),
// so patches and share links move between the website and the plugin as the same JSON.
#pragma once

#include <array>
#include <string>

#include "Json.h"

namespace wr {

// M1..M4: the plugin's macros (the engine itself leaves them alone; the plugin turns the macro).
enum class Dest { None, Pos, Cutoff, Res, Pitch, Vol, Pan, M1, M2, M3, M4 };
inline bool directDest(Dest d) { return d != Dest::None && int(d) <= int(Dest::Pan); }
constexpr int kNumDests = 6;   // excluding None; index = int(dest) - 1

enum class Shape { Sine, Tri, Saw, Square, Random, W0, W1, W2, W3, W4, W5, HeartRate, Cadence, Pace, Power, Grade };
enum class FilterType { Ladder, LP24, LP12, HP12, BP12, Off, Notch, Comb, Formant };   // new types go last, so saved indices keep their meaning
enum class VoiceMode { Poly8, Poly6, Poly4, Mono, Legato };
constexpr int kNumDivs = 12;            // the tempo's note values
constexpr int kDivActivity = kNumDivs;  // LFOs only: one cycle over the activity's moving time

// Lists in the same order and spelling as the website.
const char* destName(Dest d);
const char* shapeName(Shape s);
const char* filterName(FilterType f);
const char* voicesName(VoiceMode v);
const char* divName(int div);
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
};

struct Params {
    double pos = 0.35, grain = 0.05, master = 0.7, analog = 0, glide = 0, bpm = 120;
    VoiceMode voices = VoiceMode::Poly8;
    struct { double amp = 0.75, cut = 0; } vel;
    struct { double level = 0, oct = -1; } sub;
    struct { double level = 0, color = 0.5; } noise;
    struct {
        struct { bool on = false; double drive = 0.5, tone = 0.6, mix = 1; } dist;
        struct { bool on = false; double rate = 0.5, depth = 0.5, mix = 0.5; } chorus;
        struct { bool on = false, sync = true; int div = 7; double time = 0.35, fb = 0.35, mix = 0.25; bool pingpong = true; } delay;
        struct { bool on = false; double size = 0.6, damp = 0.4, mix = 0.25; } reverb;
        // The order the effects run in (0 distortion, 1 chorus, 2 delay, 3 reverb). The plugin sets
        // it (its own setting, kept out of the patch); the website always runs them in this order.
        std::array<int, 4> order{{0, 1, 2, 3}};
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
