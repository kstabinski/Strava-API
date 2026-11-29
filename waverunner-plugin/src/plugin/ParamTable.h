// Every field of a Waverunner patch as a host parameter (automatable in Ableton), with the same
// ranges and knob curves as the website's knobs. One table drives the parameter layout, reading
// the parameters into a wr::Params on the audio thread, and writing a patch into them.
#pragma once

#include <array>
#include <functional>
#include <vector>

#include <juce_audio_processors/juce_audio_processors.h>

#include "core/Params.h"

namespace wr {

struct ParamDef {
    enum class Kind { Float, Int, Bool, Choice };
    juce::String id, name, group;
    Kind kind = Kind::Float;
    float min = 0, max = 1;
    enum class Curve { Linear, Log, Squared } curve = Curve::Linear;   // Squared: bipolar, fine near 0
    juce::StringArray choices;
    std::function<double(const Params&)> get;
    std::function<void(Params&, double)> set;
    std::function<juce::String(float)> text;   // value shown by the host
};

class ParamTable {
public:
    static const ParamTable& get();
    const std::vector<ParamDef>& defs() const { return defs_; }
    juce::AudioProcessorValueTreeState::ParameterLayout layout() const;   // the patch's, then the macros
    // Parameter i's range and knob curve (safe on the audio thread).
    const juce::NormalisableRange<float>& range(size_t i) const { return ranges_[i]; }

private:
    ParamTable();
    std::vector<ParamDef> defs_;
    std::vector<juce::NormalisableRange<float>> ranges_;
};

// Fast reads on the audio thread: the raw values, in table order.
class ParamReader {
public:
    explicit ParamReader(const juce::AudioProcessorValueTreeState& state);
    // Overwrites every parameter-backed field of p.
    void read(Params& p) const;

private:
    std::vector<std::atomic<float>*> raw_;
};

// The order of the effects: one host parameter (after the macros), choosing one of the 24 orders
// of distortion (0), chorus (1), delay (2) and reverb (3); choice 0 is the website's 0 1 2 3. It's
// the plugin's own setting, kept with the project but out of the patch, like the macros.
namespace fxorder {
constexpr int kCount = 24;
inline const char* kId = "fxOrder";
std::array<int, 4> at(int index);
int indexOf(const std::array<int, 4>& order);   // -1 if it isn't an order of 0..3
const char* key(int effect);                    // "dist", "chorus", "delay", "reverb"
void addParameter(juce::AudioProcessorValueTreeState::ParameterLayout& layout);
}  // namespace fxorder

// Message thread: sets every parameter to the patch's values (and tells the host).
void writeParams(juce::AudioProcessorValueTreeState& state, const Params& p);
// The patch the parameters describe right now.
Params paramsFrom(const juce::AudioProcessorValueTreeState& state);

}  // namespace wr
