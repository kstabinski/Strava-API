// The plugin's four macro knobs (the website has none). Each macro is a host parameter (0..1),
// and can drive any continuous knob of the patch with its own amount, -100% to +100% of that
// knob's travel. A macro modulates its targets rather than moving them: the patch keeps the
// knobs' own settings, and the engine hears
//
//     knob position (0..1, on the knob's own curve) + sum of (macro value x amount), clamped,
//
// so in Ableton you automate one macro and the patch is left as it was.
//
// The assignments belong to this copy of the plugin and are saved with the project. Presets and
// share links are the website's patches, so they neither carry nor change them.
#pragma once

#include <array>
#include <atomic>
#include <memory>

#include <juce_audio_processors/juce_audio_processors.h>

#include "core/Json.h"
#include "core/Params.h"

namespace wr {

class Macros {
public:
    static constexpr int kCount = 4;

    // The four host parameters, added after the patch's own (so their order never changes).
    static void addParameters(juce::AudioProcessorValueTreeState::ParameterLayout& layout);
    static juce::String paramId(int m) { return "macro" + juce::String(m + 1); }

    explicit Macros(juce::AudioProcessorValueTreeState& state);

    // Audio thread: adds the macros' modulation to p (read from the parameters just before).
    void apply(Params& p) const;
    // The same with the macros at these values (their knobs plus any LFO or envelope on them).
    void apply(Params& p, const std::array<float, kCount>& values) const;

    // Any thread. Only continuous (Float) parameters can be targets; anything else is ignored.
    static bool assignable(const juce::String& id);
    void setAmount(int m, const juce::String& id, float amount);   // 0 removes the assignment
    float amount(int m, const juce::String& id) const;
    void clear();
    float value(int m) const { return raw_[size_t(m)]->load(std::memory_order_relaxed); }
    // Goes up whenever an assignment changes (for the interface).
    uint32_t version() const { return version_.load(); }

    // [[{"id": "cutoff", "amt": 0.4}, ...], x4]: what each macro drives.
    Json toJson() const;
    void fromJson(const Json& j);   // anything else clears them

    // A name for each macro ("" for none: the window shows "Macro 1"), set by a preset or by you.
    // Message thread only. Saved with the project.
    void setNames(const std::array<juce::String, kCount>& names);
    const std::array<juce::String, kCount>& names() const { return names_; }
    Json namesJson() const;
    void namesFromJson(const Json& j);   // anything else clears them

private:
    std::array<std::atomic<float>*, kCount> raw_{};
    size_t defs_ = 0;
    std::unique_ptr<std::atomic<float>[]> amt_;   // defs_ x kCount, row-major by parameter
    std::atomic<uint32_t> version_{0};
    std::array<juce::String, kCount> names_;
};

}  // namespace wr
