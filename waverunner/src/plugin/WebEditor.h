// The plugin window: the synth interface (ui/, web/) in a web view (WKWebView on a Mac, WebView2 on
// Windows, WebKitGTK on Linux), served from inside the plugin, so it works offline.
#pragma once

#include <juce_gui_extra/juce_gui_extra.h>

#include "PluginProcessor.h"
#include "UiBridge.h"

namespace wr {

class WebEditor : public juce::AudioProcessorEditor, private juce::Timer {
public:
    explicit WebEditor(WaverunnerProcessor&);
    ~WebEditor() override;

    void paint(juce::Graphics&) override;
    void resized() override;

    // The page and its files, from the plugin's binary (exposed for tests).
    static std::optional<juce::WebBrowserComponent::Resource> resource(const juce::String& url);

private:
    void timerCallback() override { bridge_.tick(); }
    void handle(const juce::var& m);
    WaverunnerProcessor& proc_() { return static_cast<WaverunnerProcessor&>(processor); }
    void setScale(double s);     // resizes the window to show the synth at this scale
    double fittingScale() const;   // the largest size step that fits the screen
    static constexpr int kW = 1180, kH = 900;   // the synth's own size (ui/plugin.css), plus 2 px the page keeps clear
    void chooseGpx();
    juce::WebBrowserComponent::Options options();

    UiBridge bridge_;
    juce::WebBrowserComponent web_;
    std::unique_ptr<juce::FileChooser> chooser_;
    bool sized_ = false;   // set once the constructor has chosen the size

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WebEditor)
};

}  // namespace wr
