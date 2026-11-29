// A plain interface for phase 2: race, GPX, presets and share links along the top, and every
// parameter below in sections. Phase 3 replaces it with the website's interface.
#pragma once

#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_gui_basics/juce_gui_basics.h>

#include "PluginProcessor.h"

namespace wr {

class WaverunnerEditor : public juce::AudioProcessorEditor, public juce::FileDragAndDropTarget, private juce::Timer {
public:
    explicit WaverunnerEditor(WaverunnerProcessor&);
    ~WaverunnerEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;

    bool isInterestedInFileDrag(const juce::StringArray& files) override;
    void filesDropped(const juce::StringArray& files, int, int) override;

private:
    void timerCallback() override;
    void refreshRaces();
    void loadFile(const juce::File& f);
    void say(const juce::String& message);

    WaverunnerProcessor& proc_;
    juce::Label title_, raceLabel_, presetLabel_, status_, playing_;
    juce::ComboBox race_, preset_;
    juce::TextButton loadGpx_{"Load GPX..."}, copyLink_{"Copy link"}, pasteLink_{"Paste link"};
    juce::GenericAudioProcessorEditor params_;
    std::unique_ptr<juce::FileChooser> chooser_;
    juce::String message_;
    int messageTicks_ = 0;
    juce::String shownKey_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WaverunnerEditor)
};

}  // namespace wr
