#include "PluginEditor.h"

namespace wr {

namespace {
constexpr int kGpxItem = 1000;
const juce::Colour kBg{0xff16191d}, kInk{0xffe8e6e1}, kMuted{0xff9aa0a6}, kAccent{0xff2ea39c};
}  // namespace

WaverunnerEditor::WaverunnerEditor(WaverunnerProcessor& p) : AudioProcessorEditor(p), proc_(p), params_(p) {
    title_.setText("Waverunner", juce::dontSendNotification);
    title_.setFont(juce::FontOptions(22.0f, juce::Font::bold));
    title_.setColour(juce::Label::textColourId, kInk);
    for (auto* l : {&raceLabel_, &presetLabel_}) l->setColour(juce::Label::textColourId, kMuted);
    raceLabel_.setText("Activity", juce::dontSendNotification);
    presetLabel_.setText("Preset", juce::dontSendNotification);
    status_.setColour(juce::Label::textColourId, kInk);
    playing_.setColour(juce::Label::textColourId, kMuted);
    playing_.setJustificationType(juce::Justification::centredRight);

    refreshRaces();
    race_.onChange = [this] {
        const int id = race_.getSelectedId();
        if (id > 0 && id <= int(proc_.builtInRaces().size())) proc_.selectRace(juce::String(proc_.builtInRaces()[size_t(id - 1)].id));
    };

    preset_.setTextWhenNothingSelected("Choose a preset");
    for (size_t i = 0; i < proc_.presets().size(); ++i) preset_.addItem(proc_.presets()[i].name, int(i) + 1);
    preset_.onChange = [this] {
        const int id = preset_.getSelectedId();
        if (id > 0) { proc_.applyPreset(id - 1); say("Loaded " + preset_.getText() + "."); }
    };

    loadGpx_.onClick = [this] {
        chooser_ = std::make_unique<juce::FileChooser>("Choose a GPX file", juce::File(), "*.gpx");
        chooser_->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                              [this](const juce::FileChooser& fc) { if (fc.getResult() != juce::File()) loadFile(fc.getResult()); });
    };
    copyLink_.onClick = [this] {
        juce::SystemClipboard::copyTextToClipboard(proc_.shareLink());
        say(proc_.raceKey().startsWith("race:") ? "Link copied: it opens this patch on this activity on the website."
                                                : "Link copied: it opens this patch on the website (your GPX stays here).");
    };
    pasteLink_.onClick = [this] {
        const auto err = proc_.applyLink(juce::SystemClipboard::getTextFromClipboard());
        say(err.isEmpty() ? juce::String("Loaded the patch from the link.") : err);
        if (err.isEmpty()) preset_.setSelectedId(0, juce::dontSendNotification);
    };

    for (auto* c : std::initializer_list<juce::Component*>{&title_, &raceLabel_, &race_, &loadGpx_, &presetLabel_, &preset_, &copyLink_,
                                                           &pasteLink_, &status_, &playing_, &params_})
        addAndMakeVisible(c);

    setResizable(true, true);
    setResizeLimits(720, 480, 2400, 2000);
    setSize(900, 720);
    timerCallback();
    startTimerHz(15);
}

WaverunnerEditor::~WaverunnerEditor() { stopTimer(); }

void WaverunnerEditor::refreshRaces() {
    race_.clear(juce::dontSendNotification);
    const auto& races = proc_.builtInRaces();
    for (size_t i = 0; i < races.size(); ++i)
        race_.addItem(juce::String(races[i].label) + "  (" + juce::String(races[i].km, 1) + " km)", int(i) + 1);
    const auto key = proc_.raceKey();
    if (key == "gpx") {
        race_.addSeparator();
        race_.addItem("Your GPX: " + proc_.raceLabel(), kGpxItem);
        race_.setSelectedId(kGpxItem, juce::dontSendNotification);
    } else {
        for (size_t i = 0; i < races.size(); ++i)
            if ("race:" + juce::String(races[i].id) == key) race_.setSelectedId(int(i) + 1, juce::dontSendNotification);
    }
    shownKey_ = key + proc_.raceLabel();
}

void WaverunnerEditor::loadFile(const juce::File& f) {
    const auto err = proc_.loadGpx(f);
    say(err.isEmpty() ? "Loaded " + f.getFileName() + ". It's saved with your project." : err);
    refreshRaces();
}

bool WaverunnerEditor::isInterestedInFileDrag(const juce::StringArray& files) {
    for (const auto& f : files) if (f.endsWithIgnoreCase(".gpx")) return true;
    return false;
}

void WaverunnerEditor::filesDropped(const juce::StringArray& files, int, int) {
    for (const auto& f : files) if (f.endsWithIgnoreCase(".gpx")) { loadFile(juce::File(f)); return; }
}

void WaverunnerEditor::say(const juce::String& message) {
    message_ = message;
    messageTicks_ = 15 * 5;
    timerCallback();
}

void WaverunnerEditor::timerCallback() {
    if (proc_.raceKey() + proc_.raceLabel() != shownKey_) refreshRaces();   // e.g. a pasted link chose another race
    if (messageTicks_ > 0) --messageTicks_;
    status_.setText(messageTicks_ > 0 ? message_ : proc_.status(), juce::dontSendNotification);
    const auto s = proc_.engineState();
    playing_.setText(s.voices ? juce::String(s.voices) + (s.voices == 1 ? " voice" : " voices") + ", position " + juce::String(juce::roundToInt(s.pos * 100)) + "%"
                              : juce::String("Drop a GPX file here to play your own activity"),
                     juce::dontSendNotification);
}

void WaverunnerEditor::paint(juce::Graphics& g) {
    g.fillAll(kBg);
    g.setColour(kAccent);
    g.fillRect(0, 0, getWidth(), 3);
}

void WaverunnerEditor::resized() {
    auto r = getLocalBounds().reduced(12, 8);
    r.removeFromTop(3);
    auto top = r.removeFromTop(36);
    title_.setBounds(top.removeFromLeft(150));
    raceLabel_.setBounds(top.removeFromLeft(40));
    race_.setBounds(top.removeFromLeft(280).reduced(0, 4));
    top.removeFromLeft(6);
    loadGpx_.setBounds(top.removeFromLeft(100).reduced(0, 4));
    top.removeFromLeft(14);
    presetLabel_.setBounds(top.removeFromLeft(50));
    preset_.setBounds(top.removeFromLeft(170).reduced(0, 4));
    auto row = r.removeFromTop(30);
    pasteLink_.setBounds(row.removeFromRight(90).reduced(0, 3));
    row.removeFromRight(6);
    copyLink_.setBounds(row.removeFromRight(90).reduced(0, 3));
    playing_.setBounds(row.removeFromRight(260));
    status_.setBounds(row);
    r.removeFromTop(6);
    params_.setBounds(r);
}

}  // namespace wr
