// Waverunner synth engine. Line-for-line port of waverunner-synth-worklet.js.
//
// Voices: up to 8 (poly), or one (mono / legato, last-note priority). Each voice runs six
// wavetable oscillators with up to 8 unison voices each, a sine sub and noise, then drive and a
// filter (state-variable 12/24 dB, or a Moog-style ladder with saturation inside its resonance
// loop), an amp envelope, a mod envelope and four LFOs (free-running or restarted on every note,
// free or tempo-synced). After the voices: chorus, delay, reverb.
//
// Threading: everything here runs on the audio thread and nothing allocates or frees memory.
// setTables() and setCurves() only swap pointers; what they replace is handed back through
// takeRetired() so it can be freed on another thread.
#pragma once

#include <array>
#include <cstdint>
#include <memory>
#include <vector>

#include "Params.h"
#include "Tables.h"

namespace wr {

// mulberry32: small, fast, and identical in JS, so tests can seed both engines the same way.
class Random {
public:
    explicit Random(uint32_t seed = 0x9E3779B9u) : a_(seed) {}
    void seed(uint32_t s) { a_ = s; }
    double next() {   // [0, 1)
        a_ += 0x6D2B79F5u;
        uint32_t t = (a_ ^ (a_ >> 15)) * (1u | a_);
        t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
        return double(t ^ (t >> 14)) / 4294967296.0;
    }
private:
    uint32_t a_;
};

// Heart rate, cadence and pace over the run (0..1, by distance) for the metric LFO shapes.
struct Curves {
    std::vector<float> hr, cad, pace, pwr, grade;   // empty = the activity doesn't have it
    double totalSecs = 0;                           // its moving time (0 = it has no times): the "Activity" LFO rate
};
using CurvesPtr = std::shared_ptr<const Curves>;

// What the interface shows: the newest voice's position, filter and envelopes, and the LFOs.
struct EngineState {
    double pos = 0;
    int voices = 0;
    double cut = 0, res = 0;
    double posMod = 0, cutMod = 0, resMod = 0;   // the modulation apart from the knobs (Engine.cpp)
    std::array<double, 4> lfoPhase{}, lfoValue{};   // phase 0..1 and S&H value per LFO
    std::array<bool, 4> lfoShown{};                  // false: key-synced and no note playing
    std::array<double, 4> lfoOut{};                  // each LFO's output now, -1..1 (the newest note's, if key-synced)
    // The section metric and Surge LFOs' shapes as they are now (they move with Position), 48 points
    // each, for the window's pictures (zero for other shapes, which the window draws itself).
    static constexpr int kPicPoints = 48;
    std::array<std::array<float, kPicPoints>, 4> lfoPic{};
    int env1Stage = 0, env2Stage = 0, env3Stage = 0;
    double env1Level = 0, env2Level = 0, env3Level = 0;
};

class Engine {
public:
    static constexpr int kBlock = 128;     // the browser's render quantum; block-rate maths runs per block
    static constexpr int kMaxVoices = 8;
    static constexpr int kMaxUni = 8;

    explicit Engine(double sampleRate, uint32_t seed = 0x9E3779B9u);

    void setParams(const Params& p) { p_ = p; hasParams_ = true; }
    const Params& params() const { return p_; }
    double sampleRate() const { return sr_; }
    void setTables(const TableSet& t);      // crossfades from the previous tables over 30 ms
    void setCurves(CurvesPtr c);
    struct Retired { TableSet tables; CurvesPtr curves; bool empty() const; };
    Retired takeRetired();                  // what's no longer in use (free it off the audio thread)

    void noteOn(int note, double vel);      // vel 0..1
    void noteOff(int note);
    void allOff();
    void setBend(double semitones) { bend_ = semitones; }
    void setWheel(double v) { wheel_ = v; }   // 0..1, adds up to half the range to Position

    // Renders n samples (any size), split into blocks of up to 128 samples.
    void process(float* left, float* right, int n);
    const EngineState& state() const { return state_; }
    Random& random() { return rng_; }

private:
    struct Env { int stage = 0; double level = 0; };
    static constexpr int kComb = 4096;   // the comb filter's delay line per channel (its lowest pitch is the sample rate / kComb)
    struct Voice {
        int note = -1;
        double vel = 0;
        bool gate = false, active = false;
        int64_t age = 0;
        Env e1, e2, e3;
        std::array<double, 8> f{};      // filter state: 2 channels x 4
        std::array<double, 2> lad{};    // ladder: last output per channel
        std::array<double, 2 * kComb> comb{};   // comb: the delay line per channel
        int combW = 0;                  // and where it writes
        std::array<std::array<double, kMaxUni>, 6> ph{};
        std::array<double, 6 * kMaxUni> slop{}, drift{}, driftTo{};
        std::array<double, 8> lfoPh{}, lfoSH{};
        std::array<bool, 8> lfoBack{};   // Mirror: playing this cycle backward
        double subPh = 0, nzL = 0, nzR = 0;
        std::array<double, 7> mph{};    // Warp: each modulator's phase (the six oscillators, the sub)
        double cutSlop = 0, slide = 0, cut = 0, res = 0;
    };
    struct Ring {
        std::vector<float> b;
        int n = 1, w = 0;
        void init(int size) { n = size; b.assign(size_t(size), 0.0f); w = 0; }
        void push(double x) { b[size_t(w)] = float(x); w = (w + 1) % n; }
        double read(double d) const;
    };
    struct Comb {
        std::vector<float> b;
        int i = 0;
        double z = 0;
        double run(double x, double fb, double damp);
    };
    struct Allpass {
        std::vector<float> b;
        int i = 0;
        double run(double x);
    };
    using Mod = std::array<double, kNumDests>;   // pos, cutoff, res, pitch, vol, pan

    void processBlock(float* L, float* R, int N);
    void dcBlock(float* L, float* R, int N, int at);
    void effects(float* L, float* R, int N, double bpm);
    void fxDist(float* L, float* R, int N);
    void fxChorus(float* L, float* R, int N);
    void fxDelay(float* L, float* R, int N, double bpm);
    void fxReverb(float* L, float* R, int N);
    void fxEq(float* L, float* R, int N);
    void fxPhaser(float* L, float* R, int N, double bpm);
    void fxFlanger(float* L, float* R, int N, double bpm);
    void fxCrush(float* L, float* R, int N);
    void fxTape(float* L, float* R, int N);
    void fxComp(float* L, float* R, int N);
    double envStep(Env& e, const EnvParams& p, bool gate, double sr);
    double lfoRate(const LfoParams& L, double bpm) const;
    double shapeAt() const;
    double tableAt(int k, double x) const;
    double tableGain(int k) const;
    double plainWave(int k, double ph) const;
    double waveValue(int k, double ph) const;
    double shapeValue(const LfoParams& L, double ph, double sh) const;
    // Mirror: the phase a whole-activity shape reads at, forward one cycle and backward the next.
    // Longitude, Elevation and Latitude turn 2.5% short of their tables' ends: band-limiting smears
    // the jump from finish to start across the last few samples there, which Mirror is there to avoid.
    static double mirrored(const LfoParams& L, double ph, bool back) {
        if (!L.mirror || !isWholeActivity(L.shape)) return ph;
        const double x = back ? 1 - ph : ph;
        if (L.shape >= Shape::W3 && L.shape <= Shape::W5) { constexpr double e = 0.025; return e + x * (1 - 2 * e); }
        return x;
    }
    // Section metrics and Surge (Shape::SecHeartRate on): the metric window, and refreshing the
    // high-passed curves and the natural scale when the activity or the window changes.
    double metricWindow() const;
    void refreshMetrics();
    double sectionMetric(Shape s, double ph) const;
    bool isPoly() const { return p_.voices != VoiceMode::Mono && p_.voices != VoiceMode::Legato; }
    int limit() const;
    void trigger(Voice& v, double vel, bool retrigger);
    double rnd() { return rng_.next(); }

    double sr_;
    Params p_;
    bool hasParams_ = false;
    TableSet tables_{}, old_{};
    Retired retired_;
    std::array<double, 6> fade_{};
    std::array<Voice, kMaxVoices> voices_;
    std::array<double, 8> lfoPh_{}, lfoSH_{};
    std::array<bool, 8> lfoBack_{};   // Mirror, for the free-running LFOs
    std::array<double, 8> dc_{};   // DC blockers: x1, y1 per channel, before and after the effects
    int lastNote_ = -1;
    std::vector<int> stack_;
    double pos_ = 0.35, bend_ = 0, wheel_ = 0;
    double shapePos_ = -1;   // where the sound was last block (Position with its modulation), for the wave LFOs
    int64_t clock_ = 0;
    std::array<double, kBlock> bufL_{}, bufR_{};
    std::array<std::array<double, kBlock>, 7> modBuf_{};   // Warp: this block's modulators (FM, ring, AM)
    static constexpr int kBendSteps = 256;
    std::array<double, kBendSteps + 1> bendT_{};             // Warp: Bend's curve, for the oscillator being played
    CurvesPtr curves_;
    struct MetricCache {
        const Curves* curves = nullptr;   // what it was made from
        double window = -1;
        std::array<std::vector<float>, 5> hp;   // each metric minus its moving average over a quarter of the window
        std::vector<double> sum;                // (scratch: running sums)
        std::array<double, 5> secScale{}, surgeScale{};   // 1 / the biggest swing of any section in the run
    } metrics_;
    int picBlock_ = 0;
    Random rng_;
    EngineState state_;

    double dsL_ = 0, dsR_ = 0;   // distortion tone filter
    Ring chL_;
    double chPh_ = 0;
    Ring dlL_, dlR_;
    double dTime_ = 0.3, dzL_ = 0, dzR_ = 0;
    std::array<Comb, 8> rvL_, rvR_;
    std::array<Allpass, 4> apL_, apR_;
    std::array<std::array<double, 4>, 3> eqZ_{};   // EQ: each band's two states per side
    double phPh_ = 0, phYL_ = 0, phYR_ = 0;         // phaser: its sweep, the last outputs (fed back)
    std::array<double, 8> phZL_{}, phZR_{};         // and its stages per side (4, 6 or 8)
    double flPh_ = 0;                                // flanger
    Ring flL_, flR_;
    double crPh_ = 0, crL_ = 0, crR_ = 0;            // bitcrush: where it is between held samples, what it holds
    double tpW_ = 0, tpF_ = 0, tzL_ = 0, tzR_ = 0;   // tape: wow and flutter, the tone filter
    Ring tpL_, tpR_;
    double cmE_ = 0, cmA_ = 0;                       // compressor: the peak it follows, its recent reduction (dB, for auto gain)
    Ring rvPre_;                                     // reverb pre-delay
};

}  // namespace wr
