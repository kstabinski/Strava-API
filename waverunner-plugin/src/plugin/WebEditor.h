// The plugin window: the website's synth interface in a web view (WKWebView on a Mac, WebView2 on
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
    void chooseGpx();
    juce::WebBrowserComponent::Options options();

    UiBridge bridge_;
    juce::WebBrowserComponent web_;
    std::unique_ptr<juce::FileChooser> chooser_;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WebEditor)
};

}  // namespace wr
