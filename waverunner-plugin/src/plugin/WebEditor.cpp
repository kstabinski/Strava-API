#include "WebEditor.h"

#include "BinaryData.h"

namespace wr {

namespace {
// Text says it's UTF-8: without that, some web views read the scripts as Latin-1 ("East–west"
// turns into "Eastâ€"west").
const char* mimeFor(const juce::String& name) {
    if (name.endsWith(".html")) return "text/html; charset=utf-8";
    if (name.endsWith(".js")) return "text/javascript; charset=utf-8";
    if (name.endsWith(".css")) return "text/css; charset=utf-8";
    if (name.endsWith(".json")) return "application/json; charset=utf-8";
    if (name.endsWith(".txt")) return "text/plain; charset=utf-8";
    if (name.endsWith(".woff2")) return "font/woff2";
    return "application/octet-stream";
}
}  // namespace

std::optional<juce::WebBrowserComponent::Resource> WebEditor::resource(const juce::String& url) {
    // Every file has a different name, so the last part of the path is enough. Anything that
    // isn't one of the plugin's own files is refused.
    auto name = url.upToFirstOccurrenceOf("?", false, false).fromLastOccurrenceOf("/", false, false);
    if (name.isEmpty()) name = "index.html";
    for (int i = 0; i < BinaryData::namedResourceListSize; ++i) {
        if (name != BinaryData::originalFilenames[i]) continue;
        int size = 0;
        const char* data = BinaryData::getNamedResource(BinaryData::namedResourceList[i], size);
        if (!data) break;
        const auto* bytes = reinterpret_cast<const std::byte*>(data);
        return juce::WebBrowserComponent::Resource{std::vector<std::byte>(bytes, bytes + size), mimeFor(name)};
    }
    return std::nullopt;
}

juce::WebBrowserComponent::Options WebEditor::options() {
    using Options = juce::WebBrowserComponent::Options;
    return Options{}
        .withBackend(Options::Backend::webview2)   // Windows; the others ignore it
        .withWinWebView2Options(Options::WinWebView2{}.withUserDataFolder(
            juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("Waverunner WebView2")))
        .withNativeIntegrationEnabled()
        .withKeepPageLoadedWhenBrowserIsHidden()
        .withResourceProvider([](const juce::String& url) { return resource(url); })
        .withInitialisationData("patch", bridge_.patchJson())
        .withInitialisationData("storage", UiBridge::storageJson())
        .withInitialisationData("race", bridge_.raceMessage())
        .withEventListener("waverunner", [this](const juce::var& m) { bridge_.handle(m); });
}

WebEditor::WebEditor(WaverunnerProcessor& p)
    : AudioProcessorEditor(p),
      bridge_(p, [this](const juce::var& m) { web_.emitEventIfBrowserIsVisible("waverunner", m); }, [this] { chooseGpx(); }),
      web_(options()) {
    addAndMakeVisible(web_);
    web_.goToURL(juce::WebBrowserComponent::getResourceProviderRoot());
    setResizable(true, true);
    setResizeLimits(760, 520, 2600, 2400);
    setSize(1180, 856);   // the synth at about full size (it scales to fit any size)
    startTimerHz(30);
}

WebEditor::~WebEditor() { stopTimer(); }

void WebEditor::chooseGpx() {
    chooser_ = std::make_unique<juce::FileChooser>("Choose a GPX file", juce::File(), "*.gpx");
    chooser_->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                          [this](const juce::FileChooser& fc) { if (fc.getResult() != juce::File()) bridge_.loadGpxFile(fc.getResult()); });
}

void WebEditor::paint(juce::Graphics& g) { g.fillAll(juce::Colour(0xff0c0907)); }   // the site's background while the page loads

void WebEditor::resized() { web_.setBounds(getLocalBounds()); }

}  // namespace wr
