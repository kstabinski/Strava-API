// The conversation between the plugin and its interface page (ui/host.js), apart from the web
// view itself, so it can be tested without one.
//
// From the page: the patch as the knobs set it, notes from the on-screen and computer keyboards,
// race choices, GPX files, links, saved presets. To the page: what the engine is doing (30 times
// a second), parameter changes made by the host (automation, undo, reopening a project), the
// race, and messages for the status line.
//
// The page's patch goes into the host parameters with change gestures, and only the parameters
// that changed, so Ableton records automation for the knob you're turning and nothing else. The
// bridge remembers the patch the page has, so it never sends the page's own changes back to it.
#pragma once

#include <array>
#include <functional>
#include <string>
#include <vector>

#include <juce_gui_basics/juce_gui_basics.h>

#include "PluginProcessor.h"

namespace wr {

class UiBridge {
public:
    using Emit = std::function<void(const juce::var&)>;
    UiBridge(WaverunnerProcessor& p, Emit emit, std::function<void()> chooseGpx);
    ~UiBridge();

    void handle(const juce::var& message);   // a message from the page (message thread)
    void tick();                              // call about 30 times a second (message thread)
    void loadGpxFile(const juce::File& f);

    // What the page needs before it starts.
    juce::String patchJson() const;
    juce::var raceMessage() const;
    static juce::String storageJson();
    static juce::String presetsJson();   // your presets (files), moving any from the old storage first
    static void storeValue(const juce::String& key, const juce::String& value);   // one key of the shared storage file

    // Where saved presets live (shared by every copy of the plugin on this computer).
    static juce::File storageFile();
    static juce::File& storageOverride();     // tests point this somewhere temporary

private:
    void say(const juce::String& text, bool error = false);
    void writeFromPage(const Params& p);
    void endGestures(bool all);
    void sendRace();
    juce::var spectrum();

    WaverunnerProcessor& proc_;
    Emit emit_;
    std::function<void()> chooseGpx_;
    std::string known_;             // the patch the page has
    int raceShown_ = -1;
    juce::String errorShown_;
    std::vector<bool> inGesture_;
    std::vector<juce::uint32> touched_;
    std::array<bool, Macros::kCount> macroGesture_{};       // a macro knob being turned in the window
    std::array<juce::uint32, Macros::kCount> macroTouched_{};
    uint32_t macrosShown_ = ~0u;                            // the assignments the window last got
    int fxOrderShown_ = -1;                                 // the effects' order the window last got
    juce::var fxOrderMessage() const;
    juce::var macroMap() const;
    juce::var macroValues(bool withModulation) const;   // the knobs, or the knobs plus LFOs / mod envelope
    std::vector<float> scope_;             // spectrogram scratch: samples and window
};

}  // namespace wr
