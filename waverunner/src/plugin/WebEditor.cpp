#include "WebEditor.h"

#include "BinaryData.h"
#include "core/Json.h"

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
    if (name.endsWith(".wasm")) return "application/wasm";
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
        .withInitialisationData("factory", bridge_.factoryJson())
        .withInitialisationData("presets", UiBridge::presetsJson())
        .withInitialisationData("storage", UiBridge::storageJson())
        .withInitialisationData("activity", bridge_.activityMessage())
        .withEventListener("waverunner", [this](const juce::var& m) { handle(m); });
}

WebEditor::WebEditor(WaverunnerProcessor& p)
    : AudioProcessorEditor(p),
      bridge_(p, [this](const juce::var& m) { web_.emitEventIfBrowserIsVisible("waverunner", m); }, [this] { chooseGpx(); }),
      web_(options()) {
    addAndMakeVisible(web_);
    web_.goToURL(juce::WebBrowserComponent::getResourceProviderRoot());
    // The synth scales to fit the window (host.js). Sizes come in steps (75%, 100%, 125%, from the
    // page's menu), or drag the corner: it keeps the synth's shape, so there are no empty bands.
    // A project reopens at its own size; a new window at the last size chosen, or the largest
    // step that fits the screen.
    // (The saved size is read first: setting the limits resizes the window on its way.)
    double scale = p.uiScale();
    setResizable(true, true);
    setResizeLimits(int(kW * 0.6) + 2, int(kH * 0.6) + 2, int(kW * 1.6) + 2, int(kH * 1.6) + 2);
    if (auto* c = getConstrainer()) c->setFixedAspectRatio(double(kW + 2) / double(kH + 2));
    if (scale <= 0) {
        try { const Json st = Json::parse(UiBridge::storageJson().toStdString()); scale = std::stod(st["ui-scale"].asString()); } catch (...) { scale = 0; }
    }
    if (scale <= 0) scale = fittingScale();
    sized_ = true;
    setScale(scale);
    startTimerHz(30);
}

double WebEditor::fittingScale() const {
    // Room for the menu bar, the host's title bar and a little margin.
    const auto* display = juce::Desktop::getInstance().getDisplays().getPrimaryDisplay();
    if (!display) return 1.0;
    const auto area = display->userBounds;
    for (double s : {1.25, 1.0, 0.75})
        if (kW * s + 2 <= area.getWidth() - 40 && kH * s + 2 <= area.getHeight() - 90) return s;
    return 0.75;
}

void WebEditor::setScale(double s) {
    s = juce::jlimit(0.6, 1.6, s);
    proc_().setUiScale(s);
    setSize(int(std::round(kW * s)) + 2, int(std::round(kH * s)) + 2);
}

void WebEditor::handle(const juce::var& m) {
    if (m["type"].toString() == "uiSize") {   // a size step from the page's menu: remembered for new windows too
        const double s = double(m["scale"]);
        if (s > 0.1) { setScale(s); UiBridge::storeValue("ui-scale", juce::String(s)); }
        return;
    }
    bridge_.handle(m);
}

WebEditor::~WebEditor() { stopTimer(); }

void WebEditor::chooseGpx() {
    chooser_ = std::make_unique<juce::FileChooser>("Choose a GPX file", juce::File(), "*.gpx");
    chooser_->launchAsync(juce::FileBrowserComponent::openMode | juce::FileBrowserComponent::canSelectFiles,
                          [this](const juce::FileChooser& fc) { if (fc.getResult() != juce::File()) bridge_.loadGpxFile(fc.getResult()); });
}

void WebEditor::paint(juce::Graphics& g) { g.fillAll(juce::Colour(0xff0c0907)); }   // the site's background while the page loads

void WebEditor::resized() {
    web_.setBounds(getLocalBounds());
    // Dragged to another size: the project keeps it, and the page's menu shows it.
    if (!sized_) return;
    const double s = (getWidth() - 2) / double(kW);
    proc_().setUiScale(s);
    juce::DynamicObject::Ptr msg = new juce::DynamicObject();
    msg->setProperty("type", "uiSize");
    msg->setProperty("scale", s);
    web_.emitEventIfBrowserIsVisible("waverunner", juce::var(msg.get()));
}

}  // namespace wr
