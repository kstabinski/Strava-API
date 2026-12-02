// Every setting of a drawer, in one table: its id, name, lane, range, default and curve. The
// window reads this table (paramTableJson), so ranges live in one place.
#pragma once
#include <cstdint>
#include <string>

namespace sd {

enum class Curve : uint8_t { Lin, Log, Int, Enum };

struct ParamDef {
  const char* id;
  const char* name;
  const char* lane;      // exciter, resonator, eq, fx, out
  float min, max, def;
  Curve curve;
  const char* unit;
  const char* options;   // for Enum: names separated by '|'
};

// The generators a drawer can hold. Phase 0 builds Kick; the rest are listed so kits and the
// window know them.
enum class Gen : int { Empty = 0, Kick, Tom, Bass808, Snare, Clap, Hat, Cymbal, Perc, Impact, Count };
const char* genName(Gen g);
bool genAvailable(Gen g);

enum P : int {
  // Output lane (every generator)
  Tune, Level, Pan, Choke, Out, Poly, Variation, VelAmp, VelTone,
  // Exciter: the click (an oscillator or a pulse with a DAHDSR envelope)...
  ClkWave, ClkLevel, ClkFreq, ClkPitch, ClkPTime, ClkFm,
  EnvDelay, EnvAttack, EnvHold, EnvDecay, EnvSustain, EnvRelease,
  // ...and the noise source, which also frequency-modulates the click
  NzType, NzLevel, NzAttack, NzDecay, NzTone, NzHp, NzRate, NzStart,
  // Resonator
  ResMode, ResPitch, ResDecay, ResDamp, ResStrike, ResModes, ResTension, ResSweep, ResSTime, ResDry, ResLevel,
  Pk1Freq, Pk1Gain, Pk1Decay, Pk2Freq, Pk2Gain, Pk2Decay, Pk3Freq, Pk3Gain, Pk3Decay,
  Pk4Freq, Pk4Gain, Pk4Decay, Pk5Freq, Pk5Gain, Pk5Decay, Pk6Freq, Pk6Gain, Pk6Decay,
  // EQ
  EqHp, EqLsFreq, EqLsGain, EqPkFreq, EqPkGain, EqPkQ, EqHsFreq, EqHsGain, EqLp,
  // Four effect slots: a kind and six knobs each (the knobs are 0..1; the kind gives their meaning)
  Fx1Kind, Fx1A, Fx1B, Fx1C, Fx1D, Fx1E, Fx1F,
  Fx2Kind, Fx2A, Fx2B, Fx2C, Fx2D, Fx2E, Fx2F,
  Fx3Kind, Fx3A, Fx3B, Fx3C, Fx3D, Fx3E, Fx3F,
  Fx4Kind, Fx4A, Fx4B, Fx4C, Fx4D, Fx4E, Fx4F,
  NumParams
};
constexpr int kPeaks = 6;
constexpr int kFxSlots = 4;
constexpr int kFxKnobs = 6;
constexpr int kDrawers = 16;
constexpr int kFirstNote = 36;   // C1: drawer 1, as in a Drum Rack

enum ClkWaveKind { WavePulse, WaveSine, WaveTriangle, WaveSaw, WaveSquare };
enum NoiseKind { NoiseWhite, NoisePink, NoiseBrown, NoiseCrackle, NoiseGlitch, NoiseSample };
enum ResModeKind { ResMembrane, ResPeaks, ResOff };

const ParamDef& paramDef(int i);
int paramIndex(const char* id);   // -1 if unknown
float denorm(Curve c, float min, float max, float n);
float norm(Curve c, float min, float max, float v);

// Effects: what each kind's six knobs mean.
enum FxKind { FxOff, FxSaturate, FxPunch, FxGlue, FxDrive, FxRoom, FxNumKinds };
struct FxKnob { const char* name; float min, max, def; Curve curve; const char* unit; };
struct FxKindDef { const char* id; const char* name; int knobs; FxKnob k[kFxKnobs]; };
const FxKindDef& fxKind(int kind);
// The plain value of an effect knob from its stored 0..1 value.
float fxValue(int kind, int knob, float n);

// The tables as JSON, for the window.
std::string paramTableJson();

}  // namespace sd
